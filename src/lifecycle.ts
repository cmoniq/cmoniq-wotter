/**
 * Lifecycle commands for wotter: `init`, `doctor`, and `uninstall`.
 *
 * Complements `wotter update` (SRQ-WOT-002 workstation target reconciliation) so wotter
 * obeys the uniform 4-command Cmoniq lifecycle without changing `wotter update` semantics.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  cmoniqToolsPath, readCmoniqToolsRegistry, readConnectionData, readMapExtension,
  removeCmoniqToolEntry, upsertCmoniqToolEntry, type CmoniqPushFunction,
} from "@cmoniq/cmoniq-config"
import { inspectDoctorConnections, type DoctorConnectionsReport } from "@cmoniq/cmoniq-map"
import {
  checkToolSkills,
  formatToolSkillDrift,
  installToolSkills,
  loadRizzdeck,
  pushRizzplay,
  removeToolSkills,
  skillDriftRemediation,
  validateRizzdeck,
  type PushRizzplayOptions,
  type PushRizzplayReport,
  type ToolInstallInput,
} from "@cmoniq/cmoniq-rizzler"
import { inspectTargets, type InspectDeps } from "./inspect-targets.js"
import type { WotterConfig } from "./types.js"
import { describePrettyUrlsReadiness } from "./ui-proxy.js"
import { resolveWotterConfig } from "./user-config.js"

/** Tool key in the Cmoniq tools registry. */
export const WOTTER_TOOL = "wotter"

/** Package name of wotter. */
export const WOTTER_PACKAGE = "@cmoniq/cmoniq-wotter"

/** Supported agentic IDE slugs for wotter skill delivery. */
export const WOTTER_IDES = ["opencode", "claude-code", "antigravity", "codex"] as const

/** IDE slug accepted by wotter lifecycle commands. */
export type WotterIde = NonNullable<ToolInstallInput["ides"]>[number]

const PACKAGE_SEARCH_DEPTH = 3

