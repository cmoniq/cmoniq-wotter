import assert from "node:assert/strict"
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import type { WotterConfig } from "../src/types.js"
import {
  ACTIVITY_LAYER_ENDPOINT,
  ACTIVITY_LAYER_ID,
  fetchReqcoonMapLayer,
  HEALTH_LAYER_ENDPOINT,
  HEALTH_LAYER_ID,
  REQCOON_MAP_LAYERS,
  REQUIREMENTS_LAYER_ENDPOINT,
  REQUIREMENTS_LAYER_ID,
  resolveReqcoonUiUrl,
  WORKFLOWS_LAYER_ENDPOINT,
  WORKFLOWS_LAYER_ID,
  type MapLayerDescriptor,
} from "../src/ui-map.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { resolveWotterConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(prefix = "wotter-reqcoon-layer-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function writeToolsRegistry(homeDir: string, tools: Record<string, unknown>): NodeJS.ProcessEnv {
  const cfgDir = join(homeDir, ".config", "cmoniq")
  mkdirSync(cfgDir, { recursive: true })
  const toolsPath = join(cfgDir, "cmoniq-tools.json")
  writeFileSync(toolsPath, JSON.stringify({ version: 1, tools }), "utf8")
  return {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
    CMONIQ_TOOLS_FILE: toolsPath,
  }
}

async function startStubReqcoonServer(handler: (reqUrl: string) => { status: number; body: string }) {
  const server: Server = createServer((req, res) => {
    const out = handler(req.url ?? "/")
    res.writeHead(out.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
    res.end(out.body)
  })
  await new Promise<void>((res, rej) => {
    server.once("error", rej)
    server.listen(0, UI_BIND_HOST, () => res())
  })
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://${UI_BIND_HOST}:${port}`,
    close: () =>
      new Promise<void>((res) => {
        server.closeAllConnections?.()
        server.close(() => res())
      }),
  }
}

async function startUiOnFreePort(
  options: Omit<Parameters<typeof startStatusUiServer>[0], "config"> & { readonly config: WotterConfig },
) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await new Promise<number>((res, rej) => {
      const srv = createServer()
      srv.listen(0, UI_BIND_HOST, () => {
        const addr = srv.address()
        const p = typeof addr === "object" && addr ? addr.port : 0
        srv.close(() => res(p))
      })
      srv.once("error", rej)
    })
    const started = await startStatusUiServer({ ...options, config: { ...options.config, uiPort: port } })
    if (started) return started
  }
  throw new Error("Could not bind wotter status UI on an ephemeral loopback port.")
}

interface PlaywrightBrowserLike {
  newContext(options: { viewport: { width: number; height: number } }): Promise<{
    newPage(): Promise<{
      on(event: "pageerror", listener: (err: Error) => void): void
      goto(url: string, options?: { waitUntil?: string }): Promise<void>
      click(selector: string): Promise<void>
      waitForFunction<T, A = undefined>(fn: (arg: A) => T, arg?: A, options?: { timeout?: number }): Promise<unknown>
      evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>
    }>
    close(): Promise<void>
  }>
  close(): Promise<void>
}

let sharedBrowser: PlaywrightBrowserLike | null = null
let browserHomeDir: string | null = null
let browserSkipReason: string | false = false

async function getBrowser(): Promise<PlaywrightBrowserLike | null> {
  if (sharedBrowser) return sharedBrowser
  if (browserSkipReason) return null
  const pathDirs = (process.env["PATH"] ?? "").split(delimiter).filter(Boolean)
  let execPath: string | undefined
  for (const bin of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    for (const dir of pathDirs) {
      const full = join(dir, bin)
      try { accessSync(full, constants.X_OK); execPath = full; break } catch { /* continue */ }
    }
    if (execPath) break
  }
  if (!execPath) { browserSkipReason = "Chromium/Chrome is not installed"; return null }
  try {
    const playwrightModuleName = "playwright-core"
    const pw = (await import(playwrightModuleName)) as {
      chromium: { launch(opts: { executablePath: string; args: string[]; env: NodeJS.ProcessEnv }): Promise<PlaywrightBrowserLike> }
    }
    browserHomeDir = mkdtempSync(join(tmpdir(), "wotter-reqcoon-pw-"))
    mkdirSync(join(browserHomeDir, "xdg-config"), { recursive: true })
    mkdirSync(join(browserHomeDir, "xdg-cache"), { recursive: true })
    sharedBrowser = await pw.chromium.launch({
      executablePath: execPath,
      args: ["--no-sandbox", "--disable-crash-reporter"],
      env: { ...process.env, HOME: browserHomeDir, XDG_CONFIG_HOME: join(browserHomeDir, "xdg-config"), XDG_CACHE_HOME: join(browserHomeDir, "xdg-cache") },
    })
    return sharedBrowser
  } catch {
    browserSkipReason = "playwright-core is not installed"
    return null
  }
}

