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
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { defaultStateDir } from "./config.js"
import {
  computePlanHash,
  DEFAULT_PLAN_TTL_MS,
  homeProxySettingsPaths,
  PLAN_ACTIONS,
  plansDirectory,
  runPreflightChecks,
  userNpmGlobalPrefix,
  type ControlPlanePlan,
  type PlanAction,
  type PlanDeps,
} from "./control-plane-types.js"
import { buildStepsForAction } from "./plan-steps.js"
import { buildNextSteps, buildRemovalNextSteps } from "./plan-next-steps.js"
import { defaultIsToolConfigured } from "./read-machine-state.js"
import { formatRefusal } from "./refusal.js"
import { resolvePackageVersions } from "./resolve-package-versions.js"
import { selectInstalledTools } from "./select-installed-tools.js"
import {
  loadBundledCatalog,
  resolveCatalogTargets,
  type CatalogPack,
} from "./user-catalog.js"

export * from "./control-plane-types.js"

/** Input accepted by `createControlPlanePlan`. */
export interface CreatePlanInput {
  readonly action: PlanAction
  readonly targets: readonly string[]
  readonly ide?: AgenticIde
  readonly wireMcp?: boolean
  readonly approveSettings?: boolean
  /** Name the newest published versions instead of the versions of the tested set. */
  readonly newest?: boolean
}

/** Result returned by `createControlPlanePlan`. */
export type CreatePlanResult =
  | { readonly ok: true; readonly plan: ControlPlanePlan; readonly planPath: string }
  | { readonly ok: false; readonly reason: string }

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
  const newest = Boolean(input.newest)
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
    const ideCliTool = resolved.tools.find((t) => t.hasIdeCli)
    if (!ideCliTool) {
      const supportedTools = catalog.tools.filter((t) => t.hasIdeCli).map((t) => t.tool)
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
  const preflight = runPreflightChecks(deps, { allowUserPrefixSetup: input.action !== "uninstall" })
  const userNpmPrefix =
    input.action !== "uninstall" && preflight.npmPrefix !== null && !preflight.npmPrefixWritable
      ? userNpmGlobalPrefix(env)
      : null
  const resolvedVersions =
    input.action === "uninstall"
      ? ({ ok: true, versions: [] } as const)
      : resolvePackageVersions(tools, deps, env, { newest })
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
    ...(userNpmPrefix !== null ? { userNpmPrefix } : {}),
  })
  const toolNames = tools.map((t) => t.tool)
  const packages = tools.map((t) => t.packageName)
  const verifyCommands =
    input.action === "uninstall"
      ? []
      : tools.flatMap((t) => {
          const commands = t.verifyCommands.filter(
            (cmd) => !unconfigured.has(t.tool) || cmd === `${t.binName} --version`,
          )
          // An update plan checks every planned tool with its own doctor (SRQ-WOT-011).
          if (
            input.action === "update" &&
            t.doctorCommand !== null &&
            !unconfigured.has(t.tool) &&
            !commands.includes(t.doctorCommand)
          ) {
            commands.push(t.doctorCommand)
          }
          return commands.map((cmd) => ({ tool: t.tool, command: cmd.split(/\s+/).filter(Boolean) }))
        })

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
    packageVersions: resolvedVersions.versions.map((v) => ({
      packageName: v.packageName,
      version: v.targetVersion,
      source: v.source,
    })),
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
      input.action === "uninstall"
        ? buildRemovalNextSteps(tools, selected.missing, env)
        : buildNextSteps(tools, unconfigured, env, { ...(userNpmPrefix !== null ? { userNpmPrefix } : {}) }),
  }

  const stateDir = deps.stateDir ?? defaultStateDir(env)
  const dir = plansDirectory(stateDir)
  mkdirSync(dir, { recursive: true })
  const planPath = join(dir, `${planId}.json`)
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8")
  return { ok: true, plan, planPath }
}
