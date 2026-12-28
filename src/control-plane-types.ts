/**
 * Shared types, hashing, and read-only preflight probes for the Cmoniq control plane (SRQ-WOT-008).
 */
import { createHash } from "node:crypto"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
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

/** Strictly allowlisted step kinds that `applyControlPlanePlan` may execute. */
export type PlanStepKind =
  | "npm-install"
  | "npm-update"
  | "npm-uninstall"
  | "tool-init"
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

/** Persisted plan file written under `<stateDir>/plans/<planId>.json`. */
export interface ControlPlanePlan {
  readonly schemaVersion: 1
  readonly planId: string
  readonly planHash: string
  readonly action: PlanAction
  readonly packSlug: string | null
  readonly tools: readonly string[]
  readonly packages: readonly string[]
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
  /** Reads the newest published version of a package; `null` when the registry gives no answer. */
  readonly readLatestVersion?: (packageName: string, env: NodeJS.ProcessEnv) => string | null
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

/** The settings files in which a tool with `modifiesHomeProxySettings` sets the model address of the IDE. */
export function homeProxySettingsPaths(env: NodeJS.ProcessEnv): readonly string[] {
  return [join(homeDir(env), ".claude", "settings.json"), join(xdgConfigHome(env), "opencode", "opencode.json")]
}

/** Compute editor settings baselines for Claude Code, OpenCode, Codex, and Antigravity. */
export function captureEditorBaselines(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): readonly EditorBaselineEntry[] {
  const home = homeDir(env)
  const openCodeDir = env.OPENCODE_CONFIG_DIR?.trim() || join(xdgConfigHome(env), "opencode")
  const codexHome = env.CODEX_HOME?.trim() || join(home, ".codex")
  const paths = [
    ...new Set([
      resolve(cwd, ".claude", "settings.json"),
      join(home, ".claude", "settings.json"),
      join(openCodeDir, "opencode.json"),
      join(codexHome, "config.toml"),
      join(home, ".gemini", "config", "mcp_config.json"),
    ]),
  ]
  return paths.map((path) => ({ path, sha256: hashFileOrNull(path) }))
}

function defaultProbeNpmPrefix(env: NodeJS.ProcessEnv): { readonly prefix: string | null; readonly writable: boolean } {
  try {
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

/** Run read-only preflight checks without mutating disk. */
export function runPreflightChecks(deps: PlanDeps = {}): PreflightReport {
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
  if (!npmProbe.prefix || !npmProbe.writable) {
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
