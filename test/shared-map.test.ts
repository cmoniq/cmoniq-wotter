import assert from "node:assert/strict"
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { createPublicMap, type LayerSnapshot, type MapDocument } from "@cmoniq/cmoniq-map"
import { computePackageSourceIdentity, writeBuildIdentity } from "../src/build-identity.js"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import type { TargetSnapshot, WotterConfig } from "../src/types.js"
import {
  buildHealthLayerSnapshot,
  buildWotterMapPayload,
  HEALTH_LAYER_ENDPOINT,
  HEALTH_LAYER_ID,
  targetStatusToLayerState,
} from "../src/ui-map.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { resolveWotterConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(prefix = "wotter-map-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.listen(0, UI_BIND_HOST, () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
    srv.once("error", reject)
  })
}

async function startUiOnFreePort(
  options: Omit<Parameters<typeof startStatusUiServer>[0], "config"> & { readonly config: WotterConfig },
): Promise<NonNullable<Awaited<ReturnType<typeof startStatusUiServer>>>> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await findFreePort()
    const started = await startStatusUiServer({
      ...options,
      config: { ...options.config, uiPort: port },
    })
    if (started) return started
  }
  throw new Error("Could not bind wotter status UI on an ephemeral loopback port after 5 attempts.")
}

function findBrowserExecutable(): string | undefined {
  const candidates = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]
  const pathDirs = (process.env["PATH"] ?? "").split(delimiter).filter(Boolean)
  for (const bin of candidates) {
    for (const dir of pathDirs) {
      const full = join(dir, bin)
      try {
        accessSync(full, constants.X_OK)
        return full
      } catch {
        // continue searching PATH
      }
    }
  }
  return undefined
}

interface PlaywrightBrowserLike {
  newContext(options: { viewport: { width: number; height: number } }): Promise<PlaywrightContextLike>
  close(): Promise<void>
}

interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>
  close(): Promise<void>
}

interface PlaywrightPageLike {
  on(event: "pageerror", listener: (err: Error) => void): void
  on(event: "console", listener: (msg: { type(): string; text(): string }) => void): void
  on(event: "response", listener: (resp: { status(): number; url(): string }) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<void>
  reload(options?: { waitUntil?: string }): Promise<void>
  click(selector: string): Promise<void>
  waitForFunction<T, A = undefined>(fn: (arg: A) => T, arg?: A, options?: { timeout?: number }): Promise<unknown>
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>
}

let sharedBrowser: PlaywrightBrowserLike | null = null
let browserHomeDir: string | null = null
let browserSkipReason: string | false = false

async function getBrowser(): Promise<PlaywrightBrowserLike | null> {
  if (sharedBrowser) return sharedBrowser
  if (browserSkipReason) return null
  const execPath = findBrowserExecutable()
  if (!execPath) {
    browserSkipReason = "Chromium/Chrome is not installed on this machine"
    return null
  }
  try {
    const playwrightModuleName = "playwright-core"
    const pw = (await import(playwrightModuleName)) as {
      chromium: {
        launch(opts: { executablePath: string; args: string[]; env: NodeJS.ProcessEnv }): Promise<PlaywrightBrowserLike>
      }
    }
    browserHomeDir = mkdtempSync(join(tmpdir(), "wotter-map-pw-"))
    mkdirSync(join(browserHomeDir, "xdg-config"), { recursive: true })
    mkdirSync(join(browserHomeDir, "xdg-cache"), { recursive: true })
    sharedBrowser = await pw.chromium.launch({
      executablePath: execPath,
      args: ["--no-sandbox", "--disable-crash-reporter"],
      env: {
        ...process.env,
        HOME: browserHomeDir,
        XDG_CONFIG_HOME: join(browserHomeDir, "xdg-config"),
        XDG_CACHE_HOME: join(browserHomeDir, "xdg-cache"),
      },
    })
    return sharedBrowser
  } catch {
    browserSkipReason = "playwright-core is not installed in this environment"
    return null
  }
}

after(async () => {
  if (sharedBrowser) await sharedBrowser.close()
  if (browserHomeDir) rmSync(browserHomeDir, { recursive: true, force: true })
})

function makeSyntheticPackage(repoRoot: string, relDir: string, stampMatchesSource: boolean): void {
  const pkgDir = join(repoRoot, relDir)
  mkdirSync(join(pkgDir, "src"), { recursive: true })
  mkdirSync(join(pkgDir, "dist"), { recursive: true })
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: relDir, version: "0.1.0" }), "utf8")
  writeFileSync(join(pkgDir, "src", "index.ts"), "export const v = 1\n", "utf8")
  const identity = computePackageSourceIdentity(repoRoot, relDir)
  assert.ok(identity, "synthetic package must have a computable source identity")
  writeBuildIdentity(join(pkgDir, "dist"), identity)
  if (!stampMatchesSource) {
    writeFileSync(join(pkgDir, "src", "index.ts"), "export const v = 2\n", "utf8")
  }
}

