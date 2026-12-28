/** wotter keeps and uses the recorded owner of its own service — SRQ-RZL-014, SRQ-RZL-015. */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { readCmoniqToolEntry, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runWotterInit, WOTTER_TOOL } from "../src/lifecycle.js"
import { readOwnUnit } from "../src/serve.js"

const UNIT_OWNER = { kind: "systemd-user", unit: "monitor.service" } as const

function prepareMachine(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "wotter-owner-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registryPath = join(home, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), CMONIQ_TOOLS_FILE: registryPath }
  const init = () => assert.ok(runWotterInit({ env, configPath: join(home, "config.json"), yes: true, force: false, ides: ["claude-code"] }).ok)
  return { env, registryPath, init }
}

test("TST-RZL-014: init names wotter as the owner, and a repeated init keeps the recorded unit and the page address", (t) => {
  const { env, registryPath, init } = prepareMachine(t)
  init()
  assert.deepEqual(readCmoniqToolEntry(registryPath, WOTTER_TOOL)?.serviceOwner, { kind: "tool" })
  const uiUrl = "http://127.0.0.1:4176"
  upsertCmoniqToolEntry(registryPath, WOTTER_TOOL, { ...readCmoniqToolEntry(registryPath, WOTTER_TOOL), serviceOwner: UNIT_OWNER, uiUrl })
  init()
  const entry = readCmoniqToolEntry(registryPath, WOTTER_TOOL)
  assert.deepEqual(entry?.serviceOwner, UNIT_OWNER)
  assert.equal(entry?.uiUrl, uiUrl)
  assert.equal(readOwnUnit(env), "monitor.service")
})

test("TST-RZL-015: without a recorded unit, or with a broken registry, wotter restarts its default unit", (t) => {
  const { env, registryPath } = prepareMachine(t)
  assert.equal(readOwnUnit(env), "wotter.service")
  writeFileSync(registryPath, "{broken")
  assert.equal(readOwnUnit(env), "wotter.service")
})
