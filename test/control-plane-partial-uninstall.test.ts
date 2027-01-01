/**
 * The removal of a pack of which only some tools are installed (SRQ-WOT-008).
 */
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { applyControlPlanePlan } from "../src/control-plane-apply.js"
import { createControlPlanePlan, plansDirectory } from "../src/control-plane-plan.js"
import type { CommandRunner } from "../src/exec.js"

const dirs: string[] = []
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

/** A machine on which only the commands of `installed` answer, and only the tools of `registered` have a registry entry. */
function makeMachine(installed: readonly string[], registered: readonly string[] = installed) {
  const dir = mkdtempSync(join(tmpdir(), "wotter-partial-"))
  dirs.push(dir)
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: dir,
    USERPROFILE: dir,
    XDG_CONFIG_HOME: join(dir, ".config"),
    XDG_STATE_HOME: join(dir, ".local", "state"),
    CMONIQ_TOOLS_FILE: join(dir, ".config", "cmoniq", "cmoniq-tools.json"),
  }
  mkdirSync(join(dir, ".config", "cmoniq"), { recursive: true })
  for (const tool of registered) upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, tool, { package: `@cmoniq/cmoniq-${tool}`, enabled: true })
  const stateDir = join(dir, "state")
  const ran: string[] = []
  const runner: CommandRunner = {
    run: async (command) => {
      ran.push(command.join(" "))
      const answers = command[0] === "npm" || installed.includes(command[0]!)
      return answers ? { exitCode: 0, stdout: "ok", stderr: "" } : { exitCode: 1, stdout: "", stderr: `spawn ${command[0]} ENOENT` }
    },
  }
  const planUninstall = (targets: readonly string[]) =>
    createControlPlanePlan({ action: "uninstall", targets }, {
      env,
      stateDir,
      cwd: join(dir, "project"),
      nodeVersion: "v22.19.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }),
      readPublishedVersions: () => null,
      readInstalledVersion: (binName) => (installed.includes(binName) ? "1.3.0" : null),
    })
  return { env, stateDir, ran, runner, planUninstall }
}

describe("SRQ-WOT-008: the removal of a pack of which only some tools are installed (WF-WOT-06)", () => {
  it("removes the installed tools, never runs the command of a missing one, and names what it left out", async () => {
    const { env, stateDir, ran, runner, planUninstall } = makeMachine(["squirrelevant", "quotapus", "wotter"])
    const created = planUninstall(["full"])
    assert.ok(created.ok, created.ok ? "" : created.reason)
    const { plan } = created
    const applied = await applyControlPlanePlan({ planId: plan.planId, expectedHash: plan.planHash }, { env, stateDir, runner })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, true, JSON.stringify(applied.stepResults))
    assert.deepEqual([...ran].sort(), [
      "npm uninstall -g @cmoniq/cmoniq-quotapus",
      "npm uninstall -g @cmoniq/cmoniq-squirrelevant",
      "npm uninstall -g @cmoniq/cmoniq-wotter",
      "quotapus uninstall",
      "squirrelevant uninstall",
      "wotter uninstall",
    ])
    // The way back installs what was there, not the whole pack.
    assert.deepEqual(plan.rollbackCommands, ["wotter plan install squirrelevant quotapus wotter"])
    const leftOut = applied.nextSteps.filter((line) => line.includes("not installed"))
    assert.equal(leftOut.length, 1, applied.nextSteps.join("\n"))
    for (const tool of ["rattorney", "rizzstructions", "reqcoon", "converseal"]) assert.ok(leftOut[0]!.includes(tool), leftOut[0])
    assert.ok(!applied.nextSteps.some((line) => line.includes("rizzstructions serve")), "a missing tool has no service to stop")
  })

  it("adds no line about missing tools when the whole pack is installed", () => {
    const created = makeMachine(["squirrelevant", "quotapus"]).planUninstall(["capacity"])
    assert.ok(created.ok, created.ok ? "" : created.reason)
    assert.ok(!created.plan.nextSteps.some((line) => line.includes("not installed")), created.plan.nextSteps.join("\n"))
  })

  it("refuses before any step when a registered tool does not answer, so that no setting of it stays behind unnoticed", () => {
    const { stateDir, planUninstall } = makeMachine(["quotapus"], ["quotapus", "squirrelevant"])
    const refused = planUninstall(["capacity"])
    assert.equal(refused.ok, false)
    if (!refused.ok) {
      assert.match(refused.reason, /REFUSED:.*squirrelevant/)
      assert.match(refused.reason, /npm install -g @cmoniq\/cmoniq-squirrelevant/)
    }
    assert.equal(existsSync(plansDirectory(stateDir)), false)
  })

  it("refuses when none of the tools is installed", () => {
    const refused = makeMachine([]).planUninstall(["capacity"])
    assert.equal(refused.ok, false)
    if (!refused.ok) assert.match(refused.reason, /REFUSED:.*none of .*installed/)
  })
})
