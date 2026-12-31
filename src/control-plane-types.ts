/**
 * Shared types, hashing, and read-only preflight probes for the Cmoniq control plane (SRQ-WOT-008).
 */
import { createHash } from "node:crypto"
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs"
import { basename, delimiter, dirname, join, resolve, win32 } from "node:path"
import { homeDir, xdgConfigHome } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { spawnSyncCommand } from "./spawn-command.js"
import type { BundledCatalog } from "./user-catalog.js"

/** Allowed control-plane lifecycle actions. */
export const PLAN_ACTIONS = ["install", "update", "uninstall"] as const
export type PlanAction = (typeof PLAN_ACTIONS)[number]

/** Default TTL for a persisted control-plane plan (15 minutes). */
export const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000

/** Minimum supported Node.js major version across Cmoniq CLIs. */
export const MIN_NODE_MAJOR = 22

/** Standard user-owned global npm prefix folder name under the user's home directory. */
export const USER_NPM_GLOBAL_DIR_NAME = ".npm-global"

/** Strictly allowlisted step kinds that `applyControlPlanePlan` may execute. */
export type PlanStepKind =
  | "npm-prefix-setup"
  | "npm-install"
  | "npm-update"
  | "npm-uninstall"
  | "tool-init"
  | "tool-update"
  | "rizzstructions-adopt"
  | "start-daemon"
  | "ide-mcp-wire"
  | "ide-settings-approve"
  | "tool-uninstall"

/** One structured, non-arbitrary execution step in a control-plane plan. */
export interface ControlPlaneStep {
  readonly kind: PlanStepKind
  readonly tool: string
  readonly packageName?: string
  readonly command: readonly string[]
  readonly summary: string
  /** `start-daemon` only: the version a running service still holds when the plan replaces its package. */
  readonly replacesVersion?: string
}

/** Baseline SHA-256 entry for one pre-existing editor settings file. */
export interface EditorBaselineEntry {
  readonly path: string
  readonly sha256: string | null
}

/** Read-only preflight result embedded in every plan. */
export interface PreflightReport {
  readonly ok: boolean
  readonly nodeVersion: string
  readonly nodeMajor: number
  readonly npmPrefix: string | null
  readonly npmPrefixWritable: boolean
  readonly editorBaselines: readonly EditorBaselineEntry[]
  readonly blockers: readonly string[]
}

/** The version a plan names for one package and where that version comes from. */
export interface PlannedPackage {
  readonly packageName: string
  readonly version: string
  /** `tested-set`: the version of the tested set; `newest-published`: the newest version on npm. */
  readonly source: "tested-set" | "newest-published"
}

/** Persisted plan file written under `<stateDir>/plans/<planId>.json`. */
export interface ControlPlanePlan {
  readonly schemaVersion: 1
  readonly planId: string
  readonly planHash: string
  readonly action: PlanAction
  readonly packSlug: string | null
  readonly tools: readonly string[]
  readonly packages: readonly string[]
  /** The version every planned package carries, with the source of that version. */
  readonly packageVersions: readonly PlannedPackage[]
  readonly ide?: AgenticIde
  readonly wireMcp: boolean
  readonly approveSettings: boolean
  readonly createdAt: string
  readonly expiresAt: string
  readonly consumed: boolean
  readonly preflight: PreflightReport
  readonly steps: readonly ControlPlaneStep[]
  readonly verifyCommands: readonly { readonly tool: string; readonly command: readonly string[] }[]
  readonly touchedPaths: readonly string[]
  readonly rollbackCommands: readonly string[]
  readonly requiresReload: boolean
  /** Settings files that a planned tool changes by design; every other baseline must stay byte-identical. */
  readonly expectedSettingsChanges: readonly string[]
  /** What stays for the operator after the plan ran. */
  readonly nextSteps: readonly string[]
}

/** Injectable dependencies for deterministic hermetic preflight and planning tests. */
export interface PlanDeps {
  readonly env?: NodeJS.ProcessEnv
  readonly stateDir?: string
  readonly cwd?: string
  readonly catalog?: BundledCatalog
  readonly nowMs?: () => number
  readonly ttlMs?: number
  readonly nodeVersion?: string
  readonly probeNpmPrefix?: (env: NodeJS.ProcessEnv) => { readonly prefix: string | null; readonly writable: boolean }
  /** Reads every published version of a package, oldest first; `null` when the registry gives no answer. */
  readonly readPublishedVersions?: (packageName: string, env: NodeJS.ProcessEnv) => readonly string[] | null
  /** Reads the version installed before the plan; `null` when the tool is not installed. */
  readonly readInstalledVersion?: (binName: string, packageName: string, env: NodeJS.ProcessEnv) => string | null
  /** Says whether a tool that needs its configuration first accepts the configuration on this machine. */
  readonly isToolConfigured?: (binName: string, env: NodeJS.ProcessEnv) => boolean
}

