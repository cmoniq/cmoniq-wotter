/**
 * Loopback proxy for `reqcoon`'s `@cmoniq/cmoniq-map` layers (`Requirements` and `Workflows`)
 * inside `wotter`'s local Web UI server.
 *
 * Reads `tools.reqcoon.uiUrl` from `cmoniq-tools.json` (single source of truth), refuses
 * non-loopback addresses, declares `connectTo("reqcoon", "http")` only once a valid local
 * `reqcoon` registration exists, and transitions honestly to `status: "unavailable"` with
 * empty entries on any missing registration, disabled flag, error, invalid payload, or timeout.
 * Never logs proxied part/project names.
 */
import { cmoniqToolsPath, readCmoniqToolsRegistry, validateToolUiUrl } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import {
  DEFAULT_LAYER_TIMEOUT_MS,
  type ConnectionLayerEntry,
  type LayerDetail,
  type LayerEntry,
  type LayerSnapshot,
  type LayerState,
} from "@cmoniq/cmoniq-map"

/** Registry tool key for `reqcoon` inside `cmoniq-tools.json`. */
export const REQCOON_TOOL_KEY = "reqcoon"

/** Canonical layer IDs, labels, and endpoints for `reqcoon`'s map layers. */
export const REQUIREMENTS_LAYER_ID = "reqcoon"
export const REQUIREMENTS_LAYER_NAME = "Requirements"
export const REQUIREMENTS_LAYER_ENDPOINT = "/api/map/layers/requirements"

export const WORKFLOWS_LAYER_ID = "reqcoon-workflows"
export const WORKFLOWS_LAYER_NAME = "Workflows"
export const WORKFLOWS_LAYER_ENDPOINT = "/api/map/layers/workflows"

/** Identifier union for the `reqcoon` layers proxied by `wotter`. */
export type ReqcoonMapLayerId = typeof REQUIREMENTS_LAYER_ID | typeof WORKFLOWS_LAYER_ID

/** Static specification of one `reqcoon` map layer proxied through `wotter`. */
export interface ReqcoonMapLayerSpec {
  readonly id: ReqcoonMapLayerId
  readonly name: string
  readonly endpoint: string
  readonly upstreamPath: string
}

/** Ordered list of `reqcoon` layers advertised (off by default) by `wotter`. */
export const REQCOON_MAP_LAYERS: readonly ReqcoonMapLayerSpec[] = Object.freeze([
  Object.freeze({
    id: REQUIREMENTS_LAYER_ID,
    name: REQUIREMENTS_LAYER_NAME,
    endpoint: REQUIREMENTS_LAYER_ENDPOINT,
    upstreamPath: REQUIREMENTS_LAYER_ENDPOINT,
  }),
  Object.freeze({
    id: WORKFLOWS_LAYER_ID,
    name: WORKFLOWS_LAYER_NAME,
    endpoint: WORKFLOWS_LAYER_ENDPOINT,
    upstreamPath: WORKFLOWS_LAYER_ENDPOINT,
  }),
])

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
const VALID_LAYER_STATES = new Set<string>(["ok", "attention", "failed"])
const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:"])

/** Outcome of resolving `reqcoon`'s loopback UI base URL from `cmoniq-tools.json`. */
export type ReqcoonUiUrlResolution =
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly reason: string }

/** Options for proxying one `reqcoon` map layer through `wotter`. */
export interface FetchReqcoonLayerOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly forceRefresh?: boolean
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

/** Look up a proxied `reqcoon` layer spec by its local `wotter` HTTP pathname. */
export function findReqcoonMapLayerByEndpoint(urlPath: string): ReqcoonMapLayerSpec | null {
  return REQCOON_MAP_LAYERS.find((spec) => spec.endpoint === urlPath) ?? null
}

