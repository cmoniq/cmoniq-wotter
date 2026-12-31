/**
 * CLI renderers and command dispatch for User Mode control-plane commands:
 * `discover`, `plan`, `apply`, `install`, `uninstall <pack>`, and `toggle` (SRQ-WOT-008).
 */
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { applyControlPlanePlan, type ApplyDeps, type ApplyPlanResult } from "./control-plane-apply.js"
import { runControlPlaneToggle } from "./control-plane-toggle.js"
import {
  createControlPlanePlan,
  PLAN_ACTIONS,
  type ControlPlanePlan,
  type PlanAction,
  type PlanDeps,
} from "./control-plane-plan.js"
import { formatRefusal } from "./refusal.js"
import { discoverCmoniq, loadBundledCatalog, type DiscoverResult } from "./user-catalog.js"

/** Text renderer for `wotter discover`. */
export function renderDiscoverText(result: DiscoverResult): string {
  const lines: string[] = [
    result.problem ? `Problem: ${result.problem}` : "Cmoniq Free Packs (local, Apache-2.0)",
    `Recommended pack: ${result.recommendedPack.slug} (${result.recommendedPack.tools.join(" + ")}) — ${result.recommendedPack.title}`,
    "",
    "Packs:",
    ...result.packs.map((p) => `  ${p.slug.padEnd(11)} ${p.tools.join(", ").padEnd(36)} ${p.title}`),
    "",
    `Next step: ${result.nextStep}`,
  ]
  return `${lines.join("\n")}\n`
}

/** Text renderer for `wotter plan`. */
export function renderPlanText(plan: ControlPlanePlan): string {
  const lines: string[] = [
    `Plan: ${plan.planId} (hash=${plan.planHash})`,
    `Action: ${plan.action} · Tools: ${plan.tools.join(", ")} · Expires: ${plan.expiresAt}`,
    `Preflight: ${plan.preflight.ok ? "ok" : `BLOCKED (${plan.preflight.blockers.join("; ")})`}`,
  ]
  if (plan.packageVersions.length > 0) {
    lines.push(
      `Versions: ${plan.packageVersions.map((v) => `${v.packageName}@${v.version} (${v.source})`).join(", ")}`,
    )
  }
  lines.push(
    "",
    "Steps:",
    ...plan.steps.map((s, idx) => `  ${idx + 1}. ${s.summary}\n     $ ${s.command.join(" ")}`),
    "",
    "Files and folders this plan may change:",
    ...plan.touchedPaths.map((path) => `  - ${path}`),
    "",
    "Rollback:",
    ...plan.rollbackCommands.map((cmd) => `  - ${cmd}`),
    ...(plan.nextSteps.length > 0 ? ["", "Afterwards:", ...plan.nextSteps.map((line) => `  - ${line}`)] : []),
    "",
    `Apply with: wotter apply ${plan.planId} --hash ${plan.planHash}`,
  )
  return `${lines.join("\n")}\n`
}

/** Text renderer for `wotter apply`. */
export function renderApplyText(result: Extract<ApplyPlanResult, { readonly refused?: false }>): string {
  const lines: string[] = [
    `Apply ${result.planId}: ${result.ok ? "OK" : "FAILED"} (${result.action} ${result.tools.join(", ")})`,
    ...result.stepResults.map((s) => `  [${s.ok ? "ok" : "FAIL"}] ${s.command.join(" ")} (${s.detail})`),
  ]
  if (result.verification.length > 0) {
    lines.push("Verification:")
    for (const check of result.verification) {
      lines.push(`  [${check.ok ? "ok" : "FAIL"}] ${check.name} (${check.detail})`)
    }
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings:")
    for (const { tool, text } of result.warnings) lines.push(`  - ${tool}: ${text.replaceAll("\n", "\n  ")}`)
  }
  if (result.reloadInstructions.length > 0) {
    lines.push("Reload to activate:")
    for (const line of result.reloadInstructions) lines.push(`  - ${line}`)
  }
  if (!result.ok) {
    lines.push("Nothing was rolled back. To undo, run:")
    for (const cmd of result.rollbackCommands) lines.push(`  - ${cmd}`)
  }
  if (result.nextSteps.length > 0) {
    lines.push("Still to do or to know:")
    for (const line of result.nextSteps) lines.push(`  - ${line}`)
  }
  lines.push(`Smoke check: ${result.smokeCheck}`)
  return `${lines.join("\n")}\n`
}

/** Execute `wotter discover [problem]`. */
export function handleDiscoverCommand(options: {
  readonly problem?: string
  readonly json: boolean
  readonly out: (text: string) => void
}): number {
  const catalog = loadBundledCatalog()
  const result = discoverCmoniq(catalog, options.problem)
  options.out(options.json ? `${JSON.stringify(result, null, 2)}\n` : renderDiscoverText(result))
  return 0
}

