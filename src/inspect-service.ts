import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { expandTilde } from "@cmoniq/cmoniq-config"
import { hasSystemdUserBus } from "./config-env.js"
import {
  computePackageSourceIdentity,
  computePathsIdentity,
  hashEntries,
  dependencyEntries,
  loadedBuildOf,
  readSystemdUnitPid,
  type LoadedBuild,
} from "./build-identity.js"
import { defaultIsToolConfigured } from "./read-machine-state.js"
import { resolveRecordedUnit } from "./resolve-recorded-unit.js"
import type { DeferredServiceInfo, ServiceTarget, TargetSnapshot, TargetStatus, WotterState } from "./types.js"

/** Injectable runtime probes for service inspection. */
export interface ServiceInspectDeps {
  /** Environment that locates the tools registry (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv
  readonly readUnitPid?: (unit: string) => { active: boolean; pid: number }
  readonly readLoadedBuild?: (pid: number) => LoadedBuild | null
  /** Says whether a tool that needs configuration before running accepts its configuration. */
  readonly isToolConfigured?: (binName: string, env: NodeJS.ProcessEnv) => boolean
}

/** Canonical User Mode service target name for a daemon-backed Cmoniq tool. */
export function userModeServiceTargetName(tool: string): string {
  return `svc-${tool}`
}

/** Deployment identity computed by `inspectServiceTarget` for a User Mode `svc-<tool>` target. */
export function userModeServiceIdentity(tool: string, version: string): string {
  const npmTarget = `npm-${tool}`
  return hashEntries(dependencyEntries([npmTarget], new Map([[npmTarget, version]])))
}

/** Read a PID from a JSON address file `{ pid: number }`. */
function readPidFromAddressFile(filePath: string): number {
  if (!existsSync(filePath)) return 0
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { pid?: unknown }
    return typeof parsed?.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : 0
  } catch {
    return 0
  }
}

/** Inspection and verification must agree on the source of the service PID. */
export function servicePid(target: ServiceTarget, root: string, readUnit: typeof readSystemdUnitPid): number {
  if (target.unit) {
    const unit = readUnit(target.unit)
    return unit.active ? unit.pid : 0
  }
  return target.pidAddressFile ? readPidFromAddressFile(resolve(root, expandTilde(target.pidAddressFile))) : 0
}

/** Apply persisted failure state if recorded for the exact same desired identity. */
export function overlayFailure(base: TargetSnapshot, state: WotterState): TargetSnapshot {
  const failure = state.failures[base.name]
  if (!failure || (base.kind !== "service" && base.status === "current")) return base
  if (failure.desiredIdentity !== null && failure.desiredIdentity === base.desiredIdentity) {
    const { deferredSince: _since, deferredBy: _by, ...rest } = base
    return { ...rest, status: "failed", reason: failure.reason }
  }
  return base
}

/** Format human-readable reason for a deferred service when wait metadata is available. */
function formatDeferredReason(detail: DeferredServiceInfo, fallbackReason: string): string {
  if (detail.since && detail.blockers.length > 0) {
    return `refresh deferred since ${detail.since}, held up by ${detail.blockers.join(", ")}`
  }
  if (detail.since && detail.reason) {
    return `refresh deferred since ${detail.since} (${detail.reason})`
  }
  if (detail.since) {
    return `refresh deferred since ${detail.since}`
  }
  return detail.reason || fallbackReason
}

