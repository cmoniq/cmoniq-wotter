import { execFile, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { isIP } from "node:net"
import { setTimeout as delay } from "node:timers/promises"
import { systemdUserEnv } from "./config-env.js"
import { prepareCommandInvocation } from "./spawn-command.js"
import { isProcessAlive } from "./state-lock.js"
import { runSystemdUnitHealthCheck } from "./systemd-health.js"
import type { ServiceHealthCheck } from "./types.js"

/** Outcome of running a shell-free command. */
export interface ExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  /** True when `execFile` killed the child because it exceeded `timeoutMs`. */
  readonly timedOut?: boolean
  /** Terminating signal reported by Node when a child was killed. */
  readonly signal?: NodeJS.Signals | null
}

/** Injectable command execution interface for runtime and tests. */
export interface CommandRunner {
  run(
    command: readonly string[],
    options?: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv; readonly timeoutMs?: number },
  ): Promise<ExecResult>
}

/** Default timeout for child commands (2 minutes). */
const DEFAULT_TIMEOUT_MS = 120_000

/** Default health probe timeout (5 seconds) and polling interval (250ms). */
const DEFAULT_HEALTH_TIMEOUT_MS = 5_000
const HEALTH_POLL_INTERVAL_MS = 250

/**
 * Minimum spacing (ms) between live HTTP health probes to distinct DNS hostnames.
 * Keeps dual-stack A+AAAA lookup bursts (~16 qps max) below local DNS resolver rate limits
 * (such as AdGuard Home's default 20 qps limit) when many online endpoints are probed at once.
 */
const MIN_DNS_PROBE_SPACING_MS = 125

let nextDnsProbeAtMs = 0

function isDnsHostnameUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, "")
    return host.length > 0 && host !== "localhost" && isIP(host) === 0
  } catch {
    return false
  }
}

async function waitForDnsProbeSlot(rawUrl: string): Promise<void> {
  if (!isDnsHostnameUrl(rawUrl)) return
  const now = Date.now()
  const scheduledAt = Math.max(now, nextDnsProbeAtMs)
  nextDnsProbeAtMs = scheduledAt + MIN_DNS_PROBE_SPACING_MS
  const waitMs = scheduledAt - now
  if (waitMs > 0) await delay(waitMs)
}

