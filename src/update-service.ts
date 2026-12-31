import { existsSync, readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { loadedBuildOf, readSystemdUnitPid } from "./build-identity.js"
import {
  readJsonPath,
  runHealthCheck,
  startDetachedProcess,
  type CommandRunner,
  type DetachedStarter,
} from "./exec.js"
import { servicePid } from "./inspect-service.js"
import type { InspectDeps } from "./inspect-targets.js"
import { resolveRecordedUnit } from "./resolve-recorded-unit.js"
import { clearDeferredService, isProcessAlive, recordDeferredService } from "./state-lock.js"
import type { ServiceTarget, WotterConfig } from "./types.js"

const DEFAULT_POST_RESTART_DELAY_MS = 500

/** Outcome of refreshing a single service target. */
export interface ServiceUpdateOutcome {
  readonly status: "updated" | "deferred" | "failed"
  readonly observed: string | null
  readonly reason: string
  /** True when the one-shot fallback restart command ran during this update attempt. */
  readonly fallbackRestarted?: boolean
  /** True when the supervisor of the service restarted it. */
  readonly restartedBySupervisor?: boolean
}

/** Optional runtime controls for updating a single service target. */
export interface ServiceUpdateOptions {
  /** ISO-8601 timestamp for deterministic deferral wait recording. */
  readonly nowIso?: string
  /** True when this desired identity already attempted its one-shot fallback restart. */
  readonly alreadyFallbackRestarted?: boolean
  /** Injectable detached process launcher for User Mode daemon supervision. */
  readonly startDetached?: DetachedStarter
  /** True when wotter previously applied an earlier identity for this service target. */
  readonly alreadyApplied?: boolean
}

interface BusyCheckResult {
  readonly reason: string
  readonly blockers: readonly string[]
  readonly unreadable: boolean
}

function blockerLabelsFromArray(items: readonly unknown[]): string[] {
  return items.map((item) => {
    if (typeof item === "string") return item
    if (typeof item === "object" && item !== null && "id" in item && typeof (item as { id?: unknown }).id === "string") {
      return (item as { id: string }).id
    }
    return JSON.stringify(item)
  })
}

/** Check whether a service target is currently busy and must defer restart. */
// connection: outside — the commands and the addresses of a target in the settings of wotter
async function checkServiceBusy(
  target: ServiceTarget,
  repoRoot: string,
  runner: CommandRunner,
  readUnitPid: (unit: string) => { active: boolean; pid: number },
): Promise<BusyCheckResult | null> {
  const busy = target.busyCheck
  if (!busy) return null

  const jsonField = busy.jsonEmptyArrayField ?? busy.jsonEmptyObjectField
  if (busy.command && jsonField) {
    const res = await runner.run(busy.command, { cwd: repoRoot })
    if (res.exitCode !== 0) {
      return {
        reason: `busy-check command failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 200)}`,
        blockers: [],
        unreadable: true,
      }
    }
    try {
      const parsed = JSON.parse(res.stdout) as unknown
      const value = readJsonPath(parsed, jsonField)
      if (busy.jsonEmptyArrayField) {
        if (!Array.isArray(value)) {
          return {
            reason: `service "${target.name}" busy-check field "${jsonField}" is not a JSON array`,
            blockers: [],
            unreadable: true,
          }
        }
        if (value.length > 0) {
          const blockers = blockerLabelsFromArray(value)
          return {
            reason: `service "${target.name}" is busy (${jsonField} is non-empty: ${blockers.join(", ")})`,
            blockers,
            unreadable: false,
          }
        }
      } else {
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          return {
            reason: `service "${target.name}" busy-check field "${jsonField}" is not a JSON object`,
            blockers: [],
            unreadable: true,
          }
        }
        const blockers = Object.keys(value as Record<string, unknown>).sort()
        if (blockers.length > 0) {
          return {
            reason: `service "${target.name}" is busy (${jsonField} has ${blockers.length} active entry/entries: ${blockers.join(", ")})`,
            blockers,
            unreadable: false,
          }
        }
      }
    } catch {
      return {
        reason: `service "${target.name}" busy-check output could not be parsed as JSON`,
        blockers: [],
        unreadable: true,
      }
    }
  }

  if (busy.exitNonZeroWhenBusyCommand) {
    const res = await runner.run(busy.exitNonZeroWhenBusyCommand, { cwd: repoRoot })
    if (res.exitCode !== 0) {
      return {
        reason: (res.stderr || res.stdout).trim().slice(0, 200) || `service "${target.name}" reported busy`,
        blockers: [],
        unreadable: false,
      }
    }
  }

  if (busy.checkUnitChildren && target.unit) {
    try {
      if (readFileSync("/proc/self/cgroup", "utf8").includes(`/${target.unit}.service`)) {
        return {
          reason: `running inside ${target.unit}.service; deferring restart`,
          blockers: [],
          unreadable: false,
        }
      }
    } catch {
      /* ignore when /proc/self/cgroup unavailable */
    }
    const { pid } = readUnitPid(target.unit)
    if (pid > 0) {
      try {
        const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim()
        if (children.length > 0) {
          const childPids = children.split(/\s+/).filter(Boolean).map((p) => `pid:${p}`)
          return {
            reason: `unit "${target.unit}" (PID ${pid}) has active child processes`,
            blockers: childPids,
            unreadable: false,
          }
        }
      } catch {
        /* process has no children file or exited */
      }
    }
  }
  return null
}

