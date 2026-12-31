/**
 * Plan-gated control-plane executor (SRQ-WOT-008, SRQ-WOT-009).
 *
 * Executes ONLY unexpired, unconsumed, hash-verified plans created by `createControlPlanePlan`
 * under a single-flight lock, and verifies post-install health + editor SHA-256 preservation.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { isOtherCatalogTool } from "./catalog-tools.js"
import { defaultStateDir } from "./config.js"
import {
  canonicalEditorPathKey,
  computePlanHash,
  envWithNpmPrefixBin,
  hashFileOrNull,
  plansDirectory,
  type ControlPlanePlan,
  type ControlPlaneStep,
  type PlanAction,
  type PlanStepKind,
} from "./control-plane-types.js"
import { defaultCommandRunner, type CommandRunner, type DetachedStarter, type ExecResult } from "./exec.js"
import { describeInitNextSteps, readInitNextSteps, type InitNextStep } from "./init-next-steps.js"
import { userModeServiceIdentity, userModeServiceTargetName } from "./inspect-service.js"
import { nameReloadSteps } from "./name-reload-steps.js"
import { readWarnings } from "./read-warnings.js"
import { formatRefusal } from "./refusal.js"
import { startPlannedService } from "./start-planned-service.js"
import { acquireSingleFlightLock, readWotterState, writeWotterState } from "./state-lock.js"
import type { ServiceHealthCheck } from "./types.js"

const ALLOWED_STEP_KINDS: ReadonlySet<PlanStepKind> = new Set([
  "npm-prefix-setup",
  "npm-install",
  "npm-update",
  "npm-uninstall",
  "tool-init",
  "tool-update",
  "rizzstructions-adopt",
  "start-daemon",
  "ide-mcp-wire",
  "ide-settings-approve",
  "tool-uninstall",
])

/** Result of one executed plan step. */
export interface StepExecutionResult {
  readonly kind: PlanStepKind
  readonly tool: string
  readonly command: readonly string[]
  readonly ok: boolean
  readonly exitCode: number
  readonly detail: string
}

/** Result of one post-apply read-only verification check. */
export interface VerifyCheckResult {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
}

/** One warning that a command of a Cmoniq tool wrote. */
export interface ToolWarning {
  readonly tool: string
  readonly text: string
}

/** Result returned by `applyControlPlanePlan`. */
export type ApplyPlanResult =
  | {
      readonly ok: boolean
      readonly refused?: false
      readonly planId: string
      readonly planHash: string
      readonly action: PlanAction
      readonly tools: readonly string[]
      readonly stepResults: readonly StepExecutionResult[]
      readonly verification: readonly VerifyCheckResult[]
      readonly reloadInstructions: readonly string[]
      readonly smokeCheck: string
      readonly rollbackCommands: readonly string[]
      readonly nextSteps: readonly string[]
      /** What the commands of the Cmoniq tools warned about, although they succeeded. */
      readonly warnings: readonly ToolWarning[]
    }
  | {
      readonly ok: false
      readonly refused: true
      readonly reason: string
    }

/** Injectable dependencies for deterministic hermetic `apply` tests. */
export interface ApplyDeps {
  readonly env?: NodeJS.ProcessEnv
  readonly stateDir?: string
  /** The directory in which the operator runs `wotter apply`. */
  readonly cwd?: string
  readonly nowMs?: () => number
  readonly runner?: CommandRunner
  readonly startDetached?: DetachedStarter
  /** Where a tool's service answers; `null` when it has no health address. */
  readonly serviceHealthCheck?: (tool: string, env: NodeJS.ProcessEnv) => ServiceHealthCheck | null
}

function validateSafePlanId(planId: string): boolean {
  return /^[a-zA-Z0-9_-]{4,80}$/.test(planId)
}

function plannedVersionForTool(plan: ControlPlanePlan, tool: string): string | null {
  const index = plan.tools.indexOf(tool)
  if (index < 0) return null
  const packageName = plan.packages[index]
  if (!packageName) return null
  return plan.packageVersions.find((entry) => entry.packageName === packageName)?.version ?? null
}

function recordAppliedServices(stateDir: string, plan: ControlPlanePlan, tools: readonly string[]): void {
  if (tools.length === 0) return
  const state = readWotterState(stateDir)
  let changed = false
  for (const tool of tools) {
    const version = plannedVersionForTool(plan, tool)
    if (version === null) continue
    const targetName = userModeServiceTargetName(tool)
    state.appliedIdentity[targetName] = userModeServiceIdentity(tool, version)
    delete state.failures[targetName]
    changed = true
  }
  if (changed) writeWotterState(stateDir, state)
}

