/**
 * Route-table resolution, `*.localhost` Host parsing, pretty-URL rewriting, and
 * port-80 readiness reporting for wotter's built-in loopback host router.
 */
import { existsSync, readFileSync } from "node:fs"
import {
  cmoniqToolsPath,
  formatPrettyLocalUrl,
  prettyToolSlug,
  readCmoniqToolUis,
} from "@cmoniq/cmoniq-config"
import type { TargetSnapshot, WotterTarget } from "./types.js"

/** Default zero-port loopback proxy port attempted fail-open by `wotter serve`. */
export const DEFAULT_PROXY_PORT = 80

const DIRECT_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
const VALID_SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** One resolved `*.localhost` reverse-proxy or alias route. */
export interface LocalProxyRoute {
  readonly slug: string
  readonly targetName: string
  readonly label: string
  readonly upstreamOrigin: string
  readonly upstreamHost: string
  readonly upstreamPort: number
  readonly basePath: string
  readonly redirectToSlug?: string
  readonly redirectPath?: string
}

/** Snapshot of all currently known `*.localhost` loopback routes. */
export interface LocalProxyRouteTable {
  readonly bySlug: ReadonlyMap<string, LocalProxyRoute>
  readonly byTargetName: ReadonlyMap<string, { readonly slug: string; readonly basePath: string; readonly upstreamUrl: string }>
}

/** Return true only for direct loopback hostnames (`127.0.0.1`, `localhost`, `::1`). */
export function isDirectLoopbackHost(hostname: string): boolean {
  return DIRECT_LOOPBACK_HOSTS.has(hostname.trim().toLowerCase())
}

/** Extract the single DNS label `<slug>` from a `Host: <slug>.localhost[:port]` header, or `null`. */
export function extractLocalhostSubdomain(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed || trimmed.startsWith("[")) return null
  const colonIdx = trimmed.indexOf(":")
  const hostname = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed
  if (!hostname.endsWith(".localhost")) return null
  const slug = hostname.slice(0, -".localhost".length)
  return VALID_SUBDOMAIN_RE.test(slug) ? slug : null
}

/** Build the proxy base URL advertised for wotter (`http://wotter.localhost` on port 80, else with `:port`). */
export function formatWotterProxyBaseUrl(port: number): string {
  return port === 80 ? "http://wotter.localhost" : `http://wotter.localhost:${port}`
}

function parseLoopbackUpstream(
  rawUrl: string,
  selfPorts: ReadonlySet<number>,
): { readonly origin: string; readonly host: string; readonly port: number; readonly pathname: string } | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== "http:") return null
    const host = parsed.hostname.toLowerCase()
    if (!isDirectLoopbackHost(host)) return null
    const port = parsed.port ? Number(parsed.port) : 80
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || selfPorts.has(port)) return null
    const cleanHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
    return {
      origin: `${parsed.protocol}//${parsed.host}`,
      host: cleanHost,
      port,
      pathname: parsed.pathname || "/",
    }
  } catch {
    return null
  }
}

