import { existsSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { IDE_PLUGIN_DESCRIPTIONS, idePluginSlot } from "@cmoniq/cmoniq-ide-adapter"
import { checkToolSkills } from "@cmoniq/cmoniq-rizzler"
import {
  computePackageSourceIdentity,
  computePathsIdentity,
  dependencyEntries,
  hashEntries,
  readPackageBuildIdentity,
} from "./build-identity.js"
import { inspectMcpServerTarget, type McpServerInspectDeps } from "./inspect-mcp-server.js"
import { inspectNpmPackageTarget, type NpmPackageInspectDeps } from "./inspect-npm.js"
import { inspectServiceTarget, overlayFailure, type ServiceInspectDeps } from "./inspect-service.js"
import { staleApprovalWarning } from "./plugin-registration.js"
import { runFreshRizzler } from "./run-rizzler-cli.js"
import { readPendingRefresh, readPendingRefreshDetails, readWotterState } from "./state-lock.js"
import { filterFreshPushedRizzplays } from "./sync-skills-rizzplay.js"
import type {
  DeferredServiceInfo,
  IdePluginSlotTarget,
  PackageBuildTarget,
  SkillsRizzplayTarget,
  TargetSnapshot,
  TargetStatus,
  WotterConfig,
  WotterState,
  WotterTarget,
} from "./types.js"

/** Injectable runtime probes for pure, deterministic inspection and testing. */
export interface InspectDeps extends ServiceInspectDeps, McpServerInspectDeps, NpmPackageInspectDeps {
  readonly env?: NodeJS.ProcessEnv
}

function inspectPackageBuild(
  target: PackageBuildTarget,
  repoRoot: string,
  state: WotterState,
  upstream: ReadonlyMap<string, string | null>,
): TargetSnapshot {
  const absPkg = resolve(repoRoot, target.packageDir)
  const desired = computePackageSourceIdentity(repoRoot, absPkg, target.inputPaths, dependencyEntries(target.dependsOn, upstream))
  const observed = readPackageBuildIdentity(absPkg)
  if (!desired) {
    return {
      name: target.name,
      kind: target.kind,
      desiredIdentity: null,
      observedIdentity: observed,
      status: "unknown",
      reason: `no source files found in ${target.packageDir}`,
      dependsOn: target.dependsOn,
    }
  }
  const status: TargetStatus = observed === desired ? "current" : "outdated"
  const reason = status === "current"
    ? `build identity ${observed} matches sources`
    : observed
      ? `built identity ${observed} differs from source identity ${desired}`
      : `build stamp missing (desired ${desired})`
  return overlayFailure(
    { name: target.name, kind: target.kind, desiredIdentity: desired, observedIdentity: observed, status, reason, dependsOn: target.dependsOn },
    state,
  )
}

/** Resolve symlinks on the longest existing ancestor so symlinked config directories hash identically. */
function canonicalSlotFilePath(filePath: string): string {
  const abs = resolve(filePath)
  const tail: string[] = []
  let current = abs
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return abs
    tail.unshift(basename(current))
    current = parent
  }
  try {
    return join(realpathSync(current), ...tail)
  } catch {
    return abs
  }
}