function readAllFilesInDir(dir: string): string {
  if (!existsSync(dir)) return ""
  const chunks: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) chunks.push(readAllFilesInDir(full))
    else chunks.push(readFileSync(full, "utf8"))
  }
  return chunks.join("\n")
}

describe("Shared interface map and health layer in wotter", () => {
  it("maps every wotter TargetStatus cleanly to @cmoniq/cmoniq-map LayerState and aggregates worst state per part", () => {
    assert.equal(targetStatusToLayerState("current"), "ok")
    assert.equal(targetStatusToLayerState("outdated"), "attention")
    assert.equal(targetStatusToLayerState("stale"), "attention")
    assert.equal(targetStatusToLayerState("deferred"), "attention")
    assert.equal(targetStatusToLayerState("unknown"), "attention")
    assert.equal(targetStatusToLayerState("failed"), "failed")

    const baseMap = createPublicMap()
    const customMap: MapDocument = {
      ...baseMap,
      tools: {
        ...baseMap.tools,
        components: [
          ...baseMap.tools.components,
          { id: "remote-a", name: "Remote A", scope: "personal", health: ["shared-probe"] },
          { id: "remote-b", name: "Remote B", scope: "personal", health: ["shared-probe"] },
        ],
      },
    }
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot: "/tmp",
      pollIntervalSeconds: 60,
      uiPort: 4176,
      stateDir: "/tmp/state",
      pendingRefreshFile: "/tmp/pending.json",
      targets: [
        { name: "pkg-wotter", kind: "package-build", packageDir: "wotter", dependsOn: [] },
        { name: "pkg-rattorney", kind: "package-build", packageDir: "rattorney", dependsOn: [] },
        { name: "rattorney-ui", kind: "service", unit: "rattorney-ui", tool: "rattorney", dependsOn: [] },
        { name: "pkg-quotapus-pro", kind: "package-build", packageDir: "quotapus-pro", dependsOn: [] },
        { name: "pkg-cmoniq-config", kind: "package-build", packageDir: "cmoniq-config", dependsOn: [] },
        { name: "pkg-cmon-logging", kind: "package-build", packageDir: "cmon-logging", dependsOn: [] },
        { name: "shared-probe", kind: "health-check", healthCheck: { url: "http://127.0.0.1:9999/ok" }, dependsOn: [] },
      ],
    }
    const snapshots: TargetSnapshot[] = [
      { name: "pkg-wotter", kind: "package-build", status: "current", desiredIdentity: "a", observedIdentity: "a", reason: "matches source", dependsOn: [] },
      { name: "pkg-rattorney", kind: "package-build", status: "current", desiredIdentity: "b", observedIdentity: "b", reason: "matches source", dependsOn: [] },
      { name: "rattorney-ui", kind: "service", status: "outdated", desiredIdentity: "c", observedIdentity: "old", reason: "service older than build", dependsOn: [] },
      { name: "pkg-quotapus-pro", kind: "package-build", status: "failed", desiredIdentity: "d", observedIdentity: "old", reason: "tsc failed", dependsOn: [] },
      { name: "pkg-cmoniq-config", kind: "package-build", status: "current", desiredIdentity: "e", observedIdentity: "e", reason: "matches source", dependsOn: [] },
      { name: "pkg-cmon-logging", kind: "package-build", status: "deferred", desiredIdentity: "f", observedIdentity: "old", reason: "busy", dependsOn: [] },
      { name: "shared-probe", kind: "health-check", status: "failed", desiredIdentity: "200", observedIdentity: "503", reason: "HTTP 503", dependsOn: [] },
    ]

    const layer = buildHealthLayerSnapshot(customMap, config, snapshots, "2026-12-30T01:00:00.000Z")
    assert.equal(layer.id, HEALTH_LAYER_ID)
    assert.equal(layer.status, "ready")

    const byPart = new Map(layer.entries.map((entry) => [entry.part, entry]))
    assert.equal(byPart.get("wotter")?.state, "ok")
    assert.equal(byPart.get("wotter")?.link, "#target=pkg-wotter")
    assert.equal(byPart.get("rattorney")?.state, "attention")
    assert.match(byPart.get("rattorney")?.text ?? "", /1 outdated \(rattorney-ui\), 1 current/)
    assert.equal(byPart.get("rattorney")?.details?.length, 2)
    assert.equal(byPart.get("quotapus")?.state, "failed")
    assert.equal(byPart.get("registry")?.state, "ok")
    assert.equal(byPart.get("logs")?.state, "attention")
    assert.equal(byPart.get("remote-a")?.state, "failed")
    assert.equal(byPart.get("remote-b")?.state, "failed")
    // Parts with no matching target must have no entry so they show no sign.
    assert.equal(byPart.has("user"), false)
    assert.equal(byPart.has("providers"), false)
    assert.equal(byPart.has("agents"), false)
    assert.equal(byPart.has("reqcoon"), false)
  })

  it("shows the personal extension on the map and reports an unusable one without any of its text", () => {
    const cleanHome = makeTempDir("wotter-clean-home-")
    const env: NodeJS.ProcessEnv = { HOME: cleanHome }
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot: cleanHome,
      pollIntervalSeconds: 60,
      uiPort: 4176,
      stateDir: join(cleanHome, "state"),
      pendingRefreshFile: join(cleanHome, "pending.json"),
      targets: [],
    }
    const readPayload = () => {
      const { map, hasPrivateOverlay, privateMapError } = buildWotterMapPayload(config, env)
      const { components, interfaces } = map.tools
      return { own: components.find((part) => part.id === "canary-node"), interfaces, hasPrivateOverlay, privateMapError }
    }
    const publicOnly = readPayload()
    assert.deepEqual([publicOnly.own, publicOnly.hasPrivateOverlay, publicOnly.privateMapError], [undefined, false, null])

    const cfgDir = join(cleanHome, ".config", "cmoniq")
    mkdirSync(cfgDir, { recursive: true })
    const mapFile = join(cfgDir, "map.json")
    const connection = { from: "canary-node", to: "wotter", type: "http" }
    writeFileSync(mapFile, JSON.stringify({ tools: { components: [{ id: "canary-node" }], interfaces: [connection] } }), "utf8")
    const loaded = readPayload()
    assert.deepEqual([loaded.own?.name, loaded.own?.scope], ["canary-node", "personal"])
    assert.ok(loaded.interfaces.some((edge) => edge.from === connection.from && edge.to === connection.to))
    assert.deepEqual([loaded.hasPrivateOverlay, loaded.privateMapError], [true, null])

    for (const [text, reason] of [
      ['{ "tools": { "components": [ "BrokenCanaryMarker7744" ', "invalid_json"],
      [JSON.stringify({ tools: { components: [{ id: 123, name: "BrokenCanaryMarker7744" }] } }), "invalid_shape"],
    ] as const) {
      writeFileSync(mapFile, text, "utf8")
      const broken = buildWotterMapPayload(config, env)
      assert.deepEqual([broken.hasPrivateOverlay, broken.privateMapError], [false, reason])
      assert.equal(JSON.stringify(broken).includes("BrokenCanaryMarker7744"), false)
    }
  })

  it("exposes GET /api/map immediately, serves /assets/cmoniq-map/*.js safely, and enforces GET/HEAD only (WF-WOT-03)", async () => {
    const cleanHome = makeTempDir("wotter-http-map-")
    const cfgDir = join(cleanHome, ".config", "cmoniq")
    mkdirSync(cfgDir, { recursive: true })
    writeFileSync(
      join(cfgDir, "cmoniq-tools.json"),
      JSON.stringify({ version: 1, tools: { wotter: { enabled: true }, rattorney: { enabled: true } } }),
      "utf8",
    )
    const env: NodeJS.ProcessEnv = {
      HOME: cleanHome,
      XDG_CONFIG_HOME: join(cleanHome, ".config"),
      XDG_STATE_HOME: join(cleanHome, ".local", "state"),
    }
    const resolved = resolveWotterConfig(join(cleanHome, ".config", "wotter", "config.json"), {
      explicitConfig: false,
      env,
    })
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const logger = createLogger({ name: "wotter-map-http", logDir: join(cleanHome, "logs"), console: false })

    let releaseSnapshots!: () => void
    const snapshotGate = new Promise<void>((resolveGate) => {
      releaseSnapshots = resolveGate
    })

    const ui = await startUiOnFreePort({
      config: resolved.config,
      logger,
      env,
      registerUi: false,
      getSnapshots: async () => {
        await snapshotGate
        return []
      },
    })
    const port = ui.port

    try {
      // GET /api/map must return immediately without waiting for getSnapshots().
      const mapRes = await fetch(`http://127.0.0.1:${port}/api/map`)
      assert.equal(mapRes.status, 200)
      const mapPayload = (await mapRes.json()) as {
        map: MapDocument
        hasPrivateOverlay: boolean
        layers: Array<{ id: string; endpoint: string }>
      }
      assert.equal(mapPayload.hasPrivateOverlay, false)
      assert.deepEqual(
        mapPayload.map.tools.components.map((c) => c.id).sort(),
        ["agents", "logs", "providers", "rattorney", "registry", "user", "wotter"],
      )
      assert.equal(mapPayload.map.tools.interfaces.length, 13)
      assert.ok(
        mapPayload.map.tools.interfaces.some((edge) => edge.from === "wotter" && edge.to === "registry" && edge.type === "file"),
        "clean 13-connection public map must include wotter -> registry",
      )
      assert.equal(mapPayload.layers[0]?.endpoint, HEALTH_LAYER_ENDPOINT)

      // Published @cmoniq/cmoniq-map ESM asset route works and blocks path traversal.
      const jsRes = await fetch(`http://127.0.0.1:${port}/assets/cmoniq-map/index.js`)
      assert.equal(jsRes.status, 200)
      assert.match(jsRes.headers.get("content-type") ?? "", /application\/javascript/)
      assert.match(await jsRes.text(), /\bmountMap\b/)

      assert.equal((await fetch(`http://127.0.0.1:${port}/assets/cmoniq-map/..%2Fpackage.json`)).status, 404)
      assert.equal((await fetch(`http://127.0.0.1:${port}/assets/cmoniq-map/does-not-exist.js`)).status, 404)

      // Disallowed HTTP methods return 405 + Allow: GET, HEAD.
      for (const route of ["/api/map", HEALTH_LAYER_ENDPOINT, "/assets/cmoniq-map/index.js"]) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`, { method: "POST" })
        assert.equal(res.status, 405, `POST ${route} must return 405`)
        assert.equal(res.headers.get("allow"), "GET, HEAD")
      }
    } finally {
      releaseSnapshots()
      await ui.close()
    }
  })

  it("matches wotter status on outdated & failed targets, leaves untargeted parts unmarked, and reports 'not available' when stopped (live Chromium, WF-WOT-03)", async (t) => {
    const browser = await getBrowser()
    if (!browser) {
      t.skip(browserSkipReason || "Browser unavailable")
      return
    }

    const dir = makeTempDir("wotter-map-check12-")
    const repoDir = join(dir, "repo")
    mkdirSync(repoDir, { recursive: true })
    makeSyntheticPackage(repoDir, "pkg-wotter-dir", true)
    makeSyntheticPackage(repoDir, "pkg-rattorney-dir", false) // intentionally outdated

    const cfgDir = join(dir, "xdg-config", "cmoniq")
    mkdirSync(cfgDir, { recursive: true })
    writeFileSync(
      join(cfgDir, "cmoniq-tools.json"),
      JSON.stringify({
        version: 1,
        tools: {
          wotter: { enabled: true },
          rattorney: { enabled: true },
          reqcoon: { enabled: true },
        },
      }),
      "utf8",
    )

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repoDir,
        pollIntervalSeconds: 60,
        uiPort: 4176,
        stateDir: join(dir, "state"),
        targets: [
          { name: "pkg-wotter", kind: "package-build", packageDir: "pkg-wotter-dir" },
          { name: "pkg-rattorney", kind: "package-build", packageDir: "pkg-rattorney-dir" },
          {
            name: "reqcoon",
            kind: "health-check",
            healthCheck: { command: [process.execPath, "-e", "process.exit(1)"], timeoutMs: 3000 },
          },
        ],
      }),
      "utf8",
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-config"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: join(cfgDir, "cmoniq-tools.json"),
    }

    // 1. Run real `wotter status --json` against the same config.
    let cliOut = ""
    const cliCode = await runCli(["status", "--json", "--config", cfgPath], {
      env,
      io: { out: (chunk) => { cliOut += chunk }, err: () => {} },
    })
    assert.equal(cliCode, 0)
    const cliStatus = JSON.parse(cliOut) as { targets: TargetSnapshot[] }
    const statusByName = new Map(cliStatus.targets.map((item) => [item.name, item.status]))
    assert.equal(statusByName.get("pkg-wotter"), "current")
    assert.equal(statusByName.get("pkg-rattorney"), "outdated")
    assert.equal(statusByName.get("reqcoon"), "failed")

    // 2. Start live wotter UI server using the real production inspection pipeline (no mocked snapshots).
    const loaded = loadConfig(cfgPath, env)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const logger = createLogger({ name: "wotter-map-check12", logDir: join(dir, "logs"), console: false })
    const ui = await startUiOnFreePort({
      config: loaded.config,
      logger,
      env,
      registerUi: false,
    })
    const port = ui.port

    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })

    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" })
      // Map stays lazily hidden in its modal until opened from the shared header trigger button.
      const beforeOpen = await page.evaluate(() => ({
        hasTrigger: Boolean(document.querySelector("#map-open-btn.lc-map-trigger")),
        modalHidden: Boolean(document.getElementById("map-modal-layer")?.hidden),
        inlineSectionExists: Boolean(document.getElementById("map-section")),
      }))
      assert.equal(beforeOpen.hasTrigger, true, "shared .lc-map-trigger header button must exist")
      assert.equal(beforeOpen.modalHidden, true, "map modal must start closed")
      assert.equal(beforeOpen.inlineSectionExists, false, "legacy inline #map-section must be removed")

      await page.click("#map-open-btn")
      await page.waitForFunction(() => {
        const b = document.querySelector('#map-mount [data-part-id="wotter"] .lc-map-badge') as HTMLElement | null
        return Boolean(b && !b.hidden && b.textContent === "✓")
      })

      const badges = await page.evaluate(() => {
        const result: Record<string, { hidden: boolean; text: string; className: string }> = {}
        for (const node of Array.from(document.querySelectorAll("#map-mount .lc-map-node"))) {
          const id = node.getAttribute("data-part-id") ?? ""
          const badge = node.querySelector(".lc-map-badge") as HTMLElement | null
          result[id] = {
            hidden: badge ? badge.hidden : true,
            text: badge?.textContent ?? "",
            className: badge?.className ?? "",
          }
        }
        return result
      })

      // Check #1: each targeted part matches real `wotter status` 1-to-1.
      assert.equal(badges["wotter"]?.hidden, false)
      assert.equal(badges["wotter"]?.text, "✓")
      assert.match(badges["wotter"]?.className ?? "", /\bis-ok\b/)

      assert.equal(badges["rattorney"]?.hidden, false)
      assert.equal(badges["rattorney"]?.text, "!")
      assert.match(badges["rattorney"]?.className ?? "", /\bis-attention\b/)

      assert.equal(badges["reqcoon"]?.hidden, false)
      assert.equal(badges["reqcoon"]?.text, "×")
      assert.match(badges["reqcoon"]?.className ?? "", /\bis-failed\b/)

      // Verify side panel details for the outdated and failed parts match wotter status,
      // and clicking the Open link jumps straight to wotter's Target Detail Drawer.
      await page.click('#map-mount [data-part-id="rattorney"]')
      const rattorneyPanel = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).map((el) => el.textContent ?? ""),
      )
      assert.ok(rattorneyPanel.some((line) => line.includes("pkg-rattorney") && line.includes("outdated")))
      await page.click('#map-mount .lc-map-panel-layers a[href="#target=pkg-rattorney"]')
      await page.waitForFunction(() => document.getElementById("detail-drawer")?.getAttribute("data-open") === "true")
      const afterTargetJump = await page.evaluate(() => ({
        drawerTitle: document.getElementById("detail-title")?.textContent ?? "",
        modalHidden: Boolean(document.getElementById("map-modal-layer")?.hidden),
      }))
      assert.match(afterTargetJump.drawerTitle, /pkg-rattorney/)
      assert.equal(afterTargetJump.modalHidden, true, "following #target=... must close the map pop-up")

      // Clicking "Show on Map" in the detail drawer re-opens the pop-up focused on rattorney.
      await page.click('#detail-body button[data-show-on-map="pkg-rattorney"]')
      await page.waitForFunction(() => {
        const modal = document.getElementById("map-modal-layer")
        const title = document.querySelector("#map-mount .lc-map-panel-head h2")?.textContent ?? ""
        return Boolean(modal && !modal.hidden && /rattorney/i.test(title))
      })

      await page.click('#map-mount [data-part-id="reqcoon"]')
      const reqcoonPanel = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).map((el) => el.textContent ?? ""),
      )
      assert.ok(reqcoonPanel.some((line) => line.includes("reqcoon") && line.includes("failed")))

      // Check #2a: parts without a target show no sign.
      for (const untargeted of ["user", "agents", "providers", "registry", "logs"]) {
        assert.equal(badges[untargeted]?.hidden, true, `untargeted part "${untargeted}" must show no sign`)
        assert.equal(badges[untargeted]?.text, "", `untargeted part "${untargeted}" must have empty badge text`)
      }

      // Check #2b: stop the health layer server on purpose and refresh inside modal -> 'not available' and zero healthy signs.
      await ui.close()
      await page.click("#map-refresh-btn")
      await page.waitForFunction(() => {
        const notice = document.querySelector("#map-mount .lc-map-warning.is-unavailable")
        return Boolean(notice && notice.textContent?.includes("not available"))
      })

      const stoppedState = await page.evaluate(() => {
        const warningText = document.querySelector("#map-mount .lc-map-warning.is-unavailable")?.textContent ?? ""
        const layerBtnText = document.querySelector('#map-mount [data-layer="wotter"]')?.textContent ?? ""
        const visibleHealthyBadges = document.querySelectorAll("#map-mount .lc-map-node .lc-map-badge.is-ok:not([hidden])").length
        const anyVisibleNodeBadges = document.querySelectorAll("#map-mount .lc-map-node .lc-map-badge:not([hidden])").length
        const panelRows = Array.from(document.querySelectorAll("#map-mount .lc-map-panel-layers li")).map((el) => el.textContent ?? "")
        return { warningText, layerBtnText, visibleHealthyBadges, anyVisibleNodeBadges, panelRows }
      })

      assert.match(stoppedState.warningText, /Health: not available/)
      assert.match(stoppedState.layerBtnText, /not available/)
      assert.equal(stoppedState.visibleHealthyBadges, 0, "stopped layer must show zero healthy signs")
      assert.equal(stoppedState.anyVisibleNodeBadges, 0, "stopped layer must clear all node status signs")
      assert.ok(stoppedState.panelRows.some((line) => line.includes("Health") && line.includes("not available")))
      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`)

      // Also verify HTTP 503 unavailable payload when getSnapshots fails inside a running server.
      const failUi = await startUiOnFreePort({
        config: loaded.config,
        logger,
        env,
        registerUi: false,
        getSnapshots: async () => {
          throw new Error("simulated layer outage")
        },
      })
      try {
        const res = await fetch(`http://127.0.0.1:${failUi.port}${HEALTH_LAYER_ENDPOINT}`)
        assert.equal(res.status, 503)
        const body = (await res.json()) as LayerSnapshot
        assert.equal(body.status, "unavailable")
        assert.deepEqual(body.entries, [])
      } finally {
        await failUi.close()
      }
    } finally {
      await context.close()
      await ui.close()
      logger.close()
    }
  })

  it("shows wotter, rattorney, neutral parts and 13 connections in a clean HOME, and renders a private marker without logging it (live Chromium, WF-WOT-03)", async (t) => {
    const browser = await getBrowser()
    if (!browser) {
      t.skip(browserSkipReason || "Browser unavailable")
      return
    }

    const cleanHome = makeTempDir("wotter-map-check3-")
    const configDir = join(cleanHome, ".config", "cmoniq")
    const logDir = join(cleanHome, "logs")
    mkdirSync(configDir, { recursive: true })
    mkdirSync(logDir, { recursive: true })

    // Clean home with ONLY wotter and rattorney registered and NO private map file.
    writeFileSync(
      join(configDir, "cmoniq-tools.json"),
      JSON.stringify({
        version: 1,
        tools: {
          wotter: { enabled: true, package: "@cmoniq/cmoniq-wotter" },
          rattorney: { enabled: true, package: "@cmoniq/cmoniq-rattorney" },
        },
      }),
      "utf8",
    )

    const env: NodeJS.ProcessEnv = {
      HOME: cleanHome,
      PATH: process.env["PATH"] ?? "",
      XDG_CONFIG_HOME: join(cleanHome, ".config"),
      XDG_STATE_HOME: join(cleanHome, ".local", "state"),
      XDG_CACHE_HOME: join(cleanHome, ".cache"),
    }
    const resolved = resolveWotterConfig(join(cleanHome, ".config", "wotter", "config.json"), {
      explicitConfig: false,
      env,
    })
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const sinkLogs: string[] = []
    const logger = createLogger({
      name: "wotter-map-privacy",
      logDir,
      console: false,
      sinks: [{ write: (entry) => { sinkLogs.push(JSON.stringify(entry)) } }],
    })

    const ui = await startUiOnFreePort({
      config: resolved.config,
      logger,
      env,
      registerUi: false,
      getSnapshots: async () => [
        { name: "npm-wotter", kind: "npm-package", status: "current", desiredIdentity: "0.5.0", observedIdentity: "0.5.0", reason: "installed", dependsOn: [] },
        { name: "npm-rattorney", kind: "npm-package", status: "current", desiredIdentity: "0.12.0", observedIdentity: "0.12.0", reason: "installed", dependsOn: [] },
      ],
    })
    const port = ui.port

    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const consoleMessages: string[] = []
    const failedRequests: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    page.on("console", (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`))
    page.on("response", (resp) => {
      if (resp.status() >= 400) failedRequests.push(`${resp.status()} ${resp.url()}`)
    })

    try {
      // Part A: Clean home, no private map -> open pop-up via #map deep-link -> wotter + rattorney + 5 neutral parts + 13 connections.
      await page.goto(`http://127.0.0.1:${port}/#map`, { waitUntil: "networkidle" })
      await page.waitForFunction(() => document.querySelectorAll("#map-mount .lc-map-node").length === 7)

      const cleanMetrics = await page.evaluate(() => {
        const partIds = Array.from(document.querySelectorAll("#map-mount .lc-map-node"))
          .map((el) => el.getAttribute("data-part-id") ?? "")
          .sort()
        const lines = Array.from(document.querySelectorAll("#map-mount .lc-map-canvas.is-tools .lc-map-lines g.lc-map-line"))
        const validPaths = lines.filter((g) => {
          const d = g.querySelector("path")?.getAttribute("d") ?? ""
          return d.startsWith("M") && !d.includes("NaN")
        }).length
        const emptyLists = Array.from(document.querySelectorAll("#map-mount .lc-map-canvas.is-tools ul"))
          .filter((ul) => ul.children.length === 0).length
        return { partIds, lineCount: lines.length, validPaths, emptyLists }
      })

      assert.deepEqual(cleanMetrics.partIds, ["agents", "logs", "providers", "rattorney", "registry", "user", "wotter"])
      assert.equal(cleanMetrics.lineCount, 13)
      assert.equal(cleanMetrics.validPaths, 13)
      assert.equal(cleanMetrics.emptyLists, 0)

      // Part B: Add private overlay in ~/.config/cmoniq/map.json with unique marker name.
      const MARKER_ID = "canary-vault-8391"
      const MARKER_NAME = "CanaryMarkerVault8391"
      const MARKER_ADDR = "https://canary-8391.example.invalid"
      writeFileSync(
        join(configDir, "map.json"),
        JSON.stringify({
          tools: {
            components: [
              {
                id: MARKER_ID,
                name: MARKER_NAME,
                scope: "personal",
                at: MARKER_ADDR,
                what: "Synthetic private overlay marker for privacy check",
              },
            ],
            interfaces: [
              { from: MARKER_ID, to: "wotter", type: "http", what: "Reads local status" },
            ],
          },
        }),
        "utf8",
      )

      await page.reload({ waitUntil: "networkidle" })
      await page.waitForFunction((id) => Boolean(document.querySelector(`#map-mount [data-part-id="${id}"]`)), MARKER_ID)
      await page.click(`#map-mount [data-part-id="${MARKER_ID}"]`)

      const privateMetrics = await page.evaluate((id) => {
        const node = document.querySelector(`#map-mount [data-part-id="${id}"]`) as HTMLElement | null
        const badge = node?.querySelector(".lc-map-badge") as HTMLElement | null
        const panelTitle = document.querySelector("#map-mount .lc-map-panel-head h2")?.textContent ?? ""
        const lineCount = document.querySelectorAll("#map-mount .lc-map-canvas.is-tools .lc-map-lines g.lc-map-line").length
        return {
          nodeLabel: node?.getAttribute("aria-label") ?? "",
          nodeNameText: node?.querySelector(".lc-map-node-name")?.textContent ?? "",
          badgeHidden: badge ? badge.hidden : true,
          panelTitle,
          lineCount,
        }
      }, MARKER_ID)

      assert.equal(privateMetrics.nodeLabel, MARKER_NAME)
      assert.equal(privateMetrics.nodeNameText, MARKER_NAME)
      assert.equal(privateMetrics.panelTitle, MARKER_NAME)
      assert.equal(privateMetrics.badgeHidden, true, "private part without a target must show no health sign")
      assert.equal(privateMetrics.lineCount, 14)

      // Part C: Malformed private overlay containing another marker must never log that marker either.
      const BROKEN_MARKER = "BrokenCanaryMarker5512"
      writeFileSync(join(configDir, "map.json"), `{ "tools": [ "${BROKEN_MARKER}" `, "utf8")
      const brokenRes = await fetch(`http://127.0.0.1:${port}/api/map`)
      assert.equal(brokenRes.status, 200)
      const brokenBody = await brokenRes.text()
      assert.equal(brokenBody.includes(BROKEN_MARKER), false)

      // Close logger to flush all log files and verify zero marker leaks anywhere.
      logger.close()
      const diskLogs = readAllFilesInDir(logDir)
      const allLoggedText = `${diskLogs}\n${sinkLogs.join("\n")}\n${consoleMessages.join("\n")}`
      for (const secret of [MARKER_ID, MARKER_NAME, MARKER_ADDR, BROKEN_MARKER]) {
        assert.equal(allLoggedText.includes(secret), false, `marker "${secret}" must appear in no log`)
      }
      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`)
      assert.deepEqual(failedRequests, [], `unexpected failed asset requests: ${failedRequests.join("; ")}`)
    } finally {
      await context.close()
      await ui.close()
      logger.close()
    }
  })
})
