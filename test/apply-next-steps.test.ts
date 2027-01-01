/** What the result of `wotter apply` tells the operator to do next (SRQ-WOT-008, SRQ-WOT-014, SRQ-WOT-015). */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { IDE_PLUGIN_DESCRIPTIONS } from "@cmoniq/cmoniq-ide-adapter"
import { applyControlPlanePlan, type ApplyPlanResult } from "../src/control-plane-apply.js"
import { renderApplyText } from "../src/control-plane-cli.js"
import { createControlPlanePlan, type CreatePlanInput } from "../src/control-plane-plan.js"

type AppliedPlan = Extract<ApplyPlanResult, { readonly refused?: false }>

const homes: string[] = []
after(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }) })

function makeHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "wotter-next-steps-")))
  homes.push(home)
  return home
}

function makeProject(home: string, name: string): string {
  const dir = join(home, name)
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

function makeEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), CMONIQ_TOOLS_FILE: join(home, "tools.json") }
}

/** Plan and apply on a machine of its own, where every `init` prints the same text. */
async function applyPlan(home: string, request: CreatePlanInput, cwd: string, initOutput: string): Promise<AppliedPlan> {
  const env = makeEnv(home)
  const stateDir = join(home, "state")
  const planned = createControlPlanePlan(request, {
    env, stateDir, cwd, nodeVersion: "v22.19.0",
    probeNpmPrefix: () => ({ prefix: home, writable: true }),
    readPublishedVersions: () => ["1.4.0"], readInstalledVersion: () => (request.action === "uninstall" ? "1.4.0" : null), isToolConfigured: () => true,
  })
  assert.ok(planned.ok, planned.ok ? "" : planned.reason)
  const applied = await applyControlPlanePlan({ planId: planned.plan.planId, expectedHash: planned.plan.planHash }, {
    env, stateDir, cwd,
    runner: { run: async (command) => ({ exitCode: 0, stdout: command[1] === "init" ? initOutput : "ok", stderr: "" }) },
    serviceHealthCheck: () => null,
    startDetached: async () => ({ ok: true, detail: "started" }),
  })
  assert.ok(!applied.refused, JSON.stringify(applied))
  return applied
}

const INSTALL: CreatePlanInput = { action: "install", targets: ["rizzstructions"], ide: "claude-code" }
const PROJECT_STEP = JSON.stringify({ ok: true, nextSteps: [{ scope: "project", command: "rizzstructions onboard" }] })

describe("the next steps of an init in the result of wotter apply (WF-WOT-06)", () => {
  it("name the command with the project of the current directory, and wotter projects for all others", async () => {
    const home = makeHome()
    const shop = makeProject(home, "it's a shop")
    const inside = join(shop, "packages")
    mkdirSync(inside)
    const applied = await applyPlan(home, INSTALL, inside, PROJECT_STEP)
    const [current, others] = applied.nextSteps
    const command = current?.split("run now: ")[1] ?? ""
    assert.ok(command.startsWith("rizzstructions onboard "), current)
    // The shell itself says which directory the printed command names.
    assert.equal(execFileSync("sh", ["-c", `printf %s ${command.slice("rizzstructions onboard ".length)}`], { encoding: "utf8" }), shop)
    assert.match(others ?? "", /^For all other projects, ask the developer first, then run: wotter projects /)
    assert.ok(renderApplyText(applied).includes(`  - ${current}\n  - ${others}\n`), renderApplyText(applied))
  })

  it("name only wotter projects when the current directory belongs to no project", async () => {
    const home = makeHome()
    const applied = await applyPlan(home, INSTALL, home, PROJECT_STEP)
    assert.equal(applied.nextSteps.filter((line) => line.includes("rizzstructions onboard")).length, 1, applied.nextSteps.join("\n"))
    assert.match(applied.nextSteps[0] ?? "", /^For each project, ask the developer first, then run: wotter projects /)
  })

  it("hold no path of another project, which a session store names", async () => {
    const home = makeHome()
    const [shop, other] = [makeProject(home, "shop"), makeProject(home, "other-customer")]
    mkdirSync(join(home, ".claude", "projects", "one-place"), { recursive: true })
    writeFileSync(join(home, ".claude", "projects", "one-place", "a.jsonl"), `${JSON.stringify({ cwd: other })}\n`)
    assert.ok(!JSON.stringify(await applyPlan(home, INSTALL, shop, PROJECT_STEP)).includes(other))
  })

  it("pass on a step without the scope of a project as it is", async () => {
    const home = makeHome()
    const applied = await applyPlan(home, INSTALL, home, JSON.stringify({ nextSteps: [{ command: "some-tool login" }] }))
    assert.equal(applied.nextSteps[0], "some-tool login")
  })

  it("are none for a tool that is older than the field, and the apply stays ok", async () => {
    for (const output of ['{"ok":true}', "initialized", ""]) {
      const home = makeHome()
      const applied = await applyPlan(home, INSTALL, home, output)
      assert.equal(applied.ok, true, output)
      assert.ok(!applied.nextSteps.join("\n").includes("wotter projects"), applied.nextSteps.join("\n"))
    }
  })

  it("leave no piece of JSON in the text of the result", async () => {
    const home = makeHome()
    const text = renderApplyText(await applyPlan(home, INSTALL, home, PROJECT_STEP))
    assert.match(text, /\[ok\] rizzstructions init --yes --json .* \(ok\)/)
    assert.ok(!text.includes("{"), text)
  })
})

describe("the reload in the result of wotter apply", () => {
  it("is the step that activates the hooks in the agentic IDE of the plan", async () => {
    const home = makeHome()
    const claudeCode = await applyPlan(home, INSTALL, home, "")
    assert.deepEqual(claudeCode.reloadInstructions, ["claude-code: type /reload-plugins"])
    assert.ok(!claudeCode.smokeCheck.includes("next session"), claudeCode.smokeCheck)
    const [openCode] = (await applyPlan(makeHome(), { ...INSTALL, ide: "opencode" }, home, "")).reloadInstructions
    assert.match(openCode ?? "", /^opencode: .*opencode reload/)
    assert.ok(!openCode?.includes("wotter update"), "a fresh install has no target for wotter update")
  })

  it("names every agentic IDE of the machine when the plan names none", async () => {
    const home = makeHome()
    for (const ide of ["claude-code", "codex"] as const) {
      const [evidence] = IDE_PLUGIN_DESCRIPTIONS[ide].listEvidencePaths(makeEnv(home))
      assert.ok(evidence?.startsWith(home), evidence)
      mkdirSync(evidence, { recursive: true })
    }
    const { reloadInstructions } = await applyPlan(home, { action: "install", targets: ["rizzstructions"] }, home, "")
    assert.deepEqual(reloadInstructions.map((line) => line.split(":")[0]).sort(), ["claude-code", "codex"])
  })

  it("adds the new session that wired MCP servers need", async () => {
    const home = makeHome()
    const { reloadInstructions } = await applyPlan(home, { ...INSTALL, wireMcp: true }, home, "")
    assert.equal(reloadInstructions.length, 2, reloadInstructions.join("\n"))
    assert.match(reloadInstructions[1] ?? "", /MCP servers .* new session/)
  })

  it("asks for no activation after a removal", async () => {
    const home = makeHome()
    const { reloadInstructions } = await applyPlan(home, { action: "uninstall", targets: ["rizzstructions"], ide: "claude-code" }, home, "")
    assert.ok(!reloadInstructions.join("\n").includes("/reload-plugins"), reloadInstructions.join("\n"))
  })
})