/** Locate the bundled `rizzdeck/` directory of the wotter package, if present. */
export function wotterDeckFolder(start: string = dirname(fileURLToPath(import.meta.url))): string | undefined {
  let folder = start
  for (let depth = 0; depth <= PACKAGE_SEARCH_DEPTH; depth += 1) {
    const candidate = join(folder, "rizzdeck")
    if (existsSync(join(candidate, "rizzdeck.json"))) return candidate
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
  return undefined
}

/** The push function that `rizzstructions` calls to refresh the rizzplay of wotter. */
export function wotterPushFunction(deckFolder: string): CmoniqPushFunction {
  return { entry: resolve(deckFolder, "../dist/src/lifecycle.js"), push: "pushWotterRizzplay" }
}

/** Write the rizzplay of wotter into the store of the machine; called by `rizzstructions`. */
export function pushWotterRizzplay(options: PushRizzplayOptions = {}): PushRizzplayReport {
  const deckFolder = wotterDeckFolder()
  return pushRizzplay({ ...options, tool: WOTTER_TOOL, ...(deckFolder === undefined ? {} : { deckFolder }) })
}

/** Locate the bundled `config/workstation.json` template of the wotter package, if present. */
export function wotterConfigTemplate(start: string = dirname(fileURLToPath(import.meta.url))): string | undefined {
  let folder = start
  for (let depth = 0; depth <= PACKAGE_SEARCH_DEPTH; depth += 1) {
    const candidate = join(folder, "config", "workstation.json")
    if (existsSync(candidate)) return candidate
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
  return undefined
}

function detectCheckoutRoot(start: string = dirname(fileURLToPath(import.meta.url))): string | undefined {
  let current = start
  while (true) {
    if (existsSync(join(current, "08_devOps_projects", "wotter", "package.json"))) return current
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function buildStarterConfigText(env: NodeJS.ProcessEnv): string {
  const templatePath = wotterConfigTemplate()
  if (templatePath === undefined) {
    return `${JSON.stringify({ mode: "user", pollIntervalSeconds: 60, uiPort: 4176, targets: [] }, null, 2)}\n`
  }
  const raw = readFileSync(templatePath, "utf8")
  if (env["WOTTER_REPO_ROOT"]?.trim()) return raw
  const detectedRoot = detectCheckoutRoot()
  if (detectedRoot === undefined) return raw
  const parsed = JSON.parse(raw) as Record<string, unknown>
  if (parsed["repoRoot"] === "${REPO_ROOT}") {
    parsed["repoRoot"] = detectedRoot
    return `${JSON.stringify(parsed, null, 2)}\n`
  }
  return raw
}

/** Options for `runWotterInit`. */
export interface WotterInitOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly configPath: string
  readonly yes: boolean
  readonly force: boolean
  readonly ides?: readonly WotterIde[]
  readonly deckFolder?: string
}

/** Result of `runWotterInit`. */
export interface WotterInitResult {
  readonly command: "init"
  readonly ok: boolean
  readonly applied: boolean
  readonly configPath: string
  readonly configExists: boolean
  readonly configWritten: boolean
  readonly registryPath: string
  readonly skillsWritten: number
  readonly nextStep?: string
}

/** Preview or apply wotter configuration, registry entry, and bundled skills. */
export function runWotterInit(options: WotterInitOptions): WotterInitResult {
  const env = options.env ?? process.env
  const registryPath = cmoniqToolsPath(env)
  const configExists = existsSync(options.configPath)
  const nextStep = `wotter init --yes --config ${options.configPath}`

  if (!options.yes) {
    return {
      command: "init",
      ok: false,
      applied: false,
      configPath: options.configPath,
      configExists,
      configWritten: false,
      registryPath,
      skillsWritten: 0,
      nextStep,
    }
  }

  let configWritten = false
  if (!configExists || options.force) {
    mkdirSync(dirname(options.configPath), { recursive: true })
    writeFileSync(options.configPath, buildStarterConfigText(env), "utf8")
    configWritten = true
  }

  const deckFolder = options.deckFolder ?? wotterDeckFolder()
  upsertCmoniqToolEntry(registryPath, WOTTER_TOOL, {
    ...{ serviceOwner: { kind: "tool" }, ...readCmoniqToolsRegistry(registryPath).tools[WOTTER_TOOL] },
    package: WOTTER_PACKAGE,
    ...(deckFolder ? { rizzdeck: deckFolder } : {}),
    configFiles: [options.configPath],
  })

  let skillsWritten = 0
  if (deckFolder !== undefined) {
    const deck = loadRizzdeck(deckFolder)
    validateRizzdeck(deck)
    const report = installToolSkills({
      tool: WOTTER_TOOL,
      deck,
      deckFolder,
      pushFunction: wotterPushFunction(deckFolder),
      env,
      ...(options.ides ? { ides: options.ides } : {}),
    })
    skillsWritten = report.written.length
  }

  return {
    command: "init",
    ok: true,
    applied: true,
    configPath: options.configPath,
    configExists: true,
    configWritten,
    registryPath,
    skillsWritten,
  }
}

/** One diagnostic check produced by `wotter doctor`. */
export interface WotterDoctorCheck {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
  readonly remediation?: string
}

/** Options for `runWotterDoctor`. */
export interface WotterDoctorOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly configPath: string
  readonly explicitConfig?: boolean
  readonly ides?: readonly WotterIde[]
  readonly deckFolder?: string
  readonly inspectDeps?: InspectDeps
}

/** Result of `runWotterDoctor`. */
export interface WotterDoctorResult {
  readonly command: "doctor"
  readonly ok: boolean
  readonly configPath: string
  readonly registryPath: string
  readonly checks: readonly WotterDoctorCheck[]
  readonly connections: DoctorConnectionsReport
}

/** Inspect wotter config, Cmoniq registry entry, bundled skills, and target state read-only. */
export function runWotterDoctor(options: WotterDoctorOptions): WotterDoctorResult {
  const env = options.env ?? process.env
  const registryPath = cmoniqToolsPath(env)
  const checks: WotterDoctorCheck[] = []

  let resolvedConfig: WotterConfig | undefined
  const configExists = existsSync(options.configPath)
  if (!configExists && options.explicitConfig) {
    checks.push({
      name: "config",
      ok: false,
      detail: `configuration file missing at ${options.configPath}`,
      remediation: `wotter init --yes --config ${options.configPath}`,
    })
  } else {
    const resolved = resolveWotterConfig(options.configPath, {
      explicitConfig: Boolean(options.explicitConfig),
      env,
    })
    if (!resolved.ok) {
      checks.push({
        name: "config",
        ok: false,
        detail: resolved.reason,
        remediation: configExists
          ? `wotter check --config ${options.configPath}`
          : `repair ${registryPath} or run wotter init --yes`,
      })
    } else {
      resolvedConfig = resolved.config
      const detail = configExists
        ? `configuration valid at ${options.configPath} (${resolved.config.targets.length} targets)`
        : `zero-config User Mode (no config file at ${options.configPath}; ${resolved.config.targets.length} derived targets)`
      checks.push({ name: "config", ok: true, detail })
    }
  }

  try {
    const entry = readCmoniqToolsRegistry(registryPath).tools[WOTTER_TOOL]
    checks.push(
      entry === undefined
        ? {
            name: "registry",
            ok: false,
            detail: `wotter is not registered in ${registryPath}`,
            remediation: "wotter init --yes",
          }
        : {
            name: "registry",
            ok: true,
            detail: `wotter registered in ${registryPath}`,
          },
    )
  } catch (error) {
    checks.push({
      name: "registry",
      ok: false,
      detail: `registry unreadable at ${registryPath}: ${error instanceof Error ? error.message : String(error)}`,
      remediation: `repair ${registryPath} and run wotter init --yes`,
    })
  }

  const deckFolder = options.deckFolder ?? wotterDeckFolder()
  if (deckFolder === undefined) {
    checks.push({ name: "skills", ok: true, detail: "no bundled rizzdeck shipped" })
  } else {
    try {
      const deck = loadRizzdeck(deckFolder)
      validateRizzdeck(deck)
      const report = checkToolSkills({
        tool: WOTTER_TOOL,
        deck,
        deckFolder,
        env,
        ...(options.ides ? { ides: options.ides } : {}),
      })
      const drift = formatToolSkillDrift(report)
      checks.push(
        report.upToDate
          ? { name: "skills", ok: true, detail: "bundled skills are in sync" }
          : {
              name: "skills",
              ok: false,
              detail: drift.length > 0 ? drift.join(", ") : "bundled skills are drifted or missing",
              remediation: skillDriftRemediation(report, "wotter init --yes"),
            },
      )
    } catch (error) {
      checks.push({
        name: "skills",
        ok: false,
        detail: `skills check failed: ${error instanceof Error ? error.message : String(error)}`,
        remediation: "wotter init --yes",
      })
    }
  }

  if (resolvedConfig) {
    const snapshots = inspectTargets(resolvedConfig, { deps: { ...options.inspectDeps, env } })
    const failed = snapshots.filter((item) => item.status === "failed")
    const outdated = snapshots.filter((item) => item.status === "outdated" || item.status === "stale")
    checks.push(
      failed.length === 0
        ? {
            name: "targets",
            ok: true,
            detail: `${snapshots.length} target(s) inspected (${outdated.length} outdated/stale, 0 failed)`,
          }
        : {
            name: "targets",
            ok: false,
            detail: `${failed.length} target(s) failed: ${failed.map((item) => item.name).join(", ")}`,
            remediation: "wotter update",
          },
    )
    checks.push(describePrettyUrlsReadiness(resolvedConfig.uiPort, resolvedConfig.proxyPort))
  }

  return {
    command: "doctor",
    ok: checks.every((check) => check.ok),
    configPath: options.configPath,
    registryPath,
    checks,
    connections: inspectDoctorConnections(WOTTER_TOOL, () => readConnectionData(env), () => readMapExtension(env)),
  }
}

/** Options for `runWotterUninstall`. */
export interface WotterUninstallOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly configPath: string
  readonly purge: boolean
}

/** Result of `runWotterUninstall`. */
export interface WotterUninstallResult {
  readonly command: "uninstall"
  readonly ok: true
  readonly configPath: string
  readonly configRemoved: boolean
  readonly configPreserved: boolean
  readonly registryPath: string
  readonly registryRemoved: boolean
  readonly skillsRemoved: readonly string[]
}

/** Remove wotter skills and registry entry, preserving config unless `--purge` is passed. */
export function runWotterUninstall(options: WotterUninstallOptions): WotterUninstallResult {
  const env = options.env ?? process.env
  const registryPath = cmoniqToolsPath(env)
  const skills = removeToolSkills({ tool: WOTTER_TOOL, env })
  const registryRemoved = removeCmoniqToolEntry(registryPath, WOTTER_TOOL)
  let configRemoved = false
  if (options.purge && existsSync(options.configPath)) {
    rmSync(options.configPath, { force: true })
    configRemoved = true
  }
  return {
    command: "uninstall",
    ok: true,
    configPath: options.configPath,
    configRemoved,
    configPreserved: !configRemoved && existsSync(options.configPath),
    registryPath,
    registryRemoved,
    skillsRemoved: skills.removed,
  }
}
