import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { applyControlPlanePlan } from "../src/control-plane-apply.js"
import { createControlPlanePlan } from "../src/control-plane-plan.js"
import {
  canonicalEditorPathKey,
  captureEditorBaselines,
  computePlanHash,
  hashFileOrNull,
} from "../src/control-plane-types.js"
import type { CommandRunner } from "../src/exec.js"

/**
 * Verifies canonical path deduplication and matching across `captureEditorBaselines` and
 * `applyControlPlanePlan` when `cwd` and `home` refer to the same file via different path
 * spellings (Windows drive/path casing, slash style, 8.3 short-vs-long paths, or symlinks).
 */

const PLANNED_VERSION = "1.4.0"
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-baseline-paths-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("t-0f9154: canonical editor baseline path deduplication and expectedSettingsChanges matching", () => {
  it("deduplicates cwd and home .claude/settings.json when they resolve to the same directory via symlink alias", () => {
    const root = makeTempDir()
    const realHome = join(root, "real-home")
    const aliasHome = join(root, "alias-home")
    mkdirSync(join(realHome, ".claude"), { recursive: true })
    writeFileSync(join(realHome, ".claude", "settings.json"), '{"theme":"dark"}\n', "utf8")
    symlinkSync(realHome, aliasHome)

    const env: NodeJS.ProcessEnv = {
      HOME: aliasHome,
      USERPROFILE: aliasHome,
      XDG_CONFIG_HOME: join(aliasHome, ".config"),
    }

    const baselines = captureEditorBaselines(env, realHome)
    const claudeEntries = baselines.filter((entry) => entry.path.endsWith(join(".claude", "settings.json")))
    assert.equal(
      claudeEntries.length,
      1,
      `expected 1 deduplicated .claude/settings.json baseline, saw ${claudeEntries.length}: ${JSON.stringify(claudeEntries)}`,
    )
  })

  it("deduplicates Windows path casing and slash-style variants between cwd and home", () => {
    const env: NodeJS.ProcessEnv = {
      HOME: "C:\\Users\\Alice",
      USERPROFILE: "C:\\Users\\Alice",
      XDG_CONFIG_HOME: "C:\\Users\\Alice\\.config",
    }
    const baselines = captureEditorBaselines(env, "c:/users/alice")
    const claudeEntries = baselines.filter((entry) => entry.path.toLowerCase().endsWith("settings.json"))
    assert.equal(
      claudeEntries.length,
      1,
      `expected 1 deduplicated Windows settings.json baseline, saw ${claudeEntries.length}: ${JSON.stringify(claudeEntries)}`,
    )
    assert.equal(
      canonicalEditorPathKey("C:\\Users\\Alice\\.claude\\settings.json", "win32"),
      canonicalEditorPathKey("c:/users/alice/sub/../.claude/settings.json", "win32"),
    )
  })

  it("passes editor-preserved verification when squirrelevant modifies .claude/settings.json and cwd aliases home", async () => {
    const root = makeTempDir()
    const realHome = join(root, "long-user-home")
    const aliasHome = join(root, "USER~1")
    const stateDir = join(root, "state")
    mkdirSync(join(realHome, ".claude"), { recursive: true })
    mkdirSync(join(realHome, ".codex"), { recursive: true })
    const claudeSettings = join(realHome, ".claude", "settings.json")
    const codexConfig = join(realHome, ".codex", "config.toml")
    writeFileSync(claudeSettings, '{"theme":"dark"}\n', "utf8")
    writeFileSync(codexConfig, 'model = "gpt-5"\n', "utf8")
    symlinkSync(realHome, aliasHome)

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: aliasHome,
      USERPROFILE: aliasHome,
      XDG_CONFIG_HOME: join(aliasHome, ".config"),
      XDG_STATE_HOME: join(aliasHome, ".local", "state"),
      CMONIQ_TOOLS_FILE: join(aliasHome, ".config", "cmoniq", "cmoniq-tools.json"),
    }

    const planned = createControlPlanePlan(
      { action: "install", targets: ["squirrelevant"] },
      {
        env,
        stateDir,
        cwd: realHome,
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: root, writable: true }),
        readPublishedVersions: () => [PLANNED_VERSION],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )
    assert.ok(planned.ok, planned.ok ? "" : planned.reason)

    const runner: CommandRunner = {
      run: async (command) => {
        // Simulate `squirrelevant init --yes` modifying ~/.claude/settings.json by design.
        if (command[0] === "squirrelevant" && command[1] === "init") {
          writeFileSync(claudeSettings, '{"theme":"dark","env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:8792"}}\n', "utf8")
        }
        return { exitCode: 0, stdout: "ok", stderr: "" }
      },
    }

    const applied = await applyControlPlanePlan(
      { planId: planned.plan.planId, expectedHash: planned.plan.planHash },
      { env, stateDir, runner, startDetached: async () => ({ ok: true, detail: "stubbed detached" }), serviceHealthCheck: () => null },
    )
    assert.equal(applied.ok, true, `applyControlPlanePlan failed: ${JSON.stringify(applied)}`)
    if (!applied.refused) {
      const failedChecks = applied.verification.filter((check) => !check.ok)
      assert.deepEqual(failedChecks, [])
      assert.ok(
        applied.verification.some((check) => check.name.includes("config.toml") && check.ok),
        "unrelated editor baselines are still verified",
      )
    }
  })

  it("matches persisted editorBaselines against differently-spelled expectedSettingsChanges and still catches unexpected edits", async () => {
    const root = makeTempDir()
    const realHome = join(root, "real-home")
    const aliasHome = join(root, "alias-home")
    const stateDir = join(root, "state")
    mkdirSync(join(realHome, ".claude"), { recursive: true })
    mkdirSync(join(realHome, ".codex"), { recursive: true })
    mkdirSync(join(stateDir, "plans"), { recursive: true })
    const realClaude = join(realHome, ".claude", "settings.json")
    const aliasClaude = join(aliasHome, ".claude", "settings.json")
    const codexConfig = join(realHome, ".codex", "config.toml")
    writeFileSync(realClaude, '{"theme":"dark"}\n', "utf8")
    writeFileSync(codexConfig, 'model = "gpt-5"\n', "utf8")
    symlinkSync(realHome, aliasHome)

    // Hand-craft a persisted plan whose baseline uses realHome while expectedSettingsChanges uses aliasHome
    // (mirroring 8.3 short-vs-long or case-mismatched paths written by an earlier plan).
    const makePersistedPlan = (planId: string) => {
      const payload = {
        action: "install" as const,
        tools: ["squirrelevant"],
        packages: ["@cmoniq/cmoniq-squirrelevant"],
        wireMcp: false,
        approveSettings: false,
        steps: [
          {
            kind: "tool-init" as const,
            tool: "squirrelevant",
            command: ["squirrelevant", "init", "--yes"],
            summary: "Init squirrelevant",
          },
        ],
        rollbackCommands: [],
      }
      const planHash = computePlanHash(payload)
      const now = Date.now()
      const plan = {
        schemaVersion: 1 as const,
        planId,
        planHash,
        ...payload,
        packSlug: null,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 600_000).toISOString(),
        consumed: false,
        preflight: {
          ok: true,
          nodeVersion: "v22.19.0",
          nodeMajor: 22,
          npmPrefix: root,
          npmPrefixWritable: true,
          editorBaselines: [
            { path: realpathSync.native(realClaude), sha256: hashFileOrNull(realClaude) },
            { path: codexConfig, sha256: hashFileOrNull(codexConfig) },
          ],
          blockers: [],
        },
        verifyCommands: [],
        touchedPaths: [],
        requiresReload: false,
        expectedSettingsChanges: [aliasClaude],
        nextSteps: [],
      }
      writeFileSync(join(stateDir, "plans", `${planId}.json`), JSON.stringify(plan, null, 2), "utf8")
      return plan
    }

    const planExpected = makePersistedPlan("plan-alias-expected")
    const appliedExpected = await applyControlPlanePlan(
      { planId: planExpected.planId, expectedHash: planExpected.planHash },
      {
        stateDir,
        runner: {
          run: async () => {
            writeFileSync(realClaude, '{"theme":"dark","changed":true}\n', "utf8")
            return { exitCode: 0, stdout: "ok", stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
      },
    )
    assert.equal(appliedExpected.ok, true, `expected alias match should succeed: ${JSON.stringify(appliedExpected)}`)

    // Modifying an unexpected editor file (codex/config.toml) must still fail verification.
    const planUnexpected = makePersistedPlan("plan-alias-unexpected")
    const appliedUnexpected = await applyControlPlanePlan(
      { planId: planUnexpected.planId, expectedHash: planUnexpected.planHash },
      {
        stateDir,
        runner: {
          run: async () => {
            writeFileSync(codexConfig, 'model = "tampered"\n', "utf8")
            return { exitCode: 0, stdout: "ok", stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
      },
    )
    assert.equal(appliedUnexpected.ok, false, "unexpected modification to codex config must fail verification")
    if (!appliedUnexpected.refused) {
      assert.ok(
        appliedUnexpected.verification.some((check) => check.name.includes("config.toml") && !check.ok),
      )
    }
  })

  it("canonicalizes absent settings files under an aliased existing parent directory", async () => {
    const root = makeTempDir()
    const realHome = join(root, "real-home-absent")
    const aliasHome = join(root, "alias-home-absent")
    const stateDir = join(root, "state")
    mkdirSync(realHome, { recursive: true })
    symlinkSync(realHome, aliasHome)

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: aliasHome,
      USERPROFILE: aliasHome,
      XDG_CONFIG_HOME: join(aliasHome, ".config"),
      XDG_STATE_HOME: join(aliasHome, ".local", "state"),
      CMONIQ_TOOLS_FILE: join(aliasHome, ".config", "cmoniq", "cmoniq-tools.json"),
    }

    const planned = createControlPlanePlan(
      { action: "install", targets: ["squirrelevant"] },
      {
        env,
        stateDir,
        cwd: realHome,
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: root, writable: true }),
        readPublishedVersions: () => [PLANNED_VERSION],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )
    assert.ok(planned.ok, planned.ok ? "" : planned.reason)
    const claudeBaselines = planned.plan.preflight.editorBaselines.filter((entry) =>
      entry.path.endsWith(join(".claude", "settings.json")),
    )
    assert.equal(claudeBaselines.length, 1, "absent .claude/settings.json deduplicated via existing parent alias")

    const applied = await applyControlPlanePlan(
      { planId: planned.plan.planId, expectedHash: planned.plan.planHash },
      {
        env,
        stateDir,
        runner: {
          run: async (command) => {
            if (command[0] === "squirrelevant" && command[1] === "init") {
              mkdirSync(join(realHome, ".claude"), { recursive: true })
              writeFileSync(join(realHome, ".claude", "settings.json"), '{"env":{"ANTHROPIC_BASE_URL":"http://127.0.0.1:8792"}}\n', "utf8")
            }
            return { exitCode: 0, stdout: "ok", stderr: "" }
          },
        },
        startDetached: async () => ({ ok: true, detail: "stubbed detached" }),
        serviceHealthCheck: () => null,
      },
    )
    assert.equal(applied.ok, true, `creating previously absent expected settings file should pass: ${JSON.stringify(applied)}`)
  })
})
