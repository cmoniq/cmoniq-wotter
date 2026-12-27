import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { readCmoniqToolsRegistry, setCmoniqToolPause, setCmoniqToolUi } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import { serveLoop } from "../src/serve.js"
import type { TaskybaraPauseSnapshot } from "../src/taskybara-pause.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { DESIGN_TOKENS_REL_PATH } from "../src/ui-tokens.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-ui-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

/** Reserve and immediately release an ephemeral loopback port for deterministic HTTP tests. */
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

/** Close a listening HTTP test server idempotently so failed assertions never leak open handles. */
async function closeHttpServer(srv: Server): Promise<void> {
  if (!srv.listening) return
  await new Promise<void>((resolveClose) => {
    srv.closeAllConnections?.()
    srv.close(() => resolveClose())
  })
}

const PKG_ROOT = resolve(import.meta.dirname, "../..")
const MONOREPO_ROOT = resolve(PKG_ROOT, "../..")
const HAS_MONOREPO_TOKENS = existsSync(join(MONOREPO_ROOT, DESIGN_TOKENS_REL_PATH))

function resolveUiTestRepoRoot(tempDir: string): string {
  // Never synthesize a partial tokens.json when running outside the monorepo: let
  // buildDesignTokenCss fall back to the build-time bundled dist/assets/tokens.css.
  return HAS_MONOREPO_TOKENS ? MONOREPO_ROOT : tempDir
}

interface StatusPayload {
  checkedAt: string
  pollIntervalSeconds: number
  taskybaraPause: TaskybaraPauseSnapshot
  targets: { name: string; kind: string; status: string; uiUrl?: string; uiLabel?: string }[]
}

