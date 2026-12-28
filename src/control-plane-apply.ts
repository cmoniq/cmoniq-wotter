/**
 * Plan-gated control-plane executor and atomic registry toggle handler (SRQ-WOT-008, SRQ-WOT-009).
 *
 * Executes ONLY unexpired, unconsumed, hash-verified plans created by `createControlPlanePlan`
 * under a single-flight lock, verifies post-install health + editor SHA-256 preservation, and
 * delegates runtime toggles to `@cmoniq/cmoniq-ide-adapter` (`applyToolToggle`).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"
import { defaultPendingRefreshPath, defaultStateDir } from "./config.js"
import {
  computePlanHash,
  hashFileOrNull,
  plansDirectory,
  type ControlPlanePlan,
  type ControlPlaneStep,
  type PlanAction,
  type PlanStepKind,
} from "./control-plane-types.js"
import { defaultCommandRunner, startDetachedProcess, type CommandRunner, type DetachedStarter } from "./exec.js"
import { formatRefusal } from "./refusal.js"
import { acquireSingleFlightLock } from "./state-lock.js"
import type { ServiceHealthCheck } from "./types.js"
import { updateServiceTarget } from "./update-service.js"
import { defaultDaemonHealthCheck } from "./user-config.js"

export { runControlPlaneToggle, type ToggleResult } from "./control-plane-toggle.js"

const ALLOWED_STEP_KINDS: ReadonlySet<PlanStepKind> = new Set([
  "npm-install",
  "npm-update",
  "npm-uninstall",
  "tool-init",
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
  readonly nowMs?: () => number
  readonly runner?: CommandRunner
  readonly startDetached?: DetachedStarter
  /** Where a tool's service answers; `null` when it has no health address. */
  readonly serviceHealthCheck?: (tool: string, env: NodeJS.ProcessEnv) => ServiceHealthCheck | null
}

/** A service loads its playbook or its rules before it answers, so its first answer may take some seconds. */
const SERVICE_START_TIMEOUT_MS = 10_000

/** Bring the service of one `start-daemon` step up and wait until it answers at its health address. */
async function startPlannedService(
  step: ControlPlaneStep,
  deps: ApplyDeps,
  runner: CommandRunner,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly result: StepExecutionResult; readonly nextSteps: readonly string[] }> {
  const healthCheck = (deps.serviceHealthCheck ?? defaultDaemonHealthCheck)(step.tool, env)
  const startDetached = deps.startDetached ?? startDetachedProcess
  let started: string | null = null
  const outcome = await updateServiceTarget(
    {
      name: step.tool,
      kind: "service",
      detached: true,
      refreshCommand: step.command,
      dependsOn: [],
      ...(healthCheck ? { healthCheck: { ...healthCheck, timeoutMs: SERVICE_START_TIMEOUT_MS } } : {}),
    },
    null,
    { repoRoot: homeDir(env), pendingRefreshFile: defaultPendingRefreshPath(env), pollIntervalSeconds: 0, uiPort: 0, stateDir: defaultStateDir(env), targets: [] },
    runner,
    { env },
    undefined,
    null,
    {
      // Only a service that still holds the replaced version is restarted.
      alreadyApplied: step.replacesVersion !== undefined,
      startDetached: async (command, startEnv) => {
        const res = await startDetached(command, startEnv)
        if (res.ok) started = res.detail
        return res
      },
    },
  )
  const ok = outcome.status === "updated"
  const keepsOldVersion = ok && started === null && step.replacesVersion !== undefined
  return {
    result: {
      kind: step.kind,
      tool: step.tool,
      command: step.command,
      ok,
      exitCode: ok ? 0 : 1,
      detail: ok ? (started ?? "already running") : outcome.reason,
    },
    nextSteps: keepsOldVersion
      ? [
          `${step.tool} still runs version ${step.replacesVersion}, because a stop would cut off the sessions that use it now. Stop "${step.command.join(" ")}" and start it again when no session needs it.`,
        ]
      : [],
  }
}

