import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import type { ParseResult } from "./config-targets.js"
import type { CommandRunner } from "./exec.js"
import { formatRefusal } from "./refusal.js"
import {
  WORKSPACE_DEPS_MODES,
  type TargetFailureRecord,
  type WorkspaceDepsMode,
  type WotterConfig,
  type WotterState,
} from "./types.js"

/** Default workspace dependency refresh mode when omitted from configuration. */
export const DEFAULT_WORKSPACE_DEPS_MODE: WorkspaceDepsMode = "offline-install"

/** Offline npm command used to refresh workspace dependencies in place in workstation mode. */
export const OFFLINE_NPM_INSTALL_COMMAND = [
  "npm",
  "install",
  "--offline",
  "--no-audit",
  "--no-fund",
  "--no-package-lock",
] as const

/** Diagnostic prefix emitted when `workspaceDepsMode: "external"` detects missing `node_modules`. */
export const EXTERNAL_DEPS_REFRESH_ERROR_PREFIX = "external workspace dependency refresh required:"

/** Strictly validate optional top-level `workspaceDepsMode` configuration. */
export function parseWorkspaceDepsMode(
  rawVal: unknown,
  configPath: string,
): ParseResult<WorkspaceDepsMode | undefined> {
  if (rawVal === undefined) return { ok: true, value: undefined }
  if (typeof rawVal !== "string" || !(WORKSPACE_DEPS_MODES as readonly string[]).includes(rawVal)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "workspaceDepsMode" must be "offline-install" or "external" in ${configPath}.`,
        received: rawVal,
        validOptions: WORKSPACE_DEPS_MODES,
        wayOut: `Set "workspaceDepsMode" to "offline-install" or "external" (or omit it for the default "offline-install") in ${configPath}.`,
      }),
    }
  }
  return { ok: true, value: rawVal as WorkspaceDepsMode }
}

/** Resolve the effective workspace dependency mode for a loaded configuration. */
export function resolveWorkspaceDepsMode(config: WotterConfig): WorkspaceDepsMode {
  return config.workspaceDepsMode ?? DEFAULT_WORKSPACE_DEPS_MODE
}

/** Check whether `<repoRoot>/node_modules` exists as a directory. */
export function hasWorkspaceNodeModules(repoRoot: string): boolean {
  const nodeModulesDir = join(repoRoot, "node_modules")
  try {
    return existsSync(nodeModulesDir) && statSync(nodeModulesDir).isDirectory()
  } catch {
    return false
  }
}

/** Allow `wotter serve` to recover automatically once externally managed `node_modules` appears. */
export function canRecoverMissingExternalNodeModules(
  mode: WorkspaceDepsMode,
  priorFailure: TargetFailureRecord | undefined,
  repoRoot: string,
): boolean {
  return (
    mode === "external" &&
    Boolean(priorFailure?.reason.startsWith(EXTERNAL_DEPS_REFRESH_ERROR_PREFIX)) &&
    hasWorkspaceNodeModules(repoRoot)
  )
}

// connection: outside — offline npm workspace dependency refresh
/** Ensure workspace dependencies are ready before compiling a `package-build` target. */
export async function ensureWorkspaceDepsReady(
  config: WotterConfig,
  state: WotterState,
  depsContext: { currentDepsHash: string | null; error?: string },
  runner: CommandRunner,
): Promise<string | null> {
  if (depsContext.error) return depsContext.error
  if (resolveWorkspaceDepsMode(config) === "external") {
    if (!hasWorkspaceNodeModules(config.repoRoot)) {
      depsContext.error = `${EXTERNAL_DEPS_REFRESH_ERROR_PREFIX} missing node_modules in ${config.repoRoot}`
      return depsContext.error
    }
    return null
  }
  if (depsContext.currentDepsHash && state.workspaceDepsHash !== depsContext.currentDepsHash) {
    const ciRes = await runner.run([...OFFLINE_NPM_INSTALL_COMMAND], { cwd: config.repoRoot })
    if (ciRes.exitCode !== 0) {
      const detail = (ciRes.stderr || ciRes.stdout).trim().slice(0, 400)
      depsContext.error = `offline workspace dependency refresh failed: ${detail}`
      return depsContext.error
    }
    state.workspaceDepsHash = depsContext.currentDepsHash
  }
  return null
}
