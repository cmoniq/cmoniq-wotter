import { hasSystemdUserBus } from "./config-env.js"
import type { CommandRunner } from "./exec.js"

/** Unit file states that fail persistence checks even if a unit was started manually. */
const UNHEALTHY_UNIT_FILE_STATES = new Set([
  "disabled",
  "masked",
  "masked-runtime",
  "bad",
  "not-found",
])

/** Systemd unit properties queried for the primary configured unit. */
const PRIMARY_UNIT_PROPERTIES = "LoadState,UnitFileState,ActiveState,SubState,Result,Triggers"

/** Systemd unit properties queried for each triggered oneshot/service unit of a timer. */
const TRIGGERED_UNIT_PROPERTIES = "LoadState,ActiveState,SubState,Result,ExecMainStatus"

/** Parse `Key=Value` lines printed by `systemctl --user show`. */
export function parseSystemdProperties(stdout: string): Record<string, string> {
  const props: Record<string, string> = {}
  for (const line of stdout.split("\n")) {
    const eq = line.indexOf("=")
    if (eq <= 0) continue
    props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return props
}

/**
 * Inspect any systemd user unit (e.g. a `.timer`, `.service`, or `.socket`) read-only via
 * `systemctl --user show` without mutating unit state.
 *
 * For `.timer` units (or any unit reporting `Triggers=<unit>`), also inspects each triggered
 * unit so a timer whose last oneshot execution failed is reported as unhealthy.
 */
// connection: outside — systemd
export async function runSystemdUnitHealthCheck(
  unit: string,
  options: {
    readonly cwd: string
    readonly runner: CommandRunner
    readonly timeoutMs: number
    readonly checkSystemdBus: boolean
  },
): Promise<{ readonly ok: boolean; readonly reason: string }> {
  if (options.checkSystemdBus && !hasSystemdUserBus()) {
    return { ok: false, reason: `systemd user session is not active on this host (unit "${unit}")` }
  }

  const primaryRes = await options.runner.run(
    ["systemctl", "--user", "show", "--no-pager", `--property=${PRIMARY_UNIT_PROPERTIES}`, unit],
    { cwd: options.cwd, timeoutMs: options.timeoutMs },
  )
  if (primaryRes.exitCode !== 0) {
    const detail = (primaryRes.stderr || primaryRes.stdout).trim().slice(0, 300)
    return {
      ok: false,
      reason: `systemctl --user show ${unit} exited ${primaryRes.exitCode}${detail ? `: ${detail}` : ""}`,
    }
  }

  const props = parseSystemdProperties(primaryRes.stdout)
  const loadState = props["LoadState"] ?? ""
  const unitFileState = props["UnitFileState"] ?? ""
  const activeState = props["ActiveState"] ?? ""
  const subState = props["SubState"] ?? ""
  const result = props["Result"] ?? ""

  if (loadState !== "loaded") {
    return { ok: false, reason: `systemd unit "${unit}" is not loaded (LoadState=${loadState || "unknown"})` }
  }
  if (UNHEALTHY_UNIT_FILE_STATES.has(unitFileState)) {
    return {
      ok: false,
      reason: `systemd unit "${unit}" is ${unitFileState} (ActiveState=${activeState || "unknown"}; enable the unit so it stays active)`,
    }
  }
  if (activeState !== "active") {
    return {
      ok: false,
      reason: `systemd unit "${unit}" is ${activeState || "unknown"}${subState ? `/${subState}` : ""} (expected active)`,
    }
  }
  if (result && result !== "success") {
    return { ok: false, reason: `systemd unit "${unit}" reported Result=${result}` }
  }

  const triggers = (props["Triggers"] ?? "").split(/\s+/).filter(Boolean)
  const triggeredSummaries: string[] = []
  for (const triggered of triggers) {
    const trigRes = await options.runner.run(
      ["systemctl", "--user", "show", "--no-pager", `--property=${TRIGGERED_UNIT_PROPERTIES}`, triggered],
      { cwd: options.cwd, timeoutMs: options.timeoutMs },
    )
    if (trigRes.exitCode !== 0) {
      const detail = (trigRes.stderr || trigRes.stdout).trim().slice(0, 300)
      return {
        ok: false,
        reason: `systemctl --user show ${triggered} (triggered by ${unit}) exited ${trigRes.exitCode}${detail ? `: ${detail}` : ""}`,
      }
    }
    const tProps = parseSystemdProperties(trigRes.stdout)
    const tLoad = tProps["LoadState"] ?? ""
    const tActive = tProps["ActiveState"] ?? ""
    const tResult = tProps["Result"] ?? ""
    const tExit = tProps["ExecMainStatus"] ?? ""
    if (tLoad !== "loaded") {
      return { ok: false, reason: `triggered unit "${triggered}" of "${unit}" is not loaded (LoadState=${tLoad || "unknown"})` }
    }
    if (tActive === "failed" || (tResult !== "" && tResult !== "success")) {
      return {
        ok: false,
        reason: `triggered unit "${triggered}" of "${unit}" failed (ActiveState=${tActive || "unknown"}, Result=${tResult || "unknown"}${tExit ? `, ExecMainStatus=${tExit}` : ""})`,
      }
    }
    triggeredSummaries.push(`${triggered} (${tResult || tActive || "ok"})`)
  }

  const stateDetail = [subState, unitFileState].filter(Boolean).join(", ")
  const triggerSuffix = triggeredSummaries.length > 0 ? `; triggers ${triggeredSummaries.join(", ")}` : ""
  return {
    ok: true,
    reason: `systemd unit "${unit}" is active${stateDetail ? ` (${stateDetail})` : ""}${triggerSuffix}`,
  }
}
