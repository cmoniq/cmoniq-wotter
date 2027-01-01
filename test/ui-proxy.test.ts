import assert from "node:assert/strict"
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http"
import { createServer as createNetServer } from "node:net"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setCmoniqToolUi, readCmoniqToolUis } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import { isLocalUiTarget } from "../src/ui-cockpit.js"
import {
  describePrettyUrlsReadiness,
  extractLocalhostSubdomain,
  resolveLocalProxyRoutes,
  rewriteSameOriginHeader,
} from "../src/ui-proxy.js"
import { startStatusUiServer } from "../src/ui-server.js"

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
    srv.on("error", reject)
  })
}

async function rawRequest(options: {
  readonly port: number
  readonly hostHeader: string
  readonly path: string
  readonly method?: string
  readonly headers?: Record<string, string>
  readonly body?: string
}): Promise<{ readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }> {
  return new Promise((resolveReq, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port,
        path: options.path,
        method: options.method ?? "GET",
        headers: { Host: options.hostHeader, ...(options.headers ?? {}) },
      },
      (res) => {
        let data = ""
        res.setEncoding("utf8")
        res.on("data", (chunk) => { data += chunk })
        res.on("end", () => resolveReq({ status: res.statusCode ?? 0, headers: res.headers, body: data }))
      },
    )
    req.on("error", reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

async function startEchoServer(
  handler: (req: { method: string; url: string; host: string; origin: string; forwardedHost: string; body: string }) => {
    status: number
    headers?: Record<string, string>
    body: string
  },
): Promise<{ readonly port: number; readonly url: string; close(): Promise<void> }> {
  const srv: Server = createHttpServer((req, res) => {
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (c) => { body += c })
    req.on("end", () => {
      const out = handler({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        host: String(req.headers.host ?? ""),
        origin: String(req.headers.origin ?? ""),
        forwardedHost: String(req.headers["x-forwarded-host"] ?? ""),
        body,
      })
      res.writeHead(out.status, { "Content-Type": "application/json; charset=utf-8", ...(out.headers ?? {}) })
      res.end(out.body)
    })
  })
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()))
  const port = (srv.address() as { port: number }).port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => { srv.closeAllConnections?.(); srv.close(() => r()) }),
  }
}

