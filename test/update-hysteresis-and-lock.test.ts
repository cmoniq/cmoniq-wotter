import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { serveLoop } from "../src/serve.js"
import { acquireSingleFlightLock } from "../src/state-lock.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
const servers: Server[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-hysteresis-lock-"))
  tempDirs.push(dir)
  return dir
}

async function startStubServer(handler: (reqPath: string) => number): Promise<string> {
  const server = createServer((req, res) => {
    const status = handler(req.url ?? "/")
    res.writeHead(status, { "content-type": "text/plain" })
    res.end(status === 200 ? "ok" : "fail")
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address()
  assert.ok(addr && typeof addr !== "string")
  return `http://127.0.0.1:${addr.port}`
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("CLI wotter update health-degrade hysteresis and serve lock-skip log level", () => {
  it("suppresses single-shot health-check blips in CLI wotter update and degrades only on 2 consecutive failures", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(repo, { recursive: true })

    let blipCalls = 0
    let outageCalls = 0
    const baseUrl = await startStubServer((path) => {
      if (path === "/blip") {
        blipCalls += 1
        return blipCalls === 1 ? 500 : 200
      }
      outageCalls += 1
      return outageCalls <= 2 ? 500 : 200
    })

    const cfgPath = join(dir, "wotter.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pollIntervalSeconds: 60,
        uiPort: 0,
        targets: [
          {
            name: "board-blip",
            kind: "health-check",
            healthCheck: { url: `${baseUrl}/blip`, expectStatus: 200, timeoutMs: 2000 },
          },
          {
            name: "board-outage",
            kind: "health-check",
            healthCheck: { url: `${baseUrl}/outage`, expectStatus: 200, timeoutMs: 2000 },
          },
        ],
      }),
    )

    const transitions: Array<{ level: string; event: string; target: string }> = []
    const logger = createLogger({
      name: "wotter-cli-hysteresis-test",
      logDir,
      console: false,
      sinks: [
        {
          write: (e) => {
            if (
              (e.event === "wotter.health.degraded" || e.event === "wotter.health.recovered") &&
              typeof e.fields?.target === "string"
            ) {
              transitions.push({ level: e.level, event: e.event, target: e.fields.target })
            }
          },
        },
      ],
    })
    const io = { out: () => {}, err: () => {} }

    // Run 1: both fail once -> hysteresis suppresses ERROR transitions for both.
    assert.equal(await runCli(["update", "--config", cfgPath], { io, logger }), 0)
    assert.deepEqual(transitions, [])

    // Run 2: blip recovers (never degraded), outage fails a 2nd time -> only outage degrades.
    assert.equal(await runCli(["update", "--config", cfgPath], { io, logger }), 0)
    assert.deepEqual(transitions, [{ level: "ERROR", event: "wotter.health.degraded", target: "board-outage" }])

    // Run 3: outage recovers -> logs recovery once.
    assert.equal(await runCli(["update", "--config", cfgPath], { io, logger }), 0)
    assert.deepEqual(transitions, [
      { level: "ERROR", event: "wotter.health.degraded", target: "board-outage" },
      { level: "INFO", event: "wotter.health.recovered", target: "board-outage" },
    ])
  })

  it("logs serve lock contention at INFO while direct updateTargets still logs WARN", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(repo, { recursive: true })

    const cfgPath = join(dir, "wotter.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({ mode: "user", repoRoot: repo, stateDir, pollIntervalSeconds: 60, uiPort: 0, targets: [] }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const serveRecords: Array<{ level: string; event?: string }> = []
    const serveLogger = createLogger({
      name: "wotter-serve-lock-test",
      logDir,
      console: false,
      sinks: [{ write: (e) => serveRecords.push({ level: e.level, event: e.event }) }],
    })

    const directRecords: Array<{ level: string; event?: string }> = []
    const directLogger = createLogger({
      name: "wotter-direct-lock-test",
      logDir,
      console: false,
      sinks: [{ write: (e) => directRecords.push({ level: e.level, event: e.event }) }],
    })

    const held = acquireSingleFlightLock(stateDir)
    assert.ok(held)
    try {
      await serveLoop({
        config: loaded.config,
        logger: serveLogger,
        maxCycles: 1,
        sleep: async () => {},
        checkSelfReplaced: () => false,
        startUi: async () => null,
      })

      const direct = await updateTargets(loaded.config, { logger: directLogger })
      assert.equal(direct.lockedOut, true)
    } finally {
      held.release()
    }

    assert.deepEqual(
      serveRecords.filter((r) => r.event === "wotter.update.locked" || r.event === "wotter.serve.cycle_locked"),
      [
        { level: "INFO", event: "wotter.update.locked" },
        { level: "INFO", event: "wotter.serve.cycle_locked" },
      ],
    )
    assert.equal(
      serveRecords.some((r) => r.level === "WARN" || r.level === "ERROR"),
      false,
      `expected zero WARN/ERROR during serve lock skip, got ${JSON.stringify(serveRecords)}`,
    )
    assert.deepEqual(
      directRecords.filter((r) => r.event === "wotter.update.locked"),
      [{ level: "WARN", event: "wotter.update.locked" }],
    )
  })
})
