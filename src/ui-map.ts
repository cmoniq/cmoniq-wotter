/**
 * Server-side composition of the shared Cmoniq interface map (`@cmoniq/cmoniq-map`)
 * and loopback HTTP handlers for `/api/map`, `/api/map/layers/health`,
 * `/api/map/layers/requirements`, `/api/map/layers/workflows`, and `/assets/cmoniq-map/*`.
 *
 * Keeps private overlay names strictly in memory and loopback responses — never logs them.
 */
import { existsSync, readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  cmoniqToolsPath,
  readCmoniqToolsRegistry,
  readMapExtension,
  type MapExtensionInvalidReason,
} from "@cmoniq/cmoniq-config"
import type { Logger } from "@cmoniq/cmoniq-logging"
import {
  createPublicMap,
  DEFAULT_LAYER_TIMEOUT_MS,
  filterVisibleMap,
  mergeMaps,
  prepareMapForRender,
  PUBLIC_PART_IDS,
  type ConnectionLayerEntry,
  type LayerSnapshot,
  type MapDocument,
  type MapOverlay,
  type MapWarning,
} from "@cmoniq/cmoniq-map"
import type { WotterConfig, WotterTarget } from "./types.js"
import { hasBrandMarkAsset } from "./ui-brands.js"
import type { MapConnectionCheckStore } from "./ui-map-check.js"
import {
  buildHealthLayerSnapshot,
  buildUnavailableHealthLayer,
  HEALTH_LAYER_ENDPOINT,
  HEALTH_LAYER_ID,
  HEALTH_LAYER_NAME,
  normalizeToolToMapPart,
  targetStatusToLayerState,
} from "./ui-map-health.js"
import {
  buildUnavailableReqcoonLayer,
  fetchReqcoonMapLayer,
  findReqcoonMapLayerByEndpoint,
  REQCOON_MAP_LAYERS,
  REQUIREMENTS_LAYER_ENDPOINT,
  REQUIREMENTS_LAYER_ID,
  REQUIREMENTS_LAYER_NAME,
  resolveReqcoonUiUrl,
  WORKFLOWS_LAYER_ENDPOINT,
  WORKFLOWS_LAYER_ID,
  WORKFLOWS_LAYER_NAME,
  type ReqcoonMapLayerId,
} from "./ui-map-reqcoon.js"
import {
  ACTIVITY_LAYER_ENDPOINT,
  ACTIVITY_LAYER_ID,
  ACTIVITY_LAYER_NAME,
  buildUnavailableTracehoundLayer,
  fetchTracehoundActivityLayer,
  resolveTracehoundActivitySource,
  type TracehoundCliResult,
} from "./ui-map-tracehound.js"
import type { StatusSnapshotEntry } from "./ui-snapshot-cache.js"

export {
  ACTIVITY_LAYER_ENDPOINT,
  ACTIVITY_LAYER_ID,
  ACTIVITY_LAYER_NAME,
  buildHealthLayerSnapshot,
  buildUnavailableHealthLayer,
  buildUnavailableReqcoonLayer,
  buildUnavailableTracehoundLayer,
  fetchReqcoonMapLayer,
  fetchTracehoundActivityLayer,
  HEALTH_LAYER_ENDPOINT,
  HEALTH_LAYER_ID,
  HEALTH_LAYER_NAME,
  normalizeToolToMapPart,
  REQCOON_MAP_LAYERS,
  REQUIREMENTS_LAYER_ENDPOINT,
  REQUIREMENTS_LAYER_ID,
  REQUIREMENTS_LAYER_NAME,
  resolveReqcoonUiUrl,
  resolveTracehoundActivitySource,
  targetStatusToLayerState,
  WORKFLOWS_LAYER_ENDPOINT,
  WORKFLOWS_LAYER_ID,
  WORKFLOWS_LAYER_NAME,
}
export type { ReqcoonMapLayerId, TracehoundCliResult }

const WOTTER_PART_ID = "wotter"
const MAP_JS_ASSET_RE = /^[a-z0-9-]+\.js$/
const CANONICAL_MAP_CSS_REL_PATH = "05_documentation/00_site/static/design-system/projects/cmoniq-map.css"
const PUBLIC_PART_ID_SET = new Set<string>(PUBLIC_PART_IDS)

