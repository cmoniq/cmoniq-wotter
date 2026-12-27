/**
 * Zero-config User Mode configuration builder (SRQ-WOT-007).
 *
 * Derives `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, and `service` targets directly
 * from `~/.config/cmoniq/cmoniq-tools.json` + the bundled Cmoniq catalog without requiring
 * a monorepo checkout (`repoRoot`) or a hand-written `config.json`.
 */
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import {
  cmoniqToolsPath,
  homeDir,
  readCmoniqToolsRegistry,
  type CmoniqToolEntry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import { detectInstalledIdes } from "@cmoniq/cmoniq-ide-adapter"
import {
  DEFAULT_POLL_INTERVAL_SECONDS,
  DEFAULT_UI_PORT,
  defaultPendingRefreshPath,
  defaultStateDir,
  loadConfig,
  sortTargets,
} from "./config.js"
import type { WotterConfig, WotterTarget } from "./types.js"
import { loadBundledCatalog, type BundledCatalog } from "./user-catalog.js"

const require = createRequire(import.meta.url)

/** Options for deriving a zero-config User Mode `WotterConfig`. */
export interface UserModeConfigOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly catalog?: BundledCatalog
  readonly uiPort?: number
  readonly pollIntervalSeconds?: number
  readonly stateDir?: string
  readonly ideAdapterModulePath?: string | null
}

function resolveIdeAdapterEntryPath(): string | null {
  try {
    return require.resolve("@cmoniq/cmoniq-ide-adapter")
  } catch {
    return null
  }
}

function safeReadRegistry(env: NodeJS.ProcessEnv): CmoniqToolsRegistry {
  const path = cmoniqToolsPath(env)
  if (!existsSync(path)) return { version: 1, tools: {} }
  try {
    return readCmoniqToolsRegistry(path)
  } catch {
    return { version: 1, tools: {} }
  }
}

function defaultDaemonHealthUrl(tool: string): string | null {
  if (tool === "rizzstructions") return "http://127.0.0.1:8789/health"
  if (tool === "squirrelevant") return "http://127.0.0.1:8792/health"
  if (tool === "quotapus") return "http://127.0.0.1:8791/health"
  return null
}

/** Build a zero-config User Mode `WotterConfig` from `cmoniq-tools.json` and the bundled catalog. */
export function buildUserModeConfig(options: UserModeConfigOptions = {}): WotterConfig {
  const env = options.env ?? process.env
  const catalog = options.catalog ?? loadBundledCatalog()
  const registry = safeReadRegistry(env)
  const toolEntries = Object.entries(registry.tools ?? {}) as [string, CmoniqToolEntry][]
  const catalogByTool = new Map(catalog.tools.map((t) => [t.tool, t]))

  const targets: WotterTarget[] = []
  const installedNpmNames: string[] = []
  let hasAnyIdeHooks = false

  for (const [toolName, entry] of toolEntries) {
    if (entry.enabled === false) continue
    if (Array.isArray(entry.ideHooks) && entry.ideHooks.length > 0) hasAnyIdeHooks = true
    const spec = catalogByTool.get(toolName)
    if (!spec) continue

    const npmTargetName = `npm-${toolName}`
    installedNpmNames.push(npmTargetName)
    targets.push({
      name: npmTargetName,
      kind: "npm-package",
      tool: spec.tool,
      packageName: spec.packageName,
      binName: spec.binName,
      dependsOn: [],
    })

    if (spec.hasRizzdeck) {
      targets.push({
        name: `skills-${toolName}`,
        kind: "skills-rizzplay",
        mode: "tool",
        tool: toolName,
        dependsOn: [npmTargetName],
      })
    }

    if (spec.hasDaemon && spec.daemonCommand) {
      const healthUrl = defaultDaemonHealthUrl(toolName)
      const uiUrl = typeof entry.uiUrl === "string" && entry.uiUrl.length > 0 ? entry.uiUrl : undefined
      const uiLabel = typeof entry.uiLabel === "string" && entry.uiLabel.length > 0 ? entry.uiLabel : undefined
      targets.push({
        name: `svc-${toolName}`,
        kind: "service",
        required: true,
        refreshCommand: spec.daemonCommand.split(/\s+/),
        ...(healthUrl ? { healthCheck: { url: healthUrl, expectStatus: 200, timeoutMs: 3000 } } : {}),
        ...(uiUrl ? { uiUrl } : {}),
        ...(uiLabel ? { uiLabel } : {}),
        dependsOn: [npmTargetName],
      })
    }
  }

  const ideAdapterModule =
    options.ideAdapterModulePath !== undefined ? options.ideAdapterModulePath : resolveIdeAdapterEntryPath()
  if (hasAnyIdeHooks && ideAdapterModule) {
    const ides = detectInstalledIdes(env)
    for (const ide of ides) {
      targets.push({
        name: `slot-${ide}`,
        kind: "ide-plugin-slot",
        ide,
        modulePath: ideAdapterModule,
        dependsOn: [...installedNpmNames],
      })
    }
  }

  const sorted = sortTargets(targets, "<user-mode>")
  return {
    mode: "user",
    repoRoot: homeDir(env),
    pollIntervalSeconds: options.pollIntervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS,
    uiPort: options.uiPort ?? DEFAULT_UI_PORT,
    stateDir: options.stateDir ?? defaultStateDir(env),
    pendingRefreshFile: defaultPendingRefreshPath(env),
    targets: sorted.ok ? sorted.value : targets,
  }
}

/**
 * Resolve either an explicit/existing `config.json` (strictly validated per SRQ-WOT-004)
 * or automatic zero-config User Mode when no `--config` flag was passed and the default file is absent.
 */
export function resolveWotterConfig(
  configPath: string,
  options: { readonly explicitConfig: boolean; readonly env?: NodeJS.ProcessEnv; readonly catalog?: BundledCatalog },
): { readonly ok: true; readonly config: WotterConfig } | { readonly ok: false; readonly reason: string } {
  const env = options.env ?? process.env
  if (options.explicitConfig || existsSync(configPath)) {
    const loaded = loadConfig(configPath, env)
    if (loaded.ok && loaded.config.mode === "user" && loaded.config.targets.length === 0) {
      const derived = buildUserModeConfig({
        env,
        ...(options.catalog ? { catalog: options.catalog } : {}),
        uiPort: loaded.config.uiPort,
        pollIntervalSeconds: loaded.config.pollIntervalSeconds,
        stateDir: loaded.config.stateDir,
      })
      return { ok: true, config: { ...loaded.config, targets: derived.targets } }
    }
    return loaded
  }
  return { ok: true, config: buildUserModeConfig({ env, ...(options.catalog ? { catalog: options.catalog } : {}) }) }
}