after(async () => {
  if (sharedBrowser) await sharedBrowser.close()
  if (browserHomeDir) rmSync(browserHomeDir, { recursive: true, force: true })
})

describe("Cross-tool reqcoon map layers in wotter", () => {
  const reqSpec = REQCOON_MAP_LAYERS[0]!
  const wfSpec = REQCOON_MAP_LAYERS[1]!

  it("resolves tools.reqcoon.uiUrl strictly from cmoniq-tools.json and rejects disabled, missing, or non-loopback entries", () => {
    const home = makeTempDir()
    assert.equal(resolveReqcoonUiUrl({ HOME: home, CMONIQ_TOOLS_FILE: join(home, "missing.json") }).ok, false)

    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ wotter: { enabled: true } }, /not registered/],
      [{ reqcoon: { enabled: false, uiUrl: "http://127.0.0.1:4173" } }, /disabled/],
      [{ reqcoon: { enabled: true } }, /no uiUrl/],
      [{ reqcoon: { enabled: true, uiUrl: "ftp://127.0.0.1:4173" } }, /invalid|could not be read/],
      [{ reqcoon: { enabled: true, uiUrl: "http://192.0.2.10:4173" } }, /loopback/],
    ]
    for (const [tools, expectedReason] of cases) {
      const res = resolveReqcoonUiUrl(writeToolsRegistry(home, tools))
      assert.equal(res.ok, false)
      if (!res.ok) assert.match(res.reason, expectedReason)
    }

    const valid = writeToolsRegistry(home, { reqcoon: { enabled: true, uiUrl: "http://127.0.0.1:4173/" } })
    assert.deepEqual(resolveReqcoonUiUrl(valid), { ok: true, baseUrl: "http://127.0.0.1:4173" })
  })

  it("proxies ready reqcoon snapshots cleanly, normalizes relative hash links, and returns unavailable on every failure mode", async () => {
    const home = makeTempDir()

    let called = 0
    const disabledEnv = writeToolsRegistry(home, { reqcoon: { enabled: false, uiUrl: "http://127.0.0.1:4173" } })
    const disabledSnap = await fetchReqcoonMapLayer(reqSpec, {
      env: disabledEnv,
      fetchImpl: (async () => {
        called += 1
        throw new Error("should not be called")
      }) as unknown as typeof fetch,
    })
    assert.equal(called, 0)
    assert.equal(disabledSnap.status, "unavailable")
    assert.deepEqual(disabledSnap.entries, [])

    const env = writeToolsRegistry(home, { reqcoon: { enabled: true, uiUrl: "http://127.0.0.1:4173" } })
    const seenUrls: string[] = []
    const readySnap = await fetchReqcoonMapLayer(wfSpec, {
      env, forceRefresh: true,
      fetchImpl: (async (url: string | URL) => {
        seenUrls.push(String(url))
        return new Response(JSON.stringify({
          id: "hijacked-id", name: "Workflows", status: "ready", checkedAt: "2026-12-30T19:00:00.000Z",
          entries: [{
            part: "wotter", state: "ok", text: "3 workflows aligned", link: "#project=wotter",
            details: [
              {
                label: "WF-WOT-03",
                text: "System map",
                state: "ok",
                link: "#workflow=WF-WOT-03",
                lens: {
                  id: "wotter:WF-WOT-03",
                  title: "WF-WOT-03 — System map",
                  edges: [{ from: "user", to: "wotter", type: "http", step: "1" }],
                },
              },
              { label: "Unsafe", text: "Ignored scheme", link: "javascript:alert(1)" },
            ],
          }],
          connections: [{ from: "wotter", to: "reqcoon", type: "http", state: "ok", text: "WF-WOT-03: proven" }],
        }), { status: 200, headers: { "Content-Type": "application/json" } })
      }) as unknown as typeof fetch,
    })
    assert.deepEqual(seenUrls, ["http://127.0.0.1:4173/api/map/layers/workflows?refresh=1"])
    assert.equal(readySnap.id, WORKFLOWS_LAYER_ID)
    assert.equal(readySnap.status, "ready")
    assert.equal(readySnap.entries[0]?.link, "http://127.0.0.1:4173/#project=wotter")
    assert.equal(readySnap.entries[0]?.details?.[0]?.link, "http://127.0.0.1:4173/#workflow=WF-WOT-03")
    assert.equal(readySnap.entries[0]?.details?.[0]?.lens?.id, "wotter:WF-WOT-03")
    assert.equal(readySnap.entries[0]?.details?.[1]?.link, undefined)
    assert.equal(readySnap.connections?.length, 1)

    for (const [resp, expectedReason] of [
      [new Response(JSON.stringify({ status: "unavailable", reason: "reqcoon cache warming" }), { status: 503 }), /cache warming/],
      [new Response("not-json", { status: 200 }), /unreadable/],
      [new Response(JSON.stringify({ status: "loading", entries: [] }), { status: 200 }), /unavailable/],
    ] as const) {
      const snap = await fetchReqcoonMapLayer(reqSpec, { env, fetchImpl: (async () => resp) as unknown as typeof fetch })
      assert.equal(snap.status, "unavailable")
      assert.match(snap.reason ?? "", expectedReason)
      assert.deepEqual(snap.entries, [])
    }

    const timedOut = await fetchReqcoonMapLayer(reqSpec, {
      env, timeoutMs: 40,
      fetchImpl: ((_url: string | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted"); abortErr.name = "AbortError"; rej(abortErr)
        })
      })) as unknown as typeof fetch,
    })
    assert.equal(timedOut.status, "unavailable")
    assert.match(timedOut.reason ?? "", /timed out after 40 ms/i)
    assert.deepEqual(timedOut.entries, [])
  })

  it("advertises off-by-default reqcoon layers, proxies lazily on toggle, and shows 'not available' when reqcoon stops (live Chromium, WF-WOT-03)", async (t) => {
    const layerHits: string[] = []
    const stubReqcoon = await startStubReqcoonServer((reqUrl) => {
      if (reqUrl.startsWith("/api/map/layers/")) layerHits.push(reqUrl)
      if (reqUrl.startsWith(REQUIREMENTS_LAYER_ENDPOINT)) {
        return {
          status: 200,
          body: JSON.stringify({
            id: REQUIREMENTS_LAYER_ID, name: "Requirements", status: "ready", checkedAt: "2026-12-30T19:05:00.000Z",
            entries: [{
              part: "wotter", state: "attention", text: "15 of 21 proven · 6 open", link: "#project=wotter",
              details: [{ label: "Audit checks", text: "3 outdated, 18 not audited", state: "attention" }],
            }],
          }),
        }
      }
      if (reqUrl.startsWith(WORKFLOWS_LAYER_ENDPOINT)) {
        return {
          status: 200,
          body: JSON.stringify({
            id: WORKFLOWS_LAYER_ID, name: "Workflows", status: "ready", checkedAt: "2026-12-30T19:05:00.000Z",
            entries: [{ part: "wotter", state: "ok", text: "3 workflows aligned", link: "#project=wotter" }],
            connections: [{ from: "wotter", to: "reqcoon", type: "http", state: "ok", text: "WF-WOT-03: proven" }],
          }),
        }
      }
      return { status: 200, body: JSON.stringify({ ok: true, service: "reqcoon" }) }
    })

    const home = makeTempDir("wotter-reqcoon-e2e-")
    const env = writeToolsRegistry(home, {
      wotter: { enabled: true, package: "@cmoniq/cmoniq-wotter" },
      reqcoon: { enabled: true, package: "@cmoniq/cmoniq-reqcoon", uiUrl: stubReqcoon.url, uiHealthPath: "/healthz" },
    })
    const resolved = resolveWotterConfig(join(home, ".config", "wotter", "config.json"), { explicitConfig: false, env })
    assert.equal(resolved.ok, true)
    if (!resolved.ok) {
      await stubReqcoon.close()
      return
    }

    const logger = createLogger({ name: "wotter-reqcoon-e2e", logDir: join(home, "logs"), console: false })
    const ui = await startUiOnFreePort({
      config: resolved.config,
      logger,
      env,
      registerUi: false,
      getSnapshots: async () => [
        { name: "npm-wotter", kind: "npm-package", status: "current", desiredIdentity: "0.5.0", observedIdentity: "0.5.0", reason: "installed", dependsOn: [] },
      ],
    })

    try {
      const mapRes = await fetch(`http://127.0.0.1:${ui.port}/api/map`)
      assert.equal(mapRes.status, 200)
      const mapPayload = (await mapRes.json()) as { layers: MapLayerDescriptor[] }
      assert.deepEqual(
        mapPayload.layers.map((item) => ({ id: item.id, endpoint: item.endpoint, defaultActive: item.defaultActive })),
        [
          { id: HEALTH_LAYER_ID, endpoint: HEALTH_LAYER_ENDPOINT, defaultActive: true },
          { id: REQUIREMENTS_LAYER_ID, endpoint: REQUIREMENTS_LAYER_ENDPOINT, defaultActive: false },
          { id: WORKFLOWS_LAYER_ID, endpoint: WORKFLOWS_LAYER_ENDPOINT, defaultActive: false },
          { id: ACTIVITY_LAYER_ID, endpoint: ACTIVITY_LAYER_ENDPOINT, defaultActive: false },
        ],
      )
      for (const route of [REQUIREMENTS_LAYER_ENDPOINT, WORKFLOWS_LAYER_ENDPOINT]) {
        const postRes = await fetch(`http://127.0.0.1:${ui.port}${route}`, { method: "POST" })
        assert.equal(postRes.status, 405)
        assert.equal(postRes.headers.get("allow"), "GET, HEAD")
      }
      const headReady = await fetch(`http://127.0.0.1:${ui.port}${REQUIREMENTS_LAYER_ENDPOINT}`, { method: "HEAD" })
      assert.equal(headReady.status, 200)
      assert.equal(await headReady.text(), "")
      layerHits.length = 0

      const browser = await getBrowser()
      if (!browser) {
        t.skip(browserSkipReason || "Browser unavailable")
        return
      }
      const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on("pageerror", (err) => pageErrors.push(err.message))

      try {
        await page.goto(`http://127.0.0.1:${ui.port}/`, { waitUntil: "networkidle" })
        await page.click("#map-open-btn")
        await page.waitForFunction(() => {
          const b = document.querySelector('#map-mount [data-part-id="wotter"] .lc-map-badge') as HTMLElement | null
          return Boolean(b && !b.hidden && b.textContent === "✓")
        })
        const initialButtons = await page.evaluate(() => ({
          health: document.querySelector('#map-mount [data-layer="wotter"]')?.getAttribute("aria-pressed"),
          reqcoon: document.querySelector('#map-mount [data-layer="reqcoon"]')?.getAttribute("aria-pressed"),
          workflows: document.querySelector('#map-mount [data-layer="reqcoon-workflows"]')?.getAttribute("aria-pressed"),
        }))
        assert.deepEqual(initialButtons, { health: "true", reqcoon: "false", workflows: "false" })
        assert.deepEqual(layerHits, [], "initial page load must not fetch inactive reqcoon layers")

        await page.click('#map-mount [data-layer="reqcoon"]')
        await page.waitForFunction(() => {
          const b = document.querySelector('#map-mount [data-part-id="wotter"] .lc-map-badge') as HTMLElement | null
          return Boolean(b && !b.hidden && b.textContent === "!")
        })
        assert.deepEqual(layerHits, [REQUIREMENTS_LAYER_ENDPOINT])

        await page.click('#map-mount [data-part-id="wotter"]')
        const panelWithReq = await page.evaluate(() => ({
          rows: Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).map((el) => el.textContent ?? ""),
          links: Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers a")).map((el) => el.getAttribute("href") ?? ""),
        }))
        assert.ok(panelWithReq.rows.some((line) => line.includes("Requirements") && line.includes("15 of 21 proven")))
        assert.ok(panelWithReq.rows.some((line) => line.includes("Audit checks") && line.includes("3 outdated")))
        assert.ok(panelWithReq.links.includes(`${stubReqcoon.url}/#project=wotter`))

        await page.click('#map-mount [data-layer="reqcoon-workflows"]')
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).some((el) =>
            (el.textContent ?? "").includes("3 workflows aligned"),
          ),
        )
        assert.deepEqual(layerHits, [REQUIREMENTS_LAYER_ENDPOINT, WORKFLOWS_LAYER_ENDPOINT])

        await stubReqcoon.close()
        await page.click("#map-refresh-btn")
        await page.waitForFunction(() => {
          const notices = Array.from(document.querySelectorAll("#map-mount .lc-map-warning.is-unavailable")).map((el) => el.textContent ?? "")
          return notices.some((text) => text.includes("Requirements: not available")) && notices.some((text) => text.includes("Workflows: not available"))
        })

        const afterStop = await page.evaluate(() => ({
          badgeText: document.querySelector('#map-mount [data-part-id="wotter"] .lc-map-badge')?.textContent ?? "",
          reqBtn: document.querySelector('#map-mount [data-layer="reqcoon"]')?.textContent ?? "",
          wfBtn: document.querySelector('#map-mount [data-layer="reqcoon-workflows"]')?.textContent ?? "",
          rows: Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).map((el) => el.textContent ?? ""),
        }))
        assert.equal(afterStop.badgeText, "✓", "wotter Health badge must stay intact when only reqcoon stops")
        assert.match(afterStop.reqBtn, /not available/)
        assert.match(afterStop.wfBtn, /not available/)
        assert.equal(afterStop.rows.some((line) => line.includes("15 of 21 proven") || line.includes("3 workflows aligned")), false)
        assert.deepEqual(pageErrors, [])
      } finally {
        await context.close()
      }
    } finally {
      await stubReqcoon.close()
      await ui.close()
      logger.close()
    }
  })
})