/** Build the live loopback `*.localhost` route table from wotter targets and `cmoniq-tools.json`. */
export function resolveLocalProxyRoutes(
  targets: readonly WotterTarget[],
  env: NodeJS.ProcessEnv,
  selfPorts: ReadonlySet<number>,
): LocalProxyRouteTable {
  const candidates: Array<{
    readonly name: string
    readonly label: string
    readonly uiUrl: string
    readonly upstream: NonNullable<ReturnType<typeof parseLoopbackUpstream>>
  }> = []
  const seenNames = new Set<string>()

  for (const target of targets) {
    if ((target.kind !== "service" && target.kind !== "health-check") || !target.uiUrl) continue
    const upstream = parseLoopbackUpstream(target.uiUrl, selfPorts)
    if (!upstream) continue
    seenNames.add(target.name)
    candidates.push({ name: target.name, label: target.uiLabel ?? target.name, uiUrl: target.uiUrl, upstream })
  }

  try {
    for (const reg of readCmoniqToolUis(cmoniqToolsPath(env), { excludeTool: "wotter" })) {
      if (seenNames.has(reg.tool)) continue
      const upstream = parseLoopbackUpstream(reg.url, selfPorts)
      if (!upstream) continue
      seenNames.add(reg.tool)
      candidates.push({ name: reg.tool, label: reg.label, uiUrl: reg.url, upstream })
    }
  } catch {
    // Fail open if tools registry is unreadable so proxy still serves configured targets.
  }

  const bySlug = new Map<string, LocalProxyRoute>()
  const byTargetName = new Map<string, { readonly slug: string; readonly basePath: string; readonly upstreamUrl: string }>()
  const rootSlugByOrigin = new Map<string, string>()

  for (const item of candidates) {
    if (item.upstream.pathname !== "/") continue
    const slug = prettyToolSlug(item.name)
    if (slug === "wotter") continue
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        targetName: item.name,
        label: item.label,
        upstreamOrigin: item.upstream.origin,
        upstreamHost: item.upstream.host,
        upstreamPort: item.upstream.port,
        basePath: "",
      })
    }
    if (!rootSlugByOrigin.has(item.upstream.origin)) rootSlugByOrigin.set(item.upstream.origin, slug)
    byTargetName.set(item.name, { slug, basePath: "/", upstreamUrl: item.uiUrl })
  }

  for (const item of candidates) {
    if (item.upstream.pathname === "/") continue
    const slug = prettyToolSlug(item.name)
    if (slug === "wotter") continue
    const existingRootSlug = rootSlugByOrigin.get(item.upstream.origin)
    if (existingRootSlug) {
      byTargetName.set(item.name, { slug: existingRootSlug, basePath: item.upstream.pathname, upstreamUrl: item.uiUrl })
      if (!bySlug.has(slug)) {
        bySlug.set(slug, {
          slug,
          targetName: item.name,
          label: item.label,
          upstreamOrigin: item.upstream.origin,
          upstreamHost: item.upstream.host,
          upstreamPort: item.upstream.port,
          basePath: item.upstream.pathname,
          redirectToSlug: existingRootSlug,
          redirectPath: item.upstream.pathname,
        })
      }
      continue
    }
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        targetName: item.name,
        label: item.label,
        upstreamOrigin: item.upstream.origin,
        upstreamHost: item.upstream.host,
        upstreamPort: item.upstream.port,
        basePath: "",
      })
    }
    byTargetName.set(item.name, { slug, basePath: item.upstream.pathname, upstreamUrl: item.uiUrl })
  }

  return { bySlug, byTargetName }
}

/** Rewrite local loopback target `uiUrl`s to their active pretty `*.localhost` URLs while preserving `upstreamUrl`. */
export function applyPrettyUrlsToSnapshots(
  snapshots: readonly TargetSnapshot[],
  routes: LocalProxyRouteTable,
  prettyBaseUrl: string | null,
): readonly TargetSnapshot[] {
  if (!prettyBaseUrl) return snapshots
  return snapshots.map((item) => {
    if (!item.uiUrl) return item
    const match = routes.byTargetName.get(item.name)
    if (!match) return item
    const prettyUrl = `${formatPrettyLocalUrl(match.slug, prettyBaseUrl, match.basePath)}${match.basePath.endsWith("/") ? "/" : ""}`
    return { ...item, uiUrl: prettyUrl, upstreamUrl: item.uiUrl }
  })
}

/** Report read-only pretty `*.localhost` port-80 readiness for `wotter doctor` (always non-fatal). */
export function describePrettyUrlsReadiness(
  uiPort: number,
  proxyPort: number | undefined,
  platform: NodeJS.Platform = process.platform,
): { readonly name: "pretty-urls"; readonly ok: true; readonly detail: string } {
  const effectiveProxy = proxyPort ?? DEFAULT_PROXY_PORT
  if (uiPort <= 0 || effectiveProxy === 0) {
    return { name: "pretty-urls", ok: true, detail: "disabled (uiPort or proxyPort is 0)" }
  }
  if (effectiveProxy !== 80) {
    return { name: "pretty-urls", ok: true, detail: `configured on http://<tool>.localhost:${effectiveProxy}/` }
  }
  if (platform === "linux" && existsSync("/proc/sys/net/ipv4/ip_unprivileged_port_start")) {
    try {
      const start = Number(readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf8").trim())
      if (Number.isInteger(start) && start <= 80) {
        return { name: "pretty-urls", ok: true, detail: "zero-port http://<tool>.localhost/ ready (unprivileged port 80 enabled)" }
      }
      return {
        name: "pretty-urls",
        ok: true,
        detail: `http://<tool>.localhost:${uiPort}/ active; for zero-port http://<tool>.localhost/, run: echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/99-cmoniq-localhost-port80.conf && sudo sysctl --system`,
      }
    } catch {
      // fall through
    }
  }
  if (platform === "win32") {
    return { name: "pretty-urls", ok: true, detail: "zero-port http://<tool>.localhost/ ready (loopback port 80)" }
  }
  return { name: "pretty-urls", ok: true, detail: `http://<tool>.localhost/ on port 80 when permitted (fallback http://<tool>.localhost:${uiPort}/)` }
}
