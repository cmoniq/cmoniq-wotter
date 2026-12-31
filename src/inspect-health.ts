import { connectTo, type Logger } from "@cmoniq/cmoniq-logging"
import { defaultCommandRunner, runHealthCheck, type CommandRunner } from "./exec.js"
import type { HealthCacheMode, HealthCheckCache } from "./health-cache.js"
import type {
  HealthCheckTarget,
  ServiceTarget,
  TargetLogState,
  TargetSnapshot,
  TargetUpdateResult,
  WotterConfig,
} from "./types.js"

/** Consecutive failed probe runs required before CLI `wotter update` and `wotter serve` log `wotter.health.degraded`. */
export const HEALTH_DEGRADE_THRESHOLD = 2

/** Tools whose optional web interfaces wotter probes via HTTP health checks in User Mode (SRQ-WOT-021). */
const USER_WEB_UI_HEALTH_PARTNERS = ["benchhound", "rattorney", "reqcoon", "tracehound"] as const

/** Injectable runtime dependencies for read-only health probing. */
export interface ProbeHealthOptions {
  readonly runner?: CommandRunner
  readonly fetchImpl?: typeof fetch
  readonly healthCache?: HealthCheckCache
  readonly healthCacheMode?: HealthCacheMode
}

/** Probe a single health-check wotter target without mutating anything. */
export async function probeHealthCheckTarget(
  target: HealthCheckTarget,
  repoRoot: string,
  options: ProbeHealthOptions = {},
): Promise<TargetSnapshot> {
  const runner = options.runner ?? defaultCommandRunner
  if (target.optionalWebUi && target.healthCheck.url) {
    connectTo(target.healthCheck.url, "http", USER_WEB_UI_HEALTH_PARTNERS)
  }
  const execute = () =>
    runHealthCheck(target.healthCheck, {
      cwd: repoRoot,
      runner,
      fetchImpl: options.fetchImpl,
      singleAttempt: true,
    })
  const health = options.healthCache
    ? await options.healthCache.resolve(target.name, execute, options.healthCacheMode ?? "reuse")
    : await execute()
  if (!health.ok && target.optionalWebUi) {
    return {
      name: target.name,
      kind: target.kind,
      desiredIdentity: "healthy",
      observedIdentity: "stopped",
      ...(target.uiUrl ? { uiUrl: target.uiUrl } : {}),
      ...(target.uiLabel ? { uiLabel: target.uiLabel } : {}),
      status: "unknown",
      reason: `web interface does not run (${health.reason})`,
      dependsOn: target.dependsOn,
    }
  }
  return {
    name: target.name,
    kind: target.kind,
    desiredIdentity: "healthy",
    observedIdentity: health.ok ? "healthy" : "unhealthy",
    ...(target.uiUrl ? { uiUrl: target.uiUrl } : {}),
    ...(target.uiLabel ? { uiLabel: target.uiLabel } : {}),
    status: health.ok ? "current" : "failed",
    reason: health.reason,
    dependsOn: target.dependsOn,
  }
}

/** Probe a running required service's configured health check, marking unhealthy instances failed. */
export async function probeRequiredServiceSnapshot(
  target: ServiceTarget,
  snapshot: TargetSnapshot,
  repoRoot: string,
  options: ProbeHealthOptions = {},
): Promise<TargetSnapshot> {
  if (!target.required || !target.healthCheck || snapshot.status !== "current") return snapshot
  const runner = options.runner ?? defaultCommandRunner
  const healthCheck = target.healthCheck
  // connection: outside — a target in the settings of wotter
  const execute = () =>
    runHealthCheck(healthCheck, {
      cwd: repoRoot,
      runner,
      fetchImpl: options.fetchImpl,
      singleAttempt: true,
    })
  const health = options.healthCache
    ? await options.healthCache.resolve(target.name, execute, options.healthCacheMode ?? "reuse")
    : await execute()
  if (health.ok) return snapshot
  return {
    ...snapshot,
    observedIdentity: "unhealthy",
    status: "failed",
    reason: `health check failed: ${health.reason}`,
  }
}