/** Compute SHA-256 of a file if present, or null when absent. */
export function hashFileOrNull(filePath: string): string | null {
  if (!existsSync(filePath)) return null
  try {
    return createHash("sha256").update(readFileSync(filePath)).digest("hex")
  } catch {
    return null
  }
}

/** Whether a path uses Windows drive/UNC/backslash syntax (even when evaluated on POSIX). */
function isWindowsPathSyntax(filePath: string): boolean {
  return filePath.includes("\\") || /^[a-zA-Z]:/.test(filePath)
}

/** Join path segments using Windows separators for Windows-syntax bases, otherwise host separators. */
function joinPlatformPath(base: string, ...segments: string[]): string {
  return isWindowsPathSyntax(base) ? win32.join(base, ...segments) : join(base, ...segments)
}

/** Resolve path segments using Windows rules for Windows-syntax bases, otherwise host rules. */
function resolvePlatformPath(base: string, ...segments: string[]): string {
  return isWindowsPathSyntax(base) ? win32.resolve(base, ...segments) : resolve(base, ...segments)
}

interface PathSegmentOps {
  readonly dirname: (p: string) => string
  readonly basename: (p: string) => string
  readonly join: (...paths: string[]) => string
}

/**
 * Resolve the deepest existing ancestor of `filePath` through `realpathSync.native` so
 * Windows 8.3 short paths, case differences, and symlinks collapse even when the leaf
 * settings file does not exist yet.
 */
function resolveRealPathOrAncestor(filePath: string, ops: PathSegmentOps): string {
  const trailing: string[] = []
  let current = filePath
  for (;;) {
    try {
      const resolved = realpathSync.native(current)
      return trailing.length === 0 ? resolved : ops.join(resolved, ...trailing.reverse())
    } catch {
      const parent = ops.dirname(current)
      if (parent === current) return filePath
      trailing.push(ops.basename(current))
      current = parent
    }
  }
}

/**
 * Canonical comparison key for editor settings paths across `captureEditorBaselines` and
 * `applyControlPlanePlan` (`expectedSettingsChanges`).
 *
 * Resolves existing files or their deepest existing parent through `realpathSync.native`
 * (eliminating Windows 8.3 short-path and symlink aliases) and normalizes separators and
 * case on Windows paths so duplicate spellings of the same file always map to one key.
 */
export function canonicalEditorPathKey(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const useWin32 = platform === "win32" || isWindowsPathSyntax(filePath)
  const absolute = useWin32 ? win32.resolve(filePath) : resolve(filePath)
  const canProbeHostFs = useWin32 === (process.platform === "win32")
  const ops: PathSegmentOps = useWin32 ? win32 : { dirname, basename, join }
  const canonical = canProbeHostFs ? resolveRealPathOrAncestor(absolute, ops) : absolute
  return useWin32 ? win32.normalize(canonical).toLowerCase() : canonical
}

/** The settings files in which a tool with `modifiesHomeProxySettings` sets the model address of the IDE. */
export function homeProxySettingsPaths(env: NodeJS.ProcessEnv): readonly string[] {
  return [
    joinPlatformPath(homeDir(env), ".claude", "settings.json"),
    joinPlatformPath(xdgConfigHome(env), "opencode", "opencode.json"),
  ]
}

/** Compute editor settings baselines for Claude Code, OpenCode, Codex, and Antigravity. */
export function captureEditorBaselines(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): readonly EditorBaselineEntry[] {
  const home = homeDir(env)
  const openCodeDir = env.OPENCODE_CONFIG_DIR?.trim() || joinPlatformPath(xdgConfigHome(env), "opencode")
  const codexHome = env.CODEX_HOME?.trim() || joinPlatformPath(home, ".codex")
  const candidates = [
    resolvePlatformPath(cwd, ".claude", "settings.json"),
    joinPlatformPath(home, ".claude", "settings.json"),
    joinPlatformPath(openCodeDir, "opencode.json"),
    joinPlatformPath(codexHome, "config.toml"),
    joinPlatformPath(home, ".gemini", "config", "mcp_config.json"),
  ]
  const seenKeys = new Set<string>()
  const paths: string[] = []
  for (const candidate of candidates) {
    const key = canonicalEditorPathKey(candidate)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    paths.push(candidate)
  }
  return paths.map((path) => ({ path, sha256: hashFileOrNull(path) }))
}

