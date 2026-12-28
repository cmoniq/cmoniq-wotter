import { existsSync, readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { resolve } from "node:path"
import {
  createCmoniqUiDiscoveryCache,
  registerRunningToolUi,
} from "@cmoniq/cmoniq-config"
import type { Logger } from "@cmoniq/cmoniq-logging"
import type { CommandRunner } from "./exec.js"
import { probeHealthTargets } from "./inspect-health.js"
import { inspectTargets, type InspectDeps } from "./inspect-targets.js"
import type { TargetSnapshot, WotterConfig } from "./types.js"
import { readTaskybaraPauseSnapshot } from "./taskybara-pause.js"
import { loadBrandAssetSvg } from "./ui-brands.js"
import { extractCockpitEntries } from "./ui-cockpit.js"
import { renderStatusPage } from "./ui-page.js"
import { buildDesignSystemBundle } from "./ui-tokens.js"

/** Loopback-only host for wotter's read-only status Web UI (SRQ-WOT-006). */
export const UI_BIND_HOST = "127.0.0.1"

/** Tool key of wotter in `~/.config/cmoniq/cmoniq-tools.json`. */
export const WOTTER_TOOL_KEY = "wotter"

/** Default persistent loopback port for wotter's Service Cockpit UI. */
export const DEFAULT_WOTTER_UI_PORT = 4176

/** Display label registered for wotter's Service Cockpit UI in `cmoniq-tools.json`. */
export const WOTTER_UI_LABEL = "wotter Cockpit"

/** Read-only lightweight health route registered for wotter's UI in `cmoniq-tools.json`. */
export const WOTTER_UI_HEALTH_PATH = "/healthz"

/** Running loopback Web UI server handle. */
export interface StatusUiServer {
  readonly host: string
  readonly port: number
  close(): Promise<void>
}

/** Injectable options for the read-only status Web UI server. */
export interface StatusUiOptions {
  readonly config: WotterConfig
  readonly logger: Logger
  readonly env?: NodeJS.ProcessEnv
  readonly inspectDeps?: InspectDeps
  readonly runner?: CommandRunner
  readonly fetchImpl?: typeof fetch
  readonly probeFetch?: typeof fetch
  readonly registerUi?: boolean
  readonly getSnapshots?: () => Promise<readonly TargetSnapshot[]>
  /** Optional TTL cache for `/api/status` (ms); `0` (default) always probes live unless deduplicating concurrent requests. */
  readonly snapshotCacheTtlMs?: number
}

function loadBrandMarkSvg(repoRoot?: string | null): string | null {
  const candidates = [
    ...(repoRoot ? [resolve(repoRoot, "05_documentation/00_site/static/img/brand-marks/boxed/wotter.svg")] : []),
    resolve(import.meta.dirname, "../../assets/icon.svg"),
  ]
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8")
  }
  return null
}

function loadBrandLockupSvg(theme: "dark" | "light", repoRoot?: string | null): string | null {
  const candidates = [
    ...(repoRoot ? [resolve(repoRoot, `05_documentation/00_site/static/img/brand-marks/lockups/${theme}/wotter.svg`)] : []),
    resolve(import.meta.dirname, `../assets/lockup-${theme}.svg`),
    resolve(import.meta.dirname, `../../design-system/lockup-${theme}.svg`),
  ]
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8")
  }
  return null
}

function sendResponse(res: ServerResponse, status: number, contentType: string, body: string, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    ...extraHeaders,
  })
  res.end(body)
}

/**
 * Start wotter's loopback-only read-only status HTTP server on 127.0.0.1:<config.uiPort>.
 * Returns null (and logs via cmon-logging) when uiPort is 0 or binding fails so wotter serve never aborts.
 */
