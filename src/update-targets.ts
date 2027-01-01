import { resolve } from "node:path"
import { connectTo, type Logger } from "@cmoniq/cmoniq-logging"
import { installIdePlugin } from "@cmoniq/cmoniq-ide-adapter"
import { computeWorkspaceDepsIdentity, dependencyEntries, stampPackageBuild } from "./build-identity.js"
import { defaultCommandRunner, type CommandRunner, type DetachedStarter } from "./exec.js"
import type { HealthCheckCache } from "./health-cache.js"
import { probeHealthCheckTarget, probeRequiredServiceSnapshot, recordHealthCheckObservation } from "./inspect-health.js"
import { inspectSingleTarget, type InspectDeps } from "./inspect-targets.js"
import { updateNpmPackageTarget } from "./inspect-npm.js"
import { clearRenewedApprovals, registeredCopyMatchesSlot, registerPluginInIde } from "./plugin-registration.js"
import { collectStaleMcpServers, publishStaleMcpDiagnosis, recordMcpServerObservation } from "./publish-mcp-servers.js"
import { diagnoseStaleMcpServers, type PublishedStaleMcpServer } from "./stale-mcp-guidance.js"
import { acquireSingleFlightLock, readPendingRefresh, readWotterState, writeWotterState } from "./state-lock.js"
import { buildTargetFailureRecord, checkUnchangedFailureSuppression } from "./retry-backoff.js"
import { updateSkillsRizzplay } from "./sync-skills-rizzplay.js"
import type {
  IdePluginSlotTarget, PackageBuildTarget,
  TargetSnapshot, TargetUpdateResult, WotterConfig, WotterState,
} from "./types.js"
import { updateServiceTarget } from "./update-service.js"
import {
  canRecoverMissingExternalNodeModules,
  ensureStandalonePackageDepsReady,
  ensureWorkspaceDepsReady,
  hasPackageNodeModules,
  hasStandalonePackageLock,
  resolveWorkspaceDepsMode,
} from "./workspace-deps.js"

/** Options controlling an update run. */
export interface UpdateOptions {
  readonly force?: boolean
  readonly waitSeconds?: number
  readonly filterNames?: readonly string[]
  readonly skipUnchangedFailures?: boolean
  /** Consecutive failed probe cycles required before emitting `wotter.health.degraded` (default 1). */
  readonly healthDegradeThreshold?: number
  /** Log single-flight lock contention at INFO instead of WARN (used by background `wotter serve`). */
  readonly quietLockedOut?: boolean
  readonly logger?: Logger
  readonly runner?: CommandRunner
  readonly startDetached?: DetachedStarter
  readonly fetchImpl?: typeof fetch
  readonly inspectDeps?: InspectDeps
  /** Shared health-check cache populated by serve cycles and reused by the status UI. */
  readonly healthCache?: HealthCheckCache
  /** Clock function (epoch ms) for deterministic retry-backoff evaluation and testing. */
  readonly nowMs?: () => number
}

/** Overall summary returned by updateTargets. */
export interface UpdateSummary {
  readonly ok: boolean
  readonly lockedOut: boolean
  readonly results: readonly TargetUpdateResult[]
  /** Number of updates, new failures/deferrals, or health transitions that warrant a serve cycle log. */
  readonly loggableChanges?: number
  /** Still-stale MCP servers observed in this update cycle for inter-poll recovery watching. */
  readonly staleMcpServers?: readonly PublishedStaleMcpServer[]
}

