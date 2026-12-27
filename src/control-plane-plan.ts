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
  PLAN_ACTIONS,
  plansDirectory,
  runPreflightChecks,
  type ControlPlanePlan,
  type ControlPlaneStep,
  type PlanAction,
  type PlanDeps,
  type PlanStepKind,
} from "./control-plane-types.js"
import { formatRefusal } from "./refusal.js"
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

function buildStepsForAction(
  action: PlanAction,
  tools: readonly CatalogTool[],
  options: { readonly ide?: AgenticIde; readonly wireMcp: boolean; readonly approveSettings: boolean; readonly env: NodeJS.ProcessEnv },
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
    const specs = action === "update" ? packages.map((pkg) => `${pkg}@latest`) : packages
    steps.push({
      kind: stepKind,
      tool: tools.map((t) => t.tool).join(","),
      packageName: packages.join(" "),
      command: ["npm", "install", "-g", ...specs],
      summary: `${action === "install" ? "Install" : "Update"} ${packages.join(", ")} globally via npm`,
    })

    for (const t of tools) {
      if (!t.hasInit) continue
      const initArgs =
        t.tool === "rizzstructions"
          ? ["rizzstructions", "init", "--yes", "--packs", "simplicity-first,testing-and-reliability"]
          : [t.binName, "init", "--yes"]
      if (options.ide && (t.tool === "rizzstructions" || t.tool === "rattorney")) {
        initArgs.push("--ide", options.ide)
      }
      steps.push({
        kind: "tool-init",
        tool: t.tool,
        command: initArgs,
        summary: `Initialize ${t.tool} additively without overwriting editor settings`,
      })
    }

    const hasRizz = tools.some((t) => t.tool === "rizzstructions")
    if (hasRizz) {
      for (const t of tools) {
        if (t.tool !== "rizzstructions" && t.hasRizzdeck) {
          steps.push({
            kind: "rizzstructions-adopt",
            tool: t.tool,
            command: ["rizzstructions", "adopt", t.tool],
            summary: `Register ${t.tool}'s rizzdeck under rizzstructions governance`,
          })
        }
      }
      steps.push({
        kind: "start-daemon",
        tool: "rizzstructions",
        command: ["rizzstructions", "serve"],
        summary: "Start rizzstructions serve detached in the background",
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

    const rollbackCommands = [...tools].reverse().map((t) => t.undoCommand)
    const registryPath = cmoniqToolsPath(options.env)
    const cfgRoot = xdgConfigHome(options.env)
    const touchedPaths = [
      registryPath,
      ...tools.map((t) => join(cfgRoot, t.tool)),
      ...(options.wireMcp ? ["~/.claude.json", "~/.gemini/config/mcp_config.json", "~/.codex/config.toml"] : []),
    ]
    return {
      steps,
      rollbackCommands,
      touchedPaths,
      requiresReload: tools.some((t) => t.hasInit || t.hasMcp) || options.wireMcp,
    }
  }

  for (const t of [...tools].reverse()) {
    const tokens = t.undoCommand.split(/\s+/).filter(Boolean)
    if (tokens[0] === "npm") {
      steps.push({
        kind: "npm-uninstall",
        tool: t.tool,
        packageName: t.packageName,
        command: ["npm", "uninstall", "-g", t.packageName],
        summary: `Uninstall global package ${t.packageName}`,
      })
    } else {
      steps.push({
        kind: "tool-uninstall",
        tool: t.tool,
        command: tokens,
        summary: `Unregister ${t.tool} hooks and registry entries (preserving local data)`,
      })
    }
  }
  return {
    steps,
    rollbackCommands: [`wotter plan install ${tools.map((t) => t.tool).join(" ")}`],
    touchedPaths: [cmoniqToolsPath(options.env)],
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
  const preflight = runPreflightChecks(deps)
  const built = buildStepsForAction(input.action, resolved.tools, {
    ide: input.ide,
    wireMcp,
    approveSettings,
    env,
  })
  const toolNames = resolved.tools.map((t) => t.tool)
  const packages = resolved.tools.map((t) => t.packageName)
  const verifyCommands =
    input.action === "uninstall"
      ? []
      : resolved.tools.flatMap((t) =>
          t.verifyCommands.map((cmd) => ({ tool: t.tool, command: cmd.split(/\s+/).filter(Boolean) })),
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
  }

  const stateDir = deps.stateDir ?? defaultStateDir(env)
  const dir = plansDirectory(stateDir)
  mkdirSync(dir, { recursive: true })
  const planPath = join(dir, `${planId}.json`)
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8")
  return { ok: true, plan, planPath }
}