/** Build an explicit unavailable snapshot for a `reqcoon` layer (always empties entries). */
export function buildUnavailableReqcoonLayer(
  spec: Pick<ReqcoonMapLayerSpec, "id" | "name">,
  reason: string,
  timeoutMs: number = DEFAULT_LAYER_TIMEOUT_MS,
): LayerSnapshot {
  return {
    id: spec.id,
    name: spec.name,
    status: "unavailable",
    reason,
    timeoutMs,
    entries: [],
  }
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

/**
 * Resolve `reqcoon`'s loopback UI base URL from `cmoniq-tools.json` without hardcoding a port.
 *
 * Refuses missing registrations, disabled entries (`enabled === false`), invalid URLs, and
 * non-loopback hosts so `wotter` never proxies requests outside localhost.
 */
export function resolveReqcoonUiUrl(env: NodeJS.ProcessEnv = process.env): ReqcoonUiUrlResolution {
  const registryPath = cmoniqToolsPath(env)
  let registry
  try {
    registry = readCmoniqToolsRegistry(registryPath)
  } catch {
    return { ok: false, reason: "Tools registry could not be read" }
  }

  const entry = registry.tools?.[REQCOON_TOOL_KEY]
  if (!entry) {
    return { ok: false, reason: "reqcoon is not registered in the tools registry" }
  }
  if (entry.enabled === false) {
    return { ok: false, reason: "reqcoon is disabled in the tools registry" }
  }

  let validatedUrl: string | undefined
  try {
    validatedUrl = validateToolUiUrl(entry.uiUrl, `the tool "${REQCOON_TOOL_KEY}" of the tools registry`)
  } catch {
    return { ok: false, reason: "reqcoon uiUrl in the tools registry is invalid" }
  }
  if (!validatedUrl) {
    return { ok: false, reason: "reqcoon has no uiUrl registered in the tools registry" }
  }
  if (!isLoopbackHttpUrl(validatedUrl)) {
    return { ok: false, reason: "reqcoon uiUrl must point to a local loopback http address" }
  }

  return { ok: true, baseUrl: validatedUrl }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isLayerState(value: unknown): value is LayerState {
  return typeof value === "string" && VALID_LAYER_STATES.has(value)
}

function normalizeProxiedLink(rawLink: unknown, reqcoonBaseUrl: string): string | undefined {
  if (typeof rawLink !== "string") return undefined
  const trimmed = rawLink.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith("#")) return `${reqcoonBaseUrl}/${trimmed}`
  try {
    const parsed = new URL(trimmed)
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol) ? trimmed : undefined
  } catch {
    return undefined
  }
}

