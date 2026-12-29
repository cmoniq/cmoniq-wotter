/**
 * Strictly read-only two-step control-plane planner (SRQ-WOT-008, SRQ-WOT-009).
 *
 * Computes deterministic, allowlisted installation/update/uninstall plans backed by the bundled
 * Cmoniq catalog, embeds preflight + editor SHA-256 baselines, and persists short-TTL plans under
 * `$XDG_STATE_HOME/wotter/plans/<planId>.json` so `apply` executes only approved steps.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cmoniqToolsPath, readCmoniqToolsRegistry, xdgConfigHome } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { defaultStateDir } from "./config.js"
import {
  computePlanHash,
  DEFAULT_PLAN_TTL_MS,
  homeProxySettingsPaths,
  PLAN_ACTIONS,
  plansDirectory,
  runPreflightChecks,
  type ControlPlanePlan,
  type ControlPlaneStep,
  type PlanAction,
  type PlanDeps,
  type PlanStepKind,
} from "./control-plane-types.js"
import { buildNextSteps, buildRemovalNextSteps } from "./plan-next-steps.js"
import {
  defaultIsToolConfigured,
  isRizzstructionsInstalled,
  readGovernedTools,
  readSupervisorCommand,
  readUnassignedRizzdeckTools,
  RIZZSTRUCTIONS_TOOL,
} from "./read-machine-state.js"
import { formatRefusal } from "./refusal.js"
import { resolvePackageVersions, rollbackCommandFor, type PlannedPackageVersion } from "./resolve-package-versions.js"
import { selectInstalledTools } from "./select-installed-tools.js"
import {
  loadBundledCatalog,
  resolveCatalogTargets,
  type CatalogPack,
  type CatalogTool,
} from "./user-catalog.js"

export * from "./control-plane-types.js"

/** Input accepted by `createControlPlanePlan`. */
export interface CreatePlanInput {
  readonly action: PlanAction
  readonly targets: readonly string[]
  readonly ide?: AgenticIde
  readonly wireMcp?: boolean
  readonly approveSettings?: boolean
}

/** Result returned by `createControlPlanePlan`. */
export type CreatePlanResult =
  | { readonly ok: true; readonly plan: ControlPlanePlan; readonly planPath: string }
  | { readonly ok: false; readonly reason: string }

