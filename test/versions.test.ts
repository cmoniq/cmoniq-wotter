import assert from "node:assert/strict"
import test from "node:test"
import { withVersions, versionText } from "../src/versions.js"
import { parseCliArgs } from "../src/cli-args.js"
import type { WotterConfig, TargetSnapshot } from "../src/types.js"

const target = { name: "pkg-example", kind: "package-build" as const, packageDir: "tools/app", dependsOn: [] }
const config: WotterConfig = { repoRoot: "/repo", targets: [target], stateDir: "", pendingRefreshFile: "", pollIntervalSeconds: 60, uiPort: 0 }
const local: TargetSnapshot = { ...target, desiredIdentity: "A", observedIdentity: "B", status: "outdated", reason: "changed" }

test("SRQ-WOT-001: optional versions preserve local status and distinguish different and unknown revisions", async () => {
  for (const matchesCheckout of [true, false, undefined]) {
    const result = await withVersions(config, [local], {}, async () => JSON.stringify({ systems: [
      { id: "example", rootDir: "/repo/tools/app", systemVersion: { id: "abc", name: "release", matchesCheckout } },
    ] }))
    const { systemVersion, ...rest } = result[0]
    assert.deepEqual(rest, local)
    assert.deepEqual(systemVersion, { system: "example", id: "abc", name: "release", matchesCheckout: matchesCheckout ?? null })
    const text = versionText(systemVersion)
    assert.equal(
      text,
      ` reqcoon=example@abc name=release checkout=${matchesCheckout === undefined ? "unknown" : matchesCheckout ? "match" : "different"}`,
    )
  }
})

test("SRQ-WOT-001: versionText renders optional name cleanly when present, omits when absent, and prints unavailable when null", () => {
  assert.equal(versionText({ system: "wotter", id: "v1.2.0", name: "canary", matchesCheckout: true }), " reqcoon=wotter@v1.2.0 name=canary checkout=match")
  assert.equal(versionText({ system: "wotter", id: "v1.2.0", matchesCheckout: false }), " reqcoon=wotter@v1.2.0 checkout=different")
  assert.equal(versionText({ system: "wotter", id: "v1.2.0", name: "   ", matchesCheckout: null }), " reqcoon=wotter@v1.2.0 checkout=unknown")
  assert.equal(versionText(null), " reqcoon=unavailable")
  assert.equal(versionText(undefined), "")
})

test("missing, malformed and unrelated reports never block local inspection", async () => {
  for (const text of ["", "{}", '{"systems":[{"rootDir":"/repo","id":"example","systemVersion":{"id":"abc"}}]}']) {
    const result = await withVersions(config, [local], {}, async () => { if (!text) throw Error("offline"); return text })
    assert.deepEqual(result, [{ ...local, systemVersion: null }])
  }
  assert.equal(parseCliArgs(["update", "--versions"], "").kind, "refusal")
  assert.equal(parseCliArgs(["status", "--versions"], "").kind, "command")
})