function loadValidatedPlan(
  planId: string,
  stateDir: string,
  expectedHash: string | undefined,
  requireHash: boolean,
  nowMs: number,
): { readonly ok: true; readonly plan: ControlPlanePlan; readonly planPath: string } | { readonly ok: false; readonly reason: string } {
    if (!validateSafePlanId(planId)) {
      return { ok: false, reason: formatRefusal({ verdict: `REFUSED: invalid planId "${planId}".`, received: planId, wayOut: 'Generate a plan first via "wotter plan <install|update|uninstall> <pack>" and pass its planId.' }) }
    }
    const planPath = join(plansDirectory(stateDir), `${planId}.json`)
    if (!existsSync(planPath)) {
      return { ok: false, reason: formatRefusal({ verdict: `REFUSED: plan "${planId}" was not found.`, received: planId, wayOut: 'Run "wotter plan <install|update|uninstall> <pack>" to generate a fresh plan.' }) }
    }

  let plan: ControlPlanePlan
  try {
    plan = JSON.parse(readFileSync(planPath, "utf8")) as ControlPlanePlan
  } catch (err) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: plan "${planId}" is unreadable or malformed JSON.`,
        received: err instanceof Error ? err.message : String(err),
        wayOut: 'Generate a fresh plan via "wotter plan ...".',
      }),
    }
  }

  if (plan.consumed) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: plan "${planId}" was already applied and cannot be replayed.`,
        received: planId,
        wayOut: 'Generate a fresh plan via "wotter plan ..." if you want to run again.',
      }),
    }
  }

  const expiresMs = Date.parse(plan.expiresAt)
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: plan "${planId}" expired at ${plan.expiresAt}.`,
        received: plan.expiresAt,
        wayOut: 'Generate a fresh plan via "wotter plan ..." before applying.',
      }),
    }
  }

  const recomputed = computePlanHash({
    action: plan.action,
    tools: plan.tools,
    packages: plan.packages,
    ...(plan.ide ? { ide: plan.ide } : {}),
    wireMcp: plan.wireMcp,
    approveSettings: plan.approveSettings,
    steps: plan.steps,
    rollbackCommands: plan.rollbackCommands,
  })
  if (recomputed !== plan.planHash) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: plan "${planId}" failed integrity check (persisted hash mismatch).`,
        received: plan.planHash,
        wayOut: 'Discard the tampered plan file and generate a fresh plan via "wotter plan ...".',
      }),
    }
  }

  if (requireHash && (!expectedHash || expectedHash.trim().length === 0)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "planHash" is required to apply plan "${planId}".`,
        received: expectedHash,
        wayOut: `Pass the exact planHash returned by wotter_plan ("${plan.planHash}").`,
      }),
    }
  }
  if (expectedHash !== undefined && expectedHash !== plan.planHash) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: planHash mismatch for "${planId}".`,
        received: expectedHash,
        wayOut: `Pass the exact planHash "${plan.planHash}" returned by wotter plan, or create a new plan.`,
      }),
    }
  }

  for (const step of plan.steps) {
    if (!ALLOWED_STEP_KINDS.has(step.kind)) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: plan "${planId}" contains disallowed step kind "${String(step.kind)}".`,
          received: step.kind,
          wayOut: "Generate a fresh plan through wotter plan.",
        }),
      }
    }
  }

  if (!plan.preflight.ok) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: preflight checks failed for plan "${planId}".`,
        received: plan.preflight.blockers.join("; "),
        wayOut: "Resolve the preflight blockers above and generate a fresh plan.",
      }),
    }
  }

  return { ok: true, plan, planPath }
}

