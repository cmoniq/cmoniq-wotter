import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { pathToFileURL } from "node:url"

const tempDirs: string[] = []
const spawnedPids: number[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-restart-rizz-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop()!
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      /* already exited */
    }
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** Write a minimal mock rizzstructions build whose `serve` command writes service.json and serves /healthz. */
function writeMockBuild(distDir: string, buildId: string): string {
  const srcDir = join(distDir, `build-${buildId}`, "src")
  mkdirSync(join(srcDir, "service"), { recursive: true })
  writeFileSync(
    join(srcDir, "service", "address.js"),
    `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
export function serviceStateDir(env = process.env) { return env.RIZZSTRUCTIONS_STATE_DIR }
export function serviceAddressPath(env = process.env) { return join(serviceStateDir(env), "service.json") }
export function serviceStartLockPath(env = process.env) { return join(serviceStateDir(env), "service.start.lock") }
export function readServiceAddress(env = process.env) {
  try { return JSON.parse(readFileSync(serviceAddressPath(env), "utf8")) } catch { return undefined }
}
export function addressIsAlive(a) {
  if (!a?.pid) return false
  try { process.kill(a.pid, 0); return true } catch { return false }
}
`,
  )
  writeFileSync(
    join(srcDir, "service", "client.js"),
    `import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
export function claimStartLock(lock) {
  mkdirSync(dirname(lock), { recursive: true })
  for (let i = 0; i < 2; i += 1) {
    try { writeFileSync(lock, String(process.pid), { flag: "wx" }); return true }
    catch {
      const st = statSync(lock, { throwIfNoEntry: false })
      if (!st || Date.now() - st.mtimeMs <= 5000) return false
      rmSync(lock, { force: true })
    }
  }
  return false
}
export function releaseStartLock(lock) {
  try { if (readFileSync(lock, "utf8").trim() !== String(process.pid)) return } catch { return }
  rmSync(lock, { force: true })
}
`,
  )
  const cliFile = join(srcDir, "cli.js")
  writeFileSync(
    cliFile,
    `import { createServer } from "node:http"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const stateDir = process.env.RIZZSTRUCTIONS_STATE_DIR
const addrPath = join(stateDir, "service.json")
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" })
  res.end(JSON.stringify({ ok: true, build: ${JSON.stringify(buildId)}, endpoint: process.env.SQUIRRELEVANT_ENDPOINT ?? null }))
})
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address()
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(addrPath, JSON.stringify({ url: "http://127.0.0.1:" + port, pid: process.pid, build: ${JSON.stringify(buildId)} }))
})
const stop = () => {
  server.close(() => {
    try { rmSync(addrPath, { force: true }) } catch {}
    process.exit(0)
  })
}
process.on("SIGTERM", stop)
`,
  )
  return cliFile
}

