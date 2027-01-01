/**
 * Plans on machines that already hold Cmoniq tools, and packs whose tools need more than `npm install` (SRQ-WOT-008).
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { applyControlPlanePlan, type ApplyDeps } from "../src/control-plane-apply.js"
import { createControlPlanePlan, type ControlPlanePlan, type PlanDeps } from "../src/control-plane-plan.js"
import type { CommandRunner } from "../src/exec.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { buildUserModeConfig } from "../src/user-config.js"

const PREVIOUS_VERSION = "1.3.0"
const PLANNED_VERSION = "1.4.0"
const dirs: string[] = []
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

function makeMachine(): { env: NodeJS.ProcessEnv; stateDir: string; planDeps: PlanDeps; claudeSettings: string } {
  const dir = mkdtempSync(join(tmpdir(), "wotter-existing-"))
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
  mkdirSync(join(dir, ".claude"), { recursive: true })
  const claudeSettings = join(dir, ".claude", "settings.json")
  writeFileSync(claudeSettings, "{}\n")
  const stateDir = join(dir, "state")
  return {
    env,
    stateDir,
    claudeSettings,
    planDeps: {
      env,
      stateDir,
      cwd: join(dir, "project"),
      nodeVersion: "v22.19.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }),
      readPublishedVersions: () => [PLANNED_VERSION],
      readInstalledVersion: () => null,
      isToolConfigured: () => false,
    },
  }
}

function plan(action: "install" | "update" | "uninstall", targets: readonly string[], deps: PlanDeps): ControlPlanePlan {
  const created = createControlPlanePlan({ action, targets }, deps)
  assert.ok(created.ok, created.ok ? "" : created.reason)
  return created.plan
}

function commandsOf(planned: ControlPlanePlan, kind: string): string[] {
  return planned.steps.filter((s) => s.kind === kind).map((s) => s.command.join(" "))
}

function apply(planned: ControlPlanePlan, deps: ApplyDeps) {
  return applyControlPlanePlan({ planId: planned.planId, expectedHash: planned.planHash }, deps)
}

const okRunner: CommandRunner = { run: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }) }

describe("plans on a machine that already holds Cmoniq tools (WF-WOT-06)", () => {
  it("does not adopt a tool that rizzstructions already governs, in update and in a repeated install", () => {
    const { env, planDeps } = makeMachine()
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", { package: "@cmoniq/cmoniq-rattorney", enabled: true, governedBy: "rizzstructions" })
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: true })
    assert.deepEqual(commandsOf(plan("update", [], planDeps), "rizzstructions-adopt"), [])
    assert.deepEqual(commandsOf(plan("install", ["alignment"], planDeps), "rizzstructions-adopt"), ["rizzstructions adopt reqcoon"])
  })

  it("initializes every tool of the full pack before rizzstructions adopts it", () => {
    const planned = plan("install", ["full"], makeMachine().planDeps)
    const initialized = new Set(planned.steps.filter((s) => s.kind === "tool-init").map((s) => s.tool))
    const adopted = planned.steps.filter((s) => s.kind === "rizzstructions-adopt").map((s) => s.tool)
    assert.ok(adopted.includes("quotapus") && adopted.includes("tracehound") && adopted.includes("reqflect"))
    assert.deepEqual(adopted.filter((tool) => !initialized.has(tool)), [])
  })

  it("adopts newly planned tools when rizzstructions is already installed outside the plan", () => {
    const { env, planDeps } = makeMachine()
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: true })
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", { package: "@cmoniq/cmoniq-rattorney", enabled: true, governedBy: "rizzstructions" })

    const cap = plan("install", ["capacity"], planDeps)
    assert.deepEqual(commandsOf(cap, "rizzstructions-adopt"), ["rizzstructions adopt squirrelevant", "rizzstructions adopt quotapus"])
    const lastInitIdx = cap.steps.map((s) => s.kind).lastIndexOf("tool-init")
    const firstAdoptIdx = cap.steps.findIndex((s) => s.kind === "rizzstructions-adopt")
    const firstDaemonIdx = cap.steps.findIndex((s) => s.kind === "start-daemon")
    assert.ok(lastInitIdx >= 0 && firstAdoptIdx > lastInitIdx && firstDaemonIdx > firstAdoptIdx)
    assert.ok(cap.touchedPaths.includes(join(env.XDG_CONFIG_HOME!, "rizzstructions")))

    // Already-governed tool is skipped while the remaining new tool is still adopted.
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true, governedBy: "rizzstructions" })
    assert.deepEqual(commandsOf(plan("install", ["capacity"], planDeps), "rizzstructions-adopt"), ["rizzstructions adopt quotapus"])

    // Disabled rizzstructions does not trigger adoption for newly installed tools.
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: false })
    assert.deepEqual(commandsOf(plan("install", ["capacity"], planDeps), "rizzstructions-adopt"), [])
  })

  it("adopts already-installed unassigned rizzdeck tools when installing rizzstructions while respecting explicit self-governance", () => {
    const { env, planDeps } = makeMachine()
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "wotter", {
      package: "@cmoniq/cmoniq-wotter",
      enabled: true,
      rizzdeck: "/fake/wotter/rizzdeck",
      pushFunction: { entry: "/fake/wotter/dist/src/lifecycle.js", push: "pushWotterRizzplay" },
    })
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "tracehound", {
      package: "@cmoniq/cmoniq-tracehound",
      enabled: true,
      governedBy: "self",
      rizzdeck: "/fake/tracehound/rizzdeck",
      pushFunction: { entry: "/fake/tracehound/dist/src/skills.js", push: "pushTracehoundRizzplay" },
    })
    const core = plan("install", ["core"], planDeps)
    assert.deepEqual(commandsOf(core, "rizzstructions-adopt"), ["rizzstructions adopt rattorney", "rizzstructions adopt wotter"])
  })
})

describe("a plan for one agentic IDE", () => {
  it("passes the IDE on to the init of rizzstructions only, because no other init has the flag", () => {
    const created = createControlPlanePlan({ action: "install", targets: ["full"], ide: "claude-code" }, makeMachine().planDeps)
    assert.ok(created.ok, created.ok ? "" : created.reason)
    const inits = commandsOf(created.plan, "tool-init")
    assert.ok(inits.includes("rattorney init --yes --json"), inits.join("\n"))
    assert.deepEqual(inits.filter((command) => command.includes("--ide")).map((command) => command.split(" ")[0]), ["rizzstructions"])
  })
})

describe("a tool that needs its configuration first", () => {
  it("is installed without its service and its checks, and the plan names the step that is left", () => {
    const planned = plan("install", ["capacity"], makeMachine().planDeps)
    assert.deepEqual(commandsOf(planned, "tool-init"), ["squirrelevant init --yes --json", "quotapus init --yes --json"])
    assert.deepEqual(commandsOf(planned, "start-daemon"), ["squirrelevant serve"])
    assert.deepEqual(planned.verifyCommands.filter((v) => v.tool === "quotapus").map((v) => v.command.join(" ")), ["quotapus --version"])
    assert.ok(planned.nextSteps.some((line) => line.includes("quotapus check")), planned.nextSteps.join("\n"))
  })

  it("gets its service and its checks once it is configured", () => {
    const planned = plan("install", ["capacity"], { ...makeMachine().planDeps, isToolConfigured: () => true })
    assert.deepEqual(commandsOf(planned, "start-daemon"), ["squirrelevant serve", "quotapus serve"])
    assert.ok(planned.verifyCommands.some((v) => v.command.join(" ") === "quotapus limits --json"))
  })
})

describe("settings files that a tool changes by design", () => {
  it("are named in the plan and do not fail the preservation check; any other settings file still does", async () => {
    const { env, stateDir, planDeps, claudeSettings } = makeMachine()
    const planned = plan("install", ["squirrelevant"], planDeps)
    assert.ok(planned.touchedPaths.includes(claudeSettings), planned.touchedPaths.join("\n"))
    const deps: ApplyDeps = { env, stateDir, serviceHealthCheck: () => null, startDetached: async () => ({ ok: true, detail: "started" }) }
    const writesSettings: CommandRunner = {
      run: async (command) => {
        if (command[1] === "init") writeFileSync(claudeSettings, '{"env":{}}\n')
        return { exitCode: 0, stdout: "ok", stderr: "" }
      },
    }
    const applied = await apply(planned, { ...deps, runner: writesSettings })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, true, JSON.stringify(applied.verification))

    writeFileSync(claudeSettings, "{}\n")
    const other = await apply(plan("install", ["rattorney"], planDeps), { ...deps, runner: writesSettings })
    assert.ok(!other.refused)
    assert.equal(other.ok, false, "a tool that announces no settings change must not change one")
  })
})

describe("the removal of a tool with a service", () => {
  it("accepts the settings the tool restores and names the service that may still run", async () => {
    const { env, stateDir, planDeps, claudeSettings } = makeMachine()
    const runner: CommandRunner = {
      run: async (command) => {
        if (command[1] === "uninstall") writeFileSync(claudeSettings, "{ }\n")
        return { exitCode: 0, stdout: "ok", stderr: "" }
      },
    }
    const planned = plan("uninstall", ["squirrelevant"], { ...planDeps, readInstalledVersion: () => PREVIOUS_VERSION })
    assert.ok(planned.touchedPaths.includes(claudeSettings), planned.touchedPaths.join("\n"))
    const applied = await apply(planned, { env, stateDir, runner })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, true, JSON.stringify(applied.verification))
    assert.ok(applied.nextSteps.some((line) => line.includes("squirrelevant serve")), applied.nextSteps.join("\n"))
  })
})

describe("the start of a service", () => {
  const healthCommand = ["probe-health"]

  it("fails the apply when the started service never answers", async () => {
    const { env, stateDir, planDeps } = makeMachine()
    const runner: CommandRunner = {
      run: async (command) => ({ exitCode: command[0] === "probe-health" ? 1 : 0, stdout: "", stderr: "no answer" }),
    }
    const applied = await apply(plan("install", ["squirrelevant"], planDeps), {
      env, stateDir, runner,
      serviceHealthCheck: () => ({ command: healthCommand }),
      startDetached: async () => ({ ok: true, detail: "started detached pid 1" }),
    })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, false)
    assert.match(applied.stepResults.at(-1)!.detail, /no answer/)
  })

  it("starts no second process when the service already answers, and says when it stays on the old version", async () => {
    const { env, stateDir, planDeps } = makeMachine()
    const planned = plan("update", ["squirrelevant"], { ...planDeps, readInstalledVersion: () => PREVIOUS_VERSION })
    const started: string[] = []
    const applied = await apply(planned, {
      env, stateDir, runner: okRunner,
      serviceHealthCheck: () => ({ command: healthCommand }),
      startDetached: async (command) => { started.push(command.join(" ")); return { ok: true, detail: "started" } },
    })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, true)
    assert.deepEqual(started, [])
    assert.ok(applied.nextSteps.some((line) => line.includes("squirrelevant serve") && line.includes(PREVIOUS_VERSION)), applied.nextSteps.join("\n"))

    // Because the old process stayed running, wotter status must still report svc-squirrelevant outdated.
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })
    const cfg = buildUserModeConfig({ env, stateDir })
    const snaps = inspectTargets(cfg, { filterNames: ["svc-squirrelevant"], deps: { env, readInstalledVersion: () => PLANNED_VERSION } })
    assert.equal(snaps[0]?.status, "outdated")
  })

  it("records appliedIdentity on apply so wotter status reports freshly started services as current", async () => {
    const { env, stateDir, planDeps } = makeMachine()
    const planned = plan("install", ["squirrelevant"], planDeps)
    const applied = await apply(planned, {
      env, stateDir, runner: okRunner,
      serviceHealthCheck: () => null,
      startDetached: async () => ({ ok: true, detail: "started detached pid 1" }),
    })
    assert.ok(!applied.refused)
    assert.equal(applied.ok, true)

    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })
    const cfg = buildUserModeConfig({ env, stateDir })
    const local = inspectTargets(cfg, { filterNames: ["svc-squirrelevant"], deps: { env, readInstalledVersion: () => PLANNED_VERSION } })
    const probed = await probeHealthTargets(cfg, local, { fetchImpl: async () => new Response('{"status":"ok"}', { status: 200 }) })
    assert.equal(probed[0]?.status, "current")
  })
})

describe("a service that a supervisor owns (SRQ-RZL-015)", () => {
  const serviceOwner = { kind: "systemd-user", unit: "squirrelevant.service" } as const
  const start = "systemctl --user start squirrelevant.service"

  function makeSupervisedMachine() {
    const machine = makeMachine()
    upsertCmoniqToolEntry(machine.env.CMONIQ_TOOLS_FILE!, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true, serviceOwner })
    return machine
  }

  it("is started through its unit by the plan and by the user mode, and needs no start after a reboot", async () => {
    const { env, stateDir, planDeps } = makeSupervisedMachine()
    const planned = plan("install", ["squirrelevant"], planDeps)
    assert.deepEqual(commandsOf(planned, "start-daemon"), [start])
    assert.ok(!planned.nextSteps.join("\n").includes("squirrelevant serve"), planned.nextSteps.join("\n"))
    const started: string[] = []
    const applied = await apply(planned, {
      env, stateDir, runner: okRunner,
      serviceHealthCheck: () => null,
      startDetached: async (command) => { started.push(command.join(" ")); return { ok: true, detail: "started" } },
    })
    assert.ok(!applied.refused)
    assert.deepEqual(started, [start])

    const service = buildUserModeConfig({ env }).targets.find((t) => t.name === "svc-squirrelevant")
    assert.ok(service?.kind === "service")
    assert.equal(service.refreshCommand?.join(" "), start)
  })

  it("names the restart and the stop of its unit when an old version or a removal leaves it running", async () => {
    const { env, stateDir, planDeps } = makeSupervisedMachine()
    const update = plan("update", ["squirrelevant"], { ...planDeps, readInstalledVersion: () => PREVIOUS_VERSION })
    const applied = await apply(update, { env, stateDir, runner: okRunner, serviceHealthCheck: () => ({ command: ["probe-health"] }) })
    assert.ok(!applied.refused)
    assert.ok(applied.nextSteps.some((line) => line.includes("systemctl --user restart squirrelevant.service")), applied.nextSteps.join("\n"))
    assert.ok(plan("uninstall", ["squirrelevant"], { ...planDeps, readInstalledVersion: () => PREVIOUS_VERSION }).nextSteps.some((line) => line.includes("systemctl --user stop squirrelevant.service")))
  })

  it("restarts an old service through its unit and never stops the process itself", async () => {
    const { env, stateDir, planDeps } = makeMachine()
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: true, serviceOwner: { kind: "systemd-user", unit: "rizz.service" } })
    const oldService = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
    try {
      const addressFile = join(stateDir, "service.json")
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(addressFile, JSON.stringify({ url: "http://127.0.0.1:9", pid: oldService.pid }))
      const commands: string[] = []
      const runner: CommandRunner = { run: async (command) => { commands.push(command.join(" ")); return { exitCode: 0, stdout: "", stderr: "" } } }
      const update = plan("update", ["rizzstructions"], { ...planDeps, readInstalledVersion: () => PREVIOUS_VERSION })
      const applied = await apply(update, {
        env, stateDir, runner,
        serviceHealthCheck: () => ({ command: ["probe-health"], serviceAddressFile: addressFile }),
        startDetached: async () => assert.fail("wotter started a second process"),
      })
      assert.ok(!applied.refused)
      assert.ok(commands.includes("systemctl --user restart rizz.service"), commands.join("\n"))
      assert.equal(oldService.exitCode ?? oldService.signalCode, null)
      assert.ok(!applied.nextSteps.some((line) => line.includes("still runs version")), applied.nextSteps.join("\n"))
    } finally {
      oldService.kill("SIGKILL")
    }
  })
})
