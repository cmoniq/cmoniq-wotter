import { readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { cmoniqToolsPath, readCmoniqServiceOwner } from "@cmoniq/cmoniq-config"
import type { Logger } from "@cmoniq/cmoniq-logging"
import { loadedBuildOf } from "./build-identity.js"
import { defaultCommandRunner, type CommandRunner } from "./exec.js"
import { createHealthCheckCache, HEALTH_CACHE_MAX_AGE_MULTIPLIER } from "./health-cache.js"
import { HEALTH_DEGRADE_THRESHOLD } from "./inspect-health.js"
import { WOTTER_TOOL } from "./lifecycle.js"
import type { PublishedStaleMcpServer } from "./stale-mcp-guidance.js"
import { startStaleMcpRecoveryWatcher } from "./stale-mcp-recovery-watcher.js"
import { updateTargets, type UpdateOptions, type UpdateSummary } from "./update-targets.js"
import { createMapConnectionCheckStore, type MapConnectionCheckStore } from "./ui-map-check.js"
import { DEFAULT_PROXY_PORT } from "./ui-proxy.js"
import { startStatusUiServer, type StatusUiOptions, type StatusUiServer } from "./ui-server.js"
import type { WotterConfig } from "./types.js"

/** Consecutive failed poll cycles required in `wotter serve` before logging `wotter.health.degraded`. */
const SERVE_HEALTH_DEGRADE_THRESHOLD = HEALTH_DEGRADE_THRESHOLD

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
  /** Environment passed to cyclic connection-map checks (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv
  /** Optional fetch implementation forwarded to update cycles and inter-poll stale-MCP recovery publication. */
  readonly fetchImpl?: typeof fetch
  /** Interval in milliseconds between inter-poll stale-MCP recovery checks while stale servers remain. */
  readonly staleMcpRecheckIntervalMs?: number
  /** Optional injected connection-map check store (SRQ-WOT-020). */
  readonly connectionCheckStore?: MapConnectionCheckStore
  /** Clock function (epoch ms) shared across the update cycle and status UI cache. */
  readonly nowMs?: () => number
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

/** Delay before the transient self-restart systemd-run timer restarts wotter's own unit. */
export const SELF_RESTART_ON_ACTIVE = "1s"

/** Timer accuracy for the transient self-restart unit (systemd defaults to 1min). */
export const SELF_RESTART_TIMER_ACCURACY = "100ms"

/** Build the `systemd-run` argv that schedules a tight-accuracy restart of wotter's own unit (SRQ-WOT-003). */
export function buildSelfRestartCommand(unit: string = readOwnUnit()): readonly string[] {
  return [
    "systemd-run",
    "--user",
    `--on-active=${SELF_RESTART_ON_ACTIVE}`,
    `--timer-property=AccuracySec=${SELF_RESTART_TIMER_ACCURACY}`,
    "systemctl",
    "--user",
    "restart",
    unit,
  ]
}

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

/** Schedule an external tight-accuracy systemd restart of wotter's own unit (SRQ-WOT-003). */
export async function scheduleSelfRestart(
  logger: Logger,
  runner: CommandRunner = defaultCommandRunner,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  // connection: outside — the service manager of the operating system
  const res = await runner.run([...buildSelfRestartCommand(readOwnUnit(env))])
  if (res.exitCode !== 0) {
    logger.warn("failed to schedule wotter.service self-restart", {
      event: "wotter.serve.self_restart_failed",
      detail: (res.stderr || res.stdout).trim().slice(0, 300),
    })
    return false
  }
  return true
}

/** Run periodic wotter update cycles at config.pollIntervalSeconds until stopped. */
export async function serveLoop(options: ServeOptions): Promise<number> {
  const { config, logger, signal, maxCycles } = options
  const runUpdate = options.runUpdate ?? updateTargets
  const sleep = options.sleep ?? defaultSleep
  const checkSelfReplaced = options.checkSelfReplaced ?? defaultCheckSelfReplaced
  const triggerSelfRestart = options.triggerSelfRestart ?? (async () => {
    await scheduleSelfRestart(logger)
  })
  const startUi = options.startUi ?? startStatusUiServer
  const intervalMs = config.pollIntervalSeconds * 1000
  const healthCache = createHealthCheckCache({
    maxAgeMs: intervalMs * HEALTH_CACHE_MAX_AGE_MULTIPLIER,
    nowMs: options.nowMs,
  })
  const connectionCheckStore =
    options.connectionCheckStore ??
    createMapConnectionCheckStore({ env: options.env, nowMs: options.nowMs })
  const proxyPort = config.proxyPort ?? DEFAULT_PROXY_PORT
  const uiServer = await startUi({
    config,
    logger,
    env: options.env,
    // One poll interval: a shorter time than the page reload reruns every health check on each reload.
    snapshotCacheTtlMs: intervalMs,
    healthCache,
    connectionCheckStore,
    nowMs: options.nowMs,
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
  let staleMcpServers: readonly PublishedStaleMcpServer[] = []
  try {
    while (!signal?.aborted) {
      cycles += 1
      try {
        connectionCheckStore.refresh()
        const summary = await runUpdate(config, {
          skipUnchangedFailures: true,
          healthDegradeThreshold: SERVE_HEALTH_DEGRADE_THRESHOLD,
          quietLockedOut: true,
          healthCache,
          nowMs: options.nowMs,
          logger,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        })
        if (!summary.lockedOut) {
          staleMcpServers = summary.staleMcpServers ?? []
        }
        const updated = summary.results.filter((r) => r.action === "updated").length
        const deferred = summary.results.filter((r) => r.action === "deferred").length
        const failed = summary.results.filter((r) => r.action === "failed").length
        const skippedFailures = summary.results.filter((r) => r.action === "skipped-unchanged-failure").length
        const hasLoggableChanges = summary.loggableChanges !== undefined
          ? summary.loggableChanges > 0
          : (updated > 0 || deferred > 0 || failed > 0)

        if (summary.lockedOut) {
          logger.info("wotter serve cycle skipped (update lock held)", {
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
      const recoveryWatcher =
        staleMcpServers.length > 0
          ? startStaleMcpRecoveryWatcher(staleMcpServers, {
              env: options.env,
              fetchImpl: options.fetchImpl,
              logger,
              signal,
              recheckIntervalMs: options.staleMcpRecheckIntervalMs,
            })
          : null
      try {
        await sleep(intervalMs, signal)
      } finally {
        await recoveryWatcher?.stop()
      }
    }
  } finally {
    await uiServer?.close()
  }

  logger.info("wotter serve stopped", { event: "wotter.serve.stopped", cycles })
  return cycles
}
