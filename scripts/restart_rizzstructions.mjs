#!/usr/bin/env node
// Restart the rizzstructions service through its owner in the tools registry: its supervisor when the
// registry names one, else a stop and a start of the process. Either way it holds service.start.lock,
// so concurrent clients cannot race in and spawn an older build, then verifies the new PID and /healthz.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, utimesSync } from "node:fs"
import { homedir } from "node:os"
import { resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { cmoniqToolsPath, readCmoniqServiceOwner, supervisorCommand } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"

const LOCK_ACQUIRE_TIMEOUT_MS = 6_000
const STOP_TIMEOUT_MS = 10_000
const START_TIMEOUT_MS = 5_000
const HEALTH_TIMEOUT_MS = 3_000
const POLL_INTERVAL_MS = 50
const LOCK_TOUCH_INTERVAL_MS = 1_000
/** Relative to configHome (`$XDG_CONFIG_HOME` or `$HOME/.config`). */
const QUOTAPUS_CONFIG_REL = "quotapus/config.json"
/** Relative to configHome (`$XDG_CONFIG_HOME` or `$HOME/.config`). */
const OPENCODE_ENV_REL = "opencode/.env"

function resolveConfigHome(baseEnv) {
  const xdg = baseEnv.XDG_CONFIG_HOME?.trim()
  if (xdg) return xdg
  const home = baseEnv.HOME?.trim()
  return resolve(home || homedir(), ".config")
}

function resolveEndpointEnv(baseEnv) {
  const configHome = resolveConfigHome(baseEnv)
  const env = { ...baseEnv }
  // rizzstructions sends keyless quotapus-shaped classification calls when SQUIRRELEVANT_ENDPOINT
  // is set; strip it on hosts without local quotapus so deterministic layers run cleanly.
  if (!existsSync(resolve(configHome, QUOTAPUS_CONFIG_REL))) {
    delete env.SQUIRRELEVANT_ENDPOINT
    return env
  }
  const envFile = resolve(configHome, OPENCODE_ENV_REL)
  if (!env.SQUIRRELEVANT_ENDPOINT && existsSync(envFile)) {
    const match = readFileSync(envFile, "utf8").match(/^SQUIRRELEVANT_ENDPOINT=(.+)$/m)
    if (match?.[1]) env.SQUIRRELEVANT_ENDPOINT = match[1].trim()
  }
  if (!env.SQUIRRELEVANT_ENDPOINT) {
    throw new Error("Missing SQUIRRELEVANT_ENDPOINT in environment or ~/.config/opencode/.env")
  }
  return env
}

function touchLock(lockPath) {
  try {
    const now = new Date()
    utimesSync(lockPath, now, now)
  } catch {
    /* best effort */
  }
}

export async function restartRizzstructions(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dirname, "../../..")
  const env = resolveEndpointEnv(options.env ?? process.env)
  const distDir = resolve(repoRoot, "08_devOps_projects/rizzstructions/dist")
  const currentBuild = readFileSync(resolve(distDir, "current"), "utf8").trim()
  const srcDir = resolve(distDir, `build-${currentBuild}`, "src")
  const cliPath = resolve(srcDir, "cli.js")
  if (!existsSync(cliPath)) {
    throw new Error(`Current rizzstructions CLI build not found at ${cliPath}`)
  }

  connectTo("rizzstructions", "cli")
  const { readServiceAddress, addressIsAlive, serviceStartLockPath } = await import(
    pathToFileURL(resolve(srcDir, "service/address.js")).href
  )
  const { claimStartLock, releaseStartLock } = await import(
    pathToFileURL(resolve(srcDir, "service/client.js")).href
  )

  const lockPath = serviceStartLockPath(env)
  const lockDeadline = Date.now() + (options.lockAcquireTimeoutMs ?? LOCK_ACQUIRE_TIMEOUT_MS)
  let claimed = claimStartLock(lockPath)
  while (!claimed && Date.now() < lockDeadline) {
    await sleep(POLL_INTERVAL_MS)
    claimed = claimStartLock(lockPath)
  }
  if (!claimed) {
    throw new Error(`Could not acquire ${lockPath} within ${options.lockAcquireTimeoutMs ?? LOCK_ACQUIRE_TIMEOUT_MS}ms`)
  }

  try {
    const existing = readServiceAddress(env)
    const restartCommand = supervisorCommand(readCmoniqServiceOwner(cmoniqToolsPath(env), "rizzstructions"), "restart")
    if (!restartCommand && existing && addressIsAlive(existing)) {
      let cmdline = null
      try {
        cmdline = readFileSync(`/proc/${existing.pid}/cmdline`, "utf8").split("\0")
      } catch (err) {
        if (err?.code !== "ENOENT" && err?.code !== "ESRCH") throw err
      }
      if (cmdline) {
        if (!cmdline[1]?.startsWith(`${distDir}/`) || cmdline[2] !== "serve") {
          throw new Error(`Unexpected rizzstructions process for PID ${existing.pid}`)
        }
        try {
          process.kill(existing.pid, "SIGTERM")
        } catch (err) {
          if (err?.code !== "ESRCH") throw err
        }
        const stopDeadline = Date.now() + (options.stopTimeoutMs ?? STOP_TIMEOUT_MS)
        let lastTouch = Date.now()
        while (addressIsAlive(existing) && Date.now() < stopDeadline) {
          await sleep(POLL_INTERVAL_MS)
          if (Date.now() - lastTouch >= LOCK_TOUCH_INTERVAL_MS) {
            touchLock(lockPath)
            lastTouch = Date.now()
          }
        }
        if (addressIsAlive(existing)) {
          throw new Error(`rizzstructions PID ${existing.pid} did not stop in time`)
        }
      }
    }

    touchLock(lockPath)
    let exitInfo = null
    let isNewService
    if (restartCommand) {
      const [command, ...args] = restartCommand
      const restarted = spawnSync(command, args, { env, encoding: "utf8" })
      if (restarted.status !== 0) {
        throw new Error(`${restartCommand.join(" ")} failed: ${restarted.error?.message ?? restarted.stderr.trim()}`)
      }
      isNewService = (pid) => pid !== existing?.pid
    } else {
      const child = spawn(process.execPath, [cliPath, "serve"], {
        detached: true,
        stdio: "ignore",
        env,
      })
      child.once("error", (err) => {
        exitInfo = `spawn error: ${err.message}`
      })
      child.once("exit", (code, signal) => {
        exitInfo = `exited early (code=${code ?? "null"}, signal=${signal ?? "null"})`
      })
      child.unref()
      isNewService = (pid) => pid === child.pid
    }

    const startDeadline = Date.now() + (options.startTimeoutMs ?? START_TIMEOUT_MS)
    let announced = null
    while (Date.now() < startDeadline) {
      await sleep(POLL_INTERVAL_MS)
      const addr = readServiceAddress(env)
      if (addr && isNewService(addr.pid) && addressIsAlive(addr)) {
        announced = addr
        break
      }
      if (exitInfo) {
        throw new Error(`Failed to start rizzstructions service (${cliPath}): ${exitInfo}`)
      }
    }
    if (!announced) {
      throw new Error(`Failed to start rizzstructions service (${cliPath}) within ${options.startTimeoutMs ?? START_TIMEOUT_MS}ms`)
    }

    const response = await fetch(`${announced.url}/healthz`, {
      signal: AbortSignal.timeout(options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS),
    })
    if (!response.ok || !(await response.json()).ok) {
      throw new Error(`rizzstructions /healthz failed at ${announced.url}`)
    }
    return { url: announced.url, pid: announced.pid }
  } finally {
    releaseStartLock(lockPath)
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href

if (isDirectEntry) {
  restartRizzstructions()
    .then(({ url }) => {
      process.stdout.write(`Restarted rizzstructions at ${url}\n`)
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    })
}
