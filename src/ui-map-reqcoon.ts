/**
 * Loopback proxy for `reqcoon`'s `@cmoniq/cmoniq-map` layers (`Requirements` and `Workflows`)
 * inside `wotter`'s local Web UI server.
 *
 * Reads `tools.reqcoon.uiUrl` from `cmoniq-tools.json` (single source of truth), refuses
 * non-loopback addresses, declares `connectTo("reqcoon", "http")` only once a valid local
 * `reqcoon` registration exists, preserves generic `LayerDetail.lens` / `LayerSnapshot.lenses`
 * via `@cmoniq/cmoniq-map`'s `sanitizeProxiedLayerSnapshot()`, and transitions honestly to
 * `status: "unavailable"` with empty entries on any error, invalid payload, or timeout.
 */
import { cmoniqToolsPath, readCmoniqToolsRegistry, validateToolUiUrl } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import {
  buildUnavailableLayerSnapshot,
  DEFAULT_LAYER_TIMEOUT_MS,
  readLayerUpstreamReason,
  sanitizeProxiedLayerSnapshot,
  type LayerSnapshot,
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
  return buildUnavailableLayerSnapshot({ id: spec.id, name: spec.name, reason, timeoutMs })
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

  const suffix = options.forceRefresh === true ? "?refresh=1" : ""
  const targetUrl = `${resolved.baseUrl}${spec.upstreamPath}${suffix}`

  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), timeoutMs)
  try {
    connectTo("reqcoon", "http")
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
      const upstreamReason = readLayerUpstreamReason(parsed)
      return buildUnavailableReqcoonLayer(
        spec,
        upstreamReason ?? `reqcoon returned HTTP ${response.status}`,
        timeoutMs,
      )
    }

    return sanitizeProxiedLayerSnapshot(parsed, {
      id: spec.id,
      name: spec.name,
      baseUrl: resolved.baseUrl,
      timeoutMs,
      unavailableReason: "reqcoon reported layer unavailable",
    })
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