const SHELL_OPERATOR_RE = /[;&|`$<>]/

function parseSimpleCommandArgv(command: string): readonly string[] | null {
  const trimmed = command.trim()
  if (!trimmed || SHELL_OPERATOR_RE.test(trimmed)) return null
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return tokens.length > 0 ? tokens : null
}

function buildStepsForAction(
  action: PlanAction,
  tools: readonly CatalogTool[],
  versions: readonly PlannedPackageVersion[],
  options: { readonly ide?: AgenticIde; readonly wireMcp: boolean; readonly approveSettings: boolean; readonly env: NodeJS.ProcessEnv; readonly unconfigured: ReadonlySet<string> },
): {
  readonly steps: readonly ControlPlaneStep[]
  readonly rollbackCommands: readonly string[]
  readonly touchedPaths: readonly string[]
  readonly requiresReload: boolean
} {
  const steps: ControlPlaneStep[] = []
  const packages = tools.map((t) => t.packageName)

  if (action === "install" || action === "update") {
    const stepKind: PlanStepKind = action === "install" ? "npm-install" : "npm-update"
    const specs = versions.map((v) => `${v.packageName}@${v.targetVersion}`)
    steps.push({
      kind: stepKind,
      tool: tools.map((t) => t.tool).join(","),
      packageName: packages.join(" "),
      command: ["npm", "install", "-g", ...specs],
      summary: `${action === "install" ? "Install" : "Update"} ${specs.join(", ")} globally via npm`,
    })

    for (const t of tools) {
      if (!t.hasInit) continue
      const initArgs = [t.binName, "init", "--yes", "--json"]
      if (t.tool === "rizzstructions") {
        initArgs.push("--packs", "simplicity-first,testing-and-reliability")
        // No other tool has the flag `--ide` at its `init`.
        if (options.ide) initArgs.push("--ide", options.ide)
      }
      steps.push({
        kind: "tool-init",
        tool: t.tool,
        command: initArgs,
        summary: `Initialize ${t.tool} additively without overwriting editor settings`,
      })
    }

    const plansRizz = tools.some((t) => t.tool === RIZZSTRUCTIONS_TOOL)
    const hasRizz = plansRizz || isRizzstructionsInstalled(options.env)
    let hasAdoptStep = false
    if (hasRizz) {
      const governed = readGovernedTools(options.env)
      const plannedToolNames = new Set(tools.map((t) => t.tool))
      for (const t of tools) {
        if (t.tool !== RIZZSTRUCTIONS_TOOL && t.hasRizzdeck && !governed.has(t.tool)) {
          hasAdoptStep = true
          steps.push({
            kind: "rizzstructions-adopt",
            tool: t.tool,
            command: [RIZZSTRUCTIONS_TOOL, "adopt", t.tool],
            summary: `Register ${t.tool}'s rizzdeck under rizzstructions governance`,
          })
        }
      }
      if (plansRizz) {
        for (const existingTool of readUnassignedRizzdeckTools(options.env)) {
          if (plannedToolNames.has(existingTool) || governed.has(existingTool)) continue
          hasAdoptStep = true
          steps.push({
            kind: "rizzstructions-adopt",
            tool: existingTool,
            command: [RIZZSTRUCTIONS_TOOL, "adopt", existingTool],
            summary: `Register ${existingTool}'s rizzdeck under rizzstructions governance`,
          })
        }
      }
    }

    const daemonTools = [
      ...tools.filter((t) => t.tool === "rizzstructions" && t.hasDaemon && t.daemonCommand),
      ...tools.filter((t) => t.tool !== "rizzstructions" && t.hasDaemon && t.daemonCommand),
    ]
    for (const t of daemonTools) {
      if (options.unconfigured.has(t.tool)) continue
      const { previousVersion, targetVersion } = versions[tools.indexOf(t)]!
      const supervisor = readSupervisorCommand(t.tool, "start", options.env)
      const cmd = supervisor ?? parseSimpleCommandArgv(t.daemonCommand!)
      if (!cmd) continue
      steps.push({
        kind: "start-daemon",
        tool: t.tool,
        command: cmd,
        summary: supervisor
          ? `Ask the supervisor of ${t.tool} to start its service: ${cmd.join(" ")}`
          : `Start ${cmd.join(" ")} detached in the background`,
        ...(previousVersion !== null && previousVersion !== targetVersion ? { replacesVersion: previousVersion } : {}),
      })
    }

    const ideCliTool = tools.find((t) => t.hasIdeCli && t.hasMcp)
    if (options.wireMcp && ideCliTool) {
      steps.push({
        kind: "ide-mcp-wire",
        tool: ideCliTool.tool,
        command: [ideCliTool.binName, "ide", "mcp", "wire"],
        summary: `Wire canonical Cmoniq MCP entries via ${ideCliTool.tool} ide mcp wire`,
      })
    }
    if (options.approveSettings && ideCliTool) {
      steps.push({
        kind: "ide-settings-approve",
        tool: ideCliTool.tool,
        command: [ideCliTool.binName, "ide", "settings", "approve"],
        summary: `Approve Cmoniq agent permissions via ${ideCliTool.tool} ide settings approve`,
      })
    }

    const rollbackCommands = tools.map((t, index) => rollbackCommandFor(t, versions[index]!)).reverse()
    const registryPath = cmoniqToolsPath(options.env)
    const cfgRoot = xdgConfigHome(options.env)
    const touchedPaths = [
      ...new Set([
        registryPath,
        ...tools.map((t) => join(cfgRoot, t.tool)),
        ...(hasAdoptStep ? [join(cfgRoot, RIZZSTRUCTIONS_TOOL)] : []),
        ...(tools.some((t) => t.modifiesHomeProxySettings) ? homeProxySettingsPaths(options.env) : []),
        ...(options.wireMcp ? ["~/.claude.json", "~/.gemini/config/mcp_config.json", "~/.codex/config.toml"] : []),
      ]),
    ]
    return {
      steps,
      rollbackCommands,
      touchedPaths,
      requiresReload: tools.some((t) => t.hasInit || t.hasMcp) || options.wireMcp,
    }
  }

  for (const t of [...tools].reverse()) {
    const undo = parseSimpleCommandArgv(t.undoCommand)
    // A tool that `init` registered is unregistered by its own `uninstall`, also when its undo names only npm.
    const tokens = undo?.[0] === "npm" && t.hasInit ? [t.binName, "uninstall"] : undo
    if (tokens && tokens[0] !== "npm") {
      steps.push({
        kind: "tool-uninstall",
        tool: t.tool,
        command: tokens,
        summary: `Unregister ${t.tool} hooks and registry entries (preserving local data)`,
      })
    }
    steps.push({
      kind: "npm-uninstall",
      tool: t.tool,
      packageName: t.packageName,
      command: ["npm", "uninstall", "-g", t.packageName],
      summary: `Uninstall global package ${t.packageName} (preserving local data)`,
    })
  }
  return {
    steps,
    rollbackCommands: [`wotter plan install ${tools.map((t) => t.tool).join(" ")}`],
    touchedPaths: [
      cmoniqToolsPath(options.env),
      ...(tools.some((t) => t.modifiesHomeProxySettings) ? homeProxySettingsPaths(options.env) : []),
    ],
    requiresReload: true,
  }
}