/**
 * Evaluate read-only health probes for snapshots returned by inspectTargets:
 * - URL-based health-check and required-service probes run concurrently for fast status output.
 * - Command-based probes run strictly sequentially so remote hosts are not saturated.
 */
export async function probeHealthTargets(
  config: WotterConfig,
  snapshots: readonly TargetSnapshot[],
  options: ProbeHealthOptions = {},
): Promise<TargetSnapshot[]> {
  const byName = new Map(config.targets.map((t) => [t.name, t]))
  const out = [...snapshots]
  const httpTasks: Promise<void>[] = []
  const commandIndices: number[] = []

  for (let i = 0; i < out.length; i += 1) {
    const snap = out[i]
    const target = byName.get(snap.name)
    if (!target) continue

    if (target.kind === "health-check") {
      if (target.healthCheck.command || target.healthCheck.systemdUnit) {
        commandIndices.push(i)
      } else {
        httpTasks.push(
          probeHealthCheckTarget(target, config.repoRoot, options).then((probed) => {
            out[i] = probed
          }),
        )
      }
      continue
    }

    if (target.kind === "service" && target.required && target.healthCheck && snap.status === "current") {
      if (target.healthCheck.command || target.healthCheck.systemdUnit) {
        commandIndices.push(i)
      } else {
        httpTasks.push(
          probeRequiredServiceSnapshot(target, snap, config.repoRoot, options).then((probed) => {
            out[i] = probed
          }),
        )
      }
    }
  }

  await Promise.all(httpTasks)

  for (const idx of commandIndices) {
    const snap = out[idx]
    const target = byName.get(snap.name)
    if (!target) continue
    if (target.kind === "health-check") {
      out[idx] = await probeHealthCheckTarget(target, config.repoRoot, options)
    } else if (target.kind === "service") {
      out[idx] = await probeRequiredServiceSnapshot(target, snap, config.repoRoot, options)
    }
  }

  return out
}

/** Convert a probed health-check snapshot into an update result and log status transitions. */
export function recordHealthCheckObservation(
  probed: TargetSnapshot,
  lastLogged: Record<string, TargetLogState>,
  logger?: Logger,
  options: { readonly degradeThreshold?: number } = {},
): { readonly result: TargetUpdateResult; readonly loggableChange: number } {
  const prev = lastLogged[probed.name]
  const prevStatus = prev?.status
  const threshold = Math.max(1, Math.trunc(options.degradeThreshold ?? 1))
  let loggableChange = 0
  if (probed.status === "failed") {
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1
    if (prevStatus === "failed") {
      lastLogged[probed.name] = {
        status: "failed",
        desiredIdentity: probed.desiredIdentity,
        consecutiveFailures,
      }
    } else if (consecutiveFailures >= threshold) {
      loggableChange = 1
      logger?.error("wotter health-check target became unhealthy", {
        event: "wotter.health.degraded",
        target: probed.name,
        reason: probed.reason,
      })
      lastLogged[probed.name] = {
        status: "failed",
        desiredIdentity: probed.desiredIdentity,
        consecutiveFailures,
      }
    } else {
      // Hysteresis: suppress one-shot transient blips until consecutive failures reach threshold.
      lastLogged[probed.name] = {
        status: prevStatus ?? "current",
        desiredIdentity: probed.desiredIdentity,
        consecutiveFailures,
      }
    }
  } else {
    if (probed.status === "current" && prevStatus === "failed") {
      loggableChange = 1
      logger?.info("wotter health-check target recovered", {
        event: "wotter.health.recovered",
        target: probed.name,
        reason: probed.reason,
      })
    }
    lastLogged[probed.name] = { status: probed.status, desiredIdentity: probed.desiredIdentity }
  }
  return {
    loggableChange,
    result: {
      name: probed.name,
      kind: probed.kind,
      action: probed.status === "failed" ? "failed" : "unchanged",
      desiredIdentity: probed.desiredIdentity,
      observedIdentity: probed.observedIdentity,
      status: probed.status,
      reason: probed.reason,
    },
  }
}