export async function startStatusUiServer(options: StatusUiOptions): Promise<StatusUiServer | null> {
  const { config, logger } = options
  if (config.uiPort <= 0) return null

  let tokenCss: string
  try {
    tokenCss = buildDesignSystemBundle(config.repoRoot)
  } catch (err) {
    logger.warn("wotter status UI skipped because design tokens could not be loaded", {
      event: "wotter.ui.tokens_unavailable",
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
  const brandMarkSvg = loadBrandMarkSvg(config.repoRoot)
  const lockupDarkSvg = loadBrandLockupSvg("dark", config.repoRoot)
  const lockupLightSvg = loadBrandLockupSvg("light", config.repoRoot)
  const env = options.env ?? process.env
  const cockpitDiscovery = createCmoniqUiDiscoveryCache({
    excludeTool: WOTTER_TOOL_KEY,
    env,
    ...(options.probeFetch ? { fetchImpl: options.probeFetch } : {}),
  })

  const rawGetSnapshots = options.getSnapshots ?? (async () => {
    const local = inspectTargets(config, { deps: { ...options.inspectDeps, env } })
    return probeHealthTargets(config, local, { runner: options.runner, fetchImpl: options.fetchImpl })
  })
  const cacheTtlMs = Math.max(0, options.snapshotCacheTtlMs ?? 0)
  let cachedSnapshot: { readonly targets: readonly TargetSnapshot[]; readonly checkedAt: string; readonly atMs: number } | null = null
  let inFlight: Promise<{ readonly targets: readonly TargetSnapshot[]; readonly checkedAt: string; readonly atMs: number }> | null = null

  const refreshSnapshot = () => {
    const task = rawGetSnapshots()
      .then((targets) => {
        const entry = { targets, checkedAt: new Date().toISOString(), atMs: Date.now() }
        cachedSnapshot = entry
        return entry
      })
      .finally(() => {
        if (inFlight === task) inFlight = null
      })
    inFlight = task
    return task
  }

  const getSnapshots = async (forceRefresh: boolean) => {
    const nowMs = Date.now()
    if (!forceRefresh && cacheTtlMs > 0 && cachedSnapshot) {
      if (nowMs - cachedSnapshot.atMs >= cacheTtlMs && !inFlight) {
        void refreshSnapshot().catch(() => {})
      }
      return cachedSnapshot
    }
    if (!forceRefresh && inFlight) return inFlight
    return refreshSnapshot()
  }

  if (cacheTtlMs > 0) {
    void refreshSnapshot().catch(() => {})
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? "/", `http://${UI_BIND_HOST}`)
    const urlPath = parsedUrl.pathname
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendResponse(res, 405, "application/json; charset=utf-8", JSON.stringify({ error: "method_not_allowed" }), {
        Allow: "GET, HEAD",
      })
      return
    }
    if (urlPath === "/") {
      const htmlPage =
        req.method === "HEAD"
          ? ""
          : renderStatusPage(tokenCss, readTaskybaraPauseSnapshot(env), extractCockpitEntries(config.targets))
      sendResponse(res, 200, "text/html; charset=utf-8", htmlPage)
      return
    }
    if (urlPath === "/assets/wotter.svg" && brandMarkSvg) {
      sendResponse(res, 200, "image/svg+xml; charset=utf-8", req.method === "HEAD" ? "" : brandMarkSvg)
      return
    }
    if (urlPath === "/assets/lockup-dark.svg" && lockupDarkSvg) {
      sendResponse(res, 200, "image/svg+xml; charset=utf-8", req.method === "HEAD" ? "" : lockupDarkSvg)
      return
    }
    if (urlPath === "/assets/lockup-light.svg" && lockupLightSvg) {
      sendResponse(res, 200, "image/svg+xml; charset=utf-8", req.method === "HEAD" ? "" : lockupLightSvg)
      return
    }
    if (urlPath.startsWith("/assets/brands/")) {
      const file = urlPath.slice("/assets/brands/".length)
      const svg = loadBrandAssetSvg(file, config.repoRoot)
      if (svg) {
        sendResponse(res, 200, "image/svg+xml; charset=utf-8", req.method === "HEAD" ? "" : svg, {
          "Cache-Control": "public, max-age=3600",
        })
        return
      }
    }
    if (urlPath === "/healthz") {
      const payload = JSON.stringify({ ok: true, service: WOTTER_TOOL_KEY })
      sendResponse(res, 200, "application/json; charset=utf-8", req.method === "HEAD" ? "" : payload)
      return
    }
    if (urlPath === "/api/cockpits") {
      const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
      cockpitDiscovery
        .discover(forceRefresh)
        .then((live) => {
          const payload = JSON.stringify({ available: live.available, checkedAt: live.checkedAt })
          sendResponse(res, 200, "application/json; charset=utf-8", req.method === "HEAD" ? "" : payload)
        })
        .catch((err) => {
          sendResponse(
            res,
            500,
            "application/json; charset=utf-8",
            JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          )
        })
      return
    }
    if (urlPath === "/api/status") {
      const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
      getSnapshots(forceRefresh)
        .then((entry) => {
          const payload = JSON.stringify({
            checkedAt: entry.checkedAt,
            pollIntervalSeconds: config.pollIntervalSeconds,
            taskybaraPause: readTaskybaraPauseSnapshot(env),
            targets: entry.targets,
          })
          sendResponse(res, 200, "application/json; charset=utf-8", req.method === "HEAD" ? "" : payload)
        })
        .catch((err) => {
          sendResponse(
            res,
            500,
            "application/json; charset=utf-8",
            JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          )
        })
      return
    }
    sendResponse(res, 404, "application/json; charset=utf-8", JSON.stringify({ error: "not_found" }))
  })

  return new Promise<StatusUiServer | null>((resolvePromise) => {
    const onError = (err: Error) => {
      logger.warn("wotter status UI failed to bind loopback port; continuing update loop", {
        event: "wotter.ui.bind_failed",
        host: UI_BIND_HOST,
        port: config.uiPort,
        error: err.message,
      })
      resolvePromise(null)
    }
    server.once("error", onError)
    server.listen(config.uiPort, UI_BIND_HOST, () => {
      server.off("error", onError)
      const addr = server.address()
      const boundPort = typeof addr === "object" && addr ? addr.port : config.uiPort
      const uiUrl = `http://${UI_BIND_HOST}:${boundPort}`
      const regPromise =
        options.registerUi === false
          ? Promise.resolve({ registered: false, cleanup: () => {} })
          : registerRunningToolUi({
              tool: WOTTER_TOOL_KEY,
              url: uiUrl,
              label: WOTTER_UI_LABEL,
              healthPath: WOTTER_UI_HEALTH_PATH,
              ephemeral: boundPort !== DEFAULT_WOTTER_UI_PORT,
              env,
              ...(options.probeFetch ? { fetchImpl: options.probeFetch } : {}),
            })
      void regPromise.then((registration) => {
        logger.info("wotter status UI listening on loopback", {
          event: "wotter.ui.started",
          url: uiUrl,
        })
        resolvePromise({
          host: UI_BIND_HOST,
          port: boundPort,
          close: () =>
            new Promise<void>((resolveClose) => {
              registration.cleanup()
              server.close(() => resolveClose())
            }),
        })
      })
    })
  })
}
