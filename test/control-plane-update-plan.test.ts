import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { runCli } from "../src/cli.js"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-update-plan-"))
  tempDirs.push(dir)
  return dir
}

function makeIsolatedEnv(dir: string): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-011: an update plan installs the packages, updates every planned tool, and checks every doctor (WF-WOT-06)", () => {
  it("runs `<tool> update` before `<tool> doctor` for every planned tool", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    const plannedTools = ["tracehound", "squirrelevant"]

    let planOut = ""
    const planCode = await runCli(["plan", "update", ...plannedTools, "--json"], {
      env,
      planDeps: {
        stateDir,
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        readPublishedVersions: () => ["7.0.0", "7.1.0"],
        readInstalledVersion: () => "7.0.0",
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      planId: string
      planHash: string
      packageVersions: { packageName: string; version: string }[]
      steps: { kind: string; tool: string; command: string[] }[]
      verifyCommands: { tool: string; command: string[] }[]
    }
    for (const tool of plannedTools) {
      const updateStep = plan.steps.find((s) => s.kind === "tool-update" && s.tool === tool)
      assert.deepEqual(updateStep?.command, [tool, "update"])
      assert.ok(
        plan.verifyCommands.some((c) => c.command.join(" ") === `${tool} doctor --json`),
        `the update plan checks the doctor of ${tool}`,
      )
    }

    const ran: string[][] = []
    let applyOut = ""
    const applyCode = await runCli(["apply", plan.planId, "--hash", plan.planHash, "--json"], {
      env,
      applyDeps: {
        stateDir,
        runner: {
          run: async (cmd) => {
            ran.push([...cmd])
            return { exitCode: 0, stdout: '{"ok":true}', stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
        startDetached: async () => ({ ok: true, detail: "started" }),
      },
      io: { out: (t) => { applyOut += t }, err: () => {} },
    })
    assert.equal(applyCode, 0)
    const applied = JSON.parse(applyOut) as { ok: boolean; verification: { name: string; ok: boolean }[] }
    assert.equal(applied.ok, true)

    for (const tool of plannedTools) {
      const updateIndex = ran.findIndex((c) => c.join(" ") === `${tool} update`)
      const doctorIndex = ran.findIndex((c) => c.join(" ") === `${tool} doctor --json`)
      assert.ok(updateIndex >= 0, `the plan ran \`${tool} update\``)
      assert.ok(doctorIndex >= 0, `the plan ran \`${tool} doctor\``)
      assert.ok(updateIndex < doctorIndex, `\`${tool} update\` runs before \`${tool} doctor\``)
    }
    const plannedVersion = plan.packageVersions.find((v) => v.packageName === "@cmoniq/cmoniq-tracehound")?.version
    assert.ok(
      ran.some((c) => c[0] === "npm" && c.includes(`@cmoniq/cmoniq-tracehound@${plannedVersion}`)),
      "the plan installs the planned package",
    )
  })

  it("reports failure when the doctor of a planned tool fails", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")

    let planOut = ""
    await runCli(["plan", "update", "tracehound", "--json"], {
      env,
      planDeps: {
        stateDir,
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        readPublishedVersions: () => ["7.0.0", "7.1.0"],
        readInstalledVersion: () => "7.0.0",
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    const plan = JSON.parse(planOut) as { planId: string; planHash: string }

    let applyOut = ""
    const applyCode = await runCli(["apply", plan.planId, "--hash", plan.planHash, "--json"], {
      env,
      applyDeps: {
        stateDir,
        runner: {
          run: async (cmd) => {
            if (cmd.join(" ") === "tracehound doctor --json") {
              return { exitCode: 1, stdout: "", stderr: "the doctor of tracehound fails" }
            }
            return { exitCode: 0, stdout: '{"ok":true}', stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
        startDetached: async () => ({ ok: true, detail: "started" }),
      },
      io: { out: (t) => { applyOut += t }, err: () => {} },
    })
    assert.equal(applyCode, 1)
    const applied = JSON.parse(applyOut) as { ok: boolean; verification: { name: string; ok: boolean }[] }
    assert.equal(applied.ok, false)
    const doctor = applied.verification.find((v) => v.name.includes("tracehound doctor"))
    assert.equal(doctor?.ok, false)
  })
})
