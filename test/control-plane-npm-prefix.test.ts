import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { applyControlPlanePlan } from "../src/control-plane-apply.js"
import { createControlPlanePlan } from "../src/control-plane-plan.js"
import { userNpmGlobalBinDir, userNpmGlobalPrefix, userNpmrcPath } from "../src/control-plane-types.js"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-npm-prefix-"))
  tempDirs.push(dir)
  return dir
}

function makeIsolatedEnv(dir: string, extraPath = "/usr/bin:/bin"): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    PATH: extraPath,
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-008: automatic user-owned npm prefix fallback when global prefix is not writable", () => {
  it("emits an explicit npm-prefix-setup step, touchedPaths, and PATH nextStep when prefix is read-only", () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const expectedPrefix = userNpmGlobalPrefix(env)
    const expectedBin = userNpmGlobalBinDir(expectedPrefix)

    const created = createControlPlanePlan(
      { action: "install", targets: ["core"] },
      {
        env,
        stateDir: join(dir, "state"),
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: "/usr", writable: false }),
        readPublishedVersions: () => ["1.0.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )

    assert.equal(created.ok, true)
    assert.equal(created.plan.preflight.ok, true)
    assert.equal(created.plan.preflight.npmPrefixWritable, false)
    assert.deepEqual(created.plan.preflight.blockers, [])
    assert.equal(created.plan.steps[0]?.kind, "npm-prefix-setup")
    assert.deepEqual(created.plan.steps[0]?.command, ["npm", "config", "set", "prefix", expectedPrefix])
    assert.equal(created.plan.steps[1]?.kind, "npm-install")
    assert.ok(created.plan.touchedPaths.includes(userNpmrcPath(env)), "touchedPaths must include ~/.npmrc")
    assert.ok(created.plan.touchedPaths.includes(expectedPrefix), "touchedPaths must include ~/.npm-global")
    assert.ok(
      created.plan.nextSteps.some((line) => line.includes(expectedBin) && line.includes("PATH")),
      "nextSteps must instruct adding ~/.npm-global/bin to PATH when absent",
    )
  })

  it("omits the PATH nextStep when ~/.npm-global/bin is already on PATH", () => {
    const dir = makeTempDir()
    const expectedBin = userNpmGlobalBinDir(join(dir, ".npm-global"))
    const env = makeIsolatedEnv(dir, `${expectedBin}:/usr/bin:/bin`)

    const created = createControlPlanePlan(
      { action: "install", targets: ["core"] },
      {
        env,
        stateDir: join(dir, "state"),
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: "/usr", writable: false }),
        readPublishedVersions: () => ["1.0.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )

    assert.equal(created.ok, true)
    assert.equal(created.plan.steps[0]?.kind, "npm-prefix-setup")
    assert.equal(
      created.plan.nextSteps.some((line) => line.includes(expectedBin)),
      false,
      "must not emit redundant PATH hint when ~/.npm-global/bin is already on PATH",
    )
  })

  it("creates ~/.npm-global and prepends ~/.npm-global/bin to child PATH during apply", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    const expectedPrefix = userNpmGlobalPrefix(env)
    const expectedBin = userNpmGlobalBinDir(expectedPrefix)

    const created = createControlPlanePlan(
      { action: "install", targets: ["rattorney"] },
      {
        env,
        stateDir,
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: "/usr", writable: false }),
        readPublishedVersions: () => ["1.0.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )
    assert.equal(created.ok, true)

    const seenCalls: { command: readonly string[]; path: string }[] = []
    const applied = await applyControlPlanePlan(
      { planId: created.plan.planId, expectedHash: created.plan.planHash, requireHash: true },
      {
        env,
        stateDir,
        cwd: dir,
        runner: {
          run: async (command, opts) => {
            seenCalls.push({ command, path: opts?.env?.PATH ?? "" })
            return { exitCode: 0, stdout: '{"ok":true}', stderr: "" }
          },
        },
      },
    )

    assert.equal(applied.ok, true)
    assert.equal(existsSync(expectedPrefix), true, "apply must create ~/.npm-global before configuring npm")
    assert.deepEqual(seenCalls[0]?.command, ["npm", "config", "set", "prefix", expectedPrefix])
    const postSetupCalls = seenCalls.slice(1)
    assert.ok(postSetupCalls.length >= 2, "must execute npm-install and subsequent tool commands")
    for (const call of postSetupCalls) {
      assert.equal(
        call.path.startsWith(`${expectedBin}:`),
        true,
        `expected ${call.command.join(" ")} to see ${expectedBin} prepended to PATH (got ${call.path})`,
      )
    }
    assert.equal(env.PATH, "/usr/bin:/bin", "apply must not mutate caller env.PATH")
  })

  it("leaves writable global prefixes untouched with zero npm-prefix-setup step", () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    const created = createControlPlanePlan(
      { action: "install", targets: ["core"] },
      {
        env,
        stateDir: join(dir, "state"),
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        readPublishedVersions: () => ["1.0.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )

    assert.equal(created.ok, true)
    assert.equal(created.plan.steps.some((s) => s.kind === "npm-prefix-setup"), false)
    assert.equal(created.plan.touchedPaths.includes(userNpmrcPath(env)), false)
  })

  it("still blocks preflight when npm prefix cannot be resolved or on read-only uninstall", () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    const missingNpm = createControlPlanePlan(
      { action: "install", targets: ["core"] },
      {
        env,
        stateDir: join(dir, "state"),
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: null, writable: false }),
        readPublishedVersions: () => ["1.0.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
    )
    assert.equal(missingNpm.ok, true)
    assert.equal(missingNpm.plan.preflight.ok, false)
    assert.match(missingNpm.plan.preflight.blockers.join(" "), /npm prefix -g/)

    upsertCmoniqToolEntry(join(dir, "cmoniq-tools.json"), "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
    })
    const roUninstall = createControlPlanePlan(
      { action: "uninstall", targets: ["rattorney"] },
      {
        env,
        stateDir: join(dir, "state"),
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: "/usr", writable: false }),
        readInstalledVersion: () => "1.0.0",
      },
    )
    assert.equal(roUninstall.ok, true)
    assert.equal(roUninstall.plan.preflight.ok, false)
    assert.equal(roUninstall.plan.steps.some((s) => s.kind === "npm-prefix-setup"), false)
  })
})