/** Inspect a service target without mutating anything. */
export function inspectServiceTarget(
  configured: ServiceTarget,
  repoRoot: string,
  state: WotterState,
  deferredServices: readonly string[],
  upstreamDesired: ReadonlyMap<string, string | null>,
  deps: ServiceInspectDeps,
  packageTarget?: string,
  deferredDetails: Readonly<Record<string, DeferredServiceInfo>> = {},
): TargetSnapshot {
  const env = deps.env ?? process.env
  const { target, refusal } = resolveRecordedUnit(configured, env)
  const readUnitPid = deps.readUnitPid ?? readSystemdUnitPid
  const readLoadedBuild = deps.readLoadedBuild ?? loadedBuildOf

  // The PID can prove which code it loaded. Only a verified refresh can also prove
  // that this code has picked up the watched configuration and other prerequisites.
  const build = target.packageDir
    ? packageTarget ? upstreamDesired.get(packageTarget) ?? null : computePackageSourceIdentity(repoRoot, target.packageDir)
    : null
  const parts = dependencyEntries(target.dependsOn.filter(name => name !== packageTarget), upstreamDesired)
  if (target.watchPaths?.length) {
    const watch = computePathsIdentity(repoRoot, target.watchPaths)
    if (watch || build || parts.length) parts.push(["watch", watch ?? "absent"])
  }
  if (parts.length && build) parts.push(["package", build])
  const computedDesired = parts.length ? hashEntries(parts) : build
  const desired = computedDesired ?? (target.required && !target.packageDir ? `service:${target.unit ?? target.name}` : null)
  const applied = state.appliedIdentity[target.name] ?? null
  const drift = deferredServices.includes(target.name) ? "deferred" : "outdated"

  function snapshot(status: TargetStatus, observed: string | null, reason: string): TargetSnapshot {
    const deferred = status === "deferred" ? deferredDetails[target.name] : undefined
    const effectiveReason = deferred ? formatDeferredReason(deferred, reason) : reason
    return overlayFailure({
      name: target.name, kind: target.kind, dependsOn: target.dependsOn,
      desiredIdentity: desired, observedIdentity: observed, expectedBuildIdentity: build,
      ...(target.uiUrl ? { uiUrl: target.uiUrl } : {}),
      ...(target.uiLabel ? { uiLabel: target.uiLabel } : {}),
      ...(deferred?.since ? { deferredSince: deferred.since } : {}),
      ...(deferred && deferred.blockers.length > 0 ? { deferredBy: [...deferred.blockers] } : {}),
      status, reason: effectiveReason,
    }, state)
  }

  if (refusal) return snapshot("failed", null, refusal)
  if (target.requiresConfigBin !== undefined) {
    const isConfigured = deps.isToolConfigured ?? defaultIsToolConfigured
    if (!isConfigured(target.requiresConfigBin, env)) {
      const toolLabel = target.tool ?? target.requiresConfigBin
      return {
        name: target.name,
        kind: target.kind,
        dependsOn: target.dependsOn,
        desiredIdentity: null,
        observedIdentity: null,
        expectedBuildIdentity: build,
        ...(target.uiUrl ? { uiUrl: target.uiUrl } : {}),
        ...(target.uiLabel ? { uiLabel: target.uiLabel } : {}),
        status: "unknown",
        reason: `${toolLabel} is installed but not configured yet; complete ~/.config/${toolLabel}/config.json and check it with "${target.requiresConfigBin} check"`,
      }
    }
  }
  if (!desired || (target.packageDir && !build)) {
    return snapshot("unknown", null, `no source identity available for service "${target.name}"`)
  }
  if (target.unit && !deps.readUnitPid && !hasSystemdUserBus()) {
    return snapshot("unknown", null, `systemd user session is not active on this host (unit "${target.unit}")`)
  }
  if (target.packageDir) {
    const pid = servicePid(target, repoRoot, readUnitPid)
    if (pid <= 0) {
      return target.required
        ? snapshot(drift, null, `required service "${target.name}" is stopped`)
        : snapshot("unknown", null, `service "${target.name}" has no active PID`)
    }
    const loaded = readLoadedBuild(pid)
    if (!loaded?.identity) return snapshot(drift, null, `running PID ${pid} carries no build identity`)
    if (loaded.replacedAfterStart) {
      return snapshot(drift, `${loaded.identity} (stale-in-memory)`, `build on disk was replaced after PID ${pid} started`)
    }
    if (loaded.identity !== build) {
      return snapshot(drift, loaded.identity, `running PID ${pid} serves ${loaded.identity}, expected build ${build}`)
    }
    if (!parts.length) return snapshot("current", build, `running PID ${pid} serves build identity ${build}`)
  } else if (target.required && (target.unit || target.pidAddressFile)) {
    const pid = servicePid(target, repoRoot, readUnitPid)
    if (pid <= 0) return snapshot(drift, null, `required service "${target.name}" is stopped`)
    if (!computedDesired) return snapshot("current", `pid:${pid}`, `required service "${target.name}" is active (PID ${pid})`)
  }
  return applied === desired
    ? snapshot("current", applied, `service "${target.name}" applied identity ${applied}`)
    : snapshot(drift, applied, `service "${target.name}" has not been refreshed for deployment ${desired}`)
}