describe("SRQ-WOT-006 & SRQ-WOT-007: built-in zero-dependency *.localhost pretty URLs proxy", () => {
  it("parses valid *.localhost subdomains, classifies *.localhost as local, and excludes non-loopback/self targets", () => {
    assert.equal(extractLocalhostSubdomain("reqcoon.localhost"), "reqcoon")
    assert.equal(extractLocalhostSubdomain("RATTORNEY.LOCALHOST:4176"), "rattorney")
    assert.equal(extractLocalhostSubdomain("127.0.0.1:4176"), null)
    assert.equal(extractLocalhostSubdomain("localhost:4176"), null)
    assert.equal(extractLocalhostSubdomain("a.b.localhost"), null)
    assert.equal(extractLocalhostSubdomain("evil.example.com"), null)

    assert.equal(isLocalUiTarget("health-check", "http://cmoniq.localhost/design-preview/"), true)
    assert.equal(isLocalUiTarget("health-check", "https://forgejo.example/"), false)

    // Same-origin Origin header rewriting for *.localhost proxy (preserves foreign/mismatched/malformed origins)
    assert.equal(rewriteSameOriginHeader("http://rattorney.localhost", "rattorney.localhost", "http://127.0.0.1:4175"), "http://127.0.0.1:4175")
    assert.equal(rewriteSameOriginHeader("http://RATTORNEY.LOCALHOST:80", "rattorney.localhost", "http://127.0.0.1:4175"), "http://127.0.0.1:4175")
    assert.equal(rewriteSameOriginHeader("http://rattorney.localhost:4176", "rattorney.localhost:4176", "http://127.0.0.1:4175"), "http://127.0.0.1:4175")
    assert.equal(rewriteSameOriginHeader("https://rattorney.localhost", "rattorney.localhost", "http://127.0.0.1:4175"), "https://rattorney.localhost")
    assert.equal(rewriteSameOriginHeader("http://reqcoon.localhost", "rattorney.localhost", "http://127.0.0.1:4175"), "http://reqcoon.localhost")
    assert.equal(rewriteSameOriginHeader("http://rattorney.localhost:9999", "rattorney.localhost", "http://127.0.0.1:4175"), "http://rattorney.localhost:9999")
    assert.equal(rewriteSameOriginHeader("https://evil.example", "rattorney.localhost", "http://127.0.0.1:4175"), "https://evil.example")
    assert.equal(rewriteSameOriginHeader("null", "rattorney.localhost", "http://127.0.0.1:4175"), "null")
    assert.equal(rewriteSameOriginHeader("http://rattorney.localhost/", "rattorney.localhost", "http://127.0.0.1:4175"), "http://rattorney.localhost/")
    assert.equal(rewriteSameOriginHeader(undefined, "rattorney.localhost", "http://127.0.0.1:4175"), undefined)

    const dir = mkdtempSync(join(tmpdir(), "wot-routes-"))
    try {
      const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: join(dir, "tools.json") }
      setCmoniqToolUi(join(dir, "tools.json"), "rattorney", {
        uiUrl: "http://127.0.0.1:4175",
        uiLabel: "rattorney Tasks",
      })
      const routes = resolveLocalProxyRoutes(
        [
          { name: "reqcoon-ui", kind: "service", unit: "reqcoon-ui", uiUrl: "http://127.0.0.1:4173/", uiLabel: "reqcoon Cockpit", dependsOn: [] },
          { name: "cmoniq-site-preview", kind: "service", unit: "site", uiUrl: "http://127.0.0.1:4177/", uiLabel: "Cmoniq Site Preview", dependsOn: [] },
          { name: "cmoniq-design-preview", kind: "health-check", uiUrl: "http://127.0.0.1:4177/design-preview/", uiLabel: "Cmoniq Site Design", healthCheck: { url: "http://127.0.0.1:4177/design-preview/" }, dependsOn: [] },
          { name: "cmoniq-tools-design-preview", kind: "health-check", uiUrl: "http://127.0.0.1:4177/design-system/", uiLabel: "Cmoniq Tools Design", healthCheck: { url: "http://127.0.0.1:4177/design-system/" }, dependsOn: [] },
          { name: "self-loop", kind: "service", unit: "wotter", uiUrl: "http://127.0.0.1:4176/", uiLabel: "Self", dependsOn: [] },
          { name: "board-forgejo", kind: "health-check", uiUrl: "https://forgejo.example/", uiLabel: "Forgejo", healthCheck: { url: "https://forgejo.example/" }, dependsOn: [] },
        ],
        env,
        new Set([4176]),
      )

      assert.equal(routes.bySlug.get("reqcoon")?.upstreamPort, 4173)
      assert.equal(routes.bySlug.get("rattorney")?.upstreamPort, 4175)
      assert.equal(routes.bySlug.get("cmoniq")?.upstreamPort, 4177)
      assert.equal(routes.bySlug.get("site-design")?.redirectToSlug, "cmoniq")
      assert.equal(routes.bySlug.get("site-design")?.redirectPath, "/design-preview/")
      assert.equal(routes.bySlug.get("tools-design")?.redirectToSlug, "cmoniq")
      assert.equal(routes.bySlug.get("tools-design")?.redirectPath, "/design-system/")
      assert.equal(routes.byTargetName.get("cmoniq-design-preview")?.slug, "cmoniq")
      assert.equal(routes.byTargetName.get("cmoniq-design-preview")?.basePath, "/design-preview/")
      assert.equal(routes.byTargetName.get("cmoniq-tools-design-preview")?.slug, "cmoniq")
      assert.equal(routes.byTargetName.get("cmoniq-tools-design-preview")?.basePath, "/design-system/")
      assert.equal(routes.bySlug.has("self-loop"), false, "self listener ports must never be proxied")
      assert.equal(routes.bySlug.has("board-forgejo"), false, "non-loopback board targets must never be proxied")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("proxies sibling *.localhost HTTP requests, preserves wotter.localhost read-only 405, rewrites redirects/UI links, and validates proxyPort (WF-WOT-02)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wot-proxy-live-"))
    mkdirSync(join(dir, "repo"), { recursive: true })
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }

    // Validate proxyPort refusal on invalid value
    const badCfg = join(dir, "bad.json")
    writeFileSync(badCfg, JSON.stringify({ repoRoot: join(dir, "repo"), proxyPort: 70000, targets: [{ name: "a", kind: "health-check", healthCheck: { url: "http://127.0.0.1:1/" } }] }))
    assert.equal(loadConfig(badCfg).ok, false)

    const upstream = await startEchoServer((req) => {
      if (req.url === "/healthz") return { status: 200, body: JSON.stringify({ ok: true, service: "reqcoon" }) }
      if (req.url === "/redir") {
        return { status: 302, headers: { Location: `http://127.0.0.1:${upstream.port}/after` }, body: "" }
      }
      return { status: 200, body: JSON.stringify(req) }
    })
    const siteUpstream = await startEchoServer((req) => ({ status: 200, body: JSON.stringify(req) }))
    const deadPort = await findFreePort()
    const uiPort = await findFreePort()
    const proxyPort = await findFreePort()

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: join(dir, "repo"),
        pollIntervalSeconds: 60,
        uiPort,
        proxyPort,
        stateDir: join(dir, "state"),
        targets: [
          { name: "reqcoon-ui", kind: "service", unit: "reqcoon-ui", uiUrl: `${upstream.url}/`, uiLabel: "reqcoon Cockpit" },
          { name: "cmoniq-site-preview", kind: "service", unit: "site", uiUrl: `${siteUpstream.url}/`, uiLabel: "Cmoniq Site Preview" },
          { name: "cmoniq-design-preview", kind: "health-check", uiUrl: `${siteUpstream.url}/design-preview/`, uiLabel: "Cmoniq Site Design", healthCheck: { url: `${siteUpstream.url}/design-preview/` } },
          { name: "cmoniq-tools-design-preview", kind: "health-check", uiUrl: `${siteUpstream.url}/design-system/`, uiLabel: "Cmoniq Tools Design", healthCheck: { url: `${siteUpstream.url}/design-system/` } },
          { name: "dead-ui", kind: "service", unit: "dead-ui", uiUrl: `http://127.0.0.1:${deadPort}/`, uiLabel: "Dead UI" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    setCmoniqToolUi(registryPath, "reqcoon", { uiUrl: upstream.url, uiLabel: "reqcoon Cockpit", uiHealthPath: "/healthz" })

    const logger = createLogger({ name: "wotter-proxy-test", logDir: join(dir, "logs"), console: false })
    const server = await startStatusUiServer({
      config: loaded.config,
      logger,
      env,
      proxyPort,
      prettyUrls: true,
      getSnapshots: async () => [
        { name: "reqcoon-ui", kind: "service", status: "current", desiredIdentity: "a", observedIdentity: "a", reason: "active", dependsOn: [], uiUrl: `${upstream.url}/`, uiLabel: "reqcoon Cockpit" },
        { name: "cmoniq-design-preview", kind: "health-check", status: "current", desiredIdentity: "a", observedIdentity: "a", reason: "HTTP 200", dependsOn: [], uiUrl: `${siteUpstream.url}/design-preview/`, uiLabel: "Cmoniq Site Design" },
        { name: "cmoniq-tools-design-preview", kind: "health-check", status: "current", desiredIdentity: "a", observedIdentity: "a", reason: "HTTP 200", dependsOn: [], uiUrl: `${siteUpstream.url}/design-system/`, uiLabel: "Cmoniq Tools Design" },
      ],
    })
    assert.ok(server)
    try {
      assert.equal(server.proxyPort, proxyPort)
      assert.equal(server.prettyBaseUrl, `http://wotter.localhost:${proxyPort}`)

      // wotter registers uiProxyUrl in cmoniq-tools.json so sibling switchers get pretty URLs automatically
      const wotterEntry = readCmoniqToolUis(registryPath).find((e) => e.tool === "wotter")
      assert.equal(wotterEntry?.proxyUrl, `http://wotter.localhost:${proxyPort}`)

      // 1. Sibling GET & POST proxied transparently through proxyPort
      const getRes = await rawRequest({ port: proxyPort, hostHeader: `reqcoon.localhost:${proxyPort}`, path: "/hello?x=1" })
      assert.equal(getRes.status, 200)
      const echoed = JSON.parse(getRes.body) as { method: string; url: string; forwardedHost: string }
      assert.equal(echoed.method, "GET")
      assert.equal(echoed.url, "/hello?x=1")
      assert.equal(echoed.forwardedHost, `reqcoon.localhost:${proxyPort}`)

      const postRes = await rawRequest({
        port: proxyPort,
        hostHeader: `reqcoon.localhost:${proxyPort}`,
        path: "/save",
        method: "POST",
        headers: { Origin: `http://reqcoon.localhost:${proxyPort}` },
        body: '{"ok":true}',
      })
      assert.equal(postRes.status, 200)
      const postEcho = JSON.parse(postRes.body) as { body: string; origin: string; host: string; forwardedHost: string }
      assert.equal(postEcho.body, '{"ok":true}')
      assert.equal(postEcho.host, `127.0.0.1:${upstream.port}`)
      assert.equal(postEcho.origin, upstream.url, "same-origin *.localhost Origin must rewrite to upstreamOrigin")
      assert.equal(postEcho.forwardedHost, `reqcoon.localhost:${proxyPort}`)

      // Cross-origin, sibling-subdomain, and wrong-port Origins must pass through untouched so upstream refuses them
      for (const foreignOrigin of [
        "https://evil.example",
        `http://rattorney.localhost:${proxyPort}`,
        "http://reqcoon.localhost:9999",
      ]) {
        const foreignPost = await rawRequest({
          port: proxyPort,
          hostHeader: `reqcoon.localhost:${proxyPort}`,
          path: "/save",
          method: "POST",
          headers: { Origin: foreignOrigin },
          body: '{"ok":true}',
        })
        assert.equal(foreignPost.status, 200)
        assert.equal((JSON.parse(foreignPost.body) as { origin: string }).origin, foreignOrigin)
      }

      // 2. Upstream Location redirect rewritten back to pretty *.localhost host
      const redirRes = await rawRequest({ port: proxyPort, hostHeader: `reqcoon.localhost:${proxyPort}`, path: "/redir" })
      assert.equal(redirRes.status, 302)
      assert.equal(redirRes.headers["location"], `http://reqcoon.localhost:${proxyPort}/after`)

      // 3. Alias subdomains `site-design.localhost` and `tools-design.localhost` redirect to their previews
      const siteAliasRes = await rawRequest({ port: proxyPort, hostHeader: `site-design.localhost:${proxyPort}`, path: "/" })
      assert.equal(siteAliasRes.status, 302)
      assert.equal(siteAliasRes.headers["location"], `http://cmoniq.localhost:${proxyPort}/design-preview/`)
      const toolsAliasRes = await rawRequest({ port: proxyPort, hostHeader: `tools-design.localhost:${proxyPort}`, path: "/" })
      assert.equal(toolsAliasRes.status, 302)
      assert.equal(toolsAliasRes.headers["location"], `http://cmoniq.localhost:${proxyPort}/design-system/`)

      // 4. `wotter.localhost` serves wotter's own cockpit read-only (200 on GET, 405 on POST)
      const wotterGet = await rawRequest({ port: proxyPort, hostHeader: `wotter.localhost:${proxyPort}`, path: "/" })
      assert.equal(wotterGet.status, 200)
      assert.ok(wotterGet.body.includes(`http://reqcoon.localhost:${proxyPort}/`))
      const wotterPost = await rawRequest({ port: proxyPort, hostHeader: `wotter.localhost:${proxyPort}`, path: "/", method: "POST" })
      assert.equal(wotterPost.status, 405)
      assert.equal(wotterPost.headers["allow"], "GET, HEAD")

      // 5. `/api/status` rewrites local uiUrls to pretty *.localhost while preserving upstreamUrl
      const statusRes = await rawRequest({ port: proxyPort, hostHeader: `wotter.localhost:${proxyPort}`, path: "/api/status" })
      const statusPayload = JSON.parse(statusRes.body) as {
        prettyBaseUrl: string
        targets: Array<{ name: string; uiUrl?: string; upstreamUrl?: string }>
      }
      assert.equal(statusPayload.prettyBaseUrl, `http://wotter.localhost:${proxyPort}`)
      const reqTarget = statusPayload.targets.find((t) => t.name === "reqcoon-ui")
      assert.equal(reqTarget?.uiUrl, `http://reqcoon.localhost:${proxyPort}/`)
      assert.equal(reqTarget?.upstreamUrl, `${upstream.url}/`)
      const designTarget = statusPayload.targets.find((t) => t.name === "cmoniq-design-preview")
      assert.equal(designTarget?.uiUrl, `http://cmoniq.localhost:${proxyPort}/design-preview/`)
      const toolsDesignTarget = statusPayload.targets.find((t) => t.name === "cmoniq-tools-design-preview")
      assert.equal(toolsDesignTarget?.uiUrl, `http://cmoniq.localhost:${proxyPort}/design-system/`)

      // 6. Unknown subdomain returns 404 HTML cockpit directory; stopped upstream returns 502 with fix command
      const notFoundHtml = await rawRequest({ port: proxyPort, hostHeader: `unknown.localhost:${proxyPort}`, path: "/" })
      assert.equal(notFoundHtml.status, 404)
      assert.ok(notFoundHtml.body.includes("wotter Cockpit"))
      const badGwHtml = await rawRequest({ port: proxyPort, hostHeader: `dead.localhost:${proxyPort}`, path: "/" })
      assert.equal(badGwHtml.status, 502)
      assert.ok(badGwHtml.body.includes("wotter update dead-ui"))

      // 6b. API / JSON / browser fetch() calls to a stopped upstream or unknown subdomain receive JSON errors (never HTML)
      const deadConflictPost = await rawRequest({
        port: proxyPort,
        hostHeader: `dead.localhost:${proxyPort}`,
        path: "/api/backend/conflicts/resolve",
        method: "POST",
        headers: {
          Accept: "*/*",
          "Content-Type": "application/json",
          "Sec-Fetch-Dest": "empty",
        },
        body: JSON.stringify({ id: "tasks/task:1", keep: "remote" }),
      })
      assert.equal(deadConflictPost.status, 502)
      assert.match(String(deadConflictPost.headers["content-type"] ?? ""), /^application\/json\b/i)
      const deadConflictJson = JSON.parse(deadConflictPost.body) as { error?: string; detail?: string; service?: string }
      assert.equal(deadConflictJson.error, "upstream_unavailable")
      assert.equal(deadConflictJson.service, "dead-ui")
      assert.ok(deadConflictJson.detail && deadConflictJson.detail.length > 0)

      const deadApiGet = await rawRequest({
        port: proxyPort,
        hostHeader: `dead.localhost:${proxyPort}`,
        path: "/api/tasks",
        headers: { Accept: "*/*" },
      })
      assert.equal(deadApiGet.status, 502)
      assert.match(String(deadApiGet.headers["content-type"] ?? ""), /^application\/json\b/i)
      assert.equal((JSON.parse(deadApiGet.body) as { error?: string }).error, "upstream_unavailable")

      const unknownApiPost = await rawRequest({
        port: proxyPort,
        hostHeader: `unknown.localhost:${proxyPort}`,
        path: "/api/backend/conflicts/resolve",
        method: "POST",
        headers: { Accept: "*/*", "Content-Type": "application/json" },
        body: "{}",
      })
      assert.equal(unknownApiPost.status, 404)
      assert.match(String(unknownApiPost.headers["content-type"] ?? ""), /^application\/json\b/i)
      const unknownApiJson = JSON.parse(unknownApiPost.body) as { error?: string; detail?: string }
      assert.equal(unknownApiJson.error, "unknown_local_service")
      assert.ok(unknownApiJson.detail && unknownApiJson.detail.length > 0)

      // 7. Doctor readiness helper returns non-fatal guidance
      const readyDisabled = describePrettyUrlsReadiness(4176, 0, "linux")
      assert.equal(readyDisabled.ok, true)
      assert.match(readyDisabled.detail, /disabled/)
      const readyWin = describePrettyUrlsReadiness(4176, 80, "win32")
      assert.equal(readyWin.ok, true)
      assert.match(readyWin.detail, /zero-port/)
    } finally {
      await server.close()
      await upstream.close()
      await siteUpstream.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
