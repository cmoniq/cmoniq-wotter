import assert from "node:assert/strict"
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { after, afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import type { TargetSnapshot, WotterConfig } from "../src/types.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"

const tempDirs: string[] = []
function makeTempDir(prefix = "wotter-ui-wf-"): string {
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

async function startHealthyStubServer(): Promise<{ readonly server: Server; readonly port: number; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end("<!doctype html><title>stub</title>ok")
  })
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen)
    server.listen(0, UI_BIND_HOST, () => resolveListen())
  })
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections?.()
        server.close(() => resolveClose())
      }),
  }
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
        // keep scanning PATH
      }
    }
  }
  return undefined
}

interface PlaywrightKeyboardLike {
  press(key: string): Promise<void>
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
  readonly keyboard: PlaywrightKeyboardLike
  on(event: "pageerror", listener: (err: Error) => void): void
  on(event: "console", listener: (msg: { type(): string; text(): string }) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<void>
  click(selector: string): Promise<void>
  fill(selector: string, value: string): Promise<void>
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
    browserHomeDir = mkdtempSync(join(tmpdir(), "wotter-ui-wf-pw-"))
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

function makeIsolatedEnv(homeDir: string): NodeJS.ProcessEnv {
  return {
    HOME: homeDir,
    PATH: process.env["PATH"] ?? "",
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
    XDG_CACHE_HOME: join(homeDir, ".cache"),
  }
}

describe("SRQ-WOT-006: live Chromium proofs for WF-WOT-01 and WF-WOT-02", () => {
  it("walks triage, Builds & Decks npm-package jump, Create task, Target Detail Drawer + Escape focus, #target deep link, Info Dialog, and zero-reload sentinel (live Chromium, WF-WOT-01)", async (t) => {
    const browser = await getBrowser()
    if (!browser) {
      t.skip(browserSkipReason || "Browser unavailable")
      return
    }

    const homeDir = makeTempDir("wotter-wf01-")
    const configDir = join(homeDir, ".config", "cmoniq")
    const logDir = join(homeDir, "logs")
    mkdirSync(configDir, { recursive: true })
    mkdirSync(logDir, { recursive: true })
    writeFileSync(
      join(configDir, "cmoniq-tools.json"),
      JSON.stringify({
        version: 1,
        tools: {
          wotter: { enabled: true, package: "@cmoniq/cmoniq-wotter" },
          rattorney: { enabled: true, package: "@cmoniq/cmoniq-rattorney", uiUrl: "http://127.0.0.1:4175" },
        },
      }),
      "utf8",
    )

    const env = makeIsolatedEnv(homeDir)
    const logger = createLogger({ name: "wotter-wf01-test", logDir, console: false })
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot: "",
      pollIntervalSeconds: 60,
      uiPort: 0,
      stateDir: join(homeDir, "state"),
      pendingRefreshFile: join(homeDir, "pending-refresh.json"),
      targets: [],
    }

    let npmObservedVersion = "0.10.0"
    const getSnapshots = async (): Promise<readonly TargetSnapshot[]> => [
      {
        name: "pkg-rattorney",
        kind: "package-build",
        status: "outdated",
        desiredIdentity: "aaaa1111bbbb2222",
        observedIdentity: "cccc3333dddd4444",
        reason: "compiled dist/ is behind src/",
        dependsOn: [],
      },
      {
        name: "rattorney-ui",
        kind: "service",
        status: "current",
        desiredIdentity: "eeee5555",
        observedIdentity: "eeee5555",
        reason: "active",
        uiUrl: "http://127.0.0.1:4175/",
        uiLabel: "rattorney",
        dependsOn: ["pkg-rattorney"],
      },
      {
        name: "npm-reqcoon",
        kind: "npm-package",
        status: "current",
        desiredIdentity: npmObservedVersion,
        observedIdentity: npmObservedVersion,
        reason: "installed",
        dependsOn: [],
      },
    ]

    const createdRequests: string[] = []
    const ui = await startUiOnFreePort({
      config,
      logger,
      env,
      registerUi: false,
      getSnapshots,
      createTask: async ({ target }) => {
        createdRequests.push(target.name)
        return {
          ok: true,
          task: {
            id: "t-wf01ab",
            shortId: "t-wf01ab",
            title: `Investigate ${target.name}`,
            project: "rattorney",
            status: "open",
            uiUrl: "http://127.0.0.1:4175/",
          },
        }
      },
    })

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })

    try {
      await page.goto(`http://127.0.0.1:${ui.port}/`, { waitUntil: "networkidle" })
      await page.waitForFunction(() => {
        const loading = document.getElementById("loading-state")
        const cards = document.querySelectorAll("#attention-section .lc-triage-card")
        return Boolean(loading?.hidden && cards.length === 1)
      })

      // Zero-reload sentinel (SRQ-HRN-145).
      await page.evaluate(() => {
        ;(window as unknown as { __sentinel?: number }).__sentinel = 1
      })

      // Unregistered taskybara batch gate stays hidden.
      const batchHidden = await page.evaluate(() => Boolean(document.getElementById("taskybara-pause")?.hidden))
      assert.equal(batchHidden, true)

      // Clicking "Builds & Decks" expands npm-package healthy inventory group as well as package-build.
      await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll("#overview-strip button.lc-glance-item"))
        const btn = buttons.find((b) => b.textContent?.includes("Builds & Decks")) as HTMLButtonElement | undefined
        btn?.click()
      })
      const npmGroupOpen = await page.evaluate(() => {
        const fold = document.querySelector('#inventory-section details[data-kind="npm-package"]') as HTMLDetailsElement | null
        return Boolean(fold?.open && fold.textContent?.includes("npm-reqcoon"))
      })
      assert.equal(npmGroupOpen, true, "Builds & Decks jump must expand npm-package group")

