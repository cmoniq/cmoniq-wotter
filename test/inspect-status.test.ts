import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { installIdePlugin } from "@cmoniq/cmoniq-ide-adapter"
import { computePackageSourceIdentity, stampPackageBuild } from "../src/build-identity.js"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { recordDeferredService, writeWotterState } from "../src/state-lock.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-status-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function writeFixtureDeck(deckRoot: string): void {
  mkdirSync(join(deckRoot, "rizzdeck", "slices"), { recursive: true })
  writeFileSync(
    join(deckRoot, "rizzdeck", "slices", "body.md"),
    "Follow the demo rule.\n",
  )
  writeFileSync(
    join(deckRoot, "rizzdeck", "rizzdeck.json"),
    JSON.stringify({
      schemaVersion: 1,
      tool: "demo-tool",
      version: "1.0.0",
      skills: [
        {
          id: "demo-skill",
          title: "Demo skill",
          description: { base: "Demo skill for wotter tests." },
          rizzplay: {
            always: false,
            priority: "normal",
            triggers: [{ pathContains: ["demo"] }],
            forms: {
              brief: "Run the demo rule.",
              nudge: "Follow demo rule.",
            },
          },
          sections: [
            {
              id: "rules",
              heading: "Demo rule",
              slices: [{ file: "slices/body.md" }],
            },
          ],
        },
      ],
    }),
  )
}