describe("SRQ-WOT-006 & SRQ-HRN-109: lean loopback read-only status Web UI", () => {
  it("serves GET / and GET /api/status with inactive, active, and error taskybara pause states and rejects mutating methods", async () => {
    const dir = makeTempDir()
    const repoRoot = resolveUiTestRepoRoot(dir)
    const port = await findFreePort()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot,
        pollIntervalSeconds: 60,
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [
          { name: "pkg-wotter", kind: "package-build", packageDir: HAS_MONOREPO_TOKENS ? "08_devOps_projects/wotter" : PKG_ROOT },
          {
            name: "local-demo-ui",
            kind: "service",
            unit: "demo-ui",
            uiLabel: "Demo Cockpit",
            uiUrl: "http://127.0.0.1:4173/",
            healthCheck: { url: "http://127.0.0.1:4173/healthz", timeoutMs: 200 },
          },
          {
            name: "board-demo",
            kind: "health-check",
            uiLabel: "Board Demo",
            uiUrl: "https://board.example/",
            healthCheck: { url: "https://board.example/ok", timeoutMs: 200 },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const logger = createLogger({ name: "wotter-ui-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({
      config: loaded.config,
      logger,
      env,
      fetchImpl: async () => new Response("ok", { status: 200 }),
    })
    assert.ok(ui)
    assert.equal(ui.host, "127.0.0.1")
    assert.equal(ui.port, port)

    try {
      // 1. Absent tools registry -> inactive (running) pause state, strictly read-only HTML.
      const htmlRes = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(htmlRes.status, 200)
      assert.match(htmlRes.headers.get("content-type") ?? "", /text\/html/)
      const html = await htmlRes.text()
      if (HAS_MONOREPO_TOKENS) {
        const tokens = JSON.parse(readFileSync(join(repoRoot, DESIGN_TOKENS_REL_PATH), "utf8")) as {
          radius: { sm: { $value: string }; md: { $value: string } }
          contour: { default: { $value: string } }
          shadow: { topbarOffset: { $value: string }; panelOffset: { $value: string } }
          theme: { dark: { surface: { base: { $value: string } } }; light: { surface: { base: { $value: string } } } }
        }
        assert.ok(html.includes(tokens.theme.dark.surface.base.$value), "HTML must embed dark surface token from tokens.json")
        assert.ok(html.includes(tokens.theme.light.surface.base.$value), "HTML must embed light surface token from tokens.json")
        assert.ok(html.includes(`--wot-radius-sm: ${tokens.radius.sm.$value};`), "HTML must embed radius tokens from tokens.json")
        assert.ok(html.includes(`--wot-contour-default: ${tokens.contour.default.$value};`), "HTML must embed contour tokens from tokens.json")
        assert.ok(
          html.includes(`--wot-shadow-topbar: ${tokens.shadow.topbarOffset.$value.replace("var(--ink-shadow)", "var(--wot-ink-shadow)")};`),
          "HTML must embed shadow tokens from tokens.json",
        )
      } else {
        assert.match(html, /--wot-bg:/)
        assert.match(html, /--wot-radius-sm:/)
        assert.match(html, /--wot-contour-default:/)
        assert.match(html, /--wot-shadow-topbar:/)
        assert.match(html, /:root\[data-theme="light"\]/)
      }
      assert.ok(html.includes("/api/status"))
      assert.ok(html.includes('id="cockpit"'))
      assert.ok(html.includes("Demo Cockpit"))
      assert.ok(html.includes('href="http://127.0.0.1:4173/"'))
      assert.ok(html.includes("Board Demo"))
      assert.ok(html.includes('href="https://board.example/"'))
      assert.ok(html.includes('id="taskybara-pause"'))
      assert.equal(/<form\b/i.test(html), false, "HTML must contain no form")
      assert.equal(/<button[^>]*>(?:pause|resume)/i.test(html), false, "HTML must contain no pause/resume button")

      const inactiveRes = await fetch(`http://127.0.0.1:${port}/api/status`)
      assert.equal(inactiveRes.status, 200)
      const inactivePayload = (await inactiveRes.json()) as StatusPayload
      assert.equal(inactivePayload.pollIntervalSeconds, 60)
      assert.ok(Date.parse(inactivePayload.checkedAt) > 0)
      const boardDemo = inactivePayload.targets.find((t) => t.name === "board-demo")
      assert.equal(boardDemo?.status, "current")
      assert.equal(boardDemo?.uiUrl, "https://board.example/")
      assert.equal(boardDemo?.uiLabel, "Board Demo")
      const localDemo = inactivePayload.targets.find((t) => t.name === "local-demo-ui")
      assert.equal(localDemo?.uiUrl, "http://127.0.0.1:4173/")
      assert.equal(localDemo?.uiLabel, "Demo Cockpit")
      assert.deepEqual(inactivePayload.taskybaraPause, {
        state: "running",
        paused: false,
        registryPath,
      })

      // Absent taskybara entry in existing registry -> still inactive.
      writeFileSync(registryPath, JSON.stringify({ version: 1, tools: { wotter: { enabled: true } } }), "utf8")
      const absentEntryPayload = (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as StatusPayload
      assert.equal(absentEntryPayload.taskybaraPause.state, "running")
      assert.equal(absentEntryPayload.taskybaraPause.paused, false)

      // 2. Active tools.taskybara.paused -> included in GET /api/status and displayed in GET /.
      setCmoniqToolPause(registryPath, "taskybara", {
        reason: "interactive board cutover",
        since: "2026-12-24T01:30:00Z",
        by: "simon",
      })
      const activeSnapshot = readFileSync(registryPath, "utf8")
      const pausedStatus = (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as StatusPayload
      assert.deepEqual(pausedStatus.taskybaraPause, {
        state: "paused",
        paused: true,
        registryPath,
        reason: "interactive board cutover",
        since: "2026-12-24T01:30:00Z",
        by: "simon",
      })

      const pausedHtml = await (await fetch(`http://127.0.0.1:${port}/`)).text()
      assert.ok(pausedHtml.includes("interactive board cutover"))
      assert.ok(pausedHtml.includes("2026-12-24T01:30:00Z"))
      assert.ok(pausedHtml.includes("simon"))
      assert.equal(/<form\b/i.test(pausedHtml), false)
      assert.equal(/<button[^>]*>(?:pause|resume)/i.test(pausedHtml), false)

      // Reject POST and any non-GET/HEAD method with HTTP 405 + Allow: GET, HEAD without mutating registry.
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        for (const path of ["/", "/api/status"]) {
          const res = await fetch(`http://127.0.0.1:${port}${path}`, { method })
          assert.equal(res.status, 405, `expected 405 for ${method} ${path}`)
          assert.equal(res.headers.get("allow"), "GET, HEAD")
        }
      }
      assert.equal(readFileSync(registryPath, "utf8"), activeSnapshot, "rejected methods must not modify tools registry")

      // 3. Existing unreadable or malformed tools registry -> HTTP 200 with all targets + explicit read error.
      writeFileSync(registryPath, "{ broken json", "utf8")
      const errorStatusRes = await fetch(`http://127.0.0.1:${port}/api/status`)
      assert.equal(errorStatusRes.status, 200)
      const errorPayload = (await errorStatusRes.json()) as StatusPayload
      assert.equal(errorPayload.targets.length, 3)
      assert.equal(errorPayload.targets.find((t) => t.name === "board-demo")?.status, "current")
      assert.equal(errorPayload.taskybaraPause.state, "error")
      assert.equal(errorPayload.taskybaraPause.paused, null)
      assert.equal(errorPayload.taskybaraPause.registryPath, registryPath)
      if (errorPayload.taskybaraPause.state === "error") {
        assert.match(errorPayload.taskybaraPause.error, /not readable JSON/)
      }

      const errorHtml = await (await fetch(`http://127.0.0.1:${port}/`)).text()
      assert.ok(errorHtml.includes("registry read error"))
      assert.ok(errorHtml.includes(registryPath))
      assert.equal(errorHtml.includes(">inactive<"), false)

      const missingRes = await fetch(`http://127.0.0.1:${port}/does-not-exist`)
      assert.equal(missingRes.status, 404)
    } finally {
      await ui.close()
    }
  })

  it("contains zero raw colour literals or raw pixel box-shadows in UI source files (SRQ-HRN-109)", () => {
    const rawColourPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/
    for (const file of [
      "src/ui-tokens.ts",
      "src/ui-styles.ts",
      "src/ui-cockpit.ts",
      "src/ui-cockpit-switcher.ts",
      "src/ui-page.ts",
      "src/ui-server.ts",
      "src/taskybara-pause.ts",
    ]) {
      const content = readFileSync(join(PKG_ROOT, file), "utf8")
      assert.equal(rawColourPattern.test(content), false, `raw colour literal found in ${file}`)
    }
    const styles = readFileSync(join(PKG_ROOT, "src/ui-styles.ts"), "utf8")
    assert.equal(/box-shadow:\s*[0-9]/.test(styles), false, "raw pixel box-shadow found in src/ui-styles.ts")
  })

  it("validates uiUrl and uiLabel strictly on temp configs", () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, "repo"), { recursive: true })
    const badConfigs = [
      { name: "bad-proto", kind: "health-check", uiUrl: "javascript:alert(1)", healthCheck: { url: "https://example.com" } },
      { name: "bad-url", kind: "health-check", uiUrl: "not-a-url", healthCheck: { url: "https://example.com" } },
      { name: "label-no-url", kind: "health-check", uiLabel: "Orphan", healthCheck: { url: "https://example.com" } },
      { name: "empty-label", kind: "service", unit: "foo", uiUrl: "http://127.0.0.1:4173/", uiLabel: "   " },
    ]
    for (const badTarget of badConfigs) {
      const cfgPath = join(dir, `${badTarget.name}.json`)
      writeFileSync(cfgPath, JSON.stringify({ repoRoot: join(dir, "repo"), targets: [badTarget] }))
      assert.equal(loadConfig(cfgPath).ok, false, `expected ${badTarget.name} to be refused`)
    }

    const goodCfgPath = join(dir, "good-ui.json")
    writeFileSync(
      goodCfgPath,
      JSON.stringify({
        repoRoot: join(dir, "repo"),
        targets: [
          {
            name: "demo-ui",
            kind: "service",
            unit: "demo-ui",
            uiUrl: "http://127.0.0.1:4173/",
            uiLabel: "Demo Cockpit",
          },
          {
            name: "demo-health",
            kind: "health-check",
            uiUrl: "https://example.com/status",
            uiLabel: "Demo Status",
            healthCheck: { url: "https://example.com/health" },
          },
        ],
      }),
    )
    const goodLoaded = loadConfig(goodCfgPath)
    assert.equal(goodLoaded.ok, true)
    if (goodLoaded.ok) {
      assert.deepEqual(
        goodLoaded.config.targets.map((t) => ({
          name: t.name,
          uiUrl: t.kind === "service" || t.kind === "health-check" ? t.uiUrl : undefined,
          uiLabel: t.kind === "service" || t.kind === "health-check" ? t.uiLabel : undefined,
        })),
        [
          { name: "demo-ui", uiUrl: "http://127.0.0.1:4173/", uiLabel: "Demo Cockpit" },
          { name: "demo-health", uiUrl: "https://example.com/status", uiLabel: "Demo Status" },
        ],
      )
    }
  })

  it("populates workstation.json UI services in the personal monorepo", (t) => {
    const workstationPath = join(MONOREPO_ROOT, "02_configs/wotter/workstation.json")
    if (!existsSync(workstationPath)) {
      t.skip("personal monorepo config not present in standalone repository")
      return
    }
    const loaded = loadConfig(workstationPath, {
      ...process.env,
      WOTTER_REPO_ROOT: MONOREPO_ROOT,
      WOTTER_HOSTNAME: "simon-desktop",
    })
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return
    const uiTargets = loaded.config.targets.filter(
      (t) => (t.kind === "service" || t.kind === "health-check") && Boolean(t.uiUrl),
    )
    const names = uiTargets.map((t) => t.name)
    for (const expected of [
      "reqcoon-ui",
      "rizzstructions-ui",
      "rattorney-ui",
      "tracehound-ui",
      "cmoniq-site-preview",
      "cmoniq-design-preview",
      "cmoniq-site",
      "board-forgejo",
      "board-docs",
      "board-ai",
      "board-homepage",
      "board-mail",
      "board-outbox",
      "board-ntfy",
      "board-photos",
      "board-vault",
    ]) {
      assert.ok(names.includes(expected), `expected workstation.json target "${expected}" to declare uiUrl`)
    }
  })

  it("logs bind failure and continues scheduled serve cycles when uiPort is already occupied", async () => {
    const dir = makeTempDir()
    const blocker = createServer((_req, res) => { res.end("busy") })
    await new Promise<void>((resolveListen) => blocker.listen(0, UI_BIND_HOST, () => resolveListen()))
    const occupiedPort = (blocker.address() as { port: number }).port

    try {
      const repoRoot = resolveUiTestRepoRoot(dir)
      const cfgPath = join(dir, "config.json")
      writeFileSync(
        cfgPath,
        JSON.stringify({
          repoRoot,
          pollIntervalSeconds: 5,
          uiPort: occupiedPort,
          stateDir: join(dir, "state"),
          targets: [{ name: "pkg-wotter", kind: "package-build", packageDir: HAS_MONOREPO_TOKENS ? "08_devOps_projects/wotter" : PKG_ROOT }],
        }),
      )
      const loaded = loadConfig(cfgPath)
      assert.equal(loaded.ok, true)

      const events: string[] = []
      const logger = createLogger({
        name: "wotter-ui-conflict",
        logDir: join(dir, "logs"),
        console: false,
        sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
      })

      let updateRuns = 0
      const cycles = await serveLoop({
        config: loaded.config,
        logger,
        maxCycles: 2,
        runUpdate: async () => {
          updateRuns += 1
          return { ok: true, lockedOut: false, results: [], loggableChanges: 0 }
        },
        sleep: async () => {},
        checkSelfReplaced: () => false,
      })

      assert.equal(cycles, 2)
      assert.equal(updateRuns, 2)
      assert.ok(events.includes("wotter.ui.bind_failed"))
    } finally {
      await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()))
    }
  })

  it("validates uiPort strictly and disables UI when uiPort is 0", async () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, "repo"), { recursive: true })

    for (const badPort of [-1, 65536, 4176.5, "4176"]) {
      const badPath = join(dir, `bad-${String(badPort)}.json`)
      writeFileSync(
        badPath,
        JSON.stringify({
          repoRoot: join(dir, "repo"),
          uiPort: badPort,
          targets: [{ name: "pkg-a", kind: "package-build", packageDir: "." }],
        }),
      )
      assert.equal(loadConfig(badPath).ok, false, `expected uiPort=${String(badPort)} to be refused`)
    }

    const disabledPath = join(dir, "disabled.json")
    writeFileSync(
      disabledPath,
      JSON.stringify({
        repoRoot: join(dir, "repo"),
        uiPort: 0,
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "." }],
      }),
    )
    const loaded = loadConfig(disabledPath)
    assert.equal(loaded.ok, true)
    const logger = createLogger({ name: "wotter-ui-off", logDir: join(dir, "logs"), console: false })
    assert.equal(await startStatusUiServer({ config: loaded.config, logger }), null)
  })

  it("registers wotter in cmoniq-tools.json and serves live read-only GET /api/cockpits that expands and shrinks", async () => {
    const dir = makeTempDir()
    const repoRoot = resolveUiTestRepoRoot(dir)
    const port = await findFreePort()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot,
        pollIntervalSeconds: 60,
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [{ name: "pkg-wotter", kind: "package-build", packageDir: HAS_MONOREPO_TOKENS ? "08_devOps_projects/wotter" : PKG_ROOT }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const sib = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, service: "rattorney" }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => sib.listen(0, UI_BIND_HOST, () => resolve()))
    let ui: Awaited<ReturnType<typeof startStatusUiServer>> = null

    try {
      const sibUrl = `http://127.0.0.1:${(sib.address() as { port: number }).port}`
      const logger = createLogger({ name: "wotter-cockpits-test", logDir: join(dir, "logs"), console: false })
      ui = await startStatusUiServer({ config: loaded.config, logger, env })
      assert.ok(ui)

      // wotter registered itself in cmoniq-tools.json with fast /healthz (strictly from inside wotter).
      const regEntry = readCmoniqToolsRegistry(registryPath).tools["wotter"]
      assert.equal(regEntry?.uiUrl, `http://127.0.0.1:${port}`)
      assert.equal(regEntry?.uiHealthPath, "/healthz")

      // Fast lightweight health endpoint responds without running full workstation probes and rejects mutations.
      const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`)
      assert.equal(healthRes.status, 200)
      assert.deepEqual(await healthRes.json(), { ok: true, service: "wotter" })
      assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`, { method: "POST" })).status, 405)

      // Strictly read-only: POST /api/cockpits -> 405.
      const postRes = await fetch(`http://127.0.0.1:${port}/api/cockpits`, { method: "POST" })
      assert.equal(postRes.status, 405)

      // Expand when sibling registers & runs.
      setCmoniqToolUi(registryPath, "rattorney", { uiUrl: sibUrl, uiLabel: "Rattorney", uiHealthPath: "/healthz" })
      const expanded = (await (await fetch(`http://127.0.0.1:${port}/api/cockpits?refresh=1`)).json()) as {
        available: Array<{ tool: string; label: string; url: string }>
      }
      assert.deepEqual(expanded.available, [{ tool: "rattorney", label: "Rattorney", url: sibUrl }])

      // Shrink when sibling stops.
      await closeHttpServer(sib)
      const shrunk = (await (await fetch(`http://127.0.0.1:${port}/api/cockpits?refresh=1`)).json()) as {
        available: Array<{ tool: string; label: string; url: string }>
      }
      assert.deepEqual(shrunk.available, [])
    } finally {
      await closeHttpServer(sib)
      await ui?.close()
    }
  })

  it("starts the Service Cockpit from bundled tokens.css when repoRoot has no tokens.json", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: dir,
        pollIntervalSeconds: 60,
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [{ name: "pkg-wotter", kind: "package-build", packageDir: PKG_ROOT }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const logger = createLogger({ name: "wotter-bundled-tokens-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({ config: loaded.config, logger, env, registerUi: false })
    assert.ok(ui)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(res.status, 200)
      const html = await res.text()
      assert.match(html, /--wot-bg:/)
      assert.match(html, /--wot-radius-sm:/)
      assert.match(html, /--wot-shadow-topbar:/)
    } finally {
      await ui.close()
    }
  })

  it("forwards options.env into inspectTargets when serving GET /api/status (SRQ-WOT-006)", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const customEnv: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
      WOTTER_UI_ENV_MARKER: "forwarded-from-ui-server",
    }
    let observedMarker: string | undefined
    const cfgPath = join(dir, "user-ui.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mode: "user",
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "npm-rattorney",
            kind: "npm-package",
            tool: "rattorney",
            packageName: "@cmoniq/cmoniq-rattorney",
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath, customEnv)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const logger = createLogger({ name: "wotter-ui-env-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({
      config: loaded.config,
      logger,
      env: customEnv,
      registerUi: false,
      inspectDeps: {
        readInstalledVersion: (_bin, _pkg, env) => {
          observedMarker = env["WOTTER_UI_ENV_MARKER"]
          return "0.12.0"
        },
      },
    })
    assert.ok(ui)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/status`)
      assert.equal(res.status, 200)
      const payload = (await res.json()) as StatusPayload
      assert.equal(observedMarker, "forwarded-from-ui-server")
      assert.equal(payload.targets.find((t) => t.name === "npm-rattorney")?.status, "current")
    } finally {
      await ui.close()
    }
  })
})
