import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { remediationGuideForTarget } from "../src/ui-client-attention.js"
import { summarizeInventoryGroup } from "../src/ui-client-sections.js"

describe("SRQ-WOT-006: operator remediation directions and Healthy Inventory category summaries", () => {
  it("produces concrete plain-language operator directions per target kind and blast radius", () => {
    const wt = remediationGuideForTarget({
      name: "worktrees-attention",
      kind: "health-check",
      status: "failed",
      reason: "4 worktrees need attention; run: rattorney worktree clean",
    })
    assert.match(wt.heading, /worktrees/i)
    assert.match(wt.instruction, /commit or discard/i)

    const mcp = remediationGuideForTarget({
      name: "mcp-rattorney",
      kind: "mcp-server",
      status: "stale",
      reason: "stale rattorney MCP server(s): pid=123 (agy)",
    })
    assert.match(mcp.heading, /MCP/i)
    assert.match(mcp.instruction, /\(agy\)/)
    assert.match(mcp.instruction, /reload that IDE window/i)

    const pkg = remediationGuideForTarget(
      { name: "pkg-rattorney", kind: "package-build", status: "outdated", reason: "sources changed" },
      ["mcp-rattorney", "opencode", "rattorney-ui"],
    )
    assert.match(pkg.instruction, /blocking 3 downstream targets/i)
    assert.match(pkg.instruction, /mcp-rattorney, opencode \(\+1 more\)/)

    const deferredSvc = remediationGuideForTarget({
      name: "opencode",
      kind: "service",
      status: "deferred",
      reason: "active session",
    })
    assert.match(deferredSvc.heading, /Wait for active session/i)

    const failedUrl = remediationGuideForTarget({
      name: "board-outbox",
      kind: "health-check",
      status: "failed",
      reason: "HTTP 502",
      uiUrl: "https://outbox.example/",
    })
    assert.match(failedUrl.instruction, /Open the UI/i)
  })

  it("summarizes each Healthy Inventory category with accurate ratios, breakdown, and attention cross-links", () => {
    const svcSummary = summarizeInventoryGroup(
      "service",
      [
        { name: "reqcoon-ui", kind: "service", status: "current", uiUrl: "http://127.0.0.1:4173/" },
        { name: "quotapus", kind: "service", status: "current" },
        { name: "taskybara", kind: "service", status: "current" },
      ],
      [
        { name: "reqcoon-ui", kind: "service", status: "current", uiUrl: "http://127.0.0.1:4173/" },
        { name: "quotapus", kind: "service", status: "current" },
        { name: "taskybara", kind: "service", status: "current" },
      ],
    )
    assert.equal(svcSummary.healthyCount, 3)
    assert.equal(svcSummary.totalCount, 3)
    assert.deepEqual(svcSummary.nonCurrentCounts, [])
    assert.equal(svcSummary.summaryNote, "1 local web UI · 2 background daemons · all active")

    const pkgSummary = summarizeInventoryGroup(
      "package-build",
      [{ name: "pkg-wotter", kind: "package-build", status: "current" }],
      [
        { name: "pkg-wotter", kind: "package-build", status: "current" },
        { name: "pkg-rattorney", kind: "package-build", status: "outdated" },
      ],
    )
    assert.equal(pkgSummary.healthyCount, 1)
    assert.equal(pkgSummary.totalCount, 2)
    assert.deepEqual(pkgSummary.nonCurrentCounts, [["outdated", 1, "warn"]])
    assert.match(pkgSummary.summaryNote, /1 of 2 workspace builds match sources/)
    assert.match(pkgSummary.summaryNote, /attention above: pkg-rattorney/)

    const slotSummary = summarizeInventoryGroup(
      "ide-plugin-slot",
      [
        { name: "slot-antigravity", kind: "ide-plugin-slot", status: "current" },
        { name: "slot-opencode", kind: "ide-plugin-slot", status: "current" },
      ],
      [
        { name: "slot-antigravity", kind: "ide-plugin-slot", status: "current" },
        { name: "slot-opencode", kind: "ide-plugin-slot", status: "current" },
      ],
    )
    assert.equal(slotSummary.summaryNote, "Synced: antigravity, opencode")

    const deckSummary = summarizeInventoryGroup(
      "skills-rizzplay",
      [
        { name: "deck-web-design", kind: "skills-rizzplay", status: "current" },
        { name: "deck-wotter", kind: "skills-rizzplay", status: "current" },
      ],
      [
        { name: "deck-web-design", kind: "skills-rizzplay", status: "current" },
        { name: "deck-wotter", kind: "skills-rizzplay", status: "current" },
      ],
    )
    assert.equal(deckSummary.summaryNote, "1 core · 1 tool decks compiled & synced")
  })
})