      // Clicking "Create task" swaps cleanly to Task link and displays toast without reload.
      await page.click("#attention-section .lc-triage-actions button.lc-button-accent")
      await page.waitForFunction(() => {
        const toast = document.getElementById("wot-toast")
        const link = document.querySelector("#attention-section .lc-triage-actions a.lc-button")
        return Boolean(toast && !toast.hidden && link?.textContent?.includes("Task t-wf01ab"))
      })
      assert.deepEqual(createdRequests, ["pkg-rattorney"])
      const toastText = await page.evaluate(() => document.getElementById("wot-toast")?.textContent ?? "")
      assert.match(toastText, /Created rattorney task t-wf01ab/)

      // Open Target Detail Drawer via Details button, verify hash + focus + identity diff + Blocks, then close via Escape.
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll("#attention-section button")).find(
          (b) => b.textContent?.trim() === "Details",
        ) as HTMLButtonElement | undefined
        btn?.click()
      })
      await page.waitForFunction(() => document.getElementById("detail-drawer")?.getAttribute("data-open") === "true")
      const drawerInfo = await page.evaluate(() => ({
        hash: window.location.hash,
        activeId: document.activeElement?.id ?? "",
        ariaHidden: document.getElementById("detail-drawer")?.getAttribute("aria-hidden"),
        bodyText: document.getElementById("detail-body")?.textContent ?? "",
      }))
      assert.equal(drawerInfo.hash, "#target=pkg-rattorney")
      assert.equal(drawerInfo.activeId, "detail-close-btn")
      assert.equal(drawerInfo.ariaHidden, "false")
      assert.match(drawerInfo.bodyText, /What to do/)
      assert.match(drawerInfo.bodyText, /Drift detected/)
      assert.match(drawerInfo.bodyText, /rattorney-ui/)

      await page.keyboard.press("Escape")
      await page.waitForFunction(() => document.getElementById("detail-drawer")?.getAttribute("data-open") === "false")
      const afterClose = await page.evaluate(() => ({
        hash: window.location.hash,
        ariaHidden: document.getElementById("detail-drawer")?.getAttribute("aria-hidden"),
        activeText: document.activeElement?.textContent?.trim() ?? "",
      }))
      assert.equal(afterClose.hash, "")
      assert.equal(afterClose.ariaHidden, "true")
      assert.equal(afterClose.activeText, "Details")

      // Refresh after observedIdentity changes while status stays current -> new SHA renders cleanly.
      npmObservedVersion = "0.11.2"
      await page.click("#refresh-btn")
      await page.waitForFunction(() => {
        const loading = document.getElementById("loading-state")
        const inv = document.getElementById("inventory-section")
        return Boolean(loading?.hidden && inv?.textContent?.includes("0.11.2"))
      })

      // Open self-documenting Info Dialog (i), drill into System Map, and close via Escape restoring focus.
      await page.click("#info-open-btn")
      await page.waitForFunction(() => !document.getElementById("info-modal-layer")?.hidden)
      const infoOpenText = await page.evaluate(() => document.getElementById("info-dialog")?.textContent ?? "")
      assert.match(infoOpenText, /Create task/)
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => Boolean(document.getElementById("info-modal-layer")?.hidden))
      const afterInfoCloseId = await page.evaluate(() => document.activeElement?.id ?? "")
      assert.equal(afterInfoCloseId, "info-open-btn")

      // Zero full-page reloads occurred across all interactions.
      const navState = await page.evaluate(() => ({
        sentinel: (window as unknown as { __sentinel?: number }).__sentinel,
        navCount: performance.getEntriesByType("navigation").length,
      }))
      assert.equal(navState.sentinel, 1)
      assert.equal(navState.navCount, 1)

      // Direct deep link /#target=npm-reqcoon opens drawer directly on load.
      await page.goto(`http://127.0.0.1:${ui.port}/#target=npm-reqcoon`, { waitUntil: "networkidle" })
      await page.waitForFunction(() => document.getElementById("detail-drawer")?.getAttribute("data-open") === "true")
      const deepLinkTitle = await page.evaluate(() => document.getElementById("detail-title")?.textContent ?? "")
      assert.match(deepLinkTitle, /npm-reqcoon/)

      // Narrow 375px touch viewport has zero horizontal overflow.
      const narrowCtx = await browser.newContext({ viewport: { width: 375, height: 812 } })
      const narrowPage = await narrowCtx.newPage()
      try {
        await narrowPage.goto(`http://127.0.0.1:${ui.port}/`, { waitUntil: "networkidle" })
        await narrowPage.waitForFunction(() => Boolean(document.getElementById("loading-state")?.hidden))
        const overflow = await narrowPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert.ok(overflow <= 0, `expected zero horizontal overflow at 375px, got ${overflow}px`)
      } finally {
        await narrowCtx.close()
      }

      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`)
      assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join("; ")}`)
    } finally {
      await context.close()
      await ui.close()
    }
  })

  it("walks launcher tiles, theme sync, sibling brand switcher popover, Ctrl+K command palette, and ?embed=pane mode (live Chromium, WF-WOT-02)", async (t) => {
    const browser = await getBrowser()
    if (!browser) {
      t.skip(browserSkipReason || "Browser unavailable")
      return
    }

    const sibling = await startHealthyStubServer()
    const homeDir = makeTempDir("wotter-wf02-")
    const configDir = join(homeDir, ".config", "cmoniq")
    const logDir = join(homeDir, "logs")
    mkdirSync(configDir, { recursive: true })
    mkdirSync(logDir, { recursive: true })
    writeFileSync(
      join(configDir, "cmoniq-tools.json"),
      JSON.stringify({
        version: 1,
        tools: {
          wotter: { enabled: true, package: "@cmoniq/cmoniq-wotter" },
          reqcoon: {
            enabled: true,
            package: "@cmoniq/cmoniq-reqcoon",
            uiUrl: `http://127.0.0.1:${sibling.port}`,
            uiLabel: "reqcoon",
            uiHealthPath: "/healthz",
          },
        },
      }),
      "utf8",
    )

    const env = makeIsolatedEnv(homeDir)
    const logger = createLogger({ name: "wotter-wf02-test", logDir, console: false })
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot: "",
      pollIntervalSeconds: 60,
      uiPort: 0,
      stateDir: join(homeDir, "state"),
      pendingRefreshFile: join(homeDir, "pending-refresh.json"),
      targets: [],
    }

    const ui = await startUiOnFreePort({
      config,
      logger,
      env,
      registerUi: false,
      getSnapshots: async () => [
        {
          name: "reqcoon-ui",
          kind: "service",
          status: "current",
          desiredIdentity: "1111aaaa",
          observedIdentity: "1111aaaa",
          reason: "active",
          uiUrl: `http://127.0.0.1:${sibling.port}/`,
          uiLabel: "reqcoon",
          dependsOn: [],
        },
        {
          name: "board-portal",
          kind: "health-check",
          status: "current",
          desiredIdentity: "ok",
          observedIdentity: "ok",
          reason: "HTTP 200",
          uiUrl: "https://board.example.invalid/",
          uiLabel: "Board Portal",
          dependsOn: [],
        },
      ],
    })

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })

    try {
      await page.goto(`http://127.0.0.1:${ui.port}/`, { waitUntil: "networkidle" })
      await page.waitForFunction(() => {
        const loading = document.getElementById("loading-state")
        const menuBtn = document.getElementById("cockpits-menu-btn") as HTMLButtonElement | null
        return Boolean(loading?.hidden && menuBtn && !menuBtn.disabled)
      })

      await page.evaluate(() => {
        ;(window as unknown as { __sentinel?: number }).__sentinel = 1
      })

      // Local Dev Cockpit tile has ?theme=dark & target=_blank; Remote & online disclosure starts folded and omits ?theme=.
      const initialTiles = await page.evaluate(() => {
        const localTile = document.querySelector('#cockpit a.lc-launcher-tile[data-target="reqcoon-ui"]') as HTMLAnchorElement | null
        const remoteTile = document.querySelector('#cockpit a.lc-launcher-tile[data-target="board-portal"]') as HTMLAnchorElement | null
        const remoteFold = document.querySelector("#cockpit .wot-board-fold") as HTMLDetailsElement | null
        return {
          localHref: localTile?.href ?? "",
          localTarget: localTile?.target ?? "",
          remoteHref: remoteTile?.href ?? "",
          remoteTarget: remoteTile?.target ?? "",
          remoteFoldOpen: Boolean(remoteFold?.open),
        }
      })
      assert.match(initialTiles.localHref, /\?theme=dark/)
      assert.equal(initialTiles.localTarget, "_blank")
      assert.equal(initialTiles.remoteHref.includes("theme="), false)
      assert.equal(initialTiles.remoteTarget, "_blank")
      assert.equal(initialTiles.remoteFoldOpen, false)

      // Toggle theme -> local cockpit links update to ?theme=light in place.
      await page.click("#theme-btn")
      const lightHref = await page.evaluate(
        () => (document.querySelector('#cockpit a.lc-launcher-tile[data-target="reqcoon-ui"]') as HTMLAnchorElement | null)?.href ?? "",
      )
      assert.match(lightHref, /\?theme=light/)

      // Top-bar Brand Switcher keeps identical box geometry between disabled (0) and enabled (1) states,
      // and keeps comic-ink borders (no blue border) when expanded.
      const switcherGeometry = await page.evaluate(() => {
        const btn = document.getElementById("cockpits-menu-btn") as HTMLButtonElement | null
        const count = document.getElementById("cockpits-count") as HTMLElement | null
        if (!btn || !count) return null
        const inkProbe = document.createElement("span")
        inkProbe.style.color = "var(--ink-contour)"
        document.body.appendChild(inkProbe)
        const inkContour = getComputedStyle(inkProbe).color
        inkProbe.remove()
        const enabledRect = btn.getBoundingClientRect()
        const enabledBorder = getComputedStyle(btn).borderTopColor
        const enabledCountBorder = getComputedStyle(count).borderTopColor
        const savedText = count.textContent
        btn.disabled = true
        count.textContent = "0"
        const disabledRect = btn.getBoundingClientRect()
        const disabledBorder = getComputedStyle(btn).borderTopColor
        const disabledCountBorder = getComputedStyle(count).borderTopColor
        const disabledCueDisplay = getComputedStyle(btn.querySelector(".lc-brand-switcher-cue")!).display
        btn.disabled = false
        count.textContent = savedText
        return {
          inkContour,
          widthDelta: Math.abs(enabledRect.width - disabledRect.width),
          heightDelta: Math.abs(enabledRect.height - disabledRect.height),
          enabledBorder,
          disabledBorder,
          enabledCountBorder,
          disabledCountBorder,
          disabledCueDisplay,
        }
      })
      assert.ok(switcherGeometry)
      assert.equal(switcherGeometry.widthDelta, 0, "disabled 0-siblings trigger width must match enabled trigger")
      assert.equal(switcherGeometry.heightDelta, 0, "disabled 0-siblings trigger height must match enabled trigger")
      assert.equal(switcherGeometry.enabledBorder, switcherGeometry.inkContour)
      assert.equal(switcherGeometry.disabledBorder, switcherGeometry.inkContour)
      assert.equal(switcherGeometry.disabledCountBorder, switcherGeometry.inkContour)
      assert.notEqual(switcherGeometry.disabledCueDisplay, "none")

      // Top-bar Brand Switcher popover lists live sibling cockpit in _self and closes on Escape restoring focus.
      await page.click("#cockpits-menu-btn")
      await page.waitForFunction(() => !document.getElementById("cockpits-popover")?.hidden)
      const popoverInfo = await page.evaluate(() => {
        const btn = document.getElementById("cockpits-menu-btn") as HTMLButtonElement | null
        const count = document.getElementById("cockpits-count") as HTMLElement | null
        const link = document.querySelector("#cockpit-links a.cockpit-switch-row") as HTMLAnchorElement | null
        return {
          count: count?.textContent ?? "",
          href: link?.href ?? "",
          target: link?.target ?? "",
          openBtnBorder: btn ? getComputedStyle(btn).borderTopColor : "",
          openCountBorder: count ? getComputedStyle(count).borderTopColor : "",
        }
      })
      assert.equal(popoverInfo.count, "1")
      assert.match(popoverInfo.href, /\?theme=light/)
      assert.equal(popoverInfo.target, "")
      assert.equal(popoverInfo.openBtnBorder, switcherGeometry.inkContour, "open trigger must keep comic-ink border")
      assert.equal(popoverInfo.openCountBorder, switcherGeometry.inkContour, "open count pill must keep comic-ink border")

      await page.keyboard.press("Escape")
      await page.waitForFunction(() => Boolean(document.getElementById("cockpits-popover")?.hidden))
      const afterPopFocus = await page.evaluate(() => document.activeElement?.id ?? "")
      assert.equal(afterPopFocus, "cockpits-menu-btn")

      // Command palette via "/": unmatched filter shows empty notice; matching "Dark" + Enter runs theme toggle.
      await page.keyboard.press("/")
      await page.waitForFunction(() => Boolean((document.getElementById("cockpits-palette") as HTMLDialogElement | null)?.open))
      await page.fill("#cockpits-palette-search", "zzznomatch")
      const emptyMsg = await page.evaluate(() => document.getElementById("cockpits-palette-empty")?.textContent ?? "")
      assert.match(emptyMsg, /No cockpit or action matches "zzznomatch"/)

      await page.fill("#cockpits-palette-search", "Switch to Dark theme")
      await page.keyboard.press("Enter")
      await page.waitForFunction(() => !(document.getElementById("cockpits-palette") as HTMLDialogElement | null)?.open)
      const themeAfterPalette = await page.evaluate(() => document.documentElement.getAttribute("data-theme"))
      assert.equal(themeAfterPalette, "dark")

      // Zero full-page reloads occurred across all in-page WF-WOT-02 actions.
      const navState = await page.evaluate(() => ({
        sentinel: (window as unknown as { __sentinel?: number }).__sentinel,
        navCount: performance.getEntriesByType("navigation").length,
      }))
      assert.equal(navState.sentinel, 1)
      assert.equal(navState.navCount, 1)

      // IDE side-pane mode (?embed=pane) at 520px switches launcher tiles to _self and preserves ?embed=pane.
      const paneCtx = await browser.newContext({ viewport: { width: 520, height: 800 } })
      const panePage = await paneCtx.newPage()
      try {
        await panePage.goto(`http://127.0.0.1:${ui.port}/?embed=pane`, { waitUntil: "networkidle" })
        await panePage.waitForFunction(() => Boolean(document.getElementById("loading-state")?.hidden))
        const paneInfo = await panePage.evaluate(() => {
          const tile = document.querySelector('#cockpit a.lc-launcher-tile[data-target="reqcoon-ui"]') as HTMLAnchorElement | null
          return {
            embedAttr: document.documentElement.getAttribute("data-embed"),
            tileTarget: tile?.target ?? "",
            tileHref: tile?.href ?? "",
            openFullHref: (document.getElementById("open-full-link") as HTMLAnchorElement | null)?.getAttribute("href") ?? "",
          }
        })
        assert.equal(paneInfo.embedAttr, "pane")
        assert.equal(paneInfo.tileTarget, "_self")
        assert.match(paneInfo.tileHref, /embed=pane/)
        assert.equal(paneInfo.openFullHref, "/")
      } finally {
        await paneCtx.close()
      }

      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`)
      assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join("; ")}`)
    } finally {
      await context.close()
      await ui.close()
      await sibling.close()
    }
  })
})
