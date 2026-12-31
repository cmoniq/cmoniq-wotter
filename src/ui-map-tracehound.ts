/**
 * Loopback HTTP / free CLI proxy for `tracehound`'s `@cmoniq/cmoniq-map` `Activity` layer
 * inside `wotter`'s local Web UI server.
 *
 * Uses `tools["tracehound-pro"].uiUrl` from `cmoniq-tools.json` when `tracehound-pro` is
 * registered with a valid loopback UI URL (`connectTo("tracehound", "http")`), or falls back
 * to the free `tracehound map-layer --json` CLI (`connectTo("tracehound", "cli")`) when
 * `tracehound-pro` is not installed. Transitions honestly to `status: "unavailable"` with
 * cleared entries whenever `tracehound` is missing, disabled, non-loopback, stopped, or times out.
 */
import { execFile } from "node:child_process"
import { accessSync, constants } from "node:fs"
import { delimiter, join } from "node:path"
import { cmoniqToolsPath, readCmoniqToolsRegistry, validateToolUiUrl } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import {
  buildUnavailableLayerSnapshot,
  DEFAULT_LAYER_TIMEOUT_MS,
  readLayerUpstreamReason,
  sanitizeProxiedLayerSnapshot,
  type LayerSnapshot,
} from "@cmoniq/cmoniq-map"

export const TRACEHOUND_TOOL_KEY = "tracehound"
export const TRACEHOUND_PRO_TOOL_KEY = "tracehound-pro"

export const ACTIVITY_LAYER_ID = "tracehound"
export const ACTIVITY_LAYER_NAME = "Activity"
export const ACTIVITY_LAYER_ENDPOINT = "/api/map/layers/activity"

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
const MAX_CLI_BUFFER_BYTES = 4 * 1024 * 1024

export type TracehoundActivitySource =
  | { readonly kind: "http"; readonly baseUrl: string }
  | { readonly kind: "cli" }
  | { readonly kind: "unavailable"; readonly reason: string }

export interface TracehoundCliResult {
  readonly ok: boolean
  readonly stdout: string
  readonly timedOut?: boolean
  readonly errorMessage?: string
}

export interface FetchTracehoundLayerOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly forceRefresh?: boolean
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly runTracehoundCli?: (args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<TracehoundCliResult>
}

export function buildUnavailableTracehoundLayer(
  reason: string,
  timeoutMs: number = DEFAULT_LAYER_TIMEOUT_MS,
): LayerSnapshot {
  return buildUnavailableLayerSnapshot({ id: ACTIVITY_LAYER_ID, name: ACTIVITY_LAYER_NAME, reason, timeoutMs })
}

function resolvePositiveTimeoutMs(raw: number | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.trunc(raw)
  return DEFAULT_LAYER_TIMEOUT_MS
}

function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function findExecutableOnPath(command: string, env: NodeJS.ProcessEnv): string | null {
  const pathValue = env["PATH"] ?? ""
  const dirs = pathValue.split(delimiter).filter((dir) => dir.length > 0)
  const candidates =
    process.platform === "win32" ? [`${command}.cmd`, `${command}.exe`, command] : [command]
  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = join(dir, candidate)
      try {
        accessSync(fullPath, constants.X_OK)
        return fullPath
      } catch {
        // Keep scanning PATH entries.
      }
    }
  }
  return null
}

/**
 * Resolve how `wotter` should load `tracehound`'s Activity layer strictly from `cmoniq-tools.json`.
 */
export function resolveTracehoundActivitySource(
  env: NodeJS.ProcessEnv = process.env,
): TracehoundActivitySource {
  let registry
  try {
    registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
  } catch {
    return { kind: "unavailable", reason: "Tools registry could not be read" }
  }

  const proEntry = registry.tools?.[TRACEHOUND_PRO_TOOL_KEY]
  const freeEntry = registry.tools?.[TRACEHOUND_TOOL_KEY]

  if (proEntry && proEntry.enabled !== false && proEntry.uiUrl !== undefined && proEntry.uiUrl !== "") {
    let validated: string | undefined
    try {
      validated = validateToolUiUrl(proEntry.uiUrl, `the tool "${TRACEHOUND_PRO_TOOL_KEY}" of the tools registry`)
    } catch {
      return { kind: "unavailable", reason: "tracehound-pro uiUrl in the tools registry is invalid" }
    }
    if (!validated || !isLoopbackHttpUrl(validated)) {
      return { kind: "unavailable", reason: "tracehound-pro uiUrl must point to a local loopback http address" }
    }
    return { kind: "http", baseUrl: validated }
  }

  if (freeEntry) {
    if (freeEntry.enabled === false) {
      return { kind: "unavailable", reason: "tracehound is disabled in the tools registry" }
    }
    return { kind: "cli" }
  }

  if (proEntry) {
    if (proEntry.enabled === false) {
      return { kind: "unavailable", reason: "tracehound-pro is disabled in the tools registry" }
    }
    return { kind: "cli" }
  }

  return { kind: "unavailable", reason: "tracehound is not registered in the tools registry" }
}

