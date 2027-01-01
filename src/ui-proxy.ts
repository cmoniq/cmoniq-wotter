/**
 * Built-in zero-dependency loopback `*.localhost` HTTP & WebSocket reverse proxy for `@cmoniq/cmoniq-wotter`.
 *
 * Strictly loopback-only: forwards only to validated loopback routes produced by `ui-proxy-routes.ts`.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { connect as netConnect } from "node:net"
import type { Duplex } from "node:stream"
import { formatPrettyLocalUrl } from "@cmoniq/cmoniq-config"
import {
  extractLocalhostSubdomain,
  formatWotterProxyBaseUrl,
  type LocalProxyRouteTable,
} from "./ui-proxy-routes.js"

export {
  applyPrettyUrlsToSnapshots,
  DEFAULT_PROXY_PORT,
  describePrettyUrlsReadiness,
  extractLocalhostSubdomain,
  formatWotterProxyBaseUrl,
  isDirectLoopbackHost,
  resolveLocalProxyRoutes,
  type LocalProxyRoute,
  type LocalProxyRouteTable,
} from "./ui-proxy-routes.js"

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function renderProxyPage(tokenCss: string, title: string, bodyHtml: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${tokenCss}</style></head><body class="lc-drafting-grid"><main class="lc-sheet">${bodyHtml}</main></body></html>`
}

function wantsJson(req: IncomingMessage): boolean {
  const accept = (req.headers.accept ?? "").toLowerCase()
  if (accept.includes("text/html")) return false
  if (accept.includes("application/json")) return true
  const contentType = (req.headers["content-type"] ?? "").toLowerCase()
  if (contentType.includes("application/json") || contentType.includes("+json")) return true
  const fetchDest = (req.headers["sec-fetch-dest"] ?? "").toLowerCase().trim()
  if (fetchDest === "empty") return true
  const method = (req.method ?? "GET").toUpperCase()
  if (method !== "GET" && method !== "HEAD") return true
  const pathname = (req.url ?? "/").split("?")[0] ?? "/"
  return pathname === "/api" || pathname.startsWith("/api/")
}

const HTTP_DEFAULT_PORT = "80"

function parseHttpHostPort(rawHost: string | undefined): { readonly hostname: string; readonly port: string } | null {
  if (!rawHost) return null
  const trimmed = rawHost.trim()
  if (!trimmed || /[\s/?#@]/.test(trimmed)) return null
  try {
    const parsed = new URL(`http://${trimmed}`)
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return null
    return { hostname: parsed.hostname.toLowerCase(), port: parsed.port || HTTP_DEFAULT_PORT }
  } catch {
    return null
  }
}

/**
 * Rewrite a browser `Origin` header to `upstreamOrigin` only when it strictly matches
 * the incoming HTTP `Host` (same-origin request to `<slug>.localhost[:port]`).
 * Cross-origin, wrong-port, non-HTTP, or malformed origins are forwarded untouched so
 * upstream origin guards continue rejecting them.
 */
export function rewriteSameOriginHeader(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  upstreamOrigin: string,
): string | undefined {
  if (originHeader === undefined) return undefined
  const trimmedOrigin = originHeader.trim()
  if (!trimmedOrigin || trimmedOrigin.endsWith("/")) return originHeader
  const incomingHost = parseHttpHostPort(hostHeader)
  if (!incomingHost) return originHeader
  try {
    const parsedOrigin = new URL(trimmedOrigin)
    if (
      parsedOrigin.protocol !== "http:" ||
      parsedOrigin.username ||
      parsedOrigin.password ||
      parsedOrigin.pathname !== "/" ||
      parsedOrigin.search ||
      parsedOrigin.hash
    ) {
      return originHeader
    }
    const originHost = parsedOrigin.hostname.toLowerCase()
    const originPort = parsedOrigin.port || HTTP_DEFAULT_PORT
    if (originHost === incomingHost.hostname && originPort === incomingHost.port) {
      return upstreamOrigin
    }
    return originHeader
  } catch {
    return originHeader
  }
}

function requestPortFromHost(hostHeader: string | undefined, fallbackPort: number): number {
  if (!hostHeader) return fallbackPort
  const idx = hostHeader.lastIndexOf(":")
  if (idx < 0) return 80
  const parsed = Number(hostHeader.slice(idx + 1))
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallbackPort
}