/** Verify and execute a previously planned control-plane operation under a single-flight lock. */
export async function applyControlPlanePlan(
  input: { readonly planId: string; readonly expectedHash?: string; readonly requireHash?: boolean },
  deps: ApplyDeps = {},
): Promise<ApplyPlanResult> {
  const env = deps.env ?? process.env
  const stateDir = deps.stateDir ?? defaultStateDir(env)
  const nowMs = (deps.nowMs ?? Date.now)()

  const lock = acquireSingleFlightLock(stateDir)
  if (!lock) {
    return {
      ok: false,
      refused: true,
      reason: formatRefusal({
        verdict: "REFUSED: another wotter operation holds the single-flight lock.",
        wayOut: "Wait for the active operation to finish and retry.",
      }),
    }
  }

  const runner = deps.runner ?? defaultCommandRunner
  const stepResults: StepExecutionResult[] = []
  const initNextSteps: InitNextStep[] = []
  const serviceNextSteps: string[] = []
  const warnings: ToolWarning[] = []
  let execEnv: NodeJS.ProcessEnv = env
  const runToolCommand = async (tool: string, command: readonly string[]): Promise<ExecResult> => {
    const res = await runner.run(command, { env: execEnv })
    if (isOtherCatalogTool(command[0])) connectTo(command[0], "cli")
    // The stderr of a command that failed is in the result of its step already.
    const texts = res.exitCode === 0 && command[0] !== "npm" ? readWarnings(res.stderr) : []
    for (const text of texts) {
      if (!warnings.some((known) => known.tool === tool && known.text === text)) warnings.push({ tool, text })
    }
    return res
  }

  try {
    const loaded = loadValidatedPlan(input.planId, stateDir, input.expectedHash, Boolean(input.requireHash), nowMs)
    if (!loaded.ok) return { ok: false, refused: true, reason: loaded.reason }
    const { plan, planPath } = loaded

    // Mark consumed atomically before executing any mutating step so crashes or races can never replay side effects.
    const tmpPlanPath = `${planPath}.${process.pid}.tmp`
    writeFileSync(tmpPlanPath, `${JSON.stringify({ ...plan, consumed: true }, null, 2)}\n`, "utf8")
    renameSync(tmpPlanPath, planPath)

    let failed = false
    const refreshedServices: string[] = []
    for (const step of plan.steps) {
      if (step.kind === "start-daemon") {
        const service = await startPlannedService(step, deps, runner, execEnv)
        stepResults.push(service.result)
        serviceNextSteps.push(...service.nextSteps)
        if (service.refreshed) refreshedServices.push(step.tool)
        if (!service.result.ok) { failed = true; break }
        continue
      }
      if (step.kind === "npm-prefix-setup" && step.command[4]) {
        mkdirSync(step.command[4], { recursive: true })
      }
      const res = await runToolCommand(step.tool, step.command)
      const ok = res.exitCode === 0
      if (ok && step.kind === "npm-prefix-setup" && step.command[4]) {
        execEnv = envWithNpmPrefixBin(execEnv, step.command[4])
      }
      const isInitialized = ok && step.kind === "tool-init"
      if (isInitialized) initNextSteps.push(...readInitNextSteps(res.stdout))
      // The JSON of an `init` is read above; the start of it would tell a reader nothing.
      const output = isInitialized ? "" : ok ? res.stdout : res.stderr || res.stdout
      stepResults.push({
        kind: step.kind,
        tool: step.tool,
        command: step.command,
        ok,
        exitCode: res.exitCode,
        detail: output.trim().slice(0, 300) || (ok ? "ok" : `exit ${res.exitCode}`),
      })
      if (!ok) { failed = true; break }
    }
    recordAppliedServices(stateDir, plan, refreshedServices)

    const executedSettingsApprove = stepResults.some((s) => s.kind === "ide-settings-approve")
    const verification: VerifyCheckResult[] = []
    if (!failed) {
      for (const check of plan.verifyCommands) {
        const res = await runToolCommand(check.tool, check.command)
        verification.push({
          name: `${check.tool}: ${check.command.join(" ")}`,
          ok: res.exitCode === 0,
          detail: (res.exitCode === 0 ? res.stdout : res.stderr || res.stdout).trim().slice(0, 240) || `exit ${res.exitCode}`,
        })
      }
      if (!executedSettingsApprove) {
        const expectedSettingsKeys = new Set(
          plan.expectedSettingsChanges.map((filePath) => canonicalEditorPathKey(filePath)),
        )
        for (const base of plan.preflight.editorBaselines) {
          if (expectedSettingsKeys.has(canonicalEditorPathKey(base.path))) continue
          const currentHash = hashFileOrNull(base.path)
          const unchanged = currentHash === base.sha256
          verification.push({
            name: `editor-preserved: ${base.path}`,
            ok: unchanged,
            detail: unchanged ? "unchanged byte-for-byte" : `hash changed (${base.sha256 ?? "absent"} -> ${currentHash ?? "absent"})`,
          })
        }
      }
    }

    const allOk = !failed && verification.every((v) => v.ok)
    const smokeCheck = plan.tools.includes("rattorney")
      ? "After the reload, send a small coding prompt and verify Four-Ears Request Reading fires automatically (or run `wotter doctor --json`)."
      : "Run `wotter status --json` or `wotter doctor --json` to verify installed tools and health."

    return {
      ok: allOk,
      planId: plan.planId,
      planHash: plan.planHash,
      action: plan.action,
      tools: plan.tools,
      stepResults,
      verification,
      reloadInstructions: nameReloadSteps(plan, env),
      smokeCheck,
      rollbackCommands: plan.rollbackCommands,
      nextSteps: [...describeInitNextSteps(initNextSteps, deps.cwd ?? process.cwd(), env), ...plan.nextSteps, ...serviceNextSteps],
      warnings,
    }
  } finally {
    lock.release()
  }
}
