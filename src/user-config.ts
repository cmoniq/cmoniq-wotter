/**
 * Zero-config User Mode configuration builder (SRQ-WOT-007, SRQ-WOT-021).
 *
 * Derives `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, `service`, `mcp-server`, and
 * `health-check` targets directly from the machine's tools registry and the bundled Cmoniq catalog
 * without requiring a monorepo checkout (`repoRoot`) or a hand-written `config.json`.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import {
  cmoniqToolsPath,
  homeDir,
  readCmoniqToolsRegistry,
  supervisorCommand,
  type CmoniqToolEntry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import { detectInstalledIdes, isIdeEnabledInRegistry } from "@cmoniq/cmoniq-ide-adapter"
import {
  DEFAULT_POLL_INTERVAL_SECONDS,
  DEFAULT_UI_PORT,
  defaultPendingRefreshPath,
  defaultStateDir,
  loadConfig,
  sortTargets,
} from "./config.js"
import { userModeServiceTargetName } from "./inspect-service.js"
import { rizzstructionsServiceAddressFile } from "./publish-mcp-servers.js"
import { formatRefusal } from "./refusal.js"
import type { ServiceHealthCheck, WotterConfig, WotterTarget } from "./types.js"
import { loadBundledCatalog, type BundledCatalog, type CatalogTool } from "./user-catalog.js"
import { deriveUserModeHealthChecks } from "./user-health-checks.js"

const require = createRequire(import.meta.url)

/** Options for deriving a zero-config User Mode `WotterConfig`. */
export interface UserModeConfigOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly catalog?: BundledCatalog
  readonly uiPort?: number
  readonly pollIntervalSeconds?: number
  readonly stateDir?: string
  readonly ideAdapterModulePath?: string | null
  readonly resolvePackageDir?: (spec: CatalogTool, entry: CmoniqToolEntry, env: NodeJS.ProcessEnv) => string | undefined
}

function resolveIdeAdapterEntryPath(): string | null {
  try {
    return require.resolve("@cmoniq/cmoniq-ide-adapter")
  } catch {
    return null
  }
}