describe("restart_rizzstructions.mjs lock-first restart", () => {
  it("holds service.start.lock across SIGTERM and direct spawn so contending stale clients cannot spawn an old build", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    const oldCli = writeMockBuild(distDir, "111111111111")
    writeMockBuild(distDir, "222222222222")
    writeFileSync(join(distDir, "current"), "222222222222\n")

    const env = {
      ...process.env,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      SQUIRRELEVANT_ENDPOINT: "http://127.0.0.1:8792",
    }

    // Start the old build and wait for service.json.
    const oldChild = spawn(process.execPath, [oldCli, "serve"], { env, stdio: "ignore" })
    spawnedPids.push(oldChild.pid!)
    const addrPath = join(stateDir, "service.json")
    const lockPath = join(stateDir, "service.start.lock")
    const startDeadline = Date.now() + 3000
    while (Date.now() < startDeadline) {
      try {
        if (JSON.parse(readFileSync(addrPath, "utf8")).pid === oldChild.pid) break
      } catch {
        /* waiting */
      }
      await new Promise((r) => setTimeout(r, 20))
    }

    // Aggressively try to race in as a stale client every 5ms whenever service.json vanishes.
    let contenderClaimed = false
    let stopContender = false
    const contender = (async () => {
      while (!stopContender) {
        let alive = false
        try {
          const parsed = JSON.parse(readFileSync(addrPath, "utf8")) as { pid?: number }
          if (parsed.pid) {
            process.kill(parsed.pid, 0)
            alive = true
          }
        } catch {
          alive = false
        }
        if (!alive) {
          try {
            writeFileSync(lockPath, "99999", { flag: "wx" })
            contenderClaimed = true
            rmSync(lockPath, { force: true })
          } catch {
            // Expected: restart_rizzstructions holds service.start.lock!
          }
        }
        await new Promise((r) => setTimeout(r, 5))
      }
    })()

    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }
    const restarted = await mod.restartRizzstructions({ repoRoot, env })
    spawnedPids.push(restarted.pid)
    stopContender = true
    await contender

    assert.equal(contenderClaimed, false, "contending stale client must never claim service.start.lock during restart")
    assert.notEqual(restarted.pid, oldChild.pid)
    const health = (await (await fetch(`${restarted.url}/healthz`)).json()) as { ok: boolean; build: string }
    assert.equal(health.ok, true)
    assert.equal(health.build, "222222222222")
  })

  it("starts cleanly from a stale dead service.json and releases service.start.lock", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    writeMockBuild(distDir, "333333333333")
    writeFileSync(join(distDir, "current"), "333333333333\n")
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, "service.json"), JSON.stringify({ url: "http://127.0.0.1:1", pid: 999999999 }))

    const env = {
      ...process.env,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      SQUIRRELEVANT_ENDPOINT: "http://127.0.0.1:8792",
    }
    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }
    const started = await mod.restartRizzstructions({ repoRoot, env })
    spawnedPids.push(started.pid)

    assert.throws(() => readFileSync(join(stateDir, "service.start.lock"), "utf8"), { code: "ENOENT" })
    const health = (await (await fetch(`${started.url}/healthz`)).json()) as { ok: boolean; build: string }
    assert.equal(health.ok, true)
    assert.equal(health.build, "333333333333")
  })

  it("TST-RZL-015: asks the recorded unit to restart and starts no process of its own", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    const calls = join(dir, "systemctl.log")
    const cliFile = writeMockBuild(distDir, "555555555555")
    writeFileSync(join(distDir, "current"), "555555555555\n")
    // The stand-in for systemd starts the service itself, as the unit would.
    writeFileSync(join(dir, "systemctl"), `#!/bin/sh\necho "$*" >>"${calls}"\n"${process.execPath}" "${cliFile}" serve >/dev/null 2>&1 &\n`)
    chmodSync(join(dir, "systemctl"), 0o755)
    const toolsFile = join(dir, "cmoniq-tools.json")
    writeFileSync(toolsFile, JSON.stringify({ version: 1, tools: { rizzstructions: { package: "p", serviceOwner: { kind: "systemd-user", unit: "rizz.service" } } } }))
    const env = {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
      CMONIQ_TOOLS_FILE: toolsFile,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      SQUIRRELEVANT_ENDPOINT: "http://127.0.0.1:8792",
    }
    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }
    const restarted = await mod.restartRizzstructions({ repoRoot, env })
    spawnedPids.push(restarted.pid)
    assert.equal(readFileSync(calls, "utf8"), "--user restart rizz.service\n")
  })

  it("fails promptly and releases service.start.lock when the spawned CLI exits early", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    const cliFile = writeMockBuild(distDir, "444444444444")
    writeFileSync(cliFile, "process.exit(42)\n")
    writeFileSync(join(distDir, "current"), "444444444444\n")

    const env = {
      ...process.env,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      SQUIRRELEVANT_ENDPOINT: "http://127.0.0.1:8792",
    }
    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }

    const startedAt = Date.now()
    await assert.rejects(
      () => mod.restartRizzstructions({ repoRoot, env }),
      /exited early \(code=42/,
    )
    assert.ok(Date.now() - startedAt < 2000, "early exit should fail promptly instead of waiting 5s")
    assert.throws(() => readFileSync(join(stateDir, "service.start.lock"), "utf8"), { code: "ENOENT" })
  })

  it("strips inherited SQUIRRELEVANT_ENDPOINT when local quotapus config is absent", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    const configHome = join(dir, "config")
    mkdirSync(join(configHome, "opencode"), { recursive: true })
    writeFileSync(join(configHome, "opencode", ".env"), "SQUIRRELEVANT_ENDPOINT=http://127.0.0.1:8792\n")
    writeMockBuild(distDir, "666666666666")
    writeFileSync(join(distDir, "current"), "666666666666\n")

    const env = {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      SQUIRRELEVANT_ENDPOINT: "http://127.0.0.1:8792",
    }
    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }
    const started = await mod.restartRizzstructions({ repoRoot, env })
    spawnedPids.push(started.pid)

    const health = (await (await fetch(`${started.url}/healthz`)).json()) as {
      ok: boolean
      build: string
      endpoint: string | null
    }
    assert.equal(health.ok, true)
    assert.equal(health.endpoint, null, "rizzstructions serve must not receive SQUIRRELEVANT_ENDPOINT without local quotapus")
  })

  it("forwards SQUIRRELEVANT_ENDPOINT from opencode/.env when local quotapus config exists and refuses if missing", async () => {
    const dir = makeTempDir()
    const repoRoot = join(dir, "repo")
    const distDir = join(repoRoot, "08_devOps_projects", "rizzstructions", "dist")
    const stateDir = join(dir, "state")
    const configHome = join(dir, "config")
    mkdirSync(join(configHome, "quotapus"), { recursive: true })
    writeFileSync(join(configHome, "quotapus", "config.json"), JSON.stringify({ port: 8791 }))
    writeMockBuild(distDir, "777777777777")
    writeFileSync(join(distDir, "current"), "777777777777\n")

    const scriptPath = resolve(import.meta.dirname, "../../scripts/restart_rizzstructions.mjs")
    const mod = (await import(pathToFileURL(scriptPath).href)) as {
      restartRizzstructions: (opts: { repoRoot: string; env: NodeJS.ProcessEnv }) => Promise<{ url: string; pid: number }>
    }

    const missingEnv: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
    }
    delete missingEnv.SQUIRRELEVANT_ENDPOINT
    await assert.rejects(
      () => mod.restartRizzstructions({ repoRoot, env: missingEnv }),
      /Missing SQUIRRELEVANT_ENDPOINT/,
    )

    mkdirSync(join(configHome, "opencode"), { recursive: true })
    writeFileSync(join(configHome, "opencode", ".env"), "SQUIRRELEVANT_ENDPOINT=http://127.0.0.1:8792\n")
    const started = await mod.restartRizzstructions({ repoRoot, env: missingEnv })
    spawnedPids.push(started.pid)

    const health = (await (await fetch(`${started.url}/healthz`)).json()) as {
      ok: boolean
      endpoint: string | null
    }
    assert.equal(health.ok, true)
    assert.equal(health.endpoint, "http://127.0.0.1:8792")
  })
})