describe("SRQ-WOT-001: wotter status inspects all kinds and statuses without mutating (WF-WOT-04)", () => {
  it("reports all 4 target kinds and all 5 statuses (current, outdated, deferred, failed, unknown) with zero mutations", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const pendingFile = join(dir, "pending-refresh.json")
    const homeDir = join(dir, "home")
    mkdirSync(join(repo, "pkg-current", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-current", "dist"), { recursive: true })
    mkdirSync(join(repo, "pkg-failed", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-empty"), { recursive: true })
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    writeFileSync(join(repo, "pkg-current", "package.json"), JSON.stringify({ name: "pkg-current" }))
    writeFileSync(join(repo, "pkg-current", "src", "index.ts"), "export const x = 1\n")
    stampPackageBuild(repo, "pkg-current")

    writeFileSync(join(repo, "pkg-failed", "package.json"), JSON.stringify({ name: "pkg-failed" }))
    writeFileSync(join(repo, "pkg-failed", "src", "index.ts"), "export const y = 2\n")
    const failedDesired = computePackageSourceIdentity(repo, "pkg-failed")!

    writeFileSync(join(repo, "ide-dist", "index.js"), "export {}\n")
    writeFixtureDeck(join(repo, "demo-deck"))

    // Seed persisted failure for pkg-failed and deferred marker for svc-deferred.
    writeWotterState(stateDir, {
      appliedIdentity: {},
      failures: {
        "pkg-failed": {
          desiredIdentity: failedDesired,
          reason: "tsc failed with TS2322",
          failedAt: new Date().toISOString(),
        },
      },
    })
    recordDeferredService(pendingFile, "svc-deferred")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: pendingFile,
        targets: [
          { name: "pkg-current", kind: "package-build", packageDir: "pkg-current" },
          { name: "pkg-failed", kind: "package-build", packageDir: "pkg-failed" },
          { name: "pkg-empty", kind: "package-build", packageDir: "pkg-empty" },
          { name: "slot-antigravity", kind: "ide-plugin-slot", ide: "antigravity", modulePath: "ide-dist/index.js" },
          { name: "deck-demo", kind: "skills-rizzplay", mode: "deck", deckDir: "demo-deck" },
          { name: "svc-deferred", kind: "service", unit: "demo-unit", packageDir: "pkg-current" },
        ],
      }),
    )

    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const env = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") }
    const snapshots = inspectTargets(loaded.config, {
      deps: {
        env,
        readUnitPid: () => ({ active: true, pid: 4242 }),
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

    const byName = new Map(snapshots.map((s) => [s.name, s]))
    assert.equal(byName.get("pkg-current")?.status, "current")
    assert.equal(byName.get("pkg-failed")?.status, "failed")
    assert.match(byName.get("pkg-failed")!.reason, /TS2322/)
    assert.equal(byName.get("pkg-empty")?.status, "unknown")
    assert.equal(byName.get("slot-antigravity")?.status, "outdated")
    assert.equal(byName.get("deck-demo")?.status, "outdated")
    assert.equal(byName.get("svc-deferred")?.status, "deferred")

    // Zero mutations: neither slot files nor compiled deck outputs were created on disk.
    assert.equal(existsSync(join(repo, "demo-deck", "skills")), false)
    assert.deepEqual(readdirSync(homeDir), [])

    // Verify CLI --json and text output modes work cleanly.
    let jsonOut = ""
    const jsonCode = await runCli(["status", "--config", cfgPath, "--json", "pkg-current", "pkg-failed"], {
      env,
      io: { out: (t) => { jsonOut += t }, err: () => {} },
    })
    assert.equal(jsonCode, 0)
    const parsed = JSON.parse(jsonOut) as { command: string; targets: { name: string; status: string }[] }
    assert.equal(parsed.command, "status")
    assert.deepEqual(
      parsed.targets.map((t) => [t.name, t.status]),
      [["pkg-current", "current"], ["pkg-failed", "failed"]],
    )

    let textOut = ""
    const textCode = await runCli(["status", "--config", cfgPath, "pkg-current"], {
      env,
      io: { out: (t) => { textOut += t }, err: () => {} },
    })
    assert.equal(textCode, 0)
    assert.match(textOut, /^current\s+package-build\s+pkg-current/)
  })

  it("computes the same slot-opencode and opencode desired identity whether OPENCODE_CONFIG_DIR is set or resolved via symlink", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const pendingFile = join(dir, "pending-refresh.json")
    const homeDir = join(dir, "home")
    const xdgConfig = join(homeDir, ".config")
    const realOpencodeDir = join(repo, "02_configs", "opencode", "agent-harness", ".opencode")
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    mkdirSync(join(realOpencodeDir, "plugins"), { recursive: true })
    mkdirSync(xdgConfig, { recursive: true })
    writeFileSync(join(repo, "ide-dist", "index.js"), "export {}\n")
    symlinkSync(realOpencodeDir, join(xdgConfig, "opencode"))

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: pendingFile,
        targets: [
          { name: "slot-opencode", kind: "ide-plugin-slot", ide: "opencode", modulePath: "ide-dist/index.js" },
          {
            name: "opencode",
            kind: "service",
            watchPaths: ["02_configs/opencode/agent-harness/.opencode"],
            dependsOn: ["slot-opencode"],
            refreshCommand: ["opencode", "api", "location.reload"],
          },
        ],
      }),
    )

    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const envFromSystemd = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: xdgConfig, OPENCODE_CONFIG_DIR: "" }
    const envFromShell = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: xdgConfig, OPENCODE_CONFIG_DIR: realOpencodeDir }

    // Before install: both environments must compute identical desired identities.
    const beforeSystemd = new Map(inspectTargets(loaded.config, { deps: { env: envFromSystemd } }).map((s) => [s.name, s]))
    const beforeShell = new Map(inspectTargets(loaded.config, { deps: { env: envFromShell } }).map((s) => [s.name, s]))

    assert.equal(beforeSystemd.get("slot-opencode")?.desiredIdentity, beforeShell.get("slot-opencode")?.desiredIdentity)
    assert.equal(beforeSystemd.get("opencode")?.desiredIdentity, beforeShell.get("opencode")?.desiredIdentity)

    // After install: both environments must observe current status and matching identities.
    installIdePlugin({ ides: ["opencode"], modulePath: join(repo, "ide-dist", "index.js"), env: envFromShell })
    const afterSystemd = new Map(inspectTargets(loaded.config, { deps: { env: envFromSystemd } }).map((s) => [s.name, s]))
    const afterShell = new Map(inspectTargets(loaded.config, { deps: { env: envFromShell } }).map((s) => [s.name, s]))

    assert.equal(afterSystemd.get("slot-opencode")?.status, "current")
    assert.equal(afterShell.get("slot-opencode")?.status, "current")
    assert.equal(afterSystemd.get("slot-opencode")?.observedIdentity, afterShell.get("slot-opencode")?.observedIdentity)
    assert.equal(afterSystemd.get("opencode")?.desiredIdentity, afterShell.get("opencode")?.desiredIdentity)
  })

  it("changes package source identity when frontend files under page/ change", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(join(repo, "pkg-ui", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-ui", "page"), { recursive: true })
    writeFileSync(join(repo, "pkg-ui", "package.json"), JSON.stringify({ name: "pkg-ui" }))
    writeFileSync(join(repo, "pkg-ui", "src", "server.ts"), "export const ok = true\n")
    writeFileSync(join(repo, "pkg-ui", "page", "main.ts"), "console.log('v1')\n")

    const before = computePackageSourceIdentity(repo, "pkg-ui")
    writeFileSync(join(repo, "pkg-ui", "page", "main.ts"), "console.log('v2')\n")
    const after = computePackageSourceIdentity(repo, "pkg-ui")

    assert.ok(before)
    assert.ok(after)
    assert.notEqual(before, after)
  })
})
