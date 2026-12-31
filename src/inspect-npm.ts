/**
 * Read-only inspection and global npm update helpers for `npm-package` targets (SRQ-WOT-007).
 *
 * Keeps User Mode offline-capable by default: checks local CLI version via `<bin> --version`
 * without hitting the network unless `desiredVersion` is configured or `checkUpdates` is requested.
 */
import { connectTo } from "@cmoniq/cmoniq-logging"
import { isOtherCatalogTool } from "./catalog-tools.js"
import { compareSemverVersions } from "./compare-semver-versions.js"
import type { CommandRunner } from "./exec.js"
import { spawnSyncCommand } from "./spawn-command.js"
import type { NpmPackageTarget, TargetSnapshot, TargetStatus, TargetUpdateResult, WotterState } from "./types.js"
import { overlayFailure } from "./inspect-service.js"

const SEMVER_RE = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/

/** Injectable probes for deterministic hermetic `npm-package` inspection. */
export interface NpmPackageInspectDeps {
  readonly readInstalledVersion?: (binName: string, packageName: string, env: NodeJS.ProcessEnv) => string | null
  readonly readLatestVersion?: (packageName: string, env: NodeJS.ProcessEnv) => string | null
  readonly checkNpmUpdates?: boolean
}

/** Parse the first semver version token from CLI `--version` output. */
export function parseSemver(output: string): string | null {
  const match = output.match(SEMVER_RE)
  return match ? match[1]! : null
}

/** Probe an installed CLI binary's version via `<bin> --version` (strictly read-only). */
export function defaultReadInstalledVersion(
  binName: string,
  _packageName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  try {
    const res = spawnSyncCommand(binName, ["--version"], { encoding: "utf8", timeout: 4000, env })
    if (res.error || res.status !== 0) return null
    if (isOtherCatalogTool(binName)) connectTo(binName, "cli")
    return parseSemver(`${res.stdout ?? ""}\n${res.stderr ?? ""}`)
  } catch {
    return null
  }
}

/** Query npm registry metadata read-only via `npm view <pkg> version` (fails open offline -> null). */
export function defaultReadLatestVersion(
  packageName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  try {
    // connection: outside — npm
    const res = spawnSyncCommand("npm", ["view", packageName, "version"], { encoding: "utf8", timeout: 6000, env })
    if (res.error || res.status !== 0) return null
    return parseSemver(res.stdout ?? "")
  } catch {
    return null
  }
}

/**
 * Read every published version of a package from the npm registry, oldest first.
 *
 * The answer is `null` when the registry is silent (offline or an unknown package).
 */
export function defaultReadPublishedVersions(
  packageName: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | null {
  try {
    // connection: outside — npm
    const res = spawnSyncCommand("npm", ["view", packageName, "versions", "--json"], {
      encoding: "utf8",
      timeout: 6000,
      env,
    })
    if (res.error || res.status !== 0) return null
    const parsed = JSON.parse(res.stdout ?? "") as unknown
    const versions = typeof parsed === "string" ? [parsed] : Array.isArray(parsed) ? parsed : []
    const clean = versions.filter((item): item is string => typeof item === "string" && item.length > 0)
    if (clean.length === 0) return null
    return [...clean].sort(compareSemverVersions)
  } catch {
    return null
  }
}

/** Inspect one `npm-package` target strictly read-only. */
export function inspectNpmPackageTarget(
  target: NpmPackageTarget,
  state: WotterState,
  env: NodeJS.ProcessEnv = process.env,
  deps: NpmPackageInspectDeps = {},
): TargetSnapshot {
  const binName = target.binName ?? target.tool
  const readInstalled = deps.readInstalledVersion ?? defaultReadInstalledVersion
  const observed = readInstalled(binName, target.packageName, env)
  let desired: string | null = target.desiredVersion ?? null
  if (!desired && deps.checkNpmUpdates) {
    const readLatest = deps.readLatestVersion ?? defaultReadLatestVersion
    desired = readLatest(target.packageName, env)
  }

  let status: TargetStatus
  let reason: string
  if (!observed) {
    status = "outdated"
    reason = `${target.packageName} (${binName}) is not installed on PATH`
  } else if (desired && observed !== desired) {
    status = "outdated"
    reason = `installed ${observed} differs from desired ${desired}`
  } else {
    status = "current"
    reason = desired
      ? `${target.packageName}@${observed} matches ${desired}`
      : `${target.packageName}@${observed} installed`
  }

  return overlayFailure(
    {
      name: target.name,
      kind: target.kind,
      desiredIdentity: desired ?? observed,
      observedIdentity: observed,
      status,
      reason,
      dependsOn: target.dependsOn,
    },
    state,
  )
}

/** Install or update one `npm-package` target globally via npm. */
export async function updateNpmPackageTarget(
  target: NpmPackageTarget,
  runner: CommandRunner,
  env: NodeJS.ProcessEnv = process.env,
  deps: NpmPackageInspectDeps = {},
): Promise<TargetUpdateResult> {
  const spec = target.desiredVersion ? `${target.packageName}@${target.desiredVersion}` : `${target.packageName}@latest`
  // connection: outside — npm
  const res = await runner.run(["npm", "install", "-g", spec], { env })
  if (res.exitCode !== 0) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 300) || `exit ${res.exitCode}`
    return {
      name: target.name,
      kind: target.kind,
      action: "failed",
      desiredIdentity: target.desiredVersion ?? null,
      observedIdentity: null,
      status: "failed",
      reason: `npm install -g ${spec} failed: ${detail}`,
    }
  }
  const readInstalled = deps.readInstalledVersion ?? defaultReadInstalledVersion
  const binName = target.binName ?? target.tool
  const observed = readInstalled(binName, target.packageName, env)
  if (!observed) {
    return {
      name: target.name,
      kind: target.kind,
      action: "failed",
      desiredIdentity: target.desiredVersion ?? null,
      observedIdentity: null,
      status: "failed",
      reason: `installed ${spec} but "${binName} --version" did not return a version`,
    }
  }
  if (target.desiredVersion && observed !== target.desiredVersion) {
    return {
      name: target.name,
      kind: target.kind,
      action: "failed",
      desiredIdentity: target.desiredVersion,
      observedIdentity: observed,
      status: "failed",
      reason: `installed ${spec} but "${binName} --version" still reports ${observed} instead of desired ${target.desiredVersion} (check for a shadowed binary on PATH)`,
    }
  }
  return {
    name: target.name,
    kind: target.kind,
    action: "updated",
    desiredIdentity: target.desiredVersion ?? observed,
    observedIdentity: observed,
    status: "current",
    reason: `updated ${target.packageName} to ${observed}`,
  }
}