function inspectIdePluginSlot(
  target: IdePluginSlotTarget,
  repoRoot: string,
  state: WotterState,
  env: NodeJS.ProcessEnv,
): TargetSnapshot {
  const modulePath = resolve(repoRoot, target.modulePath)
  const slot = idePluginSlot(target.ide, modulePath, env)
  const { listExtraCopies, registration } = IDE_PLUGIN_DESCRIPTIONS[target.ide]
  const cachedFiles = [...listExtraCopies(modulePath, env), ...registration.listCopies(modulePath, env)]
  const managedFiles = [...slot.files, ...cachedFiles]
  const desiredEntries = managedFiles.map((file) => [canonicalSlotFilePath(file.path), file.content] as const)
  const desired = hashEntries(desiredEntries)

  let slotAllPresent = slot.files.length > 0
  let slotMatches = slotAllPresent
  const observedEntries: [string, string][] = []
  for (const file of slot.files) {
    if (!existsSync(file.path)) {
      slotAllPresent = false
      slotMatches = false
    } else {
      const content = readFileSync(file.path, "utf8")
      observedEntries.push([canonicalSlotFilePath(file.path), content])
      if (content !== file.content) slotMatches = false
    }
  }

  let cacheAllPresent = true
  for (const file of cachedFiles) {
    if (!existsSync(file.path)) {
      cacheAllPresent = false
    } else {
      observedEntries.push([canonicalSlotFilePath(file.path), readFileSync(file.path, "utf8")])
    }
  }

  const allPresent = slotAllPresent && cacheAllPresent
  const observed = allPresent ? hashEntries(observedEntries) : null
  const status: TargetStatus = observed === desired ? "current" : "outdated"
  let reason: string
  if (status === "current") {
    reason = `${target.ide} plugin slot matches desired content (${desired})`
    const warning = staleApprovalWarning(state, target.name, target.ide, env)
    if (warning) reason = `${reason}; ${warning}`
  } else if (!slotAllPresent) {
    reason = `${target.ide} plugin slot has missing managed files`
  } else if (!slotMatches) {
    reason = `${target.ide} plugin slot content ${observed ?? "missing"} differs from desired ${desired}`
  } else {
    const commands = registration.listCommands(env).map((command) => command.join(" "))
    const needs = commands.length > 0 ? ` (needs ${commands.join(", then ")})` : ""
    reason = `${target.ide} plugin cache is missing or out of date${needs}`
  }
  return overlayFailure(
    { name: target.name, kind: target.kind, desiredIdentity: desired, observedIdentity: observed, status, reason, dependsOn: target.dependsOn },
    state,
  )
}

function inspectSkillsRizzplay(
  target: SkillsRizzplayTarget,
  repoRoot: string,
  state: WotterState,
  env: NodeJS.ProcessEnv,
  targets: readonly WotterTarget[],
): TargetSnapshot {
  if (target.mode === "deck") {
    const absDeckParent = resolve(repoRoot, target.deckDir!)
    const deckPath = resolve(absDeckParent, "rizzdeck")
    const desired = computePathsIdentity(repoRoot, [`${target.deckDir!}/rizzdeck`])
    try {
      const deckManifest = JSON.parse(readFileSync(resolve(deckPath, "rizzdeck.json"), "utf8")) as { tool?: string }
      const rizzlerArgs = [
        "compile",
        deckPath,
        "--skills",
        resolve(absDeckParent, "skills"),
        ...(deckManifest.tool ? ["--rizzplay", resolve(absDeckParent, "rizzplay", `${deckManifest.tool}.json`)] : []),
        "--check",
        "--json",
      ]
      const result = runFreshRizzler(rizzlerArgs, {
        repoRoot,
        env,
        targets,
        preferSubprocess: false,
      })
      if (!result.stdout.trim()) {
        throw new Error(result.stderr.trim() || `rizzler compile --check exited ${result.exitCode}`)
      }
      const parsed = JSON.parse(result.stdout) as { upToDate?: boolean; drift?: { path: string; state: string }[] }
      const upToDate = parsed.upToDate === true
      const driftCount = parsed.drift?.length ?? 0
      const observed = upToDate ? desired : `drift(${driftCount})`
      const status: TargetStatus = upToDate ? "current" : "outdated"
      const reason = upToDate
        ? `compiled deck outputs match (${desired})`
        : `${driftCount} compiled deck file(s) missing or outdated (${result.stderr.trim() || "drift"})`
      return overlayFailure(
        { name: target.name, kind: target.kind, desiredIdentity: desired, observedIdentity: observed, status, reason, dependsOn: target.dependsOn },
        state,
      )
    } catch (err) {
      return {
        name: target.name,
        kind: target.kind,
        desiredIdentity: desired,
        observedIdentity: null,
        status: "unknown",
        reason: `could not inspect deck ${target.deckDir}: ${err instanceof Error ? err.message : String(err)}`,
        dependsOn: target.dependsOn,
      }
    }
  }

  try {
    const deckFolder = target.deckFolder ? resolve(repoRoot, target.deckFolder) : undefined
    const report = checkToolSkills({ tool: target.tool!, deckFolder, env })
    const desired = deckFolder ? computePathsIdentity(repoRoot, [target.deckFolder!]) : `tool:${target.tool}`
    const rizzplayDrifts = filterFreshPushedRizzplays(target.tool!, deckFolder, report.rizzplays, env)
    const driftCount =
      report.missing.length +
      report.outdated.length +
      report.stale.length +
      report.leftOver.length +
      rizzplayDrifts.length +
      report.recordedMissing.length
    const upToDate = driftCount === 0
    const observed = upToDate ? desired : "drift"
    const status: TargetStatus = upToDate ? "current" : "outdated"
    const reason = upToDate
      ? `skills and rizzplays for ${target.tool} are up to date`
      : `${driftCount} skill/rizzplay file(s) out of date for ${target.tool}`
    return overlayFailure(
      { name: target.name, kind: target.kind, desiredIdentity: desired, observedIdentity: observed, status, reason, dependsOn: target.dependsOn },
      state,
    )
  } catch (err) {
    return {
      name: target.name,
      kind: target.kind,
      desiredIdentity: null,
      observedIdentity: null,
      status: "unknown",
      reason: `could not inspect tool skills for ${target.tool}: ${err instanceof Error ? err.message : String(err)}`,
      dependsOn: target.dependsOn,
    }
  }
}