function runTracehoundMapLayerProcess(
  executable: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<TracehoundCliResult> {
  connectTo("tracehound", "cli")
  return new Promise((resolveRun) => {
    execFile(
      executable,
      ["map-layer", "--json"],
      { encoding: "utf8", env, timeout: timeoutMs, maxBuffer: MAX_CLI_BUFFER_BYTES },
      (err, stdout) => {
        if (!err) {
          resolveRun({ ok: true, stdout: stdout ?? "" })
          return
        }
        const execErr = err as Error & { killed?: boolean; signal?: string | null }
        const timedOut = Boolean(execErr.killed && execErr.signal === "SIGTERM")
        resolveRun({ ok: false, stdout: stdout ?? "", timedOut, errorMessage: execErr.message })
      },
    )
  })
}

/**
 * Fetch `tracehound`'s live `Activity` layer via `tracehound-pro` loopback HTTP or free `tracehound` CLI.
 *
 * Always resolves to a valid `LayerSnapshot`; never throws and never retains stale entries on failure.
 */
export async function fetchTracehoundActivityLayer(
  options: FetchTracehoundLayerOptions = {},
): Promise<LayerSnapshot> {
  const timeoutMs = resolvePositiveTimeoutMs(options.timeoutMs)
  const env = options.env ?? process.env
  const source = resolveTracehoundActivitySource(env)
  if (source.kind === "unavailable") {
    return buildUnavailableTracehoundLayer(source.reason, timeoutMs)
  }

  if (source.kind === "http") {
    const suffix = options.forceRefresh === true ? "?refresh=1" : ""
    const targetUrl = `${source.baseUrl}${ACTIVITY_LAYER_ENDPOINT}${suffix}`
    const abortController = new AbortController()
    const timer = setTimeout(() => abortController.abort(), timeoutMs)
    try {
      connectTo("tracehound", "http")
      const reqInit: RequestInit = {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: abortController.signal,
      }
      const response = await (options.fetchImpl ? options.fetchImpl(targetUrl, reqInit) : fetch(targetUrl, reqInit))
      let parsed: unknown = null
      try {
        const rawText = await response.text()
        parsed = rawText.length > 0 ? JSON.parse(rawText) : null
      } catch {
        parsed = null
      }
      if (!response.ok) {
        return buildUnavailableTracehoundLayer(
          readLayerUpstreamReason(parsed) ?? `tracehound-pro returned HTTP ${response.status}`,
          timeoutMs,
        )
      }
      return sanitizeProxiedLayerSnapshot(parsed, {
        id: ACTIVITY_LAYER_ID,
        name: ACTIVITY_LAYER_NAME,
        baseUrl: source.baseUrl,
        timeoutMs,
        unavailableReason: "tracehound-pro reported Activity layer unavailable",
      })
    } catch (err) {
      const timedOut =
        abortController.signal.aborted || (err instanceof Error && err.name === "AbortError")
      return buildUnavailableTracehoundLayer(
        timedOut
          ? `tracehound-pro timed out after ${timeoutMs} ms`
          : "tracehound-pro web interface is not reachable",
        timeoutMs,
      )
    } finally {
      clearTimeout(timer)
    }
  }

  let cliResult: TracehoundCliResult
  if (options.runTracehoundCli) {
    cliResult = await options.runTracehoundCli(["map-layer", "--json"], timeoutMs, env)
  } else {
    const executable = findExecutableOnPath(TRACEHOUND_TOOL_KEY, env)
    if (!executable) {
      return buildUnavailableTracehoundLayer("tracehound executable was not found on PATH", timeoutMs)
    }
    cliResult = await runTracehoundMapLayerProcess(executable, timeoutMs, env)
  }

  if (!cliResult.ok) {
    return buildUnavailableTracehoundLayer(
      cliResult.timedOut ? `tracehound timed out after ${timeoutMs} ms` : "tracehound map-layer command failed",
      timeoutMs,
    )
  }

  let parsed: unknown = null
  try {
    parsed = cliResult.stdout.trim().length > 0 ? JSON.parse(cliResult.stdout) : null
  } catch {
    parsed = null
  }
  return sanitizeProxiedLayerSnapshot(parsed, {
    id: ACTIVITY_LAYER_ID,
    name: ACTIVITY_LAYER_NAME,
    timeoutMs,
    unavailableReason: "tracehound reported Activity layer unavailable",
  })
}