/** Injectable detached daemon launcher for control-plane and User Mode service supervision. */
export type DetachedStarter = (
  command: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<{ readonly ok: boolean; readonly detail: string }>

/** Spawn a long-lived daemon command detached in the background without blocking on exit. */
export async function startDetachedProcess(
  command: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  const [exe, ...args] = command
  if (!exe) return { ok: false, detail: "empty daemon command" }
  return new Promise((resolveStart) => {
    let settled = false
    const finish = (res: { readonly ok: boolean; readonly detail: string }) => {
      if (settled) return
      settled = true
      resolveStart(res)
    }
    try {
      const prepared = prepareCommandInvocation(exe, args, { env })
      // connection: callers
      const child = spawn(prepared.command, prepared.args, {
        detached: true,
        stdio: "ignore",
        env,
        windowsVerbatimArguments: prepared.windowsVerbatimArguments,
        windowsHide: prepared.windowsHide,
      })
      child.once("error", (err) => finish({ ok: false, detail: err.message }))
      child.once("exit", (code, signal) => {
        if (code !== 0) finish({ ok: false, detail: `exited early (code=${code ?? "null"}, signal=${signal ?? "null"})` })
      })
      child.unref()
      setTimeout(() => finish({ ok: true, detail: `started detached pid ${child.pid ?? "unknown"}` }), 150)
    } catch (err) {
      finish({ ok: false, detail: err instanceof Error ? err.message : String(err) })
    }
  })
}

function resolveDynamicHealthUrl(
  healthCheck: ServiceHealthCheck,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  if (healthCheck.url) return { ok: true, url: healthCheck.url }
  const addrFile = healthCheck.serviceAddressFile
  if (!addrFile) return { ok: false, reason: "missing health check URL" }
  if (!existsSync(addrFile)) {
    return { ok: false, reason: `service address file not found at ${addrFile}` }
  }
  try {
    const parsed = JSON.parse(readFileSync(addrFile, "utf8")) as { url?: unknown; pid?: unknown }
    if (typeof parsed.url !== "string" || !parsed.url.trim()) {
      return { ok: false, reason: `service address file ${addrFile} has no valid url` }
    }
    if (typeof parsed.pid === "number" && parsed.pid > 0 && !isProcessAlive(parsed.pid)) {
      return { ok: false, reason: `service recorded in ${addrFile} (PID ${parsed.pid}) is not running` }
    }
    const suffix = healthCheck.serviceAddressPath ?? ""
    const combined = `${parsed.url.trim().replace(/\/$/, "")}${suffix}`
    if (!URL.canParse(combined) || !["http:", "https:"].includes(new URL(combined).protocol)) {
      return { ok: false, reason: `service address file ${addrFile} holds non-HTTP URL "${combined}"` }
    }
    return { ok: true, url: combined }
  } catch (err) {
    return { ok: false, reason: `service address file ${addrFile} unreadable: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** Default subprocess command runner using execFile (no shell interpolation). */
export const defaultCommandRunner: CommandRunner = {
  run(command, options = {}) {
    const [file, ...args] = command
    if (!file) {
      return Promise.resolve({ exitCode: 1, stdout: "", stderr: "empty command" })
    }
    return new Promise((resolvePromise) => {
      const baseEnv = options.env ?? process.env
      const effectiveEnv = file === "systemctl" ? systemdUserEnv(baseEnv) : baseEnv
      let prepared
      try {
        prepared = prepareCommandInvocation(file, args, { env: effectiveEnv, cwd: options.cwd })
      } catch (err) {
        resolvePromise({
          exitCode: 1,
          stdout: "",
          stderr: err instanceof Error ? err.message : String(err),
        })
        return
      }
      // connection: callers
      execFile(
        prepared.command,
        prepared.args,
        {
          cwd: options.cwd,
          env: effectiveEnv,
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
          windowsVerbatimArguments: prepared.windowsVerbatimArguments,
          windowsHide: prepared.windowsHide,
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolvePromise({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" })
            return
          }
          const code = typeof error.code === "number" ? error.code : 1
          const timedOut = error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          const signal = typeof error.signal === "string" ? error.signal : null
          resolvePromise({
            exitCode: code,
            stdout: stdout ?? "",
            stderr: stderr || error.message,
            ...(timedOut ? { timedOut: true } : {}),
            ...(signal ? { signal } : {}),
          })
        },
      )
    })
  },
}

/** Read a dot-separated field from a parsed JSON object (e.g. "error.kind" or "status"). */
export function readJsonPath(obj: unknown, pathExpr: string): unknown {
  let current: unknown = obj
  for (const segment of pathExpr.split(".")) {
    if (current === null || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/**
 * Extract a structured failure reason (and optional drill-down command) from a failed health
 * command's JSON stdout so `wotter status` shows what is wrong and what to run next instead of
 * stderr log noise.
 */
function parseHealthCommandFailure(stdout: string): string | undefined {
  const trimmed = stdout.trim()
  if (!trimmed.startsWith("{")) return undefined
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const reason = typeof record["reason"] === "string" ? record["reason"].trim() : ""
    if (reason === "") return undefined
    const wayOut = typeof record["wayOut"] === "string" ? record["wayOut"].trim() : ""
    return wayOut !== "" && !reason.includes(wayOut) ? `${reason}; run: ${wayOut}` : reason
  } catch {
    return undefined
  }
}

/** Execute a configured service health check (HTTP URL probe, CLI command, or systemd user unit). */
export async function runHealthCheck(
  healthCheck: ServiceHealthCheck,
  options: {
    readonly cwd: string
    readonly runner: CommandRunner
    readonly fetchImpl?: typeof fetch
    /** When true, perform one HTTP attempt instead of polling until timeoutMs. */
    readonly singleAttempt?: boolean
  },
): Promise<{ readonly ok: boolean; readonly reason: string }> {
  if (healthCheck.systemdUnit) {
    return runSystemdUnitHealthCheck(healthCheck.systemdUnit, {
      cwd: options.cwd,
      runner: options.runner,
      timeoutMs: healthCheck.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS,
      checkSystemdBus: options.runner === defaultCommandRunner,
    })
  }

  if (healthCheck.command) {
    const timeoutMs = healthCheck.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
    const res = await options.runner.run(healthCheck.command, {
      cwd: options.cwd,
      timeoutMs,
    })
    if (res.exitCode === 0) return { ok: true, reason: "health command succeeded" }
    if (res.timedOut) {
      const sig = res.signal ? ` (${res.signal})` : ""
      return { ok: false, reason: `health command timed out after ${timeoutMs}ms${sig}: ${healthCheck.command.join(" ")}` }
    }
    const structured = parseHealthCommandFailure(res.stdout)
    if (structured !== undefined) return { ok: false, reason: structured }
    const detail = (res.stderr || res.stdout).trim().slice(0, 300)
    return { ok: false, reason: `health command exited ${res.exitCode}${detail ? `: ${detail}` : ""}` }
  }

  if (healthCheck.url || healthCheck.serviceAddressFile) {
    const fetchFn = options.fetchImpl ?? fetch
    const expectedStatus = healthCheck.expectStatus ?? 200
    const timeoutMs = healthCheck.timeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS
    if (!options.fetchImpl && healthCheck.url) await waitForDnsProbeSlot(healthCheck.url)
    const deadline = Date.now() + timeoutMs
    let lastError = `health probe timed out at ${healthCheck.url ?? healthCheck.serviceAddressFile}`
    do {
      const resolvedUrl = resolveDynamicHealthUrl(healthCheck)
      if (!resolvedUrl.ok) {
        lastError = resolvedUrl.reason
      } else {
        const probeUrl = resolvedUrl.url
        try {
          const reqTimeout = options.singleAttempt ? timeoutMs : Math.min(1500, timeoutMs)
          // connection: callers
          const response = await fetchFn(probeUrl, { signal: AbortSignal.timeout(reqTimeout) })
          if (response.status === expectedStatus) {
            if (!healthCheck.expectJsonField) {
              await response.body?.cancel().catch(() => {})
              return { ok: true, reason: `HTTP ${response.status} at ${probeUrl}` }
            }
            const body = (await response.json()) as unknown
            const actual = readJsonPath(body, healthCheck.expectJsonField)
            if (actual === healthCheck.expectJsonValue) {
              return { ok: true, reason: `HTTP ${response.status} (${healthCheck.expectJsonField}=${String(actual)})` }
            }
            lastError = `HTTP ${response.status} at ${probeUrl} had ${healthCheck.expectJsonField}=${JSON.stringify(actual)}, expected ${JSON.stringify(healthCheck.expectJsonValue)}`
          } else {
            await response.body?.cancel().catch(() => {})
            lastError = `HTTP ${response.status} at ${probeUrl}, expected ${expectedStatus}`
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
        }
      }
      if (options.singleAttempt) break
      await delay(HEALTH_POLL_INTERVAL_MS)
    } while (Date.now() <= deadline)
    return { ok: false, reason: lastError }
  }

  return { ok: true, reason: "no health check configured" }
}
