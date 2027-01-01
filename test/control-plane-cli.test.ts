import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { readCmoniqToolsRegistry, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"
import { applyControlPlanePlan } from "../src/control-plane-apply.js"
import { createControlPlanePlan, plansDirectory } from "../src/control-plane-plan.js"
import { acquireSingleFlightLock } from "../src/state-lock.js"

/** The version the stubbed npm registry answers for every package. */
const PLANNED_VERSION = "1.4.0"
/** The version a stubbed machine already has installed before an update plan. */
const PREVIOUS_VERSION = "1.3.0"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-cp-cli-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeIsolatedEnv(dir: string): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
  }
}

describe("SRQ-WOT-008: control-plane CLI (discover, plan, apply, install/uninstall shorthands, toggle) (WF-WOT-06)", () => {
  it("runs wotter discover read-only and matches problems to smallest fitting free packs", async () => {
    let outCore = ""
    const codeCore = await runCli(["discover", "keep", "repeating", "the", "same", "instructions", "--json"], {
      io: { out: (t) => { outCore += t }, err: () => {} },
    })
    assert.equal(codeCore, 0)
    const corePayload = JSON.parse(outCore) as {
      recommendedPack: { slug: string; tools: string[] }
      packs: { slug: string }[]
      previewTools: { tool: string }[]
    }
    assert.equal(corePayload.recommendedPack.slug, "core")
    assert.ok(corePayload.packs.some((p) => p.slug === "alignment"))
    assert.ok(corePayload.previewTools.some((p) => p.tool === "reqoncile"))

    let outAlign = ""
    assert.equal(
      await runCli(["discover", "agent", "builds", "the", "wrong", "thing", "--json"], {
        io: { out: (t) => { outAlign += t }, err: () => {} },
      }),
      0,
    )
    assert.equal(JSON.parse(outAlign).recommendedPack.slug, "alignment")

    let outFull = ""
    assert.equal(
      await runCli(["discover", "full", "suite", "--json"], {
        io: { out: (t) => { outFull += t }, err: () => {} },
      }),
      0,
    )
    assert.equal(JSON.parse(outFull).recommendedPack.slug, "full")
  })

  it("refuses unallowlisted packages and preview-only tools in wotter plan", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    let errUnknown = ""
    const codeUnknown = await runCli(["plan", "install", "evil-random-package", "--json"], {
      env,
      planDeps: { stateDir: join(dir, "state"), probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true },
      io: { out: () => {}, err: (t) => { errUnknown += t } },
    })
    assert.equal(codeUnknown, 2)
    assert.match(errUnknown, /not in the allowlisted Cmoniq catalog/)

    let errPreview = ""
    const codePreview = await runCli(["plan", "install", "reqoncile", "--json"], {
      env,
      planDeps: { stateDir: join(dir, "state"), probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true },
      io: { out: () => {}, err: (t) => { errPreview += t } },
    })
    assert.equal(codePreview, 2)
    assert.match(errPreview, /preview-only/)
  })

  it("plans core pack with preflight & SHA-256 baseline and applies only approved steps with verification", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    mkdirSync(join(dir, ".claude"), { recursive: true })
    const claudeSettings = join(dir, ".claude", "settings.json")
    writeFileSync(claudeSettings, JSON.stringify({ theme: "dark" }) + "\n")

    let planOut = ""
    const planCode = await runCli(["plan", "install", "core", "--wire-mcp", "--json"], {
      env,
      planDeps: {
        stateDir,
        cwd: dir,
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: join(dir, "npm"), writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      planId: string
      planHash: string
      tools: string[]
      preflight: { ok: boolean; editorBaselines: { path: string; sha256: string | null }[] }
      steps: { kind: string; command: string[] }[]
    }
    assert.deepEqual(plan.tools, ["rattorney", "rizzstructions"])
    assert.equal(plan.preflight.ok, true)
    assert.ok(plan.preflight.editorBaselines.some((b) => b.path === claudeSettings && b.sha256 !== null))
    assert.ok(existsSync(join(plansDirectory(stateDir), `${plan.planId}.json`)))
    assert.deepEqual(
      plan.steps.map((s) => s.kind),
      ["npm-install", "tool-init", "tool-init", "rizzstructions-adopt", "start-daemon", "ide-mcp-wire", "ide-mcp-wire"],
    )

    const ran: string[][] = []
    const daemons: string[][] = []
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
        startDetached: async (cmd) => {
          daemons.push([...cmd])
          return { ok: true, detail: "started pid 12345" }
        },
      },
      io: { out: (t) => { applyOut += t }, err: () => {} },
    })
    assert.equal(applyCode, 0)
    const applied = JSON.parse(applyOut) as {
      ok: boolean
      verification: { name: string; ok: boolean }[]
      reloadInstructions: string[]
      smokeCheck: string
    }
    assert.equal(applied.ok, true)
    assert.deepEqual(daemons, [["rizzstructions", "serve"]])
    assert.ok(ran.some((c) => c[0] === "npm" && c.includes(`@cmoniq/cmoniq-rattorney@${PLANNED_VERSION}`)))
    assert.ok(ran.some((c) => c.join(" ") === "rattorney ide mcp wire --tool rattorney"))
    assert.ok(ran.some((c) => c.join(" ") === "rattorney ide mcp wire --tool rizzstructions"))
    assert.ok(applied.verification.every((v) => v.ok))
    assert.ok(applied.reloadInstructions.length > 0)
    assert.match(applied.smokeCheck, /Four-Ears Request Reading/)

    // Replay must be refused with zero side effects.
    const replayCountBefore = ran.length
    let replayErr = ""
    const replayCode = await runCli(["apply", plan.planId, "--hash", plan.planHash], {
      env,
      applyDeps: {
        stateDir,
        runner: {
          run: async (cmd) => {
            ran.push([...cmd])
            return { exitCode: 0, stdout: "", stderr: "" }
          },
        },
      },
      io: { out: () => {}, err: (t) => { replayErr += t } },
    })
    assert.equal(replayCode, 1)
    assert.match(replayErr, /already applied/)
    assert.equal(ran.length, replayCountBefore)
  })

  it("refuses expired, wrong-hash, tampered, and failed-preflight plans with zero side effects", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    let now = 1_700_000_000_000

    const created = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      {
        env,
        stateDir,
        nowMs: () => now,
        ttlMs: 1_000,
        nodeVersion: "v22.0.0",
        probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
      },
    )
    assert.equal(created.ok, true)

    const executed: string[][] = []
    const runner = {
      run: async (cmd: readonly string[]) => {
        executed.push([...cmd])
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    // Wrong hash
    const badHash = await applyControlPlanePlan(
      { planId: created.plan.planId, expectedHash: "0000000000000000", requireHash: true },
      { env, stateDir, nowMs: () => now, runner },
    )
    assert.equal(badHash.ok, false)
    assert.equal(badHash.refused, true)
    assert.match(badHash.reason, /planHash mismatch/)

    // Expired
    const expired = await applyControlPlanePlan(
      { planId: created.plan.planId, expectedHash: created.plan.planHash, requireHash: true },
      { env, stateDir, nowMs: () => now + 5_000, runner },
    )
    assert.equal(expired.ok, false)
    assert.equal(expired.refused, true)
    assert.match(expired.reason, /expired/)

    // Tampered on disk
    const tampered = JSON.parse(readFileSync(created.planPath, "utf8")) as Record<string, unknown>
    tampered.steps = [{ kind: "npm-install", tool: "evil", command: ["rm", "-rf", "/"], summary: "tampered" }]
    writeFileSync(created.planPath, JSON.stringify(tampered))
    const tamperRes = await applyControlPlanePlan(
      { planId: created.plan.planId, expectedHash: created.plan.planHash, requireHash: true },
      { env, stateDir, nowMs: () => now, runner },
    )
    assert.equal(tamperRes.ok, false)
    assert.equal(tamperRes.refused, true)
    assert.match(tamperRes.reason, /integrity check/)

    // Failed preflight (Node 20)
    const badPreflight = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      {
        env,
        stateDir,
        nowMs: () => now,
        nodeVersion: "v20.11.0",
        probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
      },
    )
    assert.equal(badPreflight.ok, true)
    assert.equal(badPreflight.plan.preflight.ok, false)
    const preflightBlocked = await applyControlPlanePlan(
      { planId: badPreflight.plan.planId, expectedHash: badPreflight.plan.planHash, requireHash: true },
      { env, stateDir, nowMs: () => now, runner },
    )
    assert.equal(preflightBlocked.ok, false)
    assert.equal(preflightBlocked.refused, true)
    assert.match(preflightBlocked.reason, /preflight checks failed/)
    assert.equal(executed.length, 0)
  })

  it("supports install/uninstall shorthands and atomic toggle commands", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    const ran: string[][] = []
    const planDeps = {
      stateDir,
      cwd: dir,
      nodeVersion: "v22.19.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
    }
    const applyDeps = {
      stateDir,
      runner: {
        run: async (cmd: readonly string[]) => {
          ran.push([...cmd])
          return { exitCode: 0, stdout: "ok", stderr: "" }
        },
      },
    }

    // Preview install without --yes runs zero commands
    let previewOut = ""
    const previewCode = await runCli(["install", "rattorney", "--json"], {
      env,
      planDeps,
      applyDeps,
      io: { out: (t) => { previewOut += t }, err: () => {} },
    })
    assert.equal(previewCode, 0)
    assert.equal(ran.length, 0)
    assert.equal(JSON.parse(previewOut).action, "install")

    // Uninstall shorthand with --yes runs rattorney uninstall followed by npm uninstall -g (symmetric 2A).
    let undoOut = ""
    const installedDeps = { ...planDeps, readInstalledVersion: () => PLANNED_VERSION }
    const undoCode = await runCli(["uninstall", "rattorney", "--yes", "--json"], {
      env,
      planDeps: installedDeps,
      applyDeps,
      io: { out: (t) => { undoOut += t }, err: () => {} },
    })
    assert.equal(undoCode, 0)
    assert.equal(JSON.parse(undoOut).ok, true)
    const undoRattIdx = ran.findIndex((c) => c.join(" ") === "rattorney uninstall")
    const undoNpmIdx = ran.findIndex((c) => c.join(" ") === "npm uninstall -g @cmoniq/cmoniq-rattorney")
    assert.ok(undoRattIdx >= 0 && undoNpmIdx > undoRattIdx, `expected tool-uninstall then npm-uninstall, got ${JSON.stringify(ran)}`)

    // A tool whose undo names only npm (reqflect) still unregisters itself first, because `init` registered it.
    const reqflectUndo = createControlPlanePlan({ action: "uninstall", targets: ["reqflect"] }, { env, ...installedDeps })
    assert.equal(reqflectUndo.ok, true)
    if (reqflectUndo.ok) {
      assert.deepEqual(
        reqflectUndo.plan.steps.map((s) => s.kind),
        ["tool-uninstall", "npm-uninstall"],
      )
    }

    // Atomic toggle updates cmoniq-tools.json
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
    })
    let toggleOut = ""
    const toggleCode = await runCli(["toggle", "disable", "--ide", "codex", "rattorney", "--json"], {
      env,
      io: { out: (t) => { toggleOut += t }, err: () => {} },
    })
    assert.equal(toggleCode, 0)
    assert.equal(JSON.parse(toggleOut).enabled, false)
    const reg = readCmoniqToolsRegistry(env.CMONIQ_TOOLS_FILE!)
    assert.equal(reg.tools["rattorney"]?.ides?.["codex"], false)
  })

  it("emits detached start-daemon steps for all hasDaemon tools (capacity and full packs)", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    const planDeps = {
      stateDir,
      cwd: dir,
      nodeVersion: "v22.19.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
    }

    // Capacity pack starts squirrelevant serve and quotapus serve detached.
    let capOut = ""
    assert.equal(
      await runCli(["plan", "install", "capacity", "--json"], {
        env,
        planDeps,
        io: { out: (t) => { capOut += t }, err: () => {} },
      }),
      0,
    )
    const capPlan = JSON.parse(capOut) as { planId: string; planHash: string; steps: { kind: string; command: string[] }[] }
    const capDaemons = capPlan.steps.filter((s) => s.kind === "start-daemon").map((s) => s.command)
    assert.deepEqual(capDaemons, [["squirrelevant", "serve"], ["quotapus", "serve"]])

    const startedCap: string[][] = []
    const capApplied = await applyControlPlanePlan(
      { planId: capPlan.planId, expectedHash: capPlan.planHash, requireHash: true },
      {
        env,
        stateDir,
        runner: { run: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }) },
        serviceHealthCheck: () => null,
        startDetached: async (cmd) => {
          startedCap.push([...cmd])
          return { ok: true, detail: "started" }
        },
      },
    )
    assert.equal(capApplied.ok, true)
    assert.deepEqual(startedCap, [["squirrelevant", "serve"], ["quotapus", "serve"]])

    // Full pack starts rizzstructions, squirrelevant, and quotapus detached (rizzstructions after adopt).
    let fullOut = ""
    assert.equal(
      await runCli(["plan", "install", "full", "--json"], {
        env,
        planDeps,
        io: { out: (t) => { fullOut += t }, err: () => {} },
      }),
      0,
    )
    const fullPlan = JSON.parse(fullOut) as { planId: string; planHash: string; steps: { kind: string; command: string[] }[] }
    const fullDaemons = fullPlan.steps.filter((s) => s.kind === "start-daemon").map((s) => s.command)
    assert.deepEqual(fullDaemons, [["rizzstructions", "serve"], ["squirrelevant", "serve"], ["quotapus", "serve"]])
    const lastAdoptIdx = fullPlan.steps.map((s) => s.kind).lastIndexOf("rizzstructions-adopt")
    const firstDaemonIdx = fullPlan.steps.findIndex((s) => s.kind === "start-daemon")
    assert.ok(lastAdoptIdx >= 0 && firstDaemonIdx > lastAdoptIdx)

    const startedFull: string[][] = []
    const fullApplied = await applyControlPlanePlan(
      { planId: fullPlan.planId, expectedHash: fullPlan.planHash, requireHash: true },
      {
        env,
        stateDir,
        runner: { run: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }) },
        serviceHealthCheck: () => null,
        startDetached: async (cmd) => {
          startedFull.push([...cmd])
          return { ok: true, detail: "started" }
        },
      },
    )
    assert.equal(fullApplied.ok, true)
    assert.deepEqual(startedFull, [["rizzstructions", "serve"], ["squirrelevant", "serve"], ["quotapus", "serve"]])
  })

  it("captures XDG/OPENCODE_CONFIG_DIR, Codex, and Antigravity editor baselines, validates plan update, --approve-settings, refusals, and atomic lock-then-consume", async () => {
    const dir = makeTempDir()
    const opencodeDir = join(dir, "custom-opencode")
    const codexHome = join(dir, "custom-codex")
    const antigravityDir = join(dir, ".gemini", "config")
    mkdirSync(opencodeDir, { recursive: true })
    mkdirSync(codexHome, { recursive: true })
    mkdirSync(antigravityDir, { recursive: true })

    const opencodeJson = join(opencodeDir, "opencode.json")
    const codexToml = join(codexHome, "config.toml")
    const antigravityJson = join(antigravityDir, "mcp_config.json")
    writeFileSync(opencodeJson, '{"v":1}\n')
    writeFileSync(codexToml, 'model = "gpt-5"\n')
    writeFileSync(antigravityJson, '{"mcpServers":{}}\n')

    const env: NodeJS.ProcessEnv = {
      ...makeIsolatedEnv(dir),
      OPENCODE_CONFIG_DIR: opencodeDir,
      CODEX_HOME: codexHome,
    }
    const stateDir = join(dir, "state")
    const planDeps = {
      stateDir,
      cwd: dir,
      nodeVersion: "v22.19.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
    }

    // Refuse --wire-mcp and --approve-settings when no planned tool supports IDE CLI wiring.
    let errWire = ""
    assert.equal(
      await runCli(["plan", "install", "capacity", "--wire-mcp", "--json"], {
        env,
        planDeps,
        io: { out: () => {}, err: (t) => { errWire += t } },
      }),
      2,
    )
    assert.match(errWire, /REFUSED:.*--wire-mcp.*supports IDE CLI wiring/)

    let errApprove = ""
    assert.equal(
      await runCli(["plan", "install", "converseal", "--approve-settings", "--json"], {
        env,
        planDeps,
        io: { out: () => {}, err: (t) => { errApprove += t } },
      }),
      2,
    )
    assert.match(errApprove, /REFUSED:.*--approve-settings.*supports IDE CLI wiring/)

    let errUndoWire = ""
    assert.equal(
      await runCli(["plan", "uninstall", "core", "--wire-mcp", "--json"], {
        env,
        planDeps,
        io: { out: () => {}, err: (t) => { errUndoWire += t } },
      }),
      2,
    )
    assert.match(errUndoWire, /REFUSED:.*only supported for install or update/)

    // XDG_CONFIG_HOME fallback for opencode.json when OPENCODE_CONFIG_DIR is unset.
    const xdgOpenCode = join(dir, "xdg-config", "opencode", "opencode.json")
    mkdirSync(join(dir, "xdg-config", "opencode"), { recursive: true })
    writeFileSync(xdgOpenCode, '{"xdg":true}\n')
    const xdgPlan = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      { ...planDeps, env: makeIsolatedEnv(dir) },
    )
    assert.equal(xdgPlan.ok, true)
    if (xdgPlan.ok) {
      assert.ok(
        xdgPlan.plan.preflight.editorBaselines.some((b) => b.path === xdgOpenCode && b.sha256 !== null),
        "XDG_CONFIG_HOME/opencode/opencode.json baseline must be captured",
      )
    }

    // Empty registry refuses `wotter plan update`.
    let errEmptyUpdate = ""
    assert.equal(
      await runCli(["plan", "update", "--json"], {
        env,
        planDeps,
        io: { out: () => {}, err: (t) => { errEmptyUpdate += t } },
      }),
      2,
    )
    assert.match(errEmptyUpdate, /REFUSED:.*no installed Cmoniq tools/)

    // `wotter plan update` reads installed tools from cmoniq-tools.json and plans exact-version updates + daemon restarts.
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", { package: "@cmoniq/cmoniq-rattorney", enabled: true })
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })
    let updatePlanOut = ""
    assert.equal(
      await runCli(["plan", "update", "--json"], {
        env,
        planDeps,
        io: { out: (t) => { updatePlanOut += t }, err: () => {} },
      }),
      0,
    )
    const updatePlan = JSON.parse(updatePlanOut) as {
      planId: string
      planHash: string
      action: string
      preflight: { editorBaselines: { path: string; sha256: string | null }[] }
      steps: { kind: string; command: string[] }[]
    }
    assert.equal(updatePlan.action, "update")
    assert.ok(updatePlan.steps.some((s) => s.kind === "npm-update" && s.command.includes(`@cmoniq/cmoniq-rattorney@${PLANNED_VERSION}`)))
    assert.ok(!updatePlanOut.includes("@latest"), "a plan must name exact versions, never @latest")
    assert.ok(updatePlan.steps.some((s) => s.kind === "start-daemon" && s.command.join(" ") === "squirrelevant serve"))

    // Verify all 3 new editor baselines were captured with non-null hashes.
    const baselineByPath = new Map(updatePlan.preflight.editorBaselines.map((b) => [b.path, b.sha256]))
    assert.ok(baselineByPath.get(opencodeJson), "OPENCODE_CONFIG_DIR/opencode.json baseline missing")
    assert.ok(baselineByPath.get(codexToml), "CODEX_HOME/config.toml baseline missing")
    assert.ok(baselineByPath.get(antigravityJson), "~/.gemini/config/mcp_config.json baseline missing")

    // Lock contention refuses BEFORE validating/consuming the plan.
    const heldLock = acquireSingleFlightLock(stateDir)
    assert.ok(heldLock)
    const lockedRes = await applyControlPlanePlan(
      { planId: updatePlan.planId, expectedHash: updatePlan.planHash, requireHash: true },
      { env, stateDir },
    )
    heldLock.release()
    assert.equal(lockedRes.ok, false)
    assert.equal(lockedRes.refused, true)
    const planFile = join(plansDirectory(stateDir), `${updatePlan.planId}.json`)
    assert.equal((JSON.parse(readFileSync(planFile, "utf8")) as { consumed: boolean }).consumed, false)

    // Atomic consume: plan file MUST already be `consumed: true` before step 1 executes.
    let consumedDuringStep1 = false
    const appliedUpdate = await applyControlPlanePlan(
      { planId: updatePlan.planId, expectedHash: updatePlan.planHash, requireHash: true },
      {
        env,
        stateDir,
        runner: {
          run: async () => {
            if (!consumedDuringStep1) {
              consumedDuringStep1 = (JSON.parse(readFileSync(planFile, "utf8")) as { consumed: boolean }).consumed
            }
            // Mutate Codex config unexpectedly to verify baseline preservation catches it.
            writeFileSync(codexToml, 'model = "tampered"\n')
            return { exitCode: 0, stdout: "ok", stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
        startDetached: async () => ({ ok: true, detail: "started" }),
      },
    )
    assert.equal(consumedDuringStep1, true, "plan must be atomically marked consumed before step 1 runs")
    assert.equal(appliedUpdate.ok, false, "unexpected mutation of Codex config must fail baseline verification")
    if (!appliedUpdate.refused) {
      assert.ok(appliedUpdate.verification.some((v) => v.name.includes(codexToml) && !v.ok))
    }

    // With --approve-settings on a supported pack (core), ide-settings-approve executes and baseline checks are skipped.
    let approvePlanOut = ""
    assert.equal(
      await runCli(["plan", "install", "core", "--approve-settings", "--json"], {
        env,
        planDeps,
        io: { out: (t) => { approvePlanOut += t }, err: () => {} },
      }),
      0,
    )
    const approvePlan = JSON.parse(approvePlanOut) as { planId: string; planHash: string; steps: { kind: string }[] }
    assert.ok(approvePlan.steps.some((s) => s.kind === "ide-settings-approve"))
    const approveApply = await applyControlPlanePlan(
      { planId: approvePlan.planId, expectedHash: approvePlan.planHash, requireHash: true },
      {
        env,
        stateDir,
        runner: {
          run: async (cmd) => {
            if (cmd.includes("approve")) writeFileSync(antigravityJson, '{"mcpServers":{"rattorney":{}}}\n')
            return { exitCode: 0, stdout: "ok", stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
        startDetached: async () => ({ ok: true, detail: "started" }),
      },
    )
    assert.equal(approveApply.ok, true)
    if (!approveApply.refused) {
      assert.equal(approveApply.verification.some((v) => v.name.startsWith("editor-preserved:")), false)
    }

    // Even if a plan sets approveSettings: true without an ide-settings-approve step, editor baselines are still verified.
    const noApproveStepPlan = createControlPlanePlan({ action: "install", targets: ["rattorney"] }, { env, ...planDeps })
    assert.equal(noApproveStepPlan.ok, true)
    if (noApproveStepPlan.ok) {
      const patched = { ...noApproveStepPlan.plan, approveSettings: true }
      const { computePlanHash } = await import("../src/control-plane-types.js")
      const rehashed = {
        ...patched,
        planHash: computePlanHash({
          action: patched.action,
          tools: patched.tools,
          packages: patched.packages,
          wireMcp: patched.wireMcp,
          approveSettings: patched.approveSettings,
          steps: patched.steps,
          rollbackCommands: patched.rollbackCommands,
        }),
      }
      writeFileSync(noApproveStepPlan.planPath, JSON.stringify(rehashed, null, 2))
      const syntheticApply = await applyControlPlanePlan(
        { planId: rehashed.planId, expectedHash: rehashed.planHash, requireHash: true },
        {
          env,
          stateDir,
          runner: { run: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }) },
        },
      )
      assert.equal(syntheticApply.ok, true)
      if (!syntheticApply.refused) {
        assert.ok(
          syntheticApply.verification.some((v) => v.name.startsWith("editor-preserved:")),
          "editor baselines must still be verified when no ide-settings-approve step executed",
        )
      }
    }
  })
  it("names exact versions in install and update steps and rolls an update back to the version found before", () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const baseDeps = {
      env,
      stateDir: join(dir, "state"),
      nodeVersion: "v22.0.0",
      probeNpmPrefix: () => ({ prefix: dir, writable: true }),
      readPublishedVersions: () => [PLANNED_VERSION],
    }

    // Fresh install: exact version in the step, removal as the undo.
    const fresh = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      { ...baseDeps, readInstalledVersion: () => null, isToolConfigured: () => true },
    )
    assert.equal(fresh.ok, true)
    if (!fresh.ok) return
    assert.deepEqual(fresh.plan.steps[0]!.command, ["npm", "install", "-g", `@cmoniq/cmoniq-rattorney@${PLANNED_VERSION}`])
    assert.deepEqual(fresh.plan.rollbackCommands, ["rattorney uninstall"])

    // Update with one tool installed before and one not: the first returns to its old version, the second is removed.
    const update = createControlPlanePlan(
      { action: "update", targets: ["rattorney", "squirrelevant"] },
      { ...baseDeps, readInstalledVersion: (binName: string) => (binName === "rattorney" ? PREVIOUS_VERSION : null) },
    )
    assert.equal(update.ok, true)
    if (!update.ok) return
    const updateStep = update.plan.steps.find((s) => s.kind === "npm-update")!
    assert.deepEqual(
      [...updateStep.command].sort(),
      ["npm", "install", "-g", `@cmoniq/cmoniq-rattorney@${PLANNED_VERSION}`, `@cmoniq/cmoniq-squirrelevant@${PLANNED_VERSION}`].sort(),
    )
    assert.deepEqual(
      [...update.plan.rollbackCommands].sort(),
      [`npm install -g @cmoniq/cmoniq-rattorney@${PREVIOUS_VERSION}`, "squirrelevant uninstall"].sort(),
    )

    // The planned version is part of what the hash covers.
    const otherVersion = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      { ...baseDeps, readPublishedVersions: () => ["1.5.0"], readInstalledVersion: () => null, isToolConfigured: () => true },
    )
    assert.equal(otherVersion.ok, true)
    if (otherVersion.ok) assert.notEqual(otherVersion.plan.planHash, fresh.plan.planHash)
  })

  it("refuses an install or update plan when the registry names no version, and writes no plan", () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    for (const action of ["install", "update"] as const) {
      const refused = createControlPlanePlan(
        { action, targets: ["rattorney"] },
        {
          env,
          stateDir,
          nodeVersion: "v22.0.0",
          probeNpmPrefix: () => ({ prefix: dir, writable: true }),
          readPublishedVersions: () => null,
          readInstalledVersion: () => PREVIOUS_VERSION,
        },
      )
      assert.equal(refused.ok, false)
      if (!refused.ok) assert.match(refused.reason, /REFUSED:.*no version for @cmoniq\/cmoniq-rattorney/)
    }
    assert.equal(existsSync(plansDirectory(stateDir)), false)

    // An uninstall needs no registry answer.
    const uninstall = createControlPlanePlan(
      { action: "uninstall", targets: ["rattorney"] },
      { env, stateDir, nodeVersion: "v22.0.0", probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => null, readInstalledVersion: () => PREVIOUS_VERSION },
    )
    assert.equal(uninstall.ok, true)
  })
})