function sanitizeDetails(rawDetails: unknown, reqcoonBaseUrl: string): readonly LayerDetail[] | undefined {
  if (!Array.isArray(rawDetails)) return undefined
  const out: LayerDetail[] = []
  for (const item of rawDetails) {
    if (!isRecord(item)) continue
    if (typeof item["label"] !== "string" || typeof item["text"] !== "string") continue
    const state = isLayerState(item["state"]) ? item["state"] : undefined
    const link = normalizeProxiedLink(item["link"], reqcoonBaseUrl)
    out.push({
      label: item["label"],
      text: item["text"],
      ...(state !== undefined ? { state } : {}),
      ...(link !== undefined ? { link } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function sanitizeEntries(rawEntries: readonly unknown[], reqcoonBaseUrl: string): readonly LayerEntry[] {
  const out: LayerEntry[] = []
  for (const item of rawEntries) {
    if (!isRecord(item)) continue
    if (typeof item["part"] !== "string" || item["part"].length === 0) continue
    if (!isLayerState(item["state"]) || typeof item["text"] !== "string") continue
    const link = normalizeProxiedLink(item["link"], reqcoonBaseUrl)
    const details = sanitizeDetails(item["details"], reqcoonBaseUrl)
    out.push({
      part: item["part"],
      state: item["state"],
      text: item["text"],
      ...(link !== undefined ? { link } : {}),
      ...(details !== undefined ? { details } : {}),
    })
  }
  return out
}

function sanitizeConnections(rawConnections: unknown): readonly ConnectionLayerEntry[] | undefined {
  if (!Array.isArray(rawConnections)) return undefined
  const out: ConnectionLayerEntry[] = []
  for (const item of rawConnections) {
    if (!isRecord(item)) continue
    if (
      typeof item["from"] !== "string" ||
      typeof item["to"] !== "string" ||
      typeof item["type"] !== "string" ||
      !isLayerState(item["state"]) ||
      typeof item["text"] !== "string"
    ) {
      continue
    }
    out.push({
      from: item["from"],
      to: item["to"],
      type: item["type"],
      state: item["state"],
      text: item["text"],
    })
  }
  return out.length > 0 ? out : undefined
}

function readUpstreamReason(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  const raw = payload["reason"]
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null
}

/**
 * Fetch one live map layer snapshot from local `reqcoon` Cockpit over loopback HTTP.
 *
 * Always resolves to a valid `LayerSnapshot`; never throws and never paints stale/healthy
 * badges when `reqcoon` is absent, disabled, stopped, slow, or returns malformed data.
 */
export async function fetchReqcoonMapLayer(
  spec: ReqcoonMapLayerSpec,
  options: FetchReqcoonLayerOptions = {},
): Promise<LayerSnapshot> {
  const timeoutMs = resolvePositiveTimeoutMs(options.timeoutMs)
  const resolved = resolveReqcoonUiUrl(options.env)
  if (!resolved.ok) {
    return buildUnavailableReqcoonLayer(spec, resolved.reason, timeoutMs)
  }

  const fetchFn = options.fetchImpl ?? fetch
  const suffix = options.forceRefresh === true ? "?refresh=1" : ""
  const targetUrl = `${resolved.baseUrl}${spec.upstreamPath}${suffix}`

  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), timeoutMs)
  try {
    connectTo("reqcoon", "http")
    const response = await fetchFn(targetUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: abortController.signal,
    })

    let parsed: unknown = null
    try {
      const rawText = await response.text()
      parsed = rawText.length > 0 ? JSON.parse(rawText) : null
    } catch {
      parsed = null
    }

    if (!response.ok) {
      const upstreamReason = readUpstreamReason(parsed)
      return buildUnavailableReqcoonLayer(
        spec,
        upstreamReason ?? `reqcoon returned HTTP ${response.status}`,
        timeoutMs,
      )
    }

    if (!isRecord(parsed)) {
      return buildUnavailableReqcoonLayer(spec, "reqcoon returned unreadable layer data", timeoutMs)
    }
    if (parsed["status"] !== "ready") {
      const upstreamReason = readUpstreamReason(parsed)
      return buildUnavailableReqcoonLayer(
        spec,
        upstreamReason ?? "reqcoon reported layer unavailable",
        timeoutMs,
      )
    }
    if (!Array.isArray(parsed["entries"])) {
      return buildUnavailableReqcoonLayer(spec, "reqcoon returned invalid layer entries", timeoutMs)
    }

    const entries = sanitizeEntries(parsed["entries"], resolved.baseUrl)
    const connections = sanitizeConnections(parsed["connections"])
    const checkedAt = typeof parsed["checkedAt"] === "string" ? parsed["checkedAt"] : undefined
    const reportedTimeout =
      typeof parsed["timeoutMs"] === "number" && Number.isFinite(parsed["timeoutMs"]) && parsed["timeoutMs"] > 0
        ? Math.trunc(parsed["timeoutMs"])
        : timeoutMs

    return {
      id: spec.id,
      name: spec.name,
      status: "ready",
      ...(checkedAt !== undefined ? { checkedAt } : {}),
      timeoutMs: reportedTimeout,
      entries,
      ...(connections !== undefined ? { connections } : {}),
    }
  } catch (err) {
    const timedOut =
      abortController.signal.aborted || (err instanceof Error && err.name === "AbortError")
    return buildUnavailableReqcoonLayer(
      spec,
      timedOut ? `reqcoon timed out after ${timeoutMs} ms` : "reqcoon web interface is not reachable",
      timeoutMs,
    )
  } finally {
    clearTimeout(timer)
  }
}