/** Layer descriptor advertised by `GET /api/map` so the browser fetches layers asynchronously. */
export interface MapLayerDescriptor {
  readonly id: string
  readonly name: string
  readonly endpoint: string
  readonly timeoutMs: number
  readonly defaultActive: boolean
}

/** JSON payload returned by `GET /api/map` (structure only; never waits for health probes). */
export interface WotterMapPayload {
  readonly map: MapDocument
  readonly warnings: readonly MapWarning[]
  readonly availableMarks: readonly string[]
  readonly hasPrivateOverlay: boolean
  readonly privateMapError: MapExtensionInvalidReason | null
  readonly layers: readonly MapLayerDescriptor[]
}

/** Dependencies passed from `ui-server.ts` into `handleMapRouteRequest()`. */
export interface MapRouteContext {
  readonly config: WotterConfig
  readonly env: NodeJS.ProcessEnv
  readonly logger: Logger
  readonly getSnapshots: (forceRefresh: boolean) => Promise<StatusSnapshotEntry>
  readonly getHealthLayer?: (forceRefresh: boolean) => Promise<LayerSnapshot>
  readonly getReqcoonLayer?: (layerId: ReqcoonMapLayerId, forceRefresh: boolean) => Promise<LayerSnapshot>
  readonly getActivityLayer?: (forceRefresh: boolean) => Promise<LayerSnapshot>
  readonly fetchImpl?: typeof fetch
  readonly runTracehoundCli?: (args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<TracehoundCliResult>
  readonly layerTimeoutMs?: number
  readonly connectionCheckStore?: MapConnectionCheckStore
}

/** Resolve the `dist/src` directory of the installed `@cmoniq/cmoniq-map` package. */
export function resolveCmoniqMapDistDir(): string {
  return dirname(fileURLToPath(import.meta.resolve("@cmoniq/cmoniq-map")))
}

/**
 * Load an allowlisted browser ESM file from `@cmoniq/cmoniq-map`'s `dist/src/` directory.
 * Returns `null` for unknown filenames or any path traversal attempt.
 */
export function loadCmoniqMapAssetJs(filename: string): string | null {
  if (!MAP_JS_ASSET_RE.test(filename)) return null
  const fullPath = join(resolveCmoniqMapDistDir(), filename)
  if (!existsSync(fullPath)) return null
  return readFileSync(fullPath, "utf8")
}

/**
 * Load `@cmoniq/cmoniq-map`'s Ligne Claire stylesheet, preferring the live canonical copy in
 * `repoRoot` during monorepo development and falling back to `@cmoniq/cmoniq-map/styles.css`.
 */
export function loadCmoniqMapCss(repoRoot?: string | null): string {
  if (repoRoot) {
    const repoCss = resolve(repoRoot, CANONICAL_MAP_CSS_REL_PATH)
    if (existsSync(repoCss)) return readFileSync(repoCss, "utf8")
  }
  return readFileSync(fileURLToPath(import.meta.resolve("@cmoniq/cmoniq-map/styles.css")), "utf8")
}

function addPublicPartIfKnown(target: Set<string>, rawName: string | undefined): void {
  if (!rawName) return
  const normalized = normalizeToolToMapPart(rawName)
  if (PUBLIC_PART_ID_SET.has(normalized)) target.add(normalized)
}

function inferInstalledPartFromConfigTarget(target: WotterTarget): string | null {
  if (target.kind === "npm-package" || target.kind === "mcp-server") {
    return normalizeToolToMapPart(target.tool)
  }
  if (target.kind === "skills-rizzplay") {
    return target.mode === "tool" && target.tool ? normalizeToolToMapPart(target.tool) : null
  }
  if (target.kind === "package-build") {
    const raw = target.name.startsWith("pkg-") ? target.name.slice("pkg-".length) : target.name
    return normalizeToolToMapPart(raw)
  }
  if (target.kind === "service") {
    if (target.tool) return normalizeToolToMapPart(target.tool)
    return normalizeToolToMapPart(target.name.replace(/^svc-/, "").replace(/-(?:ui|tunnel)$/, ""))
  }
  if (target.kind === "health-check" && target.tool) {
    return normalizeToolToMapPart(target.tool)
  }
  return null
}

/**
 * Determine which Cmoniq tool parts and custom overlay parts should be visible on the map.
 *
 * Always includes `wotter`, enabled tools from `cmoniq-tools.json`, Cmoniq tools managed by
 * `config.targets`, and custom non-public parts added by a private overlay.
 */
export function resolveVisibleMapParts(
  config: WotterConfig,
  env: NodeJS.ProcessEnv,
  overlay: MapOverlay | null,
): ReadonlySet<string> {
  const visible = new Set<string>([WOTTER_PART_ID])

  try {
    const registry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
    for (const [toolName, entry] of Object.entries(registry.tools ?? {})) {
      if (entry?.enabled === false) continue
      addPublicPartIfKnown(visible, toolName)
    }
  } catch {
    // Fail open when the tools registry is malformed so the map still renders.
  }

  for (const target of config.targets) {
    addPublicPartIfKnown(visible, inferInstalledPartFromConfigTarget(target) ?? undefined)
  }

  for (const part of overlay?.tools?.components ?? []) {
    if (!PUBLIC_PART_ID_SET.has(part.id)) visible.add(part.id)
  }

  return visible
}

function collectAvailableMarks(map: MapDocument, repoRoot?: string | null): readonly string[] {
  const referenced = new Set<string>()
  for (const part of map.tools.components) {
    if (typeof part.mark === "string" && part.mark.length > 0) referenced.add(part.mark)
  }
  for (const node of map.topology?.nodes ?? []) {
    if (typeof node.mark === "string" && node.mark.length > 0) referenced.add(node.mark)
  }
  return [...referenced].filter((slug) => hasBrandMarkAsset(slug, repoRoot)).sort()
}

/**
 * Compose the visible map document for `GET /api/map` by merging `@cmoniq/cmoniq-map`'s public
 * base map with any optional private overlay from `~/.config/cmoniq/map.json`.
 */
export function buildWotterMapPayload(
  config: WotterConfig,
  env: NodeJS.ProcessEnv = process.env,
  markedConnections?: readonly ConnectionLayerEntry[],
): WotterMapPayload {
  const extension = readMapExtension(env)
  // `readMapExtension` has checked the format; cmoniq-config does not know the types of the map.
  const overlay = extension.map as MapOverlay | null
  const merged = mergeMaps(createPublicMap(), overlay)
  const visibleParts = resolveVisibleMapParts(config, env, overlay)
  const filtered = filterVisibleMap(merged, visibleParts, markedConnections)
  const prepared = prepareMapForRender(filtered)

  return {
    map: prepared.map,
    warnings: prepared.warnings,
    availableMarks: collectAvailableMarks(prepared.map, config.repoRoot),
    hasPrivateOverlay: extension.state === "loaded",
    privateMapError: extension.state === "invalid" ? extension.reason : null,
    layers: [
      { id: HEALTH_LAYER_ID, name: HEALTH_LAYER_NAME, endpoint: HEALTH_LAYER_ENDPOINT, timeoutMs: DEFAULT_LAYER_TIMEOUT_MS, defaultActive: true },
      ...REQCOON_MAP_LAYERS.map((spec) => ({ id: spec.id, name: spec.name, endpoint: spec.endpoint, timeoutMs: DEFAULT_LAYER_TIMEOUT_MS, defaultActive: false })),
      { id: ACTIVITY_LAYER_ID, name: ACTIVITY_LAYER_NAME, endpoint: ACTIVITY_LAYER_ENDPOINT, timeoutMs: DEFAULT_LAYER_TIMEOUT_MS, defaultActive: false },
    ],
  }
}

function writeMapResponse(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-store", ...extraHeaders })
  res.end(body)
}

/**
 * Handle read-only map HTTP routes (`/assets/cmoniq-map/*`, `/api/map`, `/api/map/layers/health`,
 * `/api/map/layers/requirements`, `/api/map/layers/workflows`).
 * Returns `true` when the request was handled.
 */
export function handleMapRouteRequest(
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL,
  ctx: MapRouteContext,
): boolean {
  const urlPath = parsedUrl.pathname
  const isHead = req.method === "HEAD"

  if (urlPath.startsWith("/assets/cmoniq-map/")) {
    const js = loadCmoniqMapAssetJs(urlPath.slice("/assets/cmoniq-map/".length))
    if (js === null) return false
    writeMapResponse(res, 200, "application/javascript; charset=utf-8", isHead ? "" : js, {
      "Cache-Control": "public, max-age=3600",
    })
    return true
  }

  if (urlPath === "/api/map") {
    const marked = ctx.connectionCheckStore?.get(false).marked
    const payload = buildWotterMapPayload(ctx.config, ctx.env, marked)
    if (payload.privateMapError !== null) {
      ctx.logger.warn("private map overlay could not be loaded; showing public map only", {
        event: "wotter.map.private_invalid",
        reason: payload.privateMapError,
      })
    }
    writeMapResponse(res, 200, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(payload))
    return true
  }

  if (urlPath === HEALTH_LAYER_ENDPOINT) {
    const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
    const loadLayer = ctx.getHealthLayer
      ? ctx.getHealthLayer(forceRefresh)
      : ctx.getSnapshots(forceRefresh).then((entry) => {
          const marked = ctx.connectionCheckStore?.get(forceRefresh).marked
          const mapPayload = buildWotterMapPayload(ctx.config, ctx.env, marked)
          return buildHealthLayerSnapshot(mapPayload.map, ctx.config, entry.targets, entry.checkedAt, marked)
        })
    loadLayer
      .then((snapshot) => {
        const statusCode = snapshot.status === "unavailable" ? 503 : 200
        writeMapResponse(res, statusCode, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(snapshot))
      })
      .catch(() => {
        const unavailable = buildUnavailableHealthLayer("Health status check failed")
        writeMapResponse(res, 503, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(unavailable))
      })
    return true
  }

  const reqcoonLayerSpec = findReqcoonMapLayerByEndpoint(urlPath)
  if (reqcoonLayerSpec) {
    const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
    const loadReqcoonLayer = ctx.getReqcoonLayer
      ? ctx.getReqcoonLayer(reqcoonLayerSpec.id, forceRefresh)
      : fetchReqcoonMapLayer(reqcoonLayerSpec, {
          env: ctx.env,
          forceRefresh,
          fetchImpl: ctx.fetchImpl,
          timeoutMs: ctx.layerTimeoutMs,
        })
    loadReqcoonLayer
      .then((snapshot) => {
        const statusCode = snapshot.status === "unavailable" ? 503 : 200
        writeMapResponse(res, statusCode, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(snapshot))
      })
      .catch(() => {
        const unavailable = buildUnavailableReqcoonLayer(
          reqcoonLayerSpec,
          "Could not load layer from reqcoon",
          ctx.layerTimeoutMs ?? DEFAULT_LAYER_TIMEOUT_MS,
        )
        writeMapResponse(res, 503, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(unavailable))
      })
    return true
  }

  if (urlPath === ACTIVITY_LAYER_ENDPOINT) {
    const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
    const loadActivityLayer = ctx.getActivityLayer
      ? ctx.getActivityLayer(forceRefresh)
      : fetchTracehoundActivityLayer({
          env: ctx.env,
          forceRefresh,
          fetchImpl: ctx.fetchImpl,
          timeoutMs: ctx.layerTimeoutMs,
          runTracehoundCli: ctx.runTracehoundCli,
        })
    loadActivityLayer
      .then((snapshot) => {
        const statusCode = snapshot.status === "unavailable" ? 503 : 200
        writeMapResponse(res, statusCode, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(snapshot))
      })
      .catch(() => {
        const unavailable = buildUnavailableTracehoundLayer(
          "Could not load Activity layer from tracehound",
          ctx.layerTimeoutMs ?? DEFAULT_LAYER_TIMEOUT_MS,
        )
        writeMapResponse(res, 503, "application/json; charset=utf-8", isHead ? "" : JSON.stringify(unavailable))
      })
    return true
  }

  return false
}