/** Refresh a service target (systemd restart or command reload), verify health and loaded build identity. */
// connection: outside — the commands and the addresses of a target in the settings of wotter
export async function updateServiceTarget(
  configured: ServiceTarget,
  desiredIdentity: string | null,
  config: WotterConfig,
  runner: CommandRunner,
  inspectDeps: InspectDeps,
  fetchImpl?: typeof fetch,
  expectedBuild: string | null = desiredIdentity,
  options: ServiceUpdateOptions = {},
): Promise<ServiceUpdateOutcome> {
  const { target, refusal } = resolveRecordedUnit(configured, inspectDeps.env ?? process.env)
  if (refusal) return { status: "failed", observed: null, reason: refusal }
  const readUnitPid = inspectDeps.readUnitPid ?? readSystemdUnitPid
  const readLoadedBuild = inspectDeps.readLoadedBuild ?? loadedBuildOf

  if (target.packageDir && !expectedBuild) {
    return { status: "failed", observed: null, reason: "cannot verify service without an expected build identity" }
  }

  if (target.preCheckCommand) {
    const pre = await runner.run(target.preCheckCommand, { cwd: config.repoRoot })
    if (pre.exitCode !== 0) {
      const detail = (pre.stderr || pre.stdout).trim().slice(0, 300)
      return { status: "failed", observed: null, reason: `pre-check failed: ${detail}` }
    }
  }

  const unitBefore = target.unit ? readUnitPid(target.unit) : null
  const isRunning = unitBefore ? unitBefore.active && unitBefore.pid > 0 : (!target.packageDir || servicePid(target, config.repoRoot, readUnitPid) > 0)
  if (isRunning) {
    const busy = await checkServiceBusy(target, config.repoRoot, runner, readUnitPid)
    if (busy !== null) {
      recordDeferredService(config.pendingRefreshFile, target.name, {
        blockers: busy.blockers,
        reason: busy.reason,
        nowIso: options.nowIso,
      })
      return { status: "deferred", observed: null, reason: busy.reason }
    }
  }

  let restartedBySupervisor = false
  let pidBefore = 0
  if (target.unit) {
    pidBefore = unitBefore?.active ? unitBefore.pid : 0
    const verb = pidBefore <= 0 ? "start" : "restart"
    const restartRes = await runner.run(["systemctl", "--user", verb, target.unit], { cwd: config.repoRoot })
    if (restartRes.exitCode !== 0) {
      const detail = (restartRes.stderr || restartRes.stdout).trim().slice(0, 300)
      return { status: "failed", observed: null, reason: `systemctl ${verb} ${target.unit} failed: ${detail}` }
    }
    const waitMs = target.postRestartDelayMs ?? DEFAULT_POST_RESTART_DELAY_MS
    if (waitMs > 0) await delay(waitMs)
    const after = readUnitPid(target.unit)
    if (!after.active || after.pid <= 0 || (pidBefore > 0 && after.pid === pidBefore)) {
      return { status: "failed", observed: null, reason: `unit "${target.unit}" did not start a new active PID` }
    }
  } else if (target.refreshCommand) {
    if (target.detached) {
      const env = inspectDeps.env ?? process.env
      const preHealth = target.healthCheck
        ? await runHealthCheck(target.healthCheck, { cwd: config.repoRoot, runner, fetchImpl, singleAttempt: true })
        : { ok: false, reason: "" }
      let shouldStart = !preHealth.ok
      if (preHealth.ok && options.alreadyApplied && target.healthCheck?.serviceAddressFile && existsSync(target.healthCheck.serviceAddressFile)) {
        try {
          const parsed = JSON.parse(readFileSync(target.healthCheck.serviceAddressFile, "utf8")) as { pid?: unknown }
          if (typeof parsed.pid === "number" && parsed.pid > 0 && parsed.pid !== process.pid && isProcessAlive(parsed.pid)) {
            restartedBySupervisor = target.restartCommand !== undefined
            if (!restartedBySupervisor) {
              try { process.kill(parsed.pid, "SIGTERM") } catch { /* exited */ }
              const stopDeadline = Date.now() + 3000
              while (isProcessAlive(parsed.pid) && Date.now() < stopDeadline) await delay(50)
              shouldStart = !isProcessAlive(parsed.pid)
            }
          }
        } catch {
          /* ignore unreadable address file */
        }
      }
      if (restartedBySupervisor && target.restartCommand) {
        const restartRes = await runner.run(target.restartCommand, { cwd: config.repoRoot })
        if (restartRes.exitCode !== 0) {
          const detail = (restartRes.stderr || restartRes.stdout).trim().slice(0, 300)
          return { status: "failed", observed: null, reason: `${target.restartCommand.join(" ")} failed: ${detail}` }
        }
      }
      if (shouldStart) {
        const starter = options.startDetached ?? startDetachedProcess
        const startRes = await starter(target.refreshCommand, env)
        if (!startRes.ok) {
          return { status: "failed", observed: null, reason: `detached start failed: ${startRes.detail}` }
        }
      }
    } else {
      const refreshRes = await runner.run(target.refreshCommand, { cwd: config.repoRoot })
      if (refreshRes.exitCode !== 0) {
        const detail = (refreshRes.stderr || refreshRes.stdout).trim().slice(0, 300)
        return { status: "failed", observed: null, reason: `refresh command failed: ${detail}` }
      }
    }
  }

  let recoveredViaFallbackRestart = false
  if (target.healthCheck) {
    const health = await runHealthCheck(target.healthCheck, { cwd: config.repoRoot, runner, fetchImpl })
    if (!health.ok) {
      if (!target.fallbackRestartCommand || options.alreadyFallbackRestarted) {
        clearDeferredService(config.pendingRefreshFile, target.name)
        return { status: "failed", observed: null, reason: `health check failed: ${health.reason}` }
      }
      // Re-read busy state directly before restarting so a session that started during reload is never interrupted.
      const preRestartBusy = await checkServiceBusy(target, config.repoRoot, runner, readUnitPid)
      if (preRestartBusy !== null) {
        if (preRestartBusy.unreadable) {
          clearDeferredService(config.pendingRefreshFile, target.name)
          return {
            status: "failed",
            observed: null,
            reason: `health check failed: ${health.reason}; skipped fallback restart because busy check could not be read (${preRestartBusy.reason})`,
          }
        }
        recordDeferredService(config.pendingRefreshFile, target.name, {
          blockers: preRestartBusy.blockers,
          reason: preRestartBusy.reason,
          nowIso: options.nowIso,
        })
        return {
          status: "deferred",
          observed: null,
          reason: `health check failed (${health.reason}); skipped fallback restart while ${preRestartBusy.reason}`,
        }
      }
      const fallbackRes = await runner.run(target.fallbackRestartCommand, { cwd: config.repoRoot })
      if (fallbackRes.exitCode !== 0) {
        clearDeferredService(config.pendingRefreshFile, target.name)
        const detail = (fallbackRes.stderr || fallbackRes.stdout).trim().slice(0, 300)
        return {
          status: "failed",
          observed: null,
          fallbackRestarted: true,
          reason: `fallback restart failed: ${detail}`,
        }
      }
      const afterRestart = await runHealthCheck(target.healthCheck, { cwd: config.repoRoot, runner, fetchImpl })
      if (!afterRestart.ok) {
        clearDeferredService(config.pendingRefreshFile, target.name)
        return {
          status: "failed",
          observed: null,
          fallbackRestarted: true,
          reason: `health check failed after fallback restart: ${afterRestart.reason}`,
        }
      }
      recoveredViaFallbackRestart = true
    }
  }

  if (target.packageDir) {
    const pid = servicePid(target, config.repoRoot, readUnitPid)
    if (pid <= 0) {
      return {
        status: "failed",
        observed: null,
        ...(recoveredViaFallbackRestart ? { fallbackRestarted: true } : {}),
        reason: `no PID to verify after refreshing "${target.name}"`,
      }
    }
    const loaded = readLoadedBuild(pid)
    if (!loaded || loaded.replacedAfterStart || loaded.identity !== expectedBuild) {
      return {
        status: "failed",
        observed: loaded?.identity ?? null,
        ...(recoveredViaFallbackRestart ? { fallbackRestarted: true } : {}),
        reason: `PID ${pid} did not load expected build ${expectedBuild} (observed ${loaded?.identity ?? "none"})`,
      }
    }
  }

  clearDeferredService(config.pendingRefreshFile, target.name)
  return {
    status: "updated",
    observed: desiredIdentity,
    ...(restartedBySupervisor ? { restartedBySupervisor } : {}),
    reason: recoveredViaFallbackRestart
      ? `restarted idle service "${target.name}" after post-refresh health check failure`
      : `refreshed service "${target.name}"`,
  }
}