function validateSafePlanId(planId: string): boolean {
  return /^[a-zA-Z0-9_-]{4,80}$/.test(planId)
}

function loadValidatedPlan(
  planId: string,
  stateDir: string,
  expectedHash: string | undefined,
  requireHash: boolean,
  nowMs: number,
): { readonly ok: true; readonly plan: ControlPlanePlan; readonly planPath: string } | { readonly ok: false; readonly reason: string } {
  if (!validateSafePlanId(planId)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: invalid planId "${planId}".`,
        received: planId,
        wayOut: 'Generate a plan first via "wotter plan <install|update|uninstall> <pack>" and pass its planId.',
      }),
    }
  }
  const planPath = join(plansDirectory(stateDir), `${planId}.json`)
  if (!existsSync(planPath)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: plan "${planId}" was not found.`,
        received: planId,
        wayOut: 'Run "wotter plan <install|update|uninstall> <pack>" to generate a fresh plan.',
      }),
    }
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
  const serviceNextSteps: string[] = []

  try {
    const loaded = loadValidatedPlan(input.planId, stateDir, input.expectedHash, Boolean(input.requireHash), nowMs)
    if (!loaded.ok) return { ok: false, refused: true, reason: loaded.reason }
    const { plan, planPath } = loaded

    // Mark consumed atomically before executing any mutating step so crashes or races can never replay side effects.
    const tmpPlanPath = `${planPath}.${process.pid}.tmp`
    writeFileSync(tmpPlanPath, `${JSON.stringify({ ...plan, consumed: true }, null, 2)}\n`, "utf8")
    renameSync(tmpPlanPath, planPath)

    let failed = false
    for (const step of plan.steps) {
      if (step.kind === "start-daemon") {
        const service = await startPlannedService(step, deps, runner, env)
        stepResults.push(service.result)
        serviceNextSteps.push(...service.nextSteps)
        if (!service.result.ok) { failed = true; break }
        continue
      }
      const res = await runner.run(step.command, { env })
      const ok = res.exitCode === 0
      stepResults.push({
        kind: step.kind,
        tool: step.tool,
        command: step.command,
        ok,
        exitCode: res.exitCode,
        detail: (ok ? res.stdout : res.stderr || res.stdout).trim().slice(0, 300) || (ok ? "ok" : `exit ${res.exitCode}`),
      })
      if (!ok) { failed = true; break }
    }

    const executedSettingsApprove = stepResults.some((s) => s.kind === "ide-settings-approve")
    const verification: VerifyCheckResult[] = []
    if (!failed) {
      for (const check of plan.verifyCommands) {
        const res = await runner.run(check.command, { env })
        verification.push({
          name: `${check.tool}: ${check.command.join(" ")}`,
          ok: res.exitCode === 0,
          detail: (res.exitCode === 0 ? res.stdout : res.stderr || res.stdout).trim().slice(0, 240) || `exit ${res.exitCode}`,
        })
      }
      if (!executedSettingsApprove) {
        for (const base of plan.preflight.editorBaselines) {
          if (plan.expectedSettingsChanges.includes(base.path)) continue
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
    const reloadInstructions = plan.requiresReload
      ? [
          "Claude Code / Antigravity / Codex: start a new session (or run /mcp) so new cmoniq-ide-adapter hooks and wired MCP servers load.",
          "OpenCode: run `wotter update opencode` or reload OpenCode to pick up newly registered hooks.",
        ]
      : []
    const smokeCheck = plan.tools.includes("rattorney")
      ? "In your next session, send a small coding prompt and verify Four-Ears Request Reading fires automatically (or run `wotter doctor --json`)."
      : "Run `wotter status --json` or `wotter doctor --json` to verify installed tools and health."

    return {
      ok: allOk,
      planId: plan.planId,
      planHash: plan.planHash,
      action: plan.action,
      tools: plan.tools,
      stepResults,
      verification,
      reloadInstructions,
      smokeCheck,
      rollbackCommands: plan.rollbackCommands,
      nextSteps: [...plan.nextSteps, ...serviceNextSteps],
    }
  } finally {
    lock.release()
  }
}
