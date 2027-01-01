import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { computePackageSourceIdentity, readPackageBuildIdentity } from "../src/build-identity.js"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { acquireSingleFlightLock, readPendingRefresh } from "../src/state-lock.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-update-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("SRQ-WOT-002: wotter update dependency order, locking, offline deps, settings preservation, busy deferral, and failure isolation (WF-WOT-04)", () => {
  it("runs offline npm install, updates in dependency order, preserves IDE user settings, and defers busy services", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const pendingFile = join(dir, "pending-refresh.json")
    const homeDir = join(dir, "home")
    mkdirSync(join(repo, "pkg-core", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-core", "dist"), { recursive: true })
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    mkdirSync(join(homeDir, ".claude"), { recursive: true })

    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-core"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
    writeFileSync(join(repo, "pkg-core", "package.json"), JSON.stringify({ name: "pkg-core" }))
    writeFileSync(join(repo, "pkg-core", "src", "index.ts"), "export const v = 1\n")
    writeFileSync(join(repo, "ide-dist", "index.js"), "export {}\n")

    // Pre-existing user IDE settings that must NEVER be overwritten by ide-plugin-slot sync.
    const claudeSettingsPath = join(homeDir, ".claude", "settings.json")
    const originalSettings = JSON.stringify({ theme: "dark", customFlag: true }, null, 2) + "\n"
    writeFileSync(claudeSettingsPath, originalSettings)

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: pendingFile,
        targets: [
          {
            name: "svc-busy",
            kind: "service",
            unit: "busy-unit",
            packageDir: "pkg-core",
            dependsOn: ["pkg-core"],
            busyCheck: { command: ["fake-status"], jsonEmptyArrayField: "inFlightProjects" },
            postRestartDelayMs: 0,
          },
          {
            name: "slot-claude",
            kind: "ide-plugin-slot",
            ide: "claude-code",
            modulePath: "ide-dist/index.js",
            dependsOn: ["pkg-core"],
          },
          {
            name: "pkg-core",
            kind: "package-build",
            packageDir: "pkg-core",
          },
        ],
      }),
    )

    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    assert.deepEqual(
      loaded.config.targets.map((t) => t.name),
      ["pkg-core", "slot-claude", "svc-busy"],
    )

    const executed: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        executed.push(command.join(" "))
        if (command[0] === "fake-status") {
          return { exitCode: 0, stdout: JSON.stringify({ inFlightProjects: ["proj-a"] }), stderr: "" }
        }
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    const env = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") }
    const summary = await updateTargets(loaded.config, {
      runner,
      inspectDeps: {
        env,
        readUnitPid: () => ({ active: true, pid: 100 }),
        readLoadedBuild: () => ({
          entry: "/fake/cli.js",
          buildDir: "/fake",
          identity: "old0000000000000",
          startedAt: 1000,
          builtAt: 900,
          replacedAfterStart: false,
        }),
      },
    })

    assert.equal(summary.ok, true)
    assert.deepEqual(executed, [
      "npm install --offline --no-audit --no-fund --no-package-lock",
      "npm run build",
      "fake-status",
    ])
    // Package was stamped with exact source identity.
    const expectedId = computePackageSourceIdentity(repo, "pkg-core")
    assert.equal(readPackageBuildIdentity(join(repo, "pkg-core")), expectedId)
    // User IDE settings stayed completely intact.
    assert.equal(readFileSync(claudeSettingsPath, "utf8"), originalSettings)
    // Busy service was deferred and recorded in pending-refresh.json without systemctl restart.
    assert.deepEqual(readPendingRefresh(pendingFile), ["svc-busy"])
    assert.equal(summary.results.find((r) => r.name === "svc-busy")?.action, "deferred")
  })

  it("enforces single-flight lock and refuses overlapping updates", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const held = acquireSingleFlightLock(stateDir)
    assert.ok(held)
    try {
      const summary = await updateTargets(loaded.config)
      assert.equal(summary.ok, false)
      assert.equal(summary.lockedOut, true)
      assert.equal(summary.results.length, 0)
    } finally {
      held.release()
    }
    assert.equal(existsSync(held.lockPath), false)
  })

  it("isolates upstream failures: leaves dependent targets untouched while updating independent targets", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-bad", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-good", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-good", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-bad", "src", "index.ts"), "bad\n")
    writeFileSync(join(repo, "pkg-good", "src", "index.ts"), "good\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          { name: "pkg-bad", kind: "package-build", packageDir: "pkg-bad" },
          { name: "svc-dependent", kind: "service", refreshCommand: ["echo", "should-not-run"], dependsOn: ["pkg-bad"] },
          { name: "pkg-good", kind: "package-build", packageDir: "pkg-good" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command, options) {
        ran.push(`${options?.cwd?.endsWith("pkg-bad") ? "pkg-bad" : options?.cwd?.endsWith("pkg-good") ? "pkg-good" : "root"}:${command.join(" ")}`)
        if (options?.cwd?.endsWith("pkg-bad")) {
          return { exitCode: 1, stdout: "", stderr: "compile error" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const summary = await updateTargets(loaded.config, { runner })
    assert.equal(summary.ok, false)
    assert.equal(summary.results.find((r) => r.name === "pkg-bad")?.action, "failed")
    assert.equal(summary.results.find((r) => r.name === "svc-dependent")?.action, "skipped-upstream-failed")
    assert.equal(summary.results.find((r) => r.name === "pkg-good")?.action, "updated")
    assert.equal(ran.some((entry) => entry.includes("should-not-run")), false)
  })

  it("defers when jsonEmptyObjectField is non-empty or non-object and refreshes once empty", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const pendingFile = join(dir, "pending-refresh.json")
    mkdirSync(join(repo, "cfg"), { recursive: true })
    writeFileSync(join(repo, "cfg", "opencode.json"), '{"v":1}\n')

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: pendingFile,
        targets: [
          {
            name: "opencode",
            kind: "service",
            watchPaths: ["cfg"],
            busyCheck: { command: ["opencode", "api", "get", "/api/session/active"], jsonEmptyObjectField: "data" },
            refreshCommand: ["opencode", "api", "location.reload"],
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let activeResponse = JSON.stringify({ data: { ses_live: { type: "running" } } })
    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        ran.push(command.join(" "))
        if (command[3] === "/api/session/active") return { exitCode: 0, stdout: activeResponse, stderr: "" }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const busy = await updateTargets(loaded.config, { runner })
    assert.equal(busy.ok, true)
    assert.equal(busy.results.find((r) => r.name === "opencode")?.action, "deferred")
    assert.match(busy.results.find((r) => r.name === "opencode")!.reason, /1 active/)
    assert.deepEqual(readPendingRefresh(pendingFile), ["opencode"])
    assert.equal(ran.includes("opencode api location.reload"), false)

    // Non-object (e.g. array) fails safe and defers instead of reloading blindly.
    activeResponse = JSON.stringify({ data: [] })
    const malformed = await updateTargets(loaded.config, { runner })
    assert.equal(malformed.results.find((r) => r.name === "opencode")?.action, "deferred")
    assert.match(malformed.results.find((r) => r.name === "opencode")!.reason, /not a JSON object/)

    // Empty object means idle -> reload runs and clears pending-refresh.json.
    activeResponse = JSON.stringify({ data: {} })
    const idle = await updateTargets(loaded.config, { runner })
    assert.equal(idle.ok, true)
    assert.equal(idle.results.find((r) => r.name === "opencode")?.action, "updated")
    assert.equal(ran.includes("opencode api location.reload"), true)
    assert.deepEqual(readPendingRefresh(pendingFile), [])
  })

  it('workspaceDepsMode "external" never invokes offline npm install on lockfile drift and skips deps-only rebuilds of current targets', async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "node_modules"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    mkdirSync(join(repo, "pkg-b", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-b", "dist"), { recursive: true })
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-a", "pkg-b"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, rev: 1 }))
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a", version: "1.0.0" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")
    writeFileSync(join(repo, "pkg-b", "package.json"), JSON.stringify({ name: "pkg-b", version: "1.0.0" }))
    writeFileSync(join(repo, "pkg-b", "src", "index.ts"), "export const b = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "external",
        stateDir,
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a" },
          { name: "pkg-b", kind: "package-build", packageDir: "pkg-b" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command, options) {
        ran.push(`${options?.cwd?.endsWith("pkg-a") ? "pkg-a" : options?.cwd?.endsWith("pkg-b") ? "pkg-b" : "root"}:${command.join(" ")}`)
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    // Initial build: compiles both without running npm install.
    const first = await updateTargets(loaded.config, { runner })
    assert.equal(first.ok, true)
    assert.deepEqual(ran, ["pkg-a:npm run build", "pkg-b:npm run build"])
    assert.equal(ran.some((cmd) => cmd.includes("npm install")), false)

    // Sibling package.json change shifts workspaceDepsHash but leaves pkg-a current:
    // pkg-a must NOT be rebuilt and npm install must NEVER be invoked.
    ran.length = 0
    writeFileSync(join(repo, "pkg-b", "package.json"), JSON.stringify({ name: "pkg-b", version: "1.0.1" }))
    const siblingOnly = await updateTargets(loaded.config, { runner })
    assert.equal(siblingOnly.ok, true)
    assert.equal(siblingOnly.results.find((r) => r.name === "pkg-a")?.action, "unchanged")
    assert.equal(siblingOnly.results.find((r) => r.name === "pkg-b")?.action, "updated")
    assert.deepEqual(ran, ["pkg-b:npm run build"])

    // Root lockfile change invalidates both packages, yet still never runs npm install.
    ran.length = 0
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, rev: 2 }))
    const lockChange = await updateTargets(loaded.config, { runner })
    assert.equal(lockChange.ok, true)
    assert.deepEqual(ran, ["pkg-a:npm run build", "pkg-b:npm run build"])
    assert.equal(ran.some((cmd) => cmd.includes("npm install")), false)
  })

  it('workspaceDepsMode "external" fails loudly when node_modules is missing and recovers once present', async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-a"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "external",
        stateDir,
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        ran.push(command.join(" "))
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    const failed = await updateTargets(loaded.config, { runner, skipUnchangedFailures: true })
    assert.equal(failed.ok, false)
    assert.deepEqual(ran, [])
    assert.match(failed.results[0]!.reason, /external workspace dependency refresh required: missing node_modules/)

    // While node_modules is still absent, serve-mode unchanged failure suppression avoids spam.
    const suppressed = await updateTargets(loaded.config, { runner, skipUnchangedFailures: true })
    assert.equal(suppressed.ok, false)
    assert.equal(suppressed.results[0]!.action, "skipped-unchanged-failure")
    assert.deepEqual(ran, [])

    // Once host bootstrap creates node_modules, serve-mode automatically recovers without npm install.
    mkdirSync(join(repo, "node_modules"), { recursive: true })
    const recovered = await updateTargets(loaded.config, { runner, skipUnchangedFailures: true })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.results[0]!.action, "updated")
    assert.deepEqual(ran, ["npm run build"])
  })

  it('explicit workspaceDepsMode "offline-install" preserves offline npm install refresh on lockfile drift', async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-a"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "offline-install",
        stateDir,
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        ran.push(command.join(" "))
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    const res = await updateTargets(loaded.config, { runner })
    assert.equal(res.ok, true)
    assert.deepEqual(ran, [
      "npm install --offline --no-audit --no-fund --no-package-lock",
      "npm run build",
    ])
  })

  it('refreshes standalone sub-package dependencies in offline-install mode when package-lock.json is present', async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "node_modules"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    mkdirSync(join(repo, "site", "src"), { recursive: true })
    mkdirSync(join(repo, "site", "dist"), { recursive: true })
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-a"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, rev: 1 }))
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a", version: "1.0.0" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")
    writeFileSync(join(repo, "site", "package.json"), JSON.stringify({ name: "site", version: "1.0.0" }))
    writeFileSync(join(repo, "site", "package-lock.json"), JSON.stringify({ lockfileVersion: 3, siteRev: 1 }))
    writeFileSync(join(repo, "site", "src", "index.ts"), "export const site = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "offline-install",
        stateDir,
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a" },
          { name: "pkg-site", kind: "package-build", packageDir: "site" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command, options) {
        const label = options?.cwd === join(repo, "site") ? "site" : options?.cwd === join(repo, "pkg-a") ? "pkg-a" : "root"
        ran.push(`${label}:${command.join(" ")}`)
        if (label === "site" && command[0] === "npm" && command[1] === "install") {
          mkdirSync(join(repo, "site", "node_modules"), { recursive: true })
        }
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    // First run refreshes root deps once, builds pkg-a, refreshes site's standalone deps, and builds site.
    const first = await updateTargets(loaded.config, { runner })
    assert.equal(first.ok, true)
    assert.deepEqual(ran, [
      "root:npm install --offline --no-audit --no-fund --no-package-lock",
      "pkg-a:npm run build",
      "site:npm install --offline --no-audit --no-fund --no-package-lock",
      "site:npm run build",
    ])

    // Second run with no changes is a no-op.
    ran.length = 0
    const second = await updateTargets(loaded.config, { runner })
    assert.equal(second.ok, true)
    assert.equal(ran.length, 0)

    // Updating site/package-lock.json triggers a standalone refresh and rebuild for site.
    writeFileSync(join(repo, "site", "package-lock.json"), JSON.stringify({ lockfileVersion: 3, siteRev: 2 }))
    const third = await updateTargets(loaded.config, { runner })
    assert.equal(third.ok, true)
    assert.equal(ran.includes("site:npm install --offline --no-audit --no-fund --no-package-lock"), true)
    assert.equal(ran.includes("site:npm run build"), true)
  })

  it('fails loudly and auto-recovers for missing standalone sub-package node_modules in external mode without blocking workspace siblings', async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "node_modules"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    mkdirSync(join(repo, "site", "src"), { recursive: true })
    mkdirSync(join(repo, "site", "dist"), { recursive: true })
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "root", workspaces: ["pkg-a"] }))
    writeFileSync(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")
    writeFileSync(join(repo, "site", "package.json"), JSON.stringify({ name: "site" }))
    writeFileSync(join(repo, "site", "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
    writeFileSync(join(repo, "site", "src", "index.ts"), "export const site = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "external",
        stateDir,
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a" },
          { name: "pkg-site", kind: "package-build", packageDir: "site" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command, options) {
        const label = options?.cwd === join(repo, "site") ? "site" : options?.cwd === join(repo, "pkg-a") ? "pkg-a" : "root"
        ran.push(`${label}:${command.join(" ")}`)
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    const failed = await updateTargets(loaded.config, { runner, skipUnchangedFailures: true })
    assert.equal(failed.ok, false)
    assert.equal(failed.results.find((r) => r.name === "pkg-a")?.action, "updated")
    const siteResult = failed.results.find((r) => r.name === "pkg-site")
    assert.equal(siteResult?.status, "failed")
    assert.match(siteResult?.reason ?? "", /external workspace dependency refresh required: missing node_modules/)
    assert.deepEqual(ran, ["pkg-a:npm run build"])

    // Once host bootstrap creates site/node_modules, serve-mode automatically recovers without npm install.
    ran.length = 0
    mkdirSync(join(repo, "site", "node_modules"), { recursive: true })
    const recovered = await updateTargets(loaded.config, { runner, skipUnchangedFailures: true })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.results.find((r) => r.name === "pkg-site")?.action, "updated")
    assert.deepEqual(ran, ["site:npm run build"])
  })
})
