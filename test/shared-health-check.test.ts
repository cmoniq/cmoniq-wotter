import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { serveLoop } from "../src/serve.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-shared-health-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** Reserve and immediately release an ephemeral loopback port for deterministic HTTP tests. */
async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.listen(0, UI_BIND_HOST, () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
    srv.once("error", reject)
  })
}

interface StatusResponse {
  checkedAt: string
  targets: Array<{ name: string; kind: string; status: string; reason: string }>
}

/** Command name standing in for `rattorney worktree clean --fail-on-attention --json`. */
const WORKTREE_PROBE_CMD = "fake-worktree-clean"

describe("SRQ-WOT-003 / SRQ-WOT-005 / SRQ-WOT-006: shared health checks across update cycle and dashboard", () => {
  it("shares one health check run between the update cycle and the dashboard, and checks at once on forced refresh", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const cfgPath = join(dir, "wotter.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mode: "user",
        pollIntervalSeconds: 60,
        uiPort: port,
        proxyPort: 0,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "worktrees-attention",
            kind: "health-check",
            healthCheck: {
              command: [WORKTREE_PROBE_CMD, "--fail-on-attention", "--json"],
              timeoutMs: 2000,
            },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    let healthOk = true
    let probeRuns = 0
    const runner: CommandRunner = {
      async run(command) {
        if (command[0] === WORKTREE_PROBE_CMD) {
          probeRuns += 1
          return healthOk
            ? { exitCode: 0, stdout: JSON.stringify({ needsAttention: [] }), stderr: "" }
            : { exitCode: 1, stdout: JSON.stringify({ needsAttention: ["stale-wt"] }), stderr: "1 worktree needs attention" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const logger = createLogger({ name: "wotter-shared-health-test", logDir: join(dir, "logs"), console: false })
    let uiPort = port

    const fetchStatus = async (refresh = false): Promise<StatusResponse> => {
      const url = `http://127.0.0.1:${uiPort}/api/status${refresh ? "?refresh=1" : ""}`
      const res = await fetch(url)
      assert.equal(res.status, 200)
      return (await res.json()) as StatusResponse
    }

    const cycles = await serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 2,
      runUpdate: (cfg, opts) => updateTargets(cfg, { ...opts, runner }),
      startUi: async (opts) => {
        const srv = await startStatusUiServer({ ...opts, runner, registerUi: false })
        if (srv) uiPort = srv.port
        return srv
      },
      checkSelfReplaced: () => false,
      sleep: async () => {
        // After Cycle 1 finishes and before Cycle 2 starts:
        // 1. Only the single update-cycle run should have executed (no duplicate UI startup probe).
        assert.equal(probeRuns, 1, "Cycle 1 + UI startup must run the health check exactly once")

        // 2. Multiple passive dashboard polls share Cycle 1's result with zero additional runs.
        const poll1 = await fetchStatus(false)
        assert.equal(poll1.targets.find((t) => t.name === "worktrees-attention")?.status, "current")
        const poll2 = await fetchStatus(false)
        assert.equal(poll2.targets.find((t) => t.name === "worktrees-attention")?.status, "current")
        assert.equal(probeRuns, 1, "passive dashboard polls must reuse the update cycle health result")

        // 3. Underlying health degrades; forced refresh (?refresh=1) checks at once and surfaces the failure.
        healthOk = false
        const forced = await fetchStatus(true)
        assert.equal(probeRuns, 2, "forced refresh (?refresh=1) must execute the health check immediately")
        assert.equal(forced.targets.find((t) => t.name === "worktrees-attention")?.status, "failed")

        // 4. Subsequent passive dashboard poll reuses the forced refresh result without another run.
        const afterForced = await fetchStatus(false)
        assert.equal(afterForced.targets.find((t) => t.name === "worktrees-attention")?.status, "failed")
        assert.equal(probeRuns, 2, "passive poll after forced refresh must reuse the cached result")

        // 5. Underlying health recovers before Cycle 2 starts.
        healthOk = true
      },
    })

    assert.equal(cycles, 2)
    assert.equal(probeRuns, 3, "Cycle 2 must run the health check once more (total: Cycle 1 + forced refresh + Cycle 2)")
  })

  it("updates the dashboard from Cycle 2 without running a second health check and coalesces concurrent in-flight probes", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const cfgPath = join(dir, "wotter-cycle2.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mode: "user",
        pollIntervalSeconds: 60,
        uiPort: port,
        proxyPort: 0,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "worktrees-attention",
            kind: "health-check",
            healthCheck: {
              command: [WORKTREE_PROBE_CMD, "--fail-on-attention", "--json"],
              timeoutMs: 2000,
            },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    let probeRuns = 0
    let healthOk = true
    let releaseFirstProbe!: () => void
    const firstProbeStarted = new Promise<void>((resolve) => {
      releaseFirstProbe = resolve
    })
    let finishFirstProbe!: () => void
    const holdFirstProbe = new Promise<void>((resolve) => {
      finishFirstProbe = resolve
    })

    const runner: CommandRunner = {
      async run(command) {
        if (command[0] === WORKTREE_PROBE_CMD) {
          probeRuns += 1
          if (probeRuns === 1) {
            releaseFirstProbe()
            await holdFirstProbe
          }
          return healthOk
            ? { exitCode: 0, stdout: "{}", stderr: "" }
            : { exitCode: 1, stdout: "{}", stderr: "needs attention" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const logger = createLogger({ name: "wotter-coalesce-test", logDir: join(dir, "logs"), console: false })
    let uiPort = port
    let concurrentStatusPromise: Promise<StatusResponse> | null = null
    let sleepCount = 0

    const fetchStatus = async (refresh = false): Promise<StatusResponse> => {
      const res = await fetch(`http://127.0.0.1:${uiPort}/api/status${refresh ? "?refresh=1" : ""}`)
      assert.equal(res.status, 200)
      return (await res.json()) as StatusResponse
    }

    const loopPromise = serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 3,
      runUpdate: (cfg, opts) => updateTargets(cfg, { ...opts, runner }),
      startUi: async (opts) => {
        const srv = await startStatusUiServer({ ...opts, runner, registerUi: false })
        if (srv) uiPort = srv.port
        return srv
      },
      checkSelfReplaced: () => false,
      sleep: async () => {
        sleepCount += 1
        if (sleepCount === 1) {
          // Concurrent poll from during Cycle 1 must have resolved with Cycle 1's single run.
          assert.ok(concurrentStatusPromise)
          const duringCycle1 = await concurrentStatusPromise
          assert.equal(duringCycle1.targets.find((t) => t.name === "worktrees-attention")?.status, "current")
          assert.equal(probeRuns, 1, "dashboard request arriving mid-probe must coalesce with the update cycle probe")
          healthOk = false
        } else if (sleepCount === 2) {
          // After Cycle 2 ran with healthOk=false, passive dashboard poll must reflect failed immediately with 0 extra runs.
          const afterCycle2 = await fetchStatus(false)
          assert.equal(afterCycle2.targets.find((t) => t.name === "worktrees-attention")?.status, "failed")
          assert.equal(probeRuns, 2, "dashboard must see Cycle 2 health change without running a second health check")
        }
      },
    })

    // Wait until Cycle 1 is actively running the health probe, then hit /api/status concurrently.
    await firstProbeStarted
    concurrentStatusPromise = fetchStatus(false)
    // Give the HTTP request time to reach the server while Cycle 1's probe is still in-flight.
    await new Promise((r) => setTimeout(r, 40))
    finishFirstProbe()

    const cycles = await loopPromise
    assert.equal(cycles, 3)
    assert.equal(probeRuns, 3)
  })

  it("avoids re-probing when a passive dashboard poll lands slightly past pollIntervalSeconds, and falls back after 2x interval", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const cfgPath = join(dir, "wotter-jitter.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mode: "user",
        pollIntervalSeconds: 60,
        uiPort: port,
        proxyPort: 0,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "worktrees-attention",
            kind: "health-check",
            healthCheck: {
              command: [WORKTREE_PROBE_CMD, "--fail-on-attention", "--json"],
              timeoutMs: 2000,
            },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    let clockMs = Date.parse("2026-12-29T12:00:00.000Z")
    let probeRuns = 0
    const runner: CommandRunner = {
      async run(command) {
        if (command[0] === WORKTREE_PROBE_CMD) {
          probeRuns += 1
          return { exitCode: 0, stdout: "{}", stderr: "" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const logger = createLogger({ name: "wotter-jitter-test", logDir: join(dir, "logs"), console: false })
    let uiPort = port

    const fetchStatus = async (): Promise<StatusResponse> => {
      const res = await fetch(`http://127.0.0.1:${uiPort}/api/status`)
      assert.equal(res.status, 200)
      return (await res.json()) as StatusResponse
    }

    await serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 2,
      nowMs: () => clockMs,
      runUpdate: (cfg, opts) => updateTargets(cfg, { ...opts, runner }),
      startUi: async (opts) => {
        const srv = await startStatusUiServer({ ...opts, runner, registerUi: false })
        if (srv) uiPort = srv.port
        return srv
      },
      checkSelfReplaced: () => false,
      sleep: async () => {
        assert.equal(probeRuns, 1)
        await fetchStatus()
        assert.equal(probeRuns, 1)

        // Advance past 1x pollIntervalSeconds (simulating cycle work + dashboard 15s tick jitter):
        // the outer UI cache triggers a background refresh, but the shared health cache still reuses Cycle 1's probe.
        clockMs += 68_000
        await fetchStatus()
        await new Promise((r) => setTimeout(r, 25))
        assert.equal(probeRuns, 1, "dashboard poll at +68s must still reuse Cycle 1's shared health result")

        // Advance past 2x pollIntervalSeconds without Cycle 2 running: safety-net expiry triggers one live probe.
        clockMs += 60_000
        await fetchStatus()
        await new Promise((r) => setTimeout(r, 25))
        assert.equal(probeRuns, 2, "dashboard poll past 2x pollIntervalSeconds must fall back to a live probe")
      },
    })

    // Cycle 2 then runs once more.
    assert.equal(probeRuns, 3)
  })
})