/** Build and persist a read-only, allowlisted control-plane plan with 15-min TTL. */
export function createControlPlanePlan(input: CreatePlanInput, deps: PlanDeps = {}): CreatePlanResult {
  if (!(PLAN_ACTIONS as readonly string[]).includes(input.action)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: unknown plan action "${String(input.action)}".`,
        received: input.action,
        validOptions: PLAN_ACTIONS,
        wayOut: `Use one of: ${PLAN_ACTIONS.join(", ")}.`,
      }),
    }
  }

  const env = deps.env ?? process.env
  const catalog = deps.catalog ?? loadBundledCatalog()
  let requestedTargets = [...input.targets]
  if (requestedTargets.length === 0 && input.action === "update") {
    const regPath = cmoniqToolsPath(env)
    const catalogNames = new Set(catalog.tools.map((t) => t.tool))
    if (existsSync(regPath)) {
      try {
        const reg = readCmoniqToolsRegistry(regPath)
        requestedTargets = Object.keys(reg.tools ?? {}).filter((name) => catalogNames.has(name))
      } catch {
        // fall through to empty refusal
      }
    }
    if (requestedTargets.length === 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: "REFUSED: no installed Cmoniq tools found in cmoniq-tools.json to update.",
          received: [],
          wayOut: 'Run "wotter discover" or pass a pack name explicitly (e.g. "wotter plan install core").',
        }),
      }
    }
  }

  const resolved = resolveCatalogTargets(catalog, requestedTargets)
  if (!resolved.ok) return resolved

  const wireMcp = Boolean(input.wireMcp)
  const approveSettings = Boolean(input.approveSettings)
  if (wireMcp || approveSettings) {
    const flagList = [wireMcp ? "--wire-mcp" : null, approveSettings ? "--approve-settings" : null]
      .filter(Boolean)
      .join(" / ")
    if (input.action === "uninstall") {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: ${flagList} is only supported for install or update plans, not uninstall.`,
          received: input.action,
          validOptions: ["install", "update"],
          wayOut: `Remove ${flagList} when planning an uninstall.`,
        }),
      }
    }
    const ideCliTool = resolved.tools.find((t) => t.hasIdeCli && t.hasMcp)
    if (!ideCliTool) {
      const supportedTools = catalog.tools.filter((t) => t.hasIdeCli && t.hasMcp).map((t) => t.tool)
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: ${flagList} requested, but none of the planned tools (${resolved.tools.map((t) => t.tool).join(", ")}) supports IDE CLI wiring.`,
          received: resolved.tools.map((t) => t.tool),
          validOptions: supportedTools,
          wayOut: `Include a tool with IDE CLI support (${supportedTools.join(", ")}) or omit ${flagList}.`,
        }),
      }
    }
  }
  const selected =
    input.action === "uninstall"
      ? selectInstalledTools(resolved.tools, deps, env)
      : ({ ok: true, installed: resolved.tools, missing: [] } as const)
  if (!selected.ok) return selected
  const tools = selected.installed
  const preflight = runPreflightChecks(deps)
  const resolvedVersions =
    input.action === "uninstall"
      ? ({ ok: true, versions: [] } as const)
      : resolvePackageVersions(tools, deps, env)
  if (!resolvedVersions.ok) return resolvedVersions
  const isConfigured = deps.isToolConfigured ?? defaultIsToolConfigured
  const unconfigured: ReadonlySet<string> =
    input.action === "uninstall"
      ? new Set()
      : new Set(tools.filter((t) => t.requiresConfigBeforeCheck && !isConfigured(t.binName, env)).map((t) => t.tool))
  const built = buildStepsForAction(input.action, tools, resolvedVersions.versions, {
    ide: input.ide,
    wireMcp,
    approveSettings,
    env,
    unconfigured,
  })
  const toolNames = tools.map((t) => t.tool)
  const packages = tools.map((t) => t.packageName)
  const verifyCommands =
    input.action === "uninstall"
      ? []
      : tools.flatMap((t) =>
          t.verifyCommands
            .filter((cmd) => !unconfigured.has(t.tool) || cmd === `${t.binName} --version`)
            .map((cmd) => ({ tool: t.tool, command: cmd.split(/\s+/).filter(Boolean) })),
        )

  const planHash = computePlanHash({
    action: input.action,
    tools: toolNames,
    packages,
    ...(input.ide ? { ide: input.ide } : {}),
    wireMcp,
    approveSettings,
    steps: built.steps,
    rollbackCommands: built.rollbackCommands,
  })

  const now = (deps.nowMs ?? Date.now)()
  const ttlMs = deps.ttlMs ?? DEFAULT_PLAN_TTL_MS
  const pack: CatalogPack | null = resolved.pack
  const planId = `plan-${new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`

  const plan: ControlPlanePlan = {
    schemaVersion: 1,
    planId,
    planHash,
    action: input.action,
    packSlug: pack ? pack.slug : null,
    tools: toolNames,
    packages,
    ...(input.ide ? { ide: input.ide } : {}),
    wireMcp,
    approveSettings,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    consumed: false,
    preflight,
    steps: built.steps,
    verifyCommands,
    touchedPaths: built.touchedPaths,
    rollbackCommands: built.rollbackCommands,
    requiresReload: built.requiresReload,
    expectedSettingsChanges: tools.some((t) => t.modifiesHomeProxySettings) ? homeProxySettingsPaths(env) : [],
    nextSteps:
      input.action === "uninstall" ? buildRemovalNextSteps(tools, selected.missing, env) : buildNextSteps(tools, unconfigured, env),
  }

  const stateDir = deps.stateDir ?? defaultStateDir(env)
  const dir = plansDirectory(stateDir)
  mkdirSync(dir, { recursive: true })
  const planPath = join(dir, `${planId}.json`)
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8")
  return { ok: true, plan, planPath }
}
