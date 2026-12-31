/** The `start-daemon` step of a plan: the service of one tool, through its owner (SRQ-WOT-008, SRQ-RZL-015). */
import { homeDir } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { defaultPendingRefreshPath, defaultStateDir } from "./config.js"
import type { ApplyDeps, StepExecutionResult } from "./control-plane-apply.js"
import type { ControlPlaneStep } from "./control-plane-types.js"
import { startDetachedProcess, type CommandRunner } from "./exec.js"
import { readSupervisorCommand } from "./read-machine-state.js"
import { updateServiceTarget } from "./update-service.js"
import { defaultDaemonHealthCheck } from "./user-config.js"

/** A service loads its playbook or its rules before it answers, so its first answer may take some seconds. */
const SERVICE_START_TIMEOUT_MS = 10_000

/** Bring the service of one `start-daemon` step up and wait until it answers at its health address. */
export async function startPlannedService(
  step: ControlPlaneStep,
  deps: ApplyDeps,
  runner: CommandRunner,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly result: StepExecutionResult; readonly nextSteps: readonly string[]; readonly refreshed: boolean }> {
  const healthCheck = (deps.serviceHealthCheck ?? defaultDaemonHealthCheck)(step.tool, env)
  if (healthCheck) connectTo(step.tool, "http", ["rizzstructions", "squirrelevant", "quotapus"])
  const startDetached = deps.startDetached ?? startDetachedProcess
  const restart = readSupervisorCommand(step.tool, "restart", env)
  let started: string | null = null
  const outcome = await updateServiceTarget(
    {
      name: step.tool,
      kind: "service",
      detached: true,
      refreshCommand: step.command,
      ...(restart ? { restartCommand: restart } : {}),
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
  if (ok && outcome.restartedBySupervisor && restart) started = `restarted with ${restart.join(" ")}`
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
          `${step.tool} still runs version ${step.replacesVersion}, because a stop would cut off the sessions that use it now. ${restart ? `Run "${restart.join(" ")}"` : `Stop "${step.command.join(" ")}" and start it again`} when no session needs it.`,
        ]
      : [],
    refreshed: ok && !keepsOldVersion,
  }
}
