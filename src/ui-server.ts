import { existsSync, readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { resolve } from "node:path"
import { createCmoniqUiDiscoveryCache, formatPrettyLocalUrl, registerRunningToolUi } from "@cmoniq/cmoniq-config"
import type { Logger } from "@cmoniq/cmoniq-logging"
import type { LayerSnapshot } from "@cmoniq/cmoniq-map"
import type { CommandRunner } from "./exec.js"
import type { HealthCheckCache } from "./health-cache.js"
import { probeHealthTargets } from "./inspect-health.js"
import { inspectTargets, type InspectDeps } from "./inspect-targets.js"
import type { TargetSnapshot, WotterConfig } from "./types.js"
import { isTaskybaraRegistered, readTaskybaraPauseSnapshot } from "./taskybara-pause.js"
import { loadBrandAssetSvg } from "./ui-brands.js"
import { extractCockpitEntries, type CockpitUiEntry } from "./ui-cockpit.js"
import { handleCreateTaskRequest, type AttentionTaskCreator } from "./ui-create-task.js"
import { handleMapRouteRequest, type TracehoundCliResult } from "./ui-map.js"
import { createMapConnectionCheckStore, type MapConnectionCheckStore } from "./ui-map-check.js"
import { renderStatusPage } from "./ui-page.js"
import {
  applyPrettyUrlsToSnapshots,
  extractLocalhostSubdomain,
  formatWotterProxyBaseUrl,
  handleLocalhostProxyRequest,
  handleLocalhostUpgrade,
  resolveLocalProxyRoutes,
} from "./ui-proxy.js"
import {
  DEFAULT_WOTTER_UI_PORT, registerWotterUiFromConfig, UI_BIND_HOST, WOTTER_TOOL_KEY, WOTTER_UI_HEALTH_PATH, WOTTER_UI_LABEL,
} from "./register-ui.js"
import { buildDesignSystemBundle } from "./ui-tokens.js"
import { advertisedUiHost } from "./ui-host.js"
import { createUiSnapshotCache } from "./ui-snapshot-cache.js"

export { DEFAULT_WOTTER_UI_PORT, registerWotterUiFromConfig, UI_BIND_HOST, WOTTER_TOOL_KEY, WOTTER_UI_HEALTH_PATH, WOTTER_UI_LABEL }

/** Running loopback Web UI server handle. */
export interface StatusUiServer {
  readonly host: string
  readonly port: number
  /** Bound port of the optional `*.localhost` loopback proxy listener (`null` when not bound). */
  readonly proxyPort: number | null
  /** Active pretty `*.localhost` base URL advertised for wotter (`null` when pretty URLs disabled). */
  readonly prettyBaseUrl: string | null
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
  /** Shared health-check cache populated by `wotter serve` update cycles (reused unless `?refresh=1`). */
  readonly healthCache?: HealthCheckCache
  /** Clock function (epoch ms) for deterministic cache expiry testing. */
  readonly nowMs?: () => number
  /** Optional dedicated loopback port (e.g. `80`) for zero-port `*.localhost` routing; fails open if privileged/occupied. */
  readonly proxyPort?: number
  /** Rewrite local loopback URLs to `*.localhost` in rendered launchers, `/api/status`, and `/api/cockpits`. */
  readonly prettyUrls?: boolean
  /** Optional injectable task creator for `POST /api/tasks` (tests and live previews). */
  readonly createTask?: AttentionTaskCreator
  readonly getHealthLayer?: (forceRefresh: boolean) => Promise<LayerSnapshot>
  readonly getActivityLayer?: (forceRefresh: boolean) => Promise<LayerSnapshot>
  readonly runTracehoundCli?: (args: readonly string[], timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<TracehoundCliResult>
  readonly connectionCheckStore?: MapConnectionCheckStore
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

function bindServer(server: Server, port: number, host: string = UI_BIND_HOST): Promise<{ readonly ok: true; readonly port: number } | { readonly ok: false; readonly error: NodeJS.ErrnoException }> {
  return new Promise((resolveBind) => {
    const onError = (err: NodeJS.ErrnoException) => resolveBind({ ok: false, error: err })
    server.once("error", onError)
    server.listen(port, host, () => {
      server.off("error", onError)
      const addr = server.address()
      resolveBind({ ok: true, port: typeof addr === "object" && addr ? addr.port : port })
    })
  })
}

function closeServer(server: Server | null): Promise<void> {
  if (!server) return Promise.resolve()
  return new Promise((resolveClose) => {
    server.closeAllConnections?.()
    server.close(() => resolveClose())
  })
}

/**
 * Start wotter's loopback-only read-only status HTTP server on 127.0.0.1:<config.uiPort>,
 * plus optional `*.localhost` host-header reverse proxying (and fail-open `proxyPort` listener).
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

  const selfPorts = new Set<number>()
  let activePrettyBaseUrl: string | null = null
  const getRoutes = () => resolveLocalProxyRoutes(config.targets, env, selfPorts)

  const cockpitDiscovery = () =>
    createCmoniqUiDiscoveryCache({
      excludeTool: WOTTER_TOOL_KEY,
      env,
      ...(activePrettyBaseUrl ? { prettyProxyUrl: activePrettyBaseUrl } : {}),
      ...(options.probeFetch ? { fetchImpl: options.probeFetch } : {}),
    })
  let discoveryCache: ReturnType<typeof createCmoniqUiDiscoveryCache> | null = null

  const snapshotCache = createUiSnapshotCache({
    cacheTtlMs: options.snapshotCacheTtlMs ?? 0,
    healthCache: options.healthCache,
    nowMs: options.nowMs,
    fetchSnapshots: options.getSnapshots
      ? async () => options.getSnapshots!()
      : async (forceRefresh: boolean) => {
          const local = inspectTargets(config, { deps: { ...options.inspectDeps, env } })
          return probeHealthTargets(config, local, {
            runner: options.runner,
            fetchImpl: options.fetchImpl,
            healthCache: options.healthCache,
            healthCacheMode: forceRefresh ? "force" : "reuse",
          })
        },
  })
  const getSnapshots = (forceRefresh: boolean) => snapshotCache.get(forceRefresh)
  const connectionCheckStore =
    options.connectionCheckStore ?? createMapConnectionCheckStore({ env, nowMs: options.nowMs })

  const formatSsrEntries = (): readonly CockpitUiEntry[] => {
    const rawEntries = extractCockpitEntries(config.targets)
    const baseUrl = activePrettyBaseUrl
    if (!baseUrl) return rawEntries
    const routes = getRoutes()
    return rawEntries.map((entry) => {
      const match = routes.byTargetName.get(entry.name)
      if (!match) return entry
      const prettyUrl = `${formatPrettyLocalUrl(match.slug, baseUrl, match.basePath)}${match.basePath.endsWith("/") ? "/" : ""}`
      return { ...entry, uiUrl: prettyUrl }
    })
  }

  const handleRequest = (req: IncomingMessage, res: ServerResponse, listenerPort: number): void => {
    const subdomain = extractLocalhostSubdomain(req.headers.host)
    if (subdomain && subdomain !== WOTTER_TOOL_KEY) {
      handleLocalhostProxyRequest(req, res, subdomain, getRoutes(), { tokenCss, listenerPort })
      return
    }

    const parsedUrl = new URL(req.url ?? "/", `http://${UI_BIND_HOST}`)
    const urlPath = parsedUrl.pathname
    if (urlPath === "/api/tasks") {
      void handleCreateTaskRequest(req, res, {
        repoRoot: config.repoRoot,
        targets: config.targets,
        env,
        logger,
        runner: options.runner,
        prettyBaseUrl: activePrettyBaseUrl,
        getSnapshots,
        createTask: options.createTask,
      })
      return
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendResponse(res, 405, "application/json; charset=utf-8", JSON.stringify({ error: "method_not_allowed" }), {
        Allow: "GET, HEAD",
      })
      return
    }
    if (urlPath === "/") {
      const embedPane = parsedUrl.searchParams.get("embed") === "pane"
      const htmlPage =
        req.method === "HEAD"
          ? ""
          : renderStatusPage(tokenCss, readTaskybaraPauseSnapshot(env), formatSsrEntries(), {
              embedPane,
              taskybaraRegistered: isTaskybaraRegistered(env),
            })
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
    if (handleMapRouteRequest(req, res, parsedUrl, { config, env, logger, getSnapshots, getHealthLayer: options.getHealthLayer, getActivityLayer: options.getActivityLayer, fetchImpl: options.fetchImpl, runTracehoundCli: options.runTracehoundCli, connectionCheckStore })) {
      return
    }
    if (urlPath === "/healthz") {
      const payload = JSON.stringify({ ok: true, service: WOTTER_TOOL_KEY })
      sendResponse(res, 200, "application/json; charset=utf-8", req.method === "HEAD" ? "" : payload)
      return
    }
    if (urlPath === "/api/cockpits") {
      const forceRefresh = parsedUrl.searchParams.get("refresh") === "1"
      ;(discoveryCache ??= cockpitDiscovery())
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
          const targets = applyPrettyUrlsToSnapshots(entry.targets, getRoutes(), activePrettyBaseUrl)
          const payload = JSON.stringify({
            checkedAt: entry.checkedAt,
            pollIntervalSeconds: config.pollIntervalSeconds,
            prettyBaseUrl: activePrettyBaseUrl,
            taskybaraRegistered: isTaskybaraRegistered(env),
            taskybaraPause: readTaskybaraPauseSnapshot(env),
            targets,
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
  }

  let boundPort = config.uiPort
  const uiBindHost = config.uiHost ?? UI_BIND_HOST
  const server = createServer((req, res) => handleRequest(req, res, boundPort))
  server.on("upgrade", (req, socket, head) => handleLocalhostUpgrade(req, socket, head, getRoutes()))

  const uiBind = await bindServer(server, config.uiPort, uiBindHost)
  if (!uiBind.ok) {
    logger.warn("wotter status UI failed to bind port; continuing update loop", {
      event: "wotter.ui.bind_failed",
      host: uiBindHost,
      port: config.uiPort,
      error: uiBind.error.message,
    })
    return null
  }
  boundPort = uiBind.port
  selfPorts.add(boundPort)

  const requestedProxyPort = options.proxyPort ?? 0
  let proxyServer: Server | null = null
  let boundProxyPort: number | null = null
  if (requestedProxyPort > 0 && requestedProxyPort !== boundPort) {
    let activeProxyListenerPort = requestedProxyPort
    const candidateProxy = createServer((req, res) => handleRequest(req, res, activeProxyListenerPort))
    candidateProxy.on("upgrade", (req, socket, head) => handleLocalhostUpgrade(req, socket, head, getRoutes()))
    const proxyBind = await bindServer(candidateProxy, requestedProxyPort, UI_BIND_HOST)
    if (proxyBind.ok) {
      proxyServer = candidateProxy
      boundProxyPort = proxyBind.port
      activeProxyListenerPort = boundProxyPort
      selfPorts.add(boundProxyPort)
      logger.info("wotter *.localhost proxy listening on loopback", {
        event: "wotter.proxy.started",
        url: formatWotterProxyBaseUrl(boundProxyPort),
        port: boundProxyPort,
      })
    } else {
      logger.info("wotter *.localhost proxy port skipped; falling back to uiPort for pretty URLs", {
        event: "wotter.proxy.bind_skipped",
        port: requestedProxyPort,
        fallbackPort: boundPort,
        code: proxyBind.error.code ?? "UNKNOWN",
      })
    }
  }

  const enablePretty = options.prettyUrls ?? boundProxyPort !== null
  activePrettyBaseUrl = enablePretty ? formatWotterProxyBaseUrl(boundProxyPort ?? boundPort) : null
  discoveryCache = cockpitDiscovery()

  const uiUrl = `http://${advertisedUiHost(uiBindHost)}:${boundPort}`
  const registration =
    options.registerUi === false
      ? { registered: false, cleanup: () => {} }
      : await registerRunningToolUi({
          tool: WOTTER_TOOL_KEY,
          url: uiUrl,
          ...(activePrettyBaseUrl ? { proxyUrl: activePrettyBaseUrl } : {}),
          label: WOTTER_UI_LABEL,
          healthPath: WOTTER_UI_HEALTH_PATH,
          ephemeral: boundPort !== DEFAULT_WOTTER_UI_PORT,
          env,
          ...(options.probeFetch ? { fetchImpl: options.probeFetch } : {}),
        })

  logger.info("wotter status UI listening", {
    event: "wotter.ui.started",
    host: uiBindHost,
    url: uiUrl,
    ...(activePrettyBaseUrl ? { prettyUrl: activePrettyBaseUrl } : {}),
  })

  return {
    host: uiBindHost,
    port: boundPort,
    proxyPort: boundProxyPort,
    prettyBaseUrl: activePrettyBaseUrl,
    close: async () => {
      registration.cleanup()
      await Promise.all([closeServer(proxyServer), closeServer(server)])
    },
  }
}
