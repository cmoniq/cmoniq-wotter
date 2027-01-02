import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { renderStatusPage } from "../src/ui-page.js"

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = join(THIS_DIR, "..", "..")

describe("wotter status UI layout stability and clean loading (SRQ-HRN-141)", () => {
  it("bundles scrollbar-gutter: stable and canonical lc-loading styles", () => {
    const coreCss = readFileSync(join(PKG_ROOT, "design-system", "core.css"), "utf8")
    const componentsCss = readFileSync(join(PKG_ROOT, "design-system", "components.css"), "utf8")
    assert.match(coreCss, /scrollbar-gutter:\s*stable\b/)
    assert.match(componentsCss, /\.lc-loading\s*\{/)
    assert.match(componentsCss, /\.lc-loading-icon\s*\{/)
    assert.match(componentsCss, /@keyframes\s+lc-spin\b/)
  })

  it("renders initial lc-loading indicator and clears stale sections before explicit refresh (WF-WOT-01)", () => {
    const html = renderStatusPage("/* tokens */")
    assert.match(html, /id="loading-state" class="lc-loading" role="status"/)
    assert.match(html, /class="lc-loading-icon"/)
    assert.match(html, /id="overview-band" class="wot-overview-band" hidden/)
    assert.match(html, /id="cockpit" class="lc-zone is-compact wot-launcher"[^>]*hidden/)
    const loadIdx = html.indexOf("async function loadStatus(")
    const showIdx = html.indexOf("showLoadingState(", loadIdx)
    const fetchIdx = html.indexOf("fetch(forceRefresh", loadIdx)
    assert.ok(loadIdx >= 0 && showIdx > loadIdx && showIdx < fetchIdx, "loadStatus must hide stale targets and display lc-loading before awaiting fetch")
    assert.match(html, /if \(seq !== statusLoadSeq\) return;/)
    assert.match(html, /computeStatusDigest/)
    assert.match(html, /t\.desiredIdentity/)
    assert.match(html, /t\.observedIdentity/)
    assert.match(html, /t\.uiUrl/)
    assert.match(html, /t\.dependsOn/)
    assert.equal(html.includes("t.installedSha"), false, "computeStatusDigest must not hash legacy installedSha field")
    assert.equal(html.includes("t.sourceSha"), false, "computeStatusDigest must not hash legacy sourceSha field")
    assert.match(html, /openInventoryKinds\.add\("npm-package"\)/)
  })
})
