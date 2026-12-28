/** A service target follows the unit that the tools registry records — SRQ-RZL-015. */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setCmoniqServiceOwner, upsertCmoniqToolEntry, type CmoniqServiceOwner } from "@cmoniq/cmoniq-config"
import { parseTarget } from "../src/config-targets.js"
import { inspectServiceTarget } from "../src/inspect-service.js"
import type { ServiceTarget, WotterConfig, WotterState } from "../src/types.js"
import { updateServiceTarget } from "../src/update-service.js"

const STATE = { appliedIdentity: {}, failures: {} } as unknown as WotterState

function prepareMachine(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "wotter-recorded-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registry = join(home, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CMONIQ_TOOLS_FILE: registry }
  upsertCmoniqToolEntry(registry, "rizzstructions", { package: "p", enabled: true })
  const target: ServiceTarget = {
    name: "page", kind: "service", dependsOn: [], required: true, postRestartDelayMs: 0,
    unit: "configured", tool: "rizzstructions", ownerField: "uiServiceOwner",
  }
  const commands: string[] = []
  const asked: string[] = []
  let pid = 100
  const deps = { env, readUnitPid: (unit: string) => { asked.push(unit); return { active: true, pid } } }
  const update = () =>
    updateServiceTarget(
      target, "identity", { repoRoot: home, pendingRefreshFile: join(home, "pending.json") } as WotterConfig,
      { run: async (command) => { commands.push(command.join(" ")); pid += 1; return { exitCode: 0, stdout: "", stderr: "" } } }, deps,
    )
  const inspect = () => inspectServiceTarget(target, home, STATE, [], new Map(), deps)
  const record = (owner: CmoniqServiceOwner, field: "serviceOwner" | "uiServiceOwner" = "uiServiceOwner") =>
    setCmoniqServiceOwner(registry, "rizzstructions", owner, field)
  return { registry, commands, asked, update, inspect, record }
}

test("TST-RZL-015: a recorded unit takes precedence over the unit of the target", async (t) => {
  const machine = prepareMachine(t)
  machine.record({ kind: "systemd-user", unit: "recorded.service" })
  machine.record({ kind: "tool" }, "serviceOwner")
  assert.equal(machine.inspect().status, "current")
  assert.equal((await machine.update()).status, "updated")
  assert.deepEqual(machine.commands, ["systemctl --user restart recorded"])
  assert.deepEqual([...new Set(machine.asked)], ["recorded"])
})

test("TST-RZL-015: without a record the unit of the target applies", async (t) => {
  const machine = prepareMachine(t)
  assert.equal((await machine.update()).status, "updated")
  assert.deepEqual(machine.commands, ["systemctl --user restart configured"])
})

test("TST-RZL-015: a registry that names the tool, or cannot be read, is reported and no command runs", async (t) => {
  const machine = prepareMachine(t)
  machine.record({ kind: "tool" })
  assert.equal(machine.inspect().status, "failed")
  const refused = await machine.update()
  assert.equal(refused.status, "failed")
  assert.match(refused.reason, /tools\.rizzstructions\.uiServiceOwner/)
  writeFileSync(machine.registry, "{broken")
  assert.equal((await machine.update()).status, "failed")
  assert.deepEqual(machine.commands, [])
})

test("the configuration accepts tool and ownerField only where they have an effect", () => {
  const parse = (fields: Record<string, unknown>) =>
    parseTarget({ name: "page", kind: "service", dependsOn: [], ...fields }, 0, "config.json").ok
  assert.equal(parse({ unit: "u", tool: "rizzstructions", ownerField: "uiServiceOwner" }), true)
  assert.equal(parse({ refreshCommand: ["x"], tool: "rizzstructions" }), false)
  assert.equal(parse({ unit: "u", ownerField: "uiServiceOwner" }), false)
  assert.equal(parse({ unit: "u", tool: "rizzstructions", ownerField: "owner" }), false)
})