// connection: outside — npm and the build command of a target
async function updatePackageBuild(
  target: PackageBuildTarget,
  config: WotterConfig,
  state: WotterState,
  depsContext: { currentDepsHash: string | null; error?: string },
  dependencies: readonly [string, string][],
  desired: string | null,
  runner: CommandRunner,
): Promise<{ readonly ok: boolean; readonly observed: string | null; readonly reason: string }> {
  const absPkg = resolve(config.repoRoot, target.packageDir)

  if (!desired) return { ok: false, observed: null, reason: "missing package inputs" }
  const depsError = await ensureWorkspaceDepsReady(config, state, depsContext, runner)
  if (depsError) return { ok: false, observed: null, reason: depsError }
  const standaloneDepsError = await ensureStandalonePackageDepsReady(config, target.packageDir, state, runner)
  if (standaloneDepsError) return { ok: false, observed: null, reason: standaloneDepsError }

  const buildCmd = target.buildCommand ?? ["npm", "run", "build"]
  const buildRes = await runner.run(buildCmd, { cwd: absPkg })
  if (buildRes.exitCode !== 0) {
    const detail = (buildRes.stderr || buildRes.stdout).trim().slice(0, 400)
    return { ok: false, observed: null, reason: `build failed (exit ${buildRes.exitCode}): ${detail}` }
  }

  const stamped = stampPackageBuild(config.repoRoot, absPkg, target.inputPaths, dependencies, desired)
  if (!stamped) return { ok: false, observed: null, reason: "missing build output or package inputs changed during build" }
  return {
    ok: true,
    observed: stamped,
    reason: `built and stamped identity ${stamped}`,
  }
}