function readUserModeRegistry(
  env: NodeJS.ProcessEnv,
): { readonly ok: true; readonly registry: CmoniqToolsRegistry } | { readonly ok: false; readonly reason: string } {
  const path = cmoniqToolsPath(env)
  if (!existsSync(path)) return { ok: true, registry: { version: 1, tools: {} } }
  try {
    return { ok: true, registry: readCmoniqToolsRegistry(path) }
  } catch (err) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: tools registry at ${path} is malformed or unreadable.`,
        received: err instanceof Error ? err.message : String(err),
        wayOut: `Repair the JSON in ${path} or pass an explicit --config <path>.`,
      }),
    }
  }
}

function findPackageRootFromSeed(seedPath: string, expectedPackageName: string): string | undefined {
  if (!existsSync(seedPath)) return undefined
  let real: string
  try {
    real = realpathSync(seedPath)
  } catch {
    real = seedPath
  }
  let cursor: string
  try {
    cursor = statSync(real).isDirectory() ? real : dirname(real)
  } catch {
    return undefined
  }
  let fallback: string | undefined
  for (let depth = 0; depth <= 5; depth += 1) {
    const pkgFile = join(cursor, "package.json")
    if (existsSync(pkgFile)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgFile, "utf8")) as { name?: unknown }
        if (parsed.name === expectedPackageName) return cursor
        if (!fallback) fallback = cursor
      } catch {
        // continue walking
      }
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return fallback
}

function findExecutableOnPath(binName: string, env: NodeJS.ProcessEnv): string | undefined {
  const pathVar = env.PATH ?? ""
  if (!pathVar) return undefined
  const exts = process.platform === "win32" ? ["", ".cmd", ".exe", ".ps1"] : [""]
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, `${binName}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/** Resolve an installed npm tool's package root without requiring a monorepo checkout. */
export function resolveInstalledPackageDir(
  spec: CatalogTool,
  entry: CmoniqToolEntry,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const seeds: string[] = []
  if (typeof entry.rizzdeck === "string" && entry.rizzdeck.trim().length > 0) {
    seeds.push(entry.rizzdeck.trim())
  }
  const firstMcpArg = entry.mcpServer?.args?.[0]
  if (typeof firstMcpArg === "string" && /\.[cm]?js$/i.test(firstMcpArg)) {
    seeds.push(firstMcpArg)
  }
  const binPath = findExecutableOnPath(spec.binName, env)
  if (binPath) seeds.push(binPath)

  for (const seed of seeds) {
    const found = findPackageRootFromSeed(seed, spec.packageName)
    if (found) return found
  }
  return undefined
}

/** Where the service of a tool answers, or `null` for a tool without a known health address. */
export function defaultDaemonHealthCheck(tool: string, env: NodeJS.ProcessEnv): ServiceHealthCheck | null {
  if (tool === "rizzstructions") {
    const direct = env.RIZZSTRUCTIONS_SERVICE_URL?.trim()
    if (direct) return { url: `${direct.replace(/\/$/, "")}/healthz`, expectStatus: 200, timeoutMs: 3000 }
    const addrFile = rizzstructionsServiceAddressFile(env)
    return addrFile ? { serviceAddressFile: addrFile, serviceAddressPath: "/healthz", expectStatus: 200, timeoutMs: 3000 } : null
  }
  if (tool === "squirrelevant") return { url: "http://127.0.0.1:8792/health", expectStatus: 200, timeoutMs: 3000 }
  if (tool === "quotapus") return { url: "http://127.0.0.1:8791/health", expectStatus: 200, timeoutMs: 3000 }
  return null
}

function buildUserModeConfigFromRegistry(
  registry: CmoniqToolsRegistry,
  options: UserModeConfigOptions,
): WotterConfig {
  const env = options.env ?? process.env
  const catalog = options.catalog ?? loadBundledCatalog()
  const toolEntries = Object.entries(registry.tools ?? {}) as [string, CmoniqToolEntry][]
  const catalogByTool = new Map(catalog.tools.map((t) => [t.tool, t]))
  const resolvePkgDir = options.resolvePackageDir ?? resolveInstalledPackageDir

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
      const healthCheck = defaultDaemonHealthCheck(toolName, env)
      const owner = entry.serviceOwner ?? { kind: "tool" as const }
      const restartCommand = supervisorCommand(owner, "restart")
      const uiUrl = typeof entry.uiUrl === "string" && entry.uiUrl.length > 0 ? entry.uiUrl : undefined
      const uiLabel = typeof entry.uiLabel === "string" && entry.uiLabel.length > 0 ? entry.uiLabel : undefined
      targets.push({
        name: userModeServiceTargetName(toolName),
        kind: "service",
        required: true,
        detached: true,
        refreshCommand: supervisorCommand(owner, "start") ?? spec.daemonCommand.trim().split(/\s+/),
        ...(restartCommand ? { restartCommand } : {}),
        ...(healthCheck ? { healthCheck } : {}),
        ...(spec.requiresConfigBeforeCheck ? { requiresConfigBin: spec.binName } : {}),
        ...(uiUrl ? { uiUrl } : {}),
        ...(uiLabel ? { uiLabel } : {}),
        dependsOn: [npmTargetName],
      })
    }

    if (spec.hasMcp) {
      const packageDir = resolvePkgDir(spec, entry, env)
      targets.push({
        name: `mcp-${toolName}`,
        kind: "mcp-server",
        tool: toolName,
        ...(packageDir ? { packageDir } : {}),
        commandMatch: ["mcp"],
        dependsOn: [npmTargetName],
      })
    }
  }

  const ideAdapterModule =
    options.ideAdapterModulePath !== undefined ? options.ideAdapterModulePath : resolveIdeAdapterEntryPath()
  if (hasAnyIdeHooks && ideAdapterModule) {
    const ides = detectInstalledIdes(env).filter((ide) => isIdeEnabledInRegistry(registry, ide))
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

  targets.push(...deriveUserModeHealthChecks(registry, targets))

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

/** Build a zero-config User Mode `WotterConfig` from the tools registry and bundled catalog. */
export function buildUserModeConfig(options: UserModeConfigOptions = {}): WotterConfig {
  const env = options.env ?? process.env
  const regRes = readUserModeRegistry(env)
  if (!regRes.ok) throw new Error(regRes.reason)
  return buildUserModeConfigFromRegistry(regRes.registry, options)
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
      const regRes = readUserModeRegistry(env)
      if (!regRes.ok) return regRes
      const derived = buildUserModeConfigFromRegistry(regRes.registry, {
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
  const regRes = readUserModeRegistry(env)
  if (!regRes.ok) return regRes
  return {
    ok: true,
    config: buildUserModeConfigFromRegistry(regRes.registry, { env, ...(options.catalog ? { catalog: options.catalog } : {}) }),
  }
}