/** Forward an HTTP request for `<slug>.localhost` to its validated loopback upstream. */
export function handleLocalhostProxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  slug: string,
  routes: LocalProxyRouteTable,
  options: { readonly tokenCss: string; readonly listenerPort: number },
): void {
  const effectivePort = requestPortFromHost(req.headers.host, options.listenerPort)
  const reqBase = formatWotterProxyBaseUrl(effectivePort)
  const route = routes.bySlug.get(slug)

  if (!route) {
    if (wantsJson(req)) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      const body = JSON.stringify({
        error: "unknown_local_service",
        host: `${slug}.localhost`,
        detail: `No local service is registered at ${slug}.localhost.`,
      })
      res.end(req.method === "HEAD" ? "" : body)
      return
    }
    const links = [...routes.bySlug.values()]
      .filter((r) => !r.redirectToSlug)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((r) => {
        const href = `${formatPrettyLocalUrl(r.slug, reqBase)}/`
        return `<li><a class="lc-row" href="${escapeHtml(href)}"><span class="lc-row-main"><span class="lc-row-name">${escapeHtml(r.label)}</span><span class="lc-row-detail">${escapeHtml(href)}</span></span></a></li>`
      })
      .join("")
    const html = renderProxyPage(
      options.tokenCss,
      `${slug}.localhost — not found`,
      `<h2>No local service at ${escapeHtml(slug)}.localhost</h2>` +
        `<div class="lc-explain-box warn"><p><strong class="lc-explain-label">Unknown local cockpit:</strong> Start the service or open one of the registered local cockpits below.</p></div>` +
        `<ul class="lc-row-list"><li><a class="lc-row" href="${escapeHtml(reqBase)}/"><span class="lc-row-main"><span class="lc-row-name">wotter Cockpit</span><span class="lc-row-detail">${escapeHtml(reqBase)}/</span></span></a></li>${links}</ul>`,
    )
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
    res.end(req.method === "HEAD" ? "" : html)
    return
  }

  if (route.redirectToSlug) {
    const targetPath = route.redirectPath ?? "/"
    const dest = `${formatPrettyLocalUrl(route.redirectToSlug, reqBase, targetPath)}${targetPath.endsWith("/") ? "/" : ""}`
    res.writeHead(302, { Location: dest, "Cache-Control": "no-store" })
    res.end()
    return
  }

  const outboundHeaders: Record<string, string | string[] | undefined> = { ...req.headers }
  outboundHeaders["host"] = `${route.upstreamHost}:${route.upstreamPort}`
  if (typeof req.headers.origin === "string") {
    outboundHeaders["origin"] = rewriteSameOriginHeader(req.headers.origin, req.headers.host, route.upstreamOrigin)
  }
  if (req.headers.host) outboundHeaders["x-forwarded-host"] = req.headers.host
  outboundHeaders["x-forwarded-proto"] = "http"
  outboundHeaders["x-forwarded-for"] = "127.0.0.1"

  // connection: outside — the page behind a route of the proxy
  const proxyReq = httpRequest(
    {
      host: route.upstreamHost,
      port: route.upstreamPort,
      method: req.method,
      path: req.url ?? "/",
      headers: outboundHeaders,
    },
    (upstreamRes) => {
      const responseHeaders: Record<string, string | string[] | undefined> = { ...upstreamRes.headers }
      const loc = responseHeaders["location"]
      if (typeof loc === "string" && req.headers.host && loc.startsWith(route.upstreamOrigin)) {
        responseHeaders["location"] = `http://${req.headers.host}${loc.slice(route.upstreamOrigin.length)}`
      }
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
      upstreamRes.pipe(res)
    },
  )

  proxyReq.on("error", () => {
    if (res.headersSent) {
      res.end()
      return
    }
    if (wantsJson(req)) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
      const body = JSON.stringify({
        error: "upstream_unavailable",
        service: route.targetName,
        upstream: route.upstreamOrigin,
        detail: `${route.label} is not running or is restarting (${route.upstreamOrigin}) — wait a moment and try again.`,
      })
      res.end(req.method === "HEAD" ? "" : body)
      return
    }
    const html = renderProxyPage(
      options.tokenCss,
      `${route.label} — unavailable`,
      `<h2>${escapeHtml(route.label)} is not running</h2>` +
        `<div class="lc-explain-box bad"><p><strong class="lc-explain-label">Upstream unreachable:</strong> Nothing answered at <code class="lc-mono">${escapeHtml(route.upstreamOrigin)}</code>. Start or update the service in a terminal, then reload.</p></div>` +
        `<pre class="lc-text-well is-wrapped lc-mono">wotter update ${escapeHtml(route.targetName)}</pre>` +
        `<a class="lc-button" href="${escapeHtml(reqBase)}/">Open wotter Cockpit</a>`,
    )
    res.writeHead(502, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
    res.end(req.method === "HEAD" ? "" : html)
  })

  res.on("close", () => {
    if (!res.writableEnded) proxyReq.destroy()
  })
  req.pipe(proxyReq)
}

/** Forward a WebSocket / HTTP Upgrade connection for `<slug>.localhost` strictly to its loopback upstream. */
export function handleLocalhostUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  routes: LocalProxyRouteTable,
): void {
  const slug = extractLocalhostSubdomain(req.headers.host)
  const route = slug && slug !== "wotter" ? routes.bySlug.get(slug) : undefined
  if (!route || route.redirectToSlug) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
    socket.destroy()
    return
  }

  // connection: outside — the page behind a route of the proxy
  const upstream = netConnect(route.upstreamPort, route.upstreamHost, () => {
    const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i]!
      const v = req.rawHeaders[i + 1] ?? ""
      const lowerKey = k.toLowerCase()
      if (lowerKey === "host") {
        lines.push(`${k}: ${route.upstreamHost}:${route.upstreamPort}`)
      } else if (lowerKey === "origin") {
        lines.push(`${k}: ${rewriteSameOriginHeader(v, req.headers.host, route.upstreamOrigin) ?? v}`)
      } else {
        lines.push(`${k}: ${v}`)
      }
    }
    if (req.headers.host) lines.push(`X-Forwarded-Host: ${req.headers.host}`)
    lines.push("X-Forwarded-Proto: http", "", "")
    upstream.write(lines.join("\r\n"))
    if (head.length > 0) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })

  upstream.on("error", () => {
    socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
    socket.destroy()
  })
  socket.on("error", () => upstream.destroy())
}
