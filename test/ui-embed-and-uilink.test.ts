import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, it } from "node:test"
import vm from "node:vm"

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer()
    srv.once("error", rejectPort)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}
import { setCmoniqToolUi } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"
import { handleWotterMcpMessage } from "../src/mcp-server.js"
import { appendEmbedPaneParam, renderCockpitInnerHtml } from "../src/ui-cockpit.js"
import { INFO_DIALOG_SCRIPT, WOTTER_INFO_FLAVORS } from "../src/ui-info-dialog.js"
import { attachWotterTargetUiLinks, buildWotterTargetUiLink } from "../src/ui-link.js"
import { renderStatusPage } from "../src/ui-page.js"
import { startStatusUiServer } from "../src/ui-server.js"
import type { TargetSnapshot, WotterConfig } from "../src/types.js"

describe("wotter ?embed=pane, #target=<name> deep link & target uiLink handoffs (T4)", () => {
  it("propagates ?embed=pane and _self targets in SSR cockpit HTML when embedded, and keeps _blank in full mode (WF-WOT-02)", () => {
    assert.equal(appendEmbedPaneParam("http://127.0.0.1:4175/"), "http://127.0.0.1:4175/?embed=pane")
    assert.equal(appendEmbedPaneParam("http://127.0.0.1:4175/?embed=pane"), "http://127.0.0.1:4175/?embed=pane")

    const entries = [
      { name: "rattorney", scope: "local" as const, uiUrl: "http://127.0.0.1:4175/", uiLabel: "rattorney" },
    ]
    const embeddedHtml = renderCockpitInnerHtml(entries, { embedPane: true })
    assert.match(embeddedHtml, /href="http:\/\/127\.0\.0\.1:4175\/\?embed=pane"/)
    assert.match(embeddedHtml, /target="_self"/)
    assert.ok(!embeddedHtml.includes('target="_blank"'))

    const fullHtml = renderCockpitInnerHtml(entries, { embedPane: false })
    assert.match(fullHtml, /href="http:\/\/127\.0\.0\.1:4175\/"/)
    assert.match(fullHtml, /target="_blank" rel="noopener noreferrer"/)

    const pageHtml = renderStatusPage("/* css */", undefined, entries, { embedPane: true })
    assert.match(pageHtml, /<html lang="en" data-embed="pane">/)
    assert.match(pageHtml, /id="open-full-link" class="lc-button lc-button-small lc-pane-only"/)
    assert.match(pageHtml, /id="meta" class="lc-small-print lc-mono wot-meta lc-pane-hide"/)
    const brandZoneMatch = pageHtml.match(/<div class="wot-brand">([\s\S]*?)<div class="controls">/)
    assert.ok(brandZoneMatch, "expected .wot-brand left zone in top bar")
    assert.match(brandZoneMatch[1]!, /class="lc-brand-switcher"/, "left brand zone must host .lc-brand-switcher")
    assert.match(
      brandZoneMatch[1]!,
      /id="cockpits-menu-btn" class="lc-brand-switcher-trigger"[^>]*disabled/,
      "left brandmark trigger must start disabled when 0 siblings live",
    )
    assert.match(
      brandZoneMatch[1]!,
      /id="cockpits-count" class="lc-count"[^>]*>0<\/span>/,
      "left brandmark count badge must render 0 initially without hidden",
    )
    assert.doesNotMatch(
      brandZoneMatch[1]!,
      /id="cockpits-count"[^>]*\bhidden\b/,
      "left brandmark count badge must stay visible at 0 siblings to prevent layout jump",
    )
    assert.match(brandZoneMatch[1]!, /id="cockpits-popover" class="lc-popover lc-brand-switcher-popover"/, "left popover must use .lc-brand-switcher-popover")
    assert.match(pageHtml, /<dialog id="cockpits-palette" class="lc-dialog/)
    assert.match(pageHtml, /<h2 class="lc-info-dialog-title" id="cockpits-palette-title">Command palette<\/h2>/)
    assert.match(pageHtml, /<div class="lc-dialog-foot cockpit-switch-foot">/)
    assert.match(pageHtml, /id="info-open-btn" class="lc-info-trigger lc-pane-hide"/)
    assert.match(pageHtml, /id="info-modal-layer" class="lc-modal-layer"/)
    assert.match(pageHtml, /id="info-dialog" class="lc-info-dialog"/)

    // Rule 5 Flavor Registry integrity: no dangling children, no cycles, live DOM anchors, parent data-part parity
    const byId = new Map(WOTTER_INFO_FLAVORS.map((f) => [f.id, f]))
    const walk = (id: string, seen: Set<string>): void => {
      assert.ok(!seen.has(id), `cycle at ${id}`)
      const entry = byId.get(id)
      assert.ok(entry, `dangling flavor ${id}`)
      assert.ok(pageHtml.includes(`id="${entry.anchor.replace(/^#/, "")}"`), `missing live anchor ${entry.anchor}`)
      seen.add(id)
      for (const childId of entry.children ?? []) {
        assert.ok(INFO_DIALOG_SCRIPT.includes(`"data-part": "${childId}"`), `missing data-part="${childId}"`)
        walk(childId, new Set(seen))
      }
    }
    for (const flavor of WOTTER_INFO_FLAVORS) walk(flavor.id, new Set())

    const scriptMatch = pageHtml.match(/<script>([\s\S]*)<\/script>/)
    assert.ok(scriptMatch?.[1], "status page ships inline client script")
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]))
    assert.match(scriptMatch[1], /lc-brand-switcher-row-brand/)
    assert.match(scriptMatch[1], /\/assets\/brands\/lockup-/)
    assert.match(scriptMatch[1], /collectQuickActions/)
    assert.match(scriptMatch[1], /Open UI guide/)
    assert.match(scriptMatch[1], /stripThemeQueryParam/)
    assert.match(scriptMatch[1], /syncCockpitThemeLinks/)
    assert.match(scriptMatch[1], /parseTargetHash/)
    assert.match(scriptMatch[1], /applyTargetDeepLink/)
  })

  it("serves <html data-embed='pane'> on GET /?embed=pane via startStatusUiServer (WF-WOT-02)", async () => {
    const port = await findFreePort()
    const repoRoot = resolve(import.meta.dirname, "../../../..")
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot,
      stateDir: tmpdir(),
      pendingRefreshFile: join(tmpdir(), "pending.json"),
      pollIntervalSeconds: 60,
      uiPort: port,
      targets: [
        {
          name: "rattorney",
          kind: "service",
          unit: "rattorney.service",
          dependsOn: [],
          uiUrl: "http://127.0.0.1:4175/",
          uiLabel: "rattorney",
        },
      ],
    }
    const stubLogger = {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
      close: () => {},
      cprint: () => {},
    } as unknown as Parameters<typeof startStatusUiServer>[0]["logger"]

    const server = await startStatusUiServer({
      config,
      logger: stubLogger,
      registerUi: false,
      getSnapshots: async () => [],
    })
    assert.ok(server)
    try {
      const paneHtml = await (await fetch(`http://127.0.0.1:${server.port}/?embed=pane`)).text()
      assert.match(paneHtml, /<html lang="en" data-embed="pane">/)
      assert.match(paneHtml, /href="http:\/\/127\.0\.0\.1:4175\/\?embed=pane" target="_self"/)

      const fullHtml = await (await fetch(`http://127.0.0.1:${server.port}/`)).text()
      assert.match(fullHtml, /<html lang="en">/)
      assert.ok(!fullHtml.includes('<html lang="en" data-embed="pane">'))
      assert.match(fullHtml, /href="http:\/\/127\.0\.0\.1:4175\/" target="_blank"/)
    } finally {
      await server.close()
    }
  })

  it("emits target-specific uiLink on failed/outdated/stale/deferred targets in wotter MCP and CLI JSON when registered (WF-WOT-01)", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "wotter-uilink-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const toolsFile = join(dir, "cmoniq-tools.json")
    const configPath = join(dir, "wotter-config.json")
    const registeredEnv = { ...process.env, CMONIQ_TOOLS_FILE: toolsFile }
    const unregisteredEnv = { ...process.env, CMONIQ_TOOLS_FILE: join(dir, "missing.json") }

    setCmoniqToolUi(toolsFile, "wotter", {
      uiUrl: "http://127.0.0.1:4176/",
      uiLabel: "wotter Cockpit",
      uiHealthPath: "/healthz",
    })

    // Direct helper verification across all 6 statuses
    const sampleTargets: TargetSnapshot[] = [
      { name: "svc-failed", kind: "service", status: "failed", desiredIdentity: "a", observedIdentity: "b", reason: "down", dependsOn: [] },
      { name: "svc-outdated", kind: "service", status: "outdated", desiredIdentity: "a", observedIdentity: "b", reason: "behind", dependsOn: [] },
      { name: "mcp-stale", kind: "mcp-server", status: "stale", desiredIdentity: "a", observedIdentity: "b", reason: "stale pid", dependsOn: [] },
      { name: "svc-deferred", kind: "service", status: "deferred", desiredIdentity: "a", observedIdentity: "b", reason: "busy", dependsOn: [] },
      { name: "svc-current", kind: "service", status: "current", desiredIdentity: "a", observedIdentity: "a", reason: "ok", dependsOn: [] },
      { name: "svc-unknown", kind: "service", status: "unknown", desiredIdentity: "a", observedIdentity: null, reason: "n/a", dependsOn: [] },
    ]
    const annotated = attachWotterTargetUiLinks(sampleTargets, registeredEnv)
    for (const name of ["svc-failed", "svc-outdated", "mcp-stale", "svc-deferred"]) {
      const hit = annotated.find((item) => item.name === name)
      assert.equal(hit?.uiLink?.tool, "wotter")
      assert.equal(hit?.uiLink?.moment, "target-attention")
      assert.equal(hit?.uiLink?.url, `http://127.0.0.1:4176/?embed=pane#target=${name}`)
    }
    assert.equal(annotated.find((item) => item.name === "svc-current")?.uiLink, undefined)
    assert.equal(annotated.find((item) => item.name === "svc-unknown")?.uiLink, undefined)
    assert.equal(buildWotterTargetUiLink(sampleTargets[0]!, unregisteredEnv), undefined)

    // Real wotter MCP wotter_status + CLI wotter status --json
    writeFileSync(
      configPath,
      JSON.stringify({
        repoRoot: resolve(import.meta.dirname, "../../../.."),
        pollIntervalSeconds: 60,
        uiPort: 4176,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "bad-probe",
            kind: "health-check",
            healthCheck: { command: [process.execPath, "-e", "process.exit(1)"] },
          },
          {
            name: "good-probe",
            kind: "health-check",
            healthCheck: { command: [process.execPath, "-e", "process.exit(0)"] },
          },
        ],
      }),
      "utf8",
    )

    const mcpResp = await handleWotterMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wotter_status", arguments: {} } },
      { env: registeredEnv, configPath, explicitConfig: true },
    )
    const mcpResult = mcpResp?.result as { content: Array<{ text: string }>; isError: boolean }
    assert.equal(mcpResult.isError, false)
    const mcpPayload = JSON.parse(mcpResult.content[0]!.text) as {
      targets: Array<{ name: string; status: string; uiLink?: { tool: string; url: string; moment?: string } }>
    }
    assert.equal(
      mcpPayload.targets.find((item) => item.name === "bad-probe")?.uiLink?.url,
      "http://127.0.0.1:4176/?embed=pane#target=bad-probe",
    )
    assert.equal(mcpPayload.targets.find((item) => item.name === "good-probe")?.uiLink, undefined)

    let cliOut = ""
    const code = await runCli(["status", "--json", "--config", configPath], {
      env: registeredEnv,
      io: { out: (chunk) => { cliOut += chunk }, err: () => {} },
    })
    assert.equal(code, 0)
    const cliPayload = JSON.parse(cliOut) as {
      targets: Array<{ name: string; status: string; uiLink?: { tool: string; url: string } }>
    }
    assert.equal(
      cliPayload.targets.find((item) => item.name === "bad-probe")?.uiLink?.url,
      "http://127.0.0.1:4176/?embed=pane#target=bad-probe",
    )
    assert.equal(cliPayload.targets.find((item) => item.name === "good-probe")?.uiLink, undefined)
  })
})