/** Execute `wotter plan <install|update|uninstall> [targets...]`. */
export function handlePlanCommand(
  options: {
    readonly positionals: readonly string[]
    readonly ide?: AgenticIde
    readonly wireMcp: boolean
    readonly approveSettings: boolean
    readonly newest: boolean
    readonly json: boolean
    readonly out: (text: string) => void
    readonly err: (text: string) => void
  },
  deps: PlanDeps = {},
): number {
  const [rawAction, ...targets] = options.positionals
  if (!rawAction || !(PLAN_ACTIONS as readonly string[]).includes(rawAction)) {
    options.err(
      `${formatRefusal({
        verdict: `REFUSED: "wotter plan" requires an action (${PLAN_ACTIONS.join(", ")}).`,
        received: rawAction,
        validOptions: PLAN_ACTIONS,
        wayOut: 'Example: "wotter plan install core" or "wotter plan update".',
      })}\n`,
    )
    return 2
  }

  const created = createControlPlanePlan(
    {
      action: rawAction as PlanAction,
      targets,
      ...(options.ide ? { ide: options.ide } : {}),
      wireMcp: options.wireMcp,
      approveSettings: options.approveSettings,
      newest: options.newest,
    },
    deps,
  )
  if (!created.ok) {
    options.err(`${created.reason}\n`)
    return 2
  }
  options.out(options.json ? `${JSON.stringify(created.plan, null, 2)}\n` : renderPlanText(created.plan))
  return created.plan.preflight.ok ? 0 : 1
}

/** Execute `wotter apply <planId> [--hash <planHash>]`. */
export async function handleApplyCommand(
  options: {
    readonly positionals: readonly string[]
    readonly hash?: string
    readonly json: boolean
    readonly out: (text: string) => void
    readonly err: (text: string) => void
  },
  deps: ApplyDeps = {},
): Promise<number> {
  const [planId] = options.positionals
  if (!planId || options.positionals.length > 1) {
    options.err(
      `${formatRefusal({
        verdict: 'REFUSED: "wotter apply" requires exactly one <planId>.',
        received: options.positionals,
        wayOut: 'Generate a plan first with "wotter plan install core" and pass its planId.',
      })}\n`,
    )
    return 2
  }
  const result = await applyControlPlanePlan({ planId, ...(options.hash ? { expectedHash: options.hash } : {}) }, deps)
  if (result.refused) {
    options.err(`${result.reason}\n`)
    return 1
  }
  options.out(options.json ? `${JSON.stringify(result, null, 2)}\n` : renderApplyText(result))
  return result.ok ? 0 : 1
}

/** Execute shorthand `wotter install <target...>` or `wotter uninstall <target...>` (plans unless `--yes`). */
export async function handleShorthandPlanApply(
  options: {
    readonly action: "install" | "uninstall"
    readonly targets: readonly string[]
    readonly yes: boolean
    readonly ide?: AgenticIde
    readonly wireMcp: boolean
    readonly approveSettings: boolean
    readonly newest: boolean
    readonly json: boolean
    readonly out: (text: string) => void
    readonly err: (text: string) => void
  },
  planDeps: PlanDeps = {},
  applyDeps: ApplyDeps = {},
): Promise<number> {
  const created = createControlPlanePlan(
    {
      action: options.action,
      targets: options.targets,
      ...(options.ide ? { ide: options.ide } : {}),
      wireMcp: options.wireMcp,
      approveSettings: options.approveSettings,
      newest: options.newest,
    },
    planDeps,
  )
  if (!created.ok) {
    options.err(`${created.reason}\n`)
    return 2
  }
  if (!options.yes) {
    options.out(options.json ? `${JSON.stringify(created.plan, null, 2)}\n` : renderPlanText(created.plan))
    return created.plan.preflight.ok ? 0 : 1
  }
  const applied = await applyControlPlanePlan(
    { planId: created.plan.planId, expectedHash: created.plan.planHash, requireHash: true },
    applyDeps,
  )
  if (applied.refused) {
    options.err(`${applied.reason}\n`)
    return 1
  }
  options.out(options.json ? `${JSON.stringify(applied, null, 2)}\n` : renderApplyText(applied))
  return applied.ok ? 0 : 1
}

/** Execute `wotter toggle enable|disable [--ide <id>] [<tool>]`. */
export function handleToggleCommand(options: {
  readonly positionals: readonly string[]
  readonly ide?: AgenticIde
  readonly json: boolean
  readonly env: NodeJS.ProcessEnv
  readonly out: (text: string) => void
  readonly err: (text: string) => void
}): number {
  const [verb, tool, extra] = options.positionals
  if ((verb !== "enable" && verb !== "disable") || extra !== undefined) {
    options.err(
      `${formatRefusal({
        verdict: `REFUSED: "wotter toggle" requires "enable" or "disable" and at most one tool name.`,
        received: options.positionals,
        validOptions: ["enable", "disable"],
        wayOut: 'Example: "wotter toggle disable --ide codex rattorney".',
      })}\n`,
    )
    return 2
  }
  const result = runControlPlaneToggle({
    enabled: verb === "enable",
    ...(options.ide ? { ide: options.ide } : {}),
    ...(tool ? { tool } : {}),
    env: options.env,
  })
  if (!result.ok) {
    options.err(`${result.reason}\n`)
    return 1
  }
  if (options.json) {
    options.out(`${JSON.stringify(result, null, 2)}\n`)
  } else {
    const scope = [result.tool ?? "all tools", result.ide ? `in ${result.ide}` : "across all IDEs"].join(" ")
    options.out(`${result.enabled ? "Enabled" : "Disabled"} ${scope} (${result.registryPath}).\n`)
  }
  return 0
}