/** Inspect all matching targets without mutating files, plugin slots, or services. */
export function inspectTargets(
  config: WotterConfig,
  options: { readonly filterNames?: readonly string[]; readonly deps?: InspectDeps } = {},
): TargetSnapshot[] {
  const deps = options.deps ?? {}
  const env = deps.env ?? process.env
  const state = readWotterState(config.stateDir)
  const deferredServices = readPendingRefresh(config.pendingRefreshFile)
  const deferredDetails = readPendingRefreshDetails(config.pendingRefreshFile)
  const filterSet = options.filterNames && options.filterNames.length > 0 ? new Set(options.filterNames) : null

  const desiredByName = new Map<string, string | null>()
  const snapshots: TargetSnapshot[] = []

  for (const target of config.targets) {
    const snap = inspectSingleTarget(
      target,
      config.repoRoot,
      state,
      deferredServices,
      desiredByName,
      deps,
      env,
      config.targets,
      deferredDetails,
    )
    desiredByName.set(target.name, snap.desiredIdentity)
    if (!filterSet || filterSet.has(target.name)) {
      snapshots.push(snap)
    }
  }
  return snapshots
}

/** Inspect one target using already-computed upstream desired identities. */
export function inspectSingleTarget(
  target: WotterTarget,
  repoRoot: string,
  state: WotterState,
  deferredServices: readonly string[],
  desiredByName: ReadonlyMap<string, string | null>,
  deps: InspectDeps,
  env: NodeJS.ProcessEnv,
  targets: readonly WotterTarget[] = [],
  deferredDetails: Readonly<Record<string, DeferredServiceInfo>> = {},
): TargetSnapshot {
  switch (target.kind) {
    case "package-build":
      return inspectPackageBuild(target, repoRoot, state, desiredByName)
    case "npm-package":
      return inspectNpmPackageTarget(target, state, env, deps)
    case "ide-plugin-slot":
      return inspectIdePluginSlot(target, repoRoot, state, env)
    case "skills-rizzplay":
      return inspectSkillsRizzplay(target, repoRoot, state, env, targets)
    case "service": {
      const pkg = targets.find(t => t.kind === "package-build" && target.dependsOn.includes(t.name)
        && target.packageDir && resolve(repoRoot, t.packageDir) === resolve(repoRoot, target.packageDir))
      return inspectServiceTarget(target, repoRoot, state, deferredServices, desiredByName, deps, pkg?.name, deferredDetails)
    }
    case "mcp-server": {
      const pkg = targets.find(t => t.kind === "package-build" && target.dependsOn.includes(t.name)
        && target.packageDir && resolve(repoRoot, t.packageDir) === resolve(repoRoot, target.packageDir))
      return inspectMcpServerTarget(target, repoRoot, desiredByName, deps, pkg?.name)
    }
    case "health-check":
      return {
        name: target.name,
        kind: target.kind,
        desiredIdentity: "healthy",
        observedIdentity: null,
        status: "unknown",
        reason: "health probe pending",
        dependsOn: target.dependsOn,
      }
  }
}
