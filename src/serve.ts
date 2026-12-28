import { readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { cmoniqToolsPath, readCmoniqServiceOwner } from "@cmoniq/cmoniq-config"
import type { Logger } from "@cmoniq/cmoniq-logging"
import { loadedBuildOf } from "./build-identity.js"
import { defaultCommandRunner } from "./exec.js"
import { WOTTER_TOOL } from "./lifecycle.js"
import { updateTargets, type UpdateOptions, type UpdateSummary } from "./update-targets.js"
import { DEFAULT_PROXY_PORT } from "./ui-proxy.js"
import { startStatusUiServer, type StatusUiOptions, type StatusUiServer } from "./ui-server.js"
import type { WotterConfig } from "./types.js"

/** Consecutive failed poll cycles required in `wotter serve` before logging `wotter.health.degraded`. */
const SERVE_HEALTH_DEGRADE_THRESHOLD = 2

/** Options for the background serve loop. */
export interface ServeOptions {
  readonly config: WotterConfig
  readonly logger: Logger
  readonly signal?: AbortSignal
  readonly maxCycles?: number
  readonly runUpdate?: (config: WotterConfig, options: UpdateOptions) => Promise<UpdateSummary>
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly checkSelfReplaced?: () => boolean
  readonly triggerSelfRestart?: () => Promise<void>
  readonly startUi?: (options: StatusUiOptions) => Promise<StatusUiServer | null>
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal })
  } catch (err) {
    if ((err as Error).name !== "AbortError") throw err
  }
}

/** The unit that runs wotter when the tools registry names no other one. */
const DEFAULT_UNIT = "wotter.service"

/** The unit that runs this service: the recorded service owner, else the default unit (SRQ-RZL-015). */
export function readOwnUnit(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const owner = readCmoniqServiceOwner(cmoniqToolsPath(env), WOTTER_TOOL)
    return owner.kind === "systemd-user" ? owner.unit : DEFAULT_UNIT
  } catch {
    // A registry that cannot be read must not stop the update loop.
    return DEFAULT_UNIT
  }
}

function isRunningUnderOwnUnit(): boolean {
  try {
    return readFileSync("/proc/self/cgroup", "utf8").split(/[/\n]/).includes(readOwnUnit())
  } catch {
    return false
  }
}

function defaultCheckSelfReplaced(): boolean {
  if (!isRunningUnderOwnUnit()) return false
  return loadedBuildOf(process.pid)?.replacedAfterStart === true
}

async function defaultTriggerSelfRestart(logger: Logger): Promise<void> {
  const res = await defaultCommandRunner.run([
    "systemd-run",
    "--user",
    "--on-active=1s",
    "systemctl",
    "--user",
    "restart",
    readOwnUnit(),
  ])
  if (res.exitCode !== 0) {
    logger.warn("failed to schedule wotter.service self-restart", {
      event: "wotter.serve.self_restart_failed",
      detail: (res.stderr || res.stdout).trim().slice(0, 300),
    })
  }
}

/** Run periodic wotter update cycles at config.pollIntervalSeconds until stopped. */
export async function serveLoop(options: ServeOptions): Promise<number> {
  const { config, logger, signal, maxCycles } = options
  const runUpdate = options.runUpdate ?? updateTargets
  const sleep = options.sleep ?? defaultSleep
  const checkSelfReplaced = options.checkSelfReplaced ?? defaultCheckSelfReplaced
  const triggerSelfRestart = options.triggerSelfRestart ?? (() => defaultTriggerSelfRestart(logger))
  const startUi = options.startUi ?? startStatusUiServer
  const intervalMs = config.pollIntervalSeconds * 1000
  const proxyPort = config.proxyPort ?? DEFAULT_PROXY_PORT
  const uiServer = await startUi({
    config,
    logger,
    snapshotCacheTtlMs: 12_000,
    proxyPort,
    prettyUrls: proxyPort !== 0,
  })

  logger.info("wotter serve started", {
    event: "wotter.serve.started",
    pollIntervalSeconds: config.pollIntervalSeconds,
    uiPort: uiServer?.port ?? 0,
    targetCount: config.targets.length,
  })

  let cycles = 0
  try {
    while (!signal?.aborted) {
      cycles += 1
      try {
        const summary = await runUpdate(config, {
          skipUnchangedFailures: true,
          healthDegradeThreshold: SERVE_HEALTH_DEGRADE_THRESHOLD,
          logger,
        })
        const updated = summary.results.filter((r) => r.action === "updated").length
        const deferred = summary.results.filter((r) => r.action === "deferred").length
        const failed = summary.results.filter((r) => r.action === "failed").length
        const skippedFailures = summary.results.filter((r) => r.action === "skipped-unchanged-failure").length
        const hasLoggableChanges = summary.loggableChanges !== undefined
          ? summary.loggableChanges > 0
          : (updated > 0 || deferred > 0 || failed > 0)

        if (summary.lockedOut) {
          logger.warn("wotter serve cycle skipped (update lock held)", {
            event: "wotter.serve.cycle_locked",
            cycle: cycles,
          })
        } else if (hasLoggableChanges) {
          logger.info("wotter serve cycle finished", {
            event: "wotter.serve.cycle",
            cycle: cycles,
            updated,
            deferred,
            failed,
            skippedFailures,
          })
        }
      } catch (err) {
        logger.error("wotter serve cycle threw an error", {
          event: "wotter.serve.cycle_error",
          cycle: cycles,
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // Run update has already persisted state and released the single-flight flock lock.
      if (checkSelfReplaced()) {
        logger.info("wotter build on disk was replaced after startup; scheduling wotter.service self-restart", {
          event: "wotter.serve.self_restart",
          cycle: cycles,
        })
        await triggerSelfRestart()
        break
      }

      if (maxCycles !== undefined && cycles >= maxCycles) break
      if (signal?.aborted) break
      await sleep(intervalMs, signal)
    }
  } finally {
    await uiServer?.close()
  }

  logger.info("wotter serve stopped", { event: "wotter.serve.stopped", cycles })
  return cycles
}
