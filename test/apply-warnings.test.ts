/** The warnings of the Cmoniq tools in the result of `wotter apply` (SRQ-WOT-018). */
import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { applyControlPlanePlan, type ApplyPlanResult } from "../src/control-plane-apply.js"
import { renderApplyText } from "../src/control-plane-cli.js"
import { createControlPlanePlan } from "../src/control-plane-plan.js"
import type { ExecResult } from "../src/exec.js"

const homes: string[] = []
after(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }) })

const OLDER_PLUGIN = "WARNING: The shared Cmoniq plugin of claude-code went back from ide-adapter 0.17.0 to 0.16.0.\n  The newer version is in: /a/folder"

/** Install rizzstructions on a machine of its own, where a command answers with what the test names. */
async function applyInstall(answer: (command: readonly string[]) => Partial<ExecResult>): Promise<Extract<ApplyPlanResult, { readonly refused?: false }>> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "wotter-warnings-")))
  homes.push(home)
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), CMONIQ_TOOLS_FILE: join(home, "tools.json") }
  const stateDir = join(home, "state")
  const planned = createControlPlanePlan({ action: "install", targets: ["rizzstructions"], ide: "claude-code" }, {
    env, stateDir, cwd: home, nodeVersion: "v22.19.0",
    probeNpmPrefix: () => ({ prefix: home, writable: true }),
    readPublishedVersions: () => ["1.4.0"], readInstalledVersion: () => null, isToolConfigured: () => true,
  })
  assert.ok(planned.ok, planned.ok ? "" : planned.reason)
  const applied = await applyControlPlanePlan({ planId: planned.plan.planId, expectedHash: planned.plan.planHash }, {
    env, stateDir, cwd: home,
    runner: { run: async (command) => ({ exitCode: 0, stdout: "ok", stderr: "", ...answer(command) }) },
    serviceHealthCheck: () => null,
    startDetached: async () => ({ ok: true, detail: "started" }),
  })
  assert.ok(!applied.refused, JSON.stringify(applied))
  return applied
}

describe("a warning that a Cmoniq tool writes (WF-WOT-06)", () => {
  it("is shown as a whole with the name of the tool, and the apply stays successful", async () => {
    const applied = await applyInstall((command) => command[1] === "init" ? { stdout: '{"ok":true}', stderr: `loading\n${OLDER_PLUGIN}\ndone\n` } : {})
    assert.equal(applied.ok, true)
    assert.deepEqual(applied.warnings, [{ tool: "rizzstructions", text: OLDER_PLUGIN }])
    const text = renderApplyText(applied)
    assert.match(text, /^Apply \S+: OK /)
    for (const line of OLDER_PLUGIN.split("\n")) assert.ok(text.includes(line.trim()), text)
  })

  it("is shown for the checks after the last step as well, and only once", async () => {
    const applied = await applyInstall((command) => command[0] === "rizzstructions" ? { stderr: "WARNING: one\nWARNING: two\n" } : {})
    assert.deepEqual(applied.warnings.map((warning) => warning.text), ["WARNING: one", "WARNING: two"])
  })

  it("stays visible when a later step fails", async () => {
    const applied = await applyInstall((command) => command[1] === "init" ? { stderr: OLDER_PLUGIN } : command[0] === "npm" ? {} : { exitCode: 1, stderr: "WARNING: of the failure" })
    assert.equal(applied.ok, false)
    assert.deepEqual(applied.warnings.map((warning) => warning.text), [OLDER_PLUGIN])
  })
})

describe("no warning is shown", () => {
  it("for text of npm, for other text on stderr and for a warning on stdout", async () => {
    const applied = await applyInstall((command) => command[0] === "npm" ? { stderr: "WARNING: of npm" } : { stdout: "WARNING: on stdout", stderr: "a note\nno WARNING: here" })
    assert.deepEqual(applied.warnings, [])
    assert.ok(!renderApplyText(applied).includes("Warnings:"))
  })
})