function defaultProbeNpmPrefix(env: NodeJS.ProcessEnv): { readonly prefix: string | null; readonly writable: boolean } {
  try {
    // connection: outside — npm
    const res = spawnSyncCommand("npm", ["prefix", "-g"], { encoding: "utf8", timeout: 5000, env })
    if (res.error || res.status !== 0) return { prefix: null, writable: false }
    const prefix = (res.stdout ?? "").trim()
    if (!prefix) return { prefix: null, writable: false }
    for (const dir of [prefix, join(prefix, "lib", "node_modules")]) {
      try {
        accessSync(dir, constants.W_OK)
        return { prefix, writable: true }
      } catch {
        // try next candidate
      }
    }
    return { prefix, writable: false }
  } catch {
    return { prefix: null, writable: false }
  }
}

/** User-owned global npm prefix fallback directory (`~/.npm-global`). */
export function userNpmGlobalPrefix(env: NodeJS.ProcessEnv = process.env): string {
  return joinPlatformPath(homeDir(env), USER_NPM_GLOBAL_DIR_NAME)
}

/** Directory where npm installs global CLI binaries for a given prefix (`<prefix>/bin` on POSIX, `<prefix>` on Windows). */
export function userNpmGlobalBinDir(prefix: string): string {
  return isWindowsPathSyntax(prefix) ? prefix : join(prefix, "bin")
}

/** Path of the user's npmrc file (`~/.npmrc`). */
export function userNpmrcPath(env: NodeJS.ProcessEnv = process.env): string {
  return joinPlatformPath(homeDir(env), ".npmrc")
}

/** Whether `dir` is already present in `PATH`. */
export function isDirOnPath(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const isWin = isWindowsPathSyntax(dir)
  const rawPath = env.PATH ?? env.Path ?? ""
  if (!rawPath) return false
  const sep = isWin ? ";" : delimiter
  const normalize = (value: string): string => {
    const trimmed = value.trim().replace(/[\\/]+$/, "")
    return isWin ? trimmed.toLowerCase() : trimmed
  }
  const target = normalize(dir)
  return rawPath.split(sep).some((entry) => entry.trim().length > 0 && normalize(entry) === target)
}

/** Return a copy of `env` with the global npm bin directory of `prefix` prepended to `PATH` when absent. */
export function envWithNpmPrefixBin(env: NodeJS.ProcessEnv, prefix: string): NodeJS.ProcessEnv {
  const binDir = userNpmGlobalBinDir(prefix)
  if (isDirOnPath(binDir, env)) return env
  const currentPath = env.PATH ?? env.Path ?? ""
  return { ...env, PATH: currentPath ? `${binDir}${delimiter}${currentPath}` : binDir }
}

/** Run read-only preflight checks without mutating disk. */
export function runPreflightChecks(
  deps: PlanDeps = {},
  options: { readonly allowUserPrefixSetup?: boolean } = {},
): PreflightReport {
  const env = deps.env ?? process.env
  const nodeVersion = deps.nodeVersion ?? process.version
  const match = nodeVersion.match(/v?(\d+)/)
  const nodeMajor = match ? Number(match[1]) : 0
  const npmProbe = (deps.probeNpmPrefix ?? defaultProbeNpmPrefix)(env)
  const editorBaselines = captureEditorBaselines(env, deps.cwd ?? process.cwd())
  const blockers: string[] = []
  if (nodeMajor < MIN_NODE_MAJOR) {
    blockers.push(`Node.js >= ${MIN_NODE_MAJOR} is required (observed ${nodeVersion}).`)
  }
  const canAutoConfigurePrefix = Boolean(options.allowUserPrefixSetup) && npmProbe.prefix !== null
  if (!npmProbe.prefix || (!npmProbe.writable && !canAutoConfigurePrefix)) {
    blockers.push(
      npmProbe.prefix
        ? `Global npm prefix "${npmProbe.prefix}" is not writable without sudo. Set a user prefix (e.g. npm config set prefix ~/.npm-global).`
        : "Could not resolve global npm prefix via `npm prefix -g`.",
    )
  }
  return {
    ok: blockers.length === 0,
    nodeVersion,
    nodeMajor,
    npmPrefix: npmProbe.prefix,
    npmPrefixWritable: npmProbe.writable,
    editorBaselines,
    blockers,
  }
}

/** Directory where persisted control-plane plans live. */
export function plansDirectory(stateDir: string): string {
  return join(stateDir, "plans")
}

/** Compute deterministic canonical hash of a plan's executable payload. */
export function computePlanHash(payload: {
  readonly action: PlanAction
  readonly tools: readonly string[]
  readonly packages: readonly string[]
  readonly ide?: AgenticIde
  readonly wireMcp: boolean
  readonly approveSettings: boolean
  readonly steps: readonly ControlPlaneStep[]
  readonly rollbackCommands: readonly string[]
}): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)
}
