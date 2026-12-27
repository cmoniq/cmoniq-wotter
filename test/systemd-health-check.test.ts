import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-systemd-health-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function propsOutput(props: Record<string, string>): string {
  return Object.entries(props).map(([k, v]) => `${k}=${v}`).join("\n") + "\n"
}

describe("SRQ-WOT-001, SRQ-WOT-004, SRQ-WOT-005: generalized systemdUnit health-check targets", () => {
  it("monitors multiple systemd timers and units read-only, including triggered oneshot services", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo, { recursive: true })
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir: join(dir, "state"),
        targets: [
          { name: "timer-clean", kind: "health-check", healthCheck: { systemdUnit: "rattorney-worktree-clean.timer", timeoutMs: 2000 } },
          { name: "timer-backup", kind: "health-check", healthCheck: { systemdUnit: "backup.timer", timeoutMs: 2000 } },
          { name: "timer-disabled", kind: "health-check", healthCheck: { systemdUnit: "disabled.timer", timeoutMs: 2000 } },
          { name: "timer-missing", kind: "health-check", healthCheck: { systemdUnit: "missing.timer", timeoutMs: 2000 } },
          { name: "svc-socket", kind: "health-check", healthCheck: { systemdUnit: "sync.socket", timeoutMs: 2000 } },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const unitStates: Record<string, Record<string, string>> = {
      "rattorney-worktree-clean.timer": {
        LoadState: "loaded",
        UnitFileState: "enabled",
        ActiveState: "active",
        SubState: "waiting",
        Result: "success",
        Triggers: "rattorney-worktree-clean.service",
      },
      "rattorney-worktree-clean.service": {
        LoadState: "loaded",
        ActiveState: "inactive",
        SubState: "dead",
        Result: "success",
        ExecMainStatus: "0",
      },
      "backup.timer": {
        LoadState: "loaded",
        UnitFileState: "enabled",
        ActiveState: "active",
        SubState: "waiting",
        Result: "success",
        Triggers: "backup.service",
      },
      "backup.service": {
        LoadState: "loaded",
        ActiveState: "failed",
        SubState: "failed",
        Result: "exit-code",
        ExecMainStatus: "2",
      },
      "disabled.timer": {
        LoadState: "loaded",
        UnitFileState: "disabled",
        ActiveState: "active",
        SubState: "waiting",
        Result: "success",
        Triggers: "",
      },
      "missing.timer": {
        LoadState: "not-found",
        UnitFileState: "",
        ActiveState: "inactive",
        SubState: "dead",
        Result: "success",
        Triggers: "",
      },
      "sync.socket": {
        LoadState: "loaded",
        UnitFileState: "static",
        ActiveState: "active",
        SubState: "listening",
        Result: "success",
        Triggers: "",
      },
    }

    const calls: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        calls.push(command.join(" "))
        assert.equal(command[0], "systemctl")
        assert.equal(command[1], "--user")
        assert.equal(command[2], "show")
        const unit = command[command.length - 1]
        const state = unitStates[unit]
        assert.ok(state, `unexpected unit queried: ${unit}`)
        return { exitCode: 0, stdout: propsOutput(state), stderr: "" }
      },
    }

    const snapshots = await probeHealthTargets(loaded.config, inspectTargets(loaded.config), { runner })
    const byName = new Map(snapshots.map((s) => [s.name, s]))

    assert.equal(byName.get("timer-clean")?.status, "current")
    assert.match(byName.get("timer-clean")!.reason, /rattorney-worktree-clean\.service/)

    assert.equal(byName.get("timer-backup")?.status, "failed")
    assert.match(byName.get("timer-backup")!.reason, /backup\.service.*failed.*exit-code.*ExecMainStatus=2/)

    assert.equal(byName.get("timer-disabled")?.status, "failed")
    assert.match(byName.get("timer-disabled")!.reason, /disabled/)

    assert.equal(byName.get("timer-missing")?.status, "failed")
    assert.match(byName.get("timer-missing")!.reason, /not loaded/)

    assert.equal(byName.get("svc-socket")?.status, "current")
    assert.match(byName.get("svc-socket")!.reason, /listening/)

    // Strictly read-only: only `systemctl --user show` calls were executed.
    assert.ok(calls.every((c) => c.startsWith("systemctl --user show ")))
  })

  it("runs systemd-unit health probes strictly sequentially in status and in update (SRQ-WOT-005)", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo, { recursive: true })
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir: join(dir, "state"),
        pendingRefreshFile: join(dir, "pending.json"),
        targets: [
          { name: "unit-a", kind: "health-check", healthCheck: { systemdUnit: "a.timer", timeoutMs: 2000 } },
          { name: "unit-b", kind: "health-check", healthCheck: { systemdUnit: "b.timer", timeoutMs: 2000 } },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let activeProbes = 0
    let maxConcurrentProbes = 0
    const runner: CommandRunner = {
      async run(command) {
        assert.equal(command[0], "systemctl")
        activeProbes += 1
        maxConcurrentProbes = Math.max(maxConcurrentProbes, activeProbes)
        await new Promise((resolve) => setTimeout(resolve, 15))
        activeProbes -= 1
        return {
          exitCode: 0,
          stdout: propsOutput({
            LoadState: "loaded",
            UnitFileState: "enabled",
            ActiveState: "active",
            SubState: "waiting",
            Result: "success",
            Triggers: "",
          }),
          stderr: "",
        }
      },
    }

    // `wotter status` probes the systemd units one after the other, never in parallel.
    const snapshots = await probeHealthTargets(loaded.config, inspectTargets(loaded.config), { runner })
    assert.equal(maxConcurrentProbes, 1)
    assert.equal(snapshots.find((s) => s.name === "unit-a")?.status, "current")
    assert.equal(snapshots.find((s) => s.name === "unit-b")?.status, "current")

    // `wotter update` probes them sequentially as well.
    maxConcurrentProbes = 0
    const summary = await updateTargets(loaded.config, { runner })
    assert.equal(maxConcurrentProbes, 1)
    assert.equal(summary.results.find((r) => r.name === "unit-a")?.status, "current")
    assert.equal(summary.results.find((r) => r.name === "unit-b")?.status, "current")
  })

  it("logs degraded/recovered transitions and never blocks local package updates when a systemdUnit health check fails", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const v = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: join(dir, "pending.json"),
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a", buildCommand: ["node", "-e", "process.exit(0)"] },
          { name: "timer-a", kind: "health-check", healthCheck: { systemdUnit: "demo.timer" } },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let activeState = "inactive"
    const runner: CommandRunner = {
      async run(command) {
        if (command[0] === "node") return { exitCode: 0, stdout: "", stderr: "" }
        const unit = command[command.length - 1]
        if (unit === "demo.timer") {
          return {
            exitCode: 0,
            stdout: propsOutput({
              LoadState: "loaded",
              UnitFileState: "enabled",
              ActiveState: activeState,
              SubState: activeState === "active" ? "waiting" : "dead",
              Result: "success",
              Triggers: "demo.service",
            }),
            stderr: "",
          }
        }
        return {
          exitCode: 0,
          stdout: propsOutput({
            LoadState: "loaded",
            ActiveState: "inactive",
            SubState: "dead",
            Result: "success",
            ExecMainStatus: "0",
          }),
          stderr: "",
        }
      },
    }

    const events: string[] = []
    const logger = createLogger({
      name: "wotter-systemd-health-test",
      logDir: join(dir, "logs"),
      console: false,
      sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
    })

    const run1 = await updateTargets(loaded.config, { runner, logger })
    assert.equal(run1.results.find((r) => r.name === "pkg-a")?.action, "updated")
    assert.equal(run1.results.find((r) => r.name === "timer-a")?.status, "failed")
    assert.deepEqual(events.filter((e) => e.startsWith("wotter.health.")), ["wotter.health.degraded"])

    activeState = "active"
    const run2 = await updateTargets(loaded.config, { runner, logger })
    assert.equal(run2.results.find((r) => r.name === "timer-a")?.status, "current")
    assert.deepEqual(events.filter((e) => e.startsWith("wotter.health.")), [
      "wotter.health.degraded",
      "wotter.health.recovered",
    ])
  })

  it("refuses invalid or conflicting systemdUnit healthCheck configurations (SRQ-WOT-004)", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo, { recursive: true })

    const invalidCases: Record<string, unknown>[] = [
      { systemdUnit: "" },
      { systemdUnit: "bad unit.timer" },
      { systemdUnit: "ok.timer", url: "https://example.com" },
      { systemdUnit: "ok.timer", command: ["true"] },
      { systemdUnit: "ok.timer", expectStatus: 200 },
    ]
    for (let i = 0; i < invalidCases.length; i += 1) {
      const cfgPath = join(dir, `invalid-${i}.json`)
      writeFileSync(
        cfgPath,
        JSON.stringify({
          repoRoot: repo,
          targets: [{ name: "t", kind: "health-check", healthCheck: invalidCases[i] }],
        }),
      )
      const res = loadConfig(cfgPath)
      assert.equal(res.ok, false, `expected config ${i} to be refused`)
    }
  })
})
