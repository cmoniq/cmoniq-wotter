import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { computePackageSourceIdentity, stampPackageBuild } from "../src/build-identity.js"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { serveLoop } from "../src/serve.js"
import { acquireSingleFlightLock } from "../src/state-lock.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-v2-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-001..005: required services, self-restart, health-check targets, and log deduplication", () => {
  it("reports stopped required services as outdated, starts them on update, and leaves optional stopped services unknown", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg-a", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-a", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-a", "package.json"), JSON.stringify({ name: "pkg-a" }))
    writeFileSync(join(repo, "pkg-a", "src", "index.ts"), "export const a = 1\n")
    const pkgId = stampPackageBuild(repo, "pkg-a")!
    assert.ok(pkgId)

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: join(dir, "pending.json"),
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a" },
          {
            name: "svc-required",
            kind: "service",
            required: true,
            unit: "req-unit",
            packageDir: "pkg-a",
            dependsOn: ["pkg-a"],
            busyCheck: { command: ["should-not-run-when-stopped"], jsonEmptyArrayField: "items" },
            healthCheck: { url: "http://127.0.0.1:19999/health", expectStatus: 200, timeoutMs: 200 },
            postRestartDelayMs: 0,
          },
          {
            name: "svc-optional",
            kind: "service",
            unit: "opt-unit",
            packageDir: "pkg-a",
            dependsOn: ["pkg-a"],
            postRestartDelayMs: 0,
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let reqPid = 0
    let healthy = true
    const inspectDeps = {
      readUnitPid: (unit: string) =>
        unit === "req-unit" ? { active: reqPid > 0, pid: reqPid } : { active: false, pid: 0 },
      readLoadedBuild: (pid: number) =>
        pid > 0
          ? { entry: "/fake/cli.js", buildDir: "/fake", identity: pkgId, startedAt: 1000, builtAt: 900, replacedAfterStart: false }
          : null,
    }
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: healthy }), { status: healthy ? 200 : 503 })

    // Stopped required service reports outdated; optional stopped service reports unknown.
    const initial = await probeHealthTargets(loaded.config, inspectTargets(loaded.config, { deps: inspectDeps }), {
      fetchImpl: fakeFetch,
    })
    assert.equal(initial.find((s) => s.name === "svc-required")?.status, "outdated")
    assert.equal(initial.find((s) => s.name === "svc-optional")?.status, "unknown")

    const commands: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        commands.push(command.join(" "))
        if (command[0] === "systemctl" && command[2] === "start" && command[3] === "req-unit") {
          reqPid = 501
        } else if (command[0] === "systemctl" && command[2] === "restart" && command[3] === "req-unit") {
          reqPid += 1
          healthy = true
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    // Update starts the stopped required service without calling busyCheck, and skips optional stopped service.
    const started = await updateTargets(loaded.config, { runner, fetchImpl: fakeFetch, inspectDeps })
    assert.equal(started.ok, true)
    assert.equal(commands.includes("systemctl --user start req-unit"), true)
    assert.equal(commands.some((c) => c.includes("should-not-run-when-stopped")), false)
    assert.equal(started.results.find((r) => r.name === "svc-required")?.action, "updated")
    assert.equal(started.results.find((r) => r.name === "svc-optional")?.status, "unknown")

    // When a running required service becomes unhealthy, status reports failed and update restarts to recover it.
    healthy = false
    const degraded = await probeHealthTargets(loaded.config, inspectTargets(loaded.config, { deps: inspectDeps }), {
      fetchImpl: fakeFetch,
    })
    assert.equal(degraded.find((s) => s.name === "svc-required")?.status, "failed")
    assert.match(degraded.find((s) => s.name === "svc-required")!.reason, /health check failed/)

    commands.length = 0
    const recovered = await updateTargets(loaded.config, {
      runner: {
        async run(command) {
          commands.push(command.join(" "))
          if (command[0] === "should-not-run-when-stopped") {
            return { exitCode: 0, stdout: JSON.stringify({ items: [] }), stderr: "" }
          }
          if (command[0] === "systemctl" && command[2] === "restart" && command[3] === "req-unit") {
            reqPid += 1
            healthy = true
          }
          return { exitCode: 0, stdout: "", stderr: "" }
        },
      },
      fetchImpl: fakeFetch,
      inspectDeps,
    })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.results.find((r) => r.name === "svc-required")?.action, "updated")
    assert.ok(commands.includes("systemctl --user restart req-unit"))
  })

  it("reports unknown for a unit-backed required service on a host without a systemd user session (SRQ-WOT-001)", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const pkgDir = join(repo, "pkg-a")
    mkdirSync(join(pkgDir, "src"), { recursive: true })
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "pkg-a", version: "1.0.0" }))
    writeFileSync(join(pkgDir, "src", "index.ts"), "export const v = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir: join(dir, "state"),
        targets: [
          { name: "pkg-a", kind: "package-build", packageDir: "pkg-a" },
          { name: "svc-required", kind: "service", unit: "req-unit", required: true, packageDir: "pkg-a", dependsOn: ["pkg-a"] },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const prevAssume = process.env["WOTTER_ASSUME_SYSTEMD"]
    process.env["WOTTER_ASSUME_SYSTEMD"] = "0"
    try {
      // Production path without injected readUnitPid: non-systemd hosts report unknown truthfully.
      const snapshots = inspectTargets(loaded.config)
      const svc = snapshots.find((s) => s.name === "svc-required")
      assert.equal(svc?.status, "unknown")
      assert.match(svc?.reason ?? "", /systemd user session is not active/)
    } finally {
      if (prevAssume === undefined) delete process.env["WOTTER_ASSUME_SYSTEMD"]
      else process.env["WOTTER_ASSUME_SYSTEMD"] = prevAssume
    }
  })

  it("evaluates HTTP and sequential command health-check targets, logs transitions only, and never blocks local updates", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(join(repo, "pkg-local", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-local", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-local", "package.json"), JSON.stringify({ name: "pkg-local" }))
    writeFileSync(join(repo, "pkg-local", "src", "index.ts"), "export const x = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          { name: "pkg-local", kind: "package-build", packageDir: "pkg-local" },
          {
            name: "board-http",
            kind: "health-check",
            healthCheck: { url: "https://board.example/health", expectStatus: 200, timeoutMs: 200 },
          },
          {
            name: "board-cmd-1",
            kind: "health-check",
            healthCheck: { command: ["probe-1"], timeoutMs: 200 },
          },
          {
            name: "board-cmd-2",
            kind: "health-check",
            healthCheck: { command: ["probe-2"], timeoutMs: 200 },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let httpOk = false
    let activeCmdProbes = 0
    let maxConcurrentCmdProbes = 0
    const runner: CommandRunner = {
      async run(command) {
        if (command[0]?.startsWith("probe-")) {
          activeCmdProbes += 1
          maxConcurrentCmdProbes = Math.max(maxConcurrentCmdProbes, activeCmdProbes)
          await new Promise((r) => setTimeout(r, 15))
          activeCmdProbes -= 1
          return { exitCode: 0, stdout: "ok", stderr: "" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }
    const fetchImpl: typeof fetch = async () => new Response("ok", { status: httpOk ? 200 : 502 })

    // Verify status runs command probes strictly sequentially.
    const statusSnapshots = await probeHealthTargets(loaded.config, inspectTargets(loaded.config), { runner, fetchImpl })
    assert.equal(maxConcurrentCmdProbes, 1)
    assert.equal(statusSnapshots.find((s) => s.name === "board-http")?.status, "failed")
    assert.equal(statusSnapshots.find((s) => s.name === "board-cmd-1")?.status, "current")

    const events: string[] = []
    const logger = createLogger({
      name: "wotter-hc-test",
      logDir,
      console: false,
      sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
    })
    // Cycle 1: board-http fails, yet local pkg-local builds and update returns ok=true.
    const run1 = await updateTargets(loaded.config, { skipUnchangedFailures: true, runner, fetchImpl, logger })
    assert.equal(run1.ok, true)
    assert.equal(run1.results.find((r) => r.name === "pkg-local")?.action, "updated")
    assert.equal(run1.results.find((r) => r.name === "board-http")?.status, "failed")

    // Cycle 2: board-http still failing -> NO duplicate degraded log!
    const run2 = await updateTargets(loaded.config, { skipUnchangedFailures: true, runner, fetchImpl, logger })
    assert.equal(run2.ok, true)
    assert.equal(run2.loggableChanges, 0)

    // Cycle 3: board-http recovers -> logs recovery transition once!
    httpOk = true
    const run3 = await updateTargets(loaded.config, { skipUnchangedFailures: true, runner, fetchImpl, logger })
    assert.equal(run3.ok, true)
    assert.equal(run3.results.find((r) => r.name === "board-http")?.status, "current")
    assert.equal(run3.loggableChanges, 1)

    assert.equal(events.filter((e) => e === "wotter.health.degraded").length, 1)
    assert.equal(events.filter((e) => e === "wotter.health.recovered").length, 1)
  })

  it("deduplicates repeated unchanged deferred logs and schedules wotter.service self-restart after releasing flock", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(join(repo, "pkg-svc", "src"), { recursive: true })
    writeFileSync(join(repo, "pkg-svc", "src", "index.ts"), "export const s = 1\n")
    const desired = computePackageSourceIdentity(repo, "pkg-svc")!
    assert.ok(desired)

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: join(dir, "pending.json"),
        pollIntervalSeconds: 5,
        uiPort: 0,
        targets: [
          {
            name: "svc-busy",
            kind: "service",
            unit: "busy-unit",
            packageDir: "pkg-svc",
            busyCheck: { command: ["busy-check"], jsonEmptyArrayField: "jobs" },
            postRestartDelayMs: 0,
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const runner: CommandRunner = {
      async run() {
        return { exitCode: 0, stdout: JSON.stringify({ jobs: ["active-job"] }), stderr: "" }
      },
    }
    const inspectDeps = {
      readUnitPid: () => ({ active: true, pid: 777 }),
      readLoadedBuild: () => ({
        entry: "/fake/cli.js",
        buildDir: "/fake",
        identity: "stale00000000000",
        startedAt: 1000,
        builtAt: 900,
        replacedAfterStart: false,
      }),
    }
    const events: string[] = []
    const logger = createLogger({
      name: "wotter-self-test",
      logDir,
      console: false,
      sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
    })

    let cycleCount = 0
    let restartTriggered = false
    let lockWasFreeAtRestart = false
    const cycles = await serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 4,
      runUpdate: (cfg, opts) => {
        cycleCount += 1
        return updateTargets(cfg, { ...opts, runner, inspectDeps })
      },
      sleep: async () => {},
      checkSelfReplaced: () => cycleCount === 2,
      triggerSelfRestart: async () => {
        restartTriggered = true
        // Prove the single-flight flock lock was already released before self-restart is scheduled.
        const probeLock = acquireSingleFlightLock(stateDir)
        lockWasFreeAtRestart = probeLock !== null
        probeLock?.release()
      },
    })

    assert.equal(cycles, 2)
    assert.equal(restartTriggered, true)
    assert.equal(lockWasFreeAtRestart, true)

    // Even though 2 cycles saw the exact same deferred service, it was logged only ONCE.
    assert.equal(events.filter((e) => e === "wotter.target.deferred").length, 1)
    assert.equal(events.filter((e) => e === "wotter.serve.self_restart").length, 1)
  })

  it("requires 2 consecutive failed serve cycles before emitting wotter.health.degraded, staying silent on single-cycle blips", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(repo, { recursive: true })

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pollIntervalSeconds: 5,
        uiPort: 0,
        targets: [
          {
            name: "board-blip",
            kind: "health-check",
            healthCheck: { url: "https://blip.example/health", expectStatus: 200, timeoutMs: 200 },
          },
          {
            name: "board-outage",
            kind: "health-check",
            healthCheck: { url: "https://outage.example/health", expectStatus: 200, timeoutMs: 200 },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let cycle = 0
    const fetchCounts: Record<string, number> = {}
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      fetchCounts[url] = (fetchCounts[url] ?? 0) + 1
      if (url.includes("blip.example")) {
        // Fails only on cycle 1, recovers on cycle 2+: must never log degraded or recovered.
        if (cycle === 1) throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
        return new Response("ok", { status: 200 })
      }
      // Outage fails on cycles 1 and 2, then recovers on cycle 3.
      if (cycle <= 2) throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
      return new Response("ok", { status: 200 })
    }

    const transitions: Array<{ event: string; target: string }> = []
    const logger = createLogger({
      name: "wotter-hysteresis-test",
      logDir,
      console: false,
      sinks: [
        {
          write: (e) => {
            if (
              (e.event === "wotter.health.degraded" || e.event === "wotter.health.recovered") &&
              typeof e.fields?.target === "string"
            ) {
              transitions.push({ event: e.event, target: e.fields.target })
            }
          },
        },
      ],
    })

    const cycles = await serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 3,
      runUpdate: (cfg, opts) => {
        cycle += 1
        return updateTargets(cfg, { ...opts, fetchImpl })
      },
      sleep: async () => {},
      checkSelfReplaced: () => false,
    })

    assert.equal(cycles, 3)
    assert.equal(fetchCounts["https://blip.example/health"], 3, "single-attempt per cycle (no blocking inline retries)")
    assert.equal(fetchCounts["https://outage.example/health"], 3, "single-attempt per cycle (no blocking inline retries)")
    assert.deepEqual(transitions, [
      { event: "wotter.health.degraded", target: "board-outage" },
      { event: "wotter.health.recovered", target: "board-outage" },
    ])
  })

  it("reports an explicit timeout reason when a command health-check exceeds timeoutMs", async () => {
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
          {
            name: "slow-cmd",
            kind: "health-check",
            healthCheck: { command: [process.execPath, "-e", "setTimeout(() => {}, 5000)"], timeoutMs: 80 },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const probed = await probeHealthTargets(loaded.config, inspectTargets(loaded.config))
    const slow = probed.find((s) => s.name === "slow-cmd")
    assert.equal(slow?.status, "failed")
    assert.match(slow?.reason ?? "", /health command timed out after 80ms/)
  })

  it("refuses health-check targets without a valid healthCheck block or non-boolean required flag", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo, { recursive: true })

    const missingHcPath = join(dir, "bad-hc.json")
    writeFileSync(
      missingHcPath,
      JSON.stringify({ repoRoot: repo, targets: [{ name: "board-bad", kind: "health-check" }] }),
    )
    assert.equal(loadConfig(missingHcPath).ok, false)

    const badRequiredPath = join(dir, "bad-req.json")
    writeFileSync(
      badRequiredPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [{ name: "svc-bad", kind: "service", unit: "foo", required: "yes" }],
      }),
    )
    assert.equal(loadConfig(badRequiredPath).ok, false)
  })
})