async function updateIdePluginSlot(
  target: IdePluginSlotTarget, repoRoot: string, state: WotterState, runner: CommandRunner, env: NodeJS.ProcessEnv,
): Promise<{ readonly ok: boolean; readonly reason: string }> {
  try {
    const modulePath = resolve(repoRoot, target.modulePath)
    const copyMatchedBefore = registeredCopyMatchesSlot(target.ide, modulePath, env)
    const result = installIdePlugin({ ides: [target.ide], modulePath, env, registerWithIde: false })
    connectTo("ide-adapter", "file")
    return await registerPluginInIde(target, repoRoot, result.written.length, copyMatchedBefore, state, runner, env)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/** Update outdated targets in dependency order under a single-flight lock. */
export async function updateTargets(
  config: WotterConfig,
  options: UpdateOptions = {},
): Promise<UpdateSummary> {
  const lock = acquireSingleFlightLock(config.stateDir, { waitSeconds: options.waitSeconds })
  if (!lock) {
    const lockFields = { event: "wotter.update.locked", stateDir: config.stateDir }
    if (options.quietLockedOut) {
      options.logger?.info("wotter update skipped because another update holds the single-flight lock", lockFields)
    } else {
      options.logger?.warn("wotter update skipped because another update holds the single-flight lock", lockFields)
    }
    return { ok: false, lockedOut: true, results: [] }
  }

  const runner = options.runner ?? defaultCommandRunner
  const inspectDeps = options.inspectDeps ?? {}
  const env = inspectDeps.env ?? process.env
  const nowMs = options.nowMs ?? Date.now
  const filterSet = options.filterNames && options.filterNames.length > 0 ? new Set(options.filterNames) : null

  try {
    // The configuration is topologically sorted. One reverse pass includes the full
    // prerequisite chain while keeping --force limited to explicitly requested targets.
    const selected = filterSet && new Set(filterSet)
    if (selected) {
      for (const target of [...config.targets].reverse()) {
        if (selected.has(target.name)) for (const dep of target.dependsOn) selected.add(dep)
      }
    }
    const state = readWotterState(config.stateDir)
    const packageDirs = config.targets
      .filter((t): t is PackageBuildTarget => t.kind === "package-build")
      .map((t) => t.packageDir)
    const depsContext = {
      currentDepsHash: computeWorkspaceDepsIdentity(config.repoRoot, packageDirs),
    }

    const desiredByName = new Map<string, string | null>()
    const failedNames = new Set<string>()
    const results: TargetUpdateResult[] = []
    const inspectedMcpSnapshots = new Map<string, TargetSnapshot>()
    const lastLogged = (state.lastLogged ??= {})
    let loggableChanges = 0

    for (const target of config.targets) {
      if (selected && !selected.has(target.name)) continue
      const force = options.force && (!filterSet || filterSet.has(target.name))
      const deferredNow = readPendingRefresh(config.pendingRefreshFile)

      if (target.kind === "mcp-server") {
        // Read-only observation: wotter never stops or restarts IDE-owned stdio MCP servers.
        const snapshot = inspectSingleTarget(target, config.repoRoot, state, deferredNow, desiredByName, inspectDeps, env, config.targets)
        desiredByName.set(target.name, snapshot.desiredIdentity)
        inspectedMcpSnapshots.set(target.name, snapshot)
        const observed = recordMcpServerObservation(snapshot, lastLogged, options.logger)
        loggableChanges += observed.loggableChange
        results.push(observed.result)
        continue
      }

      if (target.kind === "health-check") {
        const probed = await probeHealthCheckTarget(target, config.repoRoot, {
          runner,
          fetchImpl: options.fetchImpl,
          healthCache: options.healthCache,
          healthCacheMode: force ? "force" : "refresh",
        })
        desiredByName.set(target.name, probed.desiredIdentity)
        const observed = recordHealthCheckObservation(probed, lastLogged, options.logger, {
          degradeThreshold: options.healthDegradeThreshold,
        })
        loggableChanges += observed.loggableChange
        results.push(observed.result)
        continue
      }

      let snapshot = inspectSingleTarget(target, config.repoRoot, state, deferredNow, desiredByName, inspectDeps, env, config.targets)
      if (target.kind === "service" && target.required && snapshot.status === "current" && target.healthCheck) {
        snapshot = await probeRequiredServiceSnapshot(target, snapshot, config.repoRoot, {
          runner,
          fetchImpl: options.fetchImpl,
          healthCache: options.healthCache,
          healthCacheMode: force ? "force" : "refresh",
        })
      }
      desiredByName.set(target.name, snapshot.desiredIdentity)

      const failedDep = target.dependsOn.find((dep) => failedNames.has(dep))
      if (failedDep) {
        failedNames.add(target.name)
        results.push({
          name: target.name,
          kind: target.kind,
          action: "skipped-upstream-failed",
          desiredIdentity: snapshot.desiredIdentity,
          observedIdentity: snapshot.observedIdentity,
          status: snapshot.status,
          reason: `left untouched because upstream target "${failedDep}" failed`,
        })
        options.logger?.warn("wotter skipped target after upstream failure", {
          event: "wotter.target.skipped_upstream",
          target: target.name,
          upstream: failedDep,
        })
        continue
      }

      const workspaceDepsMode = resolveWorkspaceDepsMode(config)
      const depsChanged = workspaceDepsMode !== "external" && target.kind === "package-build"
        && depsContext.currentDepsHash !== null && state.workspaceDepsHash !== depsContext.currentDepsHash
      const standaloneMissing = target.kind === "package-build"
        && hasStandalonePackageLock(config.repoRoot, target.packageDir)
        && !hasPackageNodeModules(resolve(config.repoRoot, target.packageDir))
      if (!force && !depsChanged && !standaloneMissing && snapshot.status === "current") {
        delete state.failures[target.name]
        if (state.fallbackRestartedIdentity) delete state.fallbackRestartedIdentity[target.name]
        if (target.kind === "ide-plugin-slot") clearRenewedApprovals(state, target.name, target.ide, env)
        lastLogged[target.name] = { status: "current", desiredIdentity: snapshot.desiredIdentity }
        results.push({
          name: target.name,
          kind: target.kind,
          action: "unchanged",
          desiredIdentity: snapshot.desiredIdentity,
          observedIdentity: snapshot.observedIdentity,
          status: "current",
          reason: snapshot.reason,
        })
        continue
      }

      if (target.kind === "service" && snapshot.status === "unknown" && (!force || target.requiresConfigBin !== undefined)) {
        delete state.failures[target.name]
        results.push({
          name: target.name,
          kind: target.kind,
          action: "unchanged",
          desiredIdentity: snapshot.desiredIdentity,
          observedIdentity: snapshot.observedIdentity,
          status: "unknown",
          reason: snapshot.reason,
        })
        continue
      }

      const priorFailure = state.failures[target.name]
      const canRecoverExternalDeps = target.kind === "package-build"
        && canRecoverMissingExternalNodeModules(workspaceDepsMode, priorFailure, config.repoRoot, target.packageDir)
      const suppression = !force && options.skipUnchangedFailures && !canRecoverExternalDeps
        ? checkUnchangedFailureSuppression(target, priorFailure, snapshot, depsContext.currentDepsHash, nowMs())
        : { suppressed: false }
      if (suppression.suppressed) {
        failedNames.add(target.name)
        const retryNote = suppression.nextRetryAt ? ` (next retry at ${suppression.nextRetryAt})` : ""
        results.push({
          name: target.name, kind: target.kind, action: "skipped-unchanged-failure",
          desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.observedIdentity, status: "failed",
          reason: `skipping repeated failure for unchanged identity ${snapshot.desiredIdentity}${retryNote}: ${priorFailure!.reason}`,
        })
        continue
      }

      let outcome: TargetUpdateResult
      if (target.kind === "package-build") {
        const res = await updatePackageBuild(target, config, state, depsContext,
          dependencyEntries(target.dependsOn, desiredByName), snapshot.desiredIdentity, runner)
        outcome = res.ok
          ? { name: target.name, kind: target.kind, action: "updated", desiredIdentity: snapshot.desiredIdentity, observedIdentity: res.observed, status: "current", reason: res.reason }
          : { name: target.name, kind: target.kind, action: "failed", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.observedIdentity, status: "failed", reason: res.reason }
      } else if (target.kind === "npm-package") {
        outcome = await updateNpmPackageTarget(target, runner, env, inspectDeps)
        if (outcome.action === "updated" && outcome.desiredIdentity !== null) {
          desiredByName.set(target.name, outcome.desiredIdentity)
        }
      } else if (target.kind === "ide-plugin-slot") {
        const res = await updateIdePluginSlot(target, config.repoRoot, state, runner, env)
        outcome = res.ok
          ? { name: target.name, kind: target.kind, action: "updated", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.desiredIdentity, status: "current", reason: res.reason }
          : { name: target.name, kind: target.kind, action: "failed", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.observedIdentity, status: "failed", reason: res.reason }
      } else if (target.kind === "skills-rizzplay") {
        const res = await updateSkillsRizzplay(target, config.repoRoot, env, config.targets)
        outcome = res.ok
          ? { name: target.name, kind: target.kind, action: "updated", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.desiredIdentity, status: "current", reason: res.reason }
          : { name: target.name, kind: target.kind, action: "failed", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.observedIdentity, status: "failed", reason: res.reason }
      } else {
        const res = await updateServiceTarget(target, snapshot.desiredIdentity, config, runner, inspectDeps, options.fetchImpl, snapshot.expectedBuildIdentity, {
          nowIso: new Date(nowMs()).toISOString(),
          alreadyFallbackRestarted: Boolean(snapshot.desiredIdentity && state.fallbackRestartedIdentity?.[target.name] === snapshot.desiredIdentity),
          startDetached: options.startDetached,
          alreadyApplied: Boolean(state.appliedIdentity[target.name]),
        })
        if (res.status === "updated") {
          if (snapshot.desiredIdentity) state.appliedIdentity[target.name] = snapshot.desiredIdentity
          if (state.fallbackRestartedIdentity) delete state.fallbackRestartedIdentity[target.name]
          if (options.healthCache && target.required && target.healthCheck) {
            options.healthCache.record(target.name, { ok: true, reason: res.reason })
          }
          outcome = { name: target.name, kind: target.kind, action: "updated", desiredIdentity: snapshot.desiredIdentity, observedIdentity: res.observed, status: "current", reason: res.reason }
        } else if (res.status === "deferred") {
          delete state.failures[target.name]
          outcome = { name: target.name, kind: target.kind, action: "deferred", desiredIdentity: snapshot.desiredIdentity, observedIdentity: snapshot.observedIdentity, status: "deferred", reason: res.reason }
        } else {
          if (res.fallbackRestarted && snapshot.desiredIdentity) (state.fallbackRestartedIdentity ??= {})[target.name] = snapshot.desiredIdentity
          outcome = { name: target.name, kind: target.kind, action: "failed", desiredIdentity: snapshot.desiredIdentity, observedIdentity: res.observed, status: "failed", reason: res.reason }
        }
      }

      const prevLog = lastLogged[target.name]
      const sameLogged = Boolean(
        options.skipUnchangedFailures &&
        prevLog &&
        prevLog.status === outcome.status &&
        prevLog.desiredIdentity === outcome.desiredIdentity,
      )
      lastLogged[target.name] = { status: outcome.status, desiredIdentity: outcome.desiredIdentity }

      if (outcome.action === "failed") {
        failedNames.add(target.name)
        const failureRecord = buildTargetFailureRecord(
          target, priorFailure, snapshot.desiredIdentity, outcome.reason, depsContext.currentDepsHash, nowMs(),
        )
        state.failures[target.name] = failureRecord
        if (!sameLogged) {
          loggableChanges += 1
          options.logger?.error("wotter target update failed", {
            event: "wotter.target.failed",
            target: target.name,
            kind: target.kind,
            reason: outcome.reason,
            ...(failureRecord.nextRetryAt !== undefined && {
              consecutiveFailures: failureRecord.consecutiveFailures,
              nextRetryAt: failureRecord.nextRetryAt,
            }),
          })
        }
      } else if (outcome.action === "updated") {
        delete state.failures[target.name]
        loggableChanges += 1
        options.logger?.info("wotter target updated", {
          event: "wotter.target.updated",
          target: target.name,
          kind: target.kind,
          identity: outcome.desiredIdentity ?? "none",
          reason: outcome.reason,
        })
      } else if (outcome.action === "deferred") {
        if (!sameLogged) {
          loggableChanges += 1
          options.logger?.info("wotter service update deferred while busy", {
            event: "wotter.target.deferred",
            target: target.name,
            reason: outcome.reason,
          })
        }
      }
      results.push(outcome)
    }

    writeWotterState(config.stateDir, state)

    let staleMcpServers: readonly PublishedStaleMcpServer[] | undefined
    if (inspectedMcpSnapshots.size > 0) {
      const deferredEnd = readPendingRefresh(config.pendingRefreshFile)
      const allMcpSnapshots = config.targets
        .filter((t) => t.kind === "mcp-server")
        .map((t) => inspectedMcpSnapshots.get(t.name) ?? inspectSingleTarget(t, config.repoRoot, state, deferredEnd, desiredByName, inspectDeps, env, config.targets))
      const diagnosis = diagnoseStaleMcpServers(collectStaleMcpServers(allMcpSnapshots))
      staleMcpServers = diagnosis.stale
      await publishStaleMcpDiagnosis(diagnosis, {
        env,
        fetchImpl: options.fetchImpl,
        logger: options.logger,
      })
    }

    const anyFailed = results.some(
      (r) => r.kind !== "health-check" && r.kind !== "mcp-server" && (r.status === "failed" || r.action === "skipped-upstream-failed"),
    )
    return {
      ok: !anyFailed,
      lockedOut: false,
      results,
      loggableChanges,
      ...(staleMcpServers !== undefined ? { staleMcpServers } : {}),
    }
  } finally {
    lock.release()
  }
}
