import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { readWotterState, writeWotterState } from "../src/state-lock.js"
import { updateServiceTarget } from "../src/update-service.js"
import { updateTargets } from "../src/update-targets.js"

/**
 * SRQ-WOT-001, SRQ-WOT-002: idle fallback restart when OpenCode fails to load the Cmoniq plugin
 * after a reload, direct pre-restart busy check, one-shot guard per desired identity, shown
 * busy-deferral wait in `wotter status` (text and `--json`), and read-only `wotter status`.
 */

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const PLUGIN = "/cfg/plugins/cmoniq-ide-adapter.js"
const saved = { PATH: process.env.PATH, XDG_DATA_HOME: process.env.XDG_DATA_HOME, WAIT: process.env.WOTTER_PLUGIN_WAIT_MS }
const tempDirs: string[] = []

afterEach(() => {
  process.env.PATH = saved.PATH
  for (const [name, value] of [["XDG_DATA_HOME", saved.XDG_DATA_HOME], ["WOTTER_PLUGIN_WAIT_MS", saved.WAIT]] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const plugin = (state: object, path = PLUGIN) => ({ source: { type: "local", path }, features: { server: true }, state })
const BUILTIN = { id: "core", source: { type: "builtin" }, features: {}, state: { status: "active" } }
const FAILED_PLUGIN = [BUILTIN, plugin({ status: "failed", error: "Plugin failed to load", ref: "err_1" })]
const ACTIVE_PLUGIN = [BUILTIN, plugin({ status: "active" })]

interface FakeOpencodeSpec {
  /** Sequence of responses to `opencode api get /api/session/active`; last entry repeats. */
  readonly activeResponses: readonly (Record<string, unknown> | "error" | "bad-json")[]
  /** Sequence of responses to `opencode api get /api/plugin`; last entry repeats. */
  readonly pluginResponses: readonly unknown[]
  /** Optional opencode.log content for failure cause extraction. */
  readonly log?: string
}

/** Create an isolated workstation-like fixture using the real `opencode` target from workstation.json. */
function createOpencodeMachine(spec: FakeOpencodeSpec) {
  const dir = mkdtempSync(join(tmpdir(), "wotter-fallback-"))
  tempDirs.push(dir)
  const bin = join(dir, "bin")
  const repo = join(dir, "repo")
  const stateDir = join(dir, "state")
  const pendingFile = join(dir, "pending-refresh.json")
  const callsFile = join(dir, "calls.jsonl")
  const stateFile = join(dir, "fake-state.json")

  mkdirSync(bin, { recursive: true })
  mkdirSync(join(repo, "cfg"), { recursive: true })
  mkdirSync(join(dir, "data", "opencode", "log"), { recursive: true })
  writeFileSync(join(dir, "data", "opencode", "log", "opencode.log"), spec.log ?? "")
  writeFileSync(join(repo, "cfg", "opencode.json"), '{"v":1}\n')
  cpSync(join(PACKAGE, "scripts"), join(repo, "08_devOps_projects", "wotter", "scripts"), { recursive: true })
  writeFileSync(
    stateFile,
    JSON.stringify({
      activeIdx: 0,
      pluginIdx: 0,
      activeResponses: spec.activeResponses,
      pluginResponses: spec.pluginResponses,
    }),
  )

  const fakeBin = join(bin, "opencode")
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
const fs = require("node:fs")
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + "\\n")
const statePath = ${JSON.stringify(stateFile)}
const st = JSON.parse(fs.readFileSync(statePath, "utf8"))
if (args.includes("/api/session/active")) {
  const res = st.activeResponses[Math.min(st.activeIdx, st.activeResponses.length - 1)]
  st.activeIdx += 1
  fs.writeFileSync(statePath, JSON.stringify(st))
  if (res === "error") { console.error("connection refused"); process.exit(1) }
  if (res === "bad-json") { console.log("not-json"); process.exit(0) }
  console.log(JSON.stringify({ data: res }))
  process.exit(0)
}
if (args.includes("/api/plugin")) {
  const res = st.pluginResponses[Math.min(st.pluginIdx, st.pluginResponses.length - 1)]
  st.pluginIdx += 1
  fs.writeFileSync(statePath, JSON.stringify(st))
  if (res === null) { console.error("no server"); process.exit(1) }
  console.log(JSON.stringify({ location: { directory: "/" }, data: res }))
  process.exit(0)
}
process.exit(0)
`,
  )
  chmodSync(fakeBin, 0o755)
  process.env.PATH = `${bin}${delimiter}${saved.PATH}`
  process.env.XDG_DATA_HOME = join(dir, "data")
  process.env.WOTTER_PLUGIN_WAIT_MS = "2000"

  const monorepoCfg = resolve(PACKAGE, "../../02_configs/wotter/workstation.json")
  const fallbackOpencode: Record<string, unknown> = {
    busyCheck: { command: ["opencode", "api", "get", "/api/session/active"], jsonEmptyObjectField: "data" },
    refreshCommand: ["opencode", "api", "location.reload"],
    fallbackRestartCommand: ["opencode", "service", "restart"],
    healthCheck: { command: ["node", "08_devOps_projects/wotter/scripts/check_opencode_plugin.mjs", "cmoniq-ide-adapter.js"], timeoutMs: 25000 },
  }
  const opencodeEntry = existsSync(monorepoCfg)
    ? (JSON.parse(readFileSync(monorepoCfg, "utf8")) as { targets: Record<string, unknown>[] }).targets.find(
        ({ name }) => name === "opencode",
      )!
    : fallbackOpencode
  assert.ok(opencodeEntry, "opencode target must exist in workstation config")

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
          busyCheck: opencodeEntry.busyCheck,
          refreshCommand: opencodeEntry.refreshCommand,
          ...(opencodeEntry.fallbackRestartCommand !== undefined
            ? { fallbackRestartCommand: opencodeEntry.fallbackRestartCommand }
            : {}),
          healthCheck: opencodeEntry.healthCheck,
        },
      ],
    }),
  )
  const loaded = loadConfig(cfgPath)
  assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.reason)

  const readCalls = (): string[] =>
    existsSync(callsFile)
      ? readFileSync(callsFile, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as string[]).join(" "))
      : []

  return {
    dir,
    repo,
    cfgPath,
    stateDir,
    pendingFile,
    config: loaded.config,
    readCalls,
    setResponses(next: Partial<Pick<FakeOpencodeSpec, "activeResponses" | "pluginResponses">>) {
      const st = JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>
      if (next.activeResponses) {
        st.activeResponses = next.activeResponses
        st.activeIdx = 0
      }
      if (next.pluginResponses) {
        st.pluginResponses = next.pluginResponses
        st.pluginIdx = 0
      }
      writeFileSync(stateFile, JSON.stringify(st))
    },
  }
}

describe("SRQ-WOT-001, SRQ-WOT-002: idle fallback restart on plugin failure and shown deferral wait (WF-WOT-04)", () => {
  it("restarts idle OpenCode once when the plugin fails after reload, re-checks the plugin, and reports current", async () => {
    const m = createOpencodeMachine({
      activeResponses: [{}, {}],
      // First check after reload fails; after restart plugin list is briefly empty then active.
      pluginResponses: [FAILED_PLUGIN, [], ACTIVE_PLUGIN],
    })

    const summary = await updateTargets(m.config)
    assert.equal(summary.ok, true)
    const res = summary.results.find((r) => r.name === "opencode")!
    assert.equal(res.status, "current")
    assert.equal(res.action, "updated")

    const calls = m.readCalls()
    const restarts = calls.filter((c) => c === "service restart")
    assert.equal(restarts.length, 1, `expected exactly 1 restart, calls=${JSON.stringify(calls)}`)

    // Active sessions must be read before reload AND again directly before restart.
    const reloadIdx = calls.indexOf("api location.reload")
    const restartIdx = calls.indexOf("service restart")
    assert.ok(reloadIdx >= 0 && restartIdx > reloadIdx)
    const preRestartBusyChecks = calls
      .slice(reloadIdx + 1, restartIdx)
      .filter((c) => c === "api get /api/session/active")
    assert.equal(preRestartBusyChecks.length, 1, `expected busy check directly before restart, calls=${JSON.stringify(calls)}`)

    const status = inspectTargets(m.config).find((s) => s.name === "opencode")!
    assert.equal(status.status, "current")
  })

  it("does not restart OpenCode when a session becomes active directly before the restart", async () => {
    const m = createOpencodeMachine({
      // Idle before reload, then an active session appears right before fallback restart.
      activeResponses: [{}, { ses_mid_flight: { type: "running" } }],
      pluginResponses: [FAILED_PLUGIN],
    })

    const summary = await updateTargets(m.config)
    const res = summary.results.find((r) => r.name === "opencode")!
    assert.equal(res.status, "deferred")
    assert.match(res.reason, /ses_mid_flight/)

    const calls = m.readCalls()
    assert.equal(calls.filter((c) => c === "service restart").length, 0, "must not restart with active session")
    assert.equal(
      calls.filter((c) => c === "api get /api/session/active").length,
      2,
      "must re-read active sessions directly before restart",
    )
  })

  it("does not restart OpenCode when the active-session list cannot be read directly before the restart", async () => {
    for (const badResponse of ["error", "bad-json"] as const) {
      const m = createOpencodeMachine({
        activeResponses: [{}, badResponse],
        pluginResponses: [FAILED_PLUGIN],
      })

      const summary = await updateTargets(m.config)
      const res = summary.results.find((r) => r.name === "opencode")!
      assert.equal(res.status, "failed")
      assert.match(res.reason, /busy check could not be read/)
      const calls = m.readCalls()
      assert.equal(
        calls.filter((c) => c === "service restart").length,
        0,
        `must not restart when busy check returns ${badResponse}`,
      )
      assert.equal(
        calls.filter((c) => c === "api get /api/session/active").length,
        2,
        `must re-read active sessions directly before restart (${badResponse})`,
      )
    }
  })

  it("reports failed with the cause when the plugin still fails after restart and does not restart again for the same desired identity", async () => {
    const cause = "SyntaxError: Export named 'brokenHelper' not found."
    const log = `level=WARN message="failed to load plugin" target=${PLUGIN} ref=err_1 cause="Cause([Die(${cause})])"\n`
    const m = createOpencodeMachine({
      activeResponses: [{}],
      pluginResponses: [FAILED_PLUGIN],
      log,
    })

    const first = await updateTargets(m.config)
    assert.equal(first.ok, false)
    const r1 = first.results.find((r) => r.name === "opencode")!
    assert.equal(r1.status, "failed")
    assert.match(r1.reason, /brokenHelper/)
    assert.equal(m.readCalls().filter((c) => c === "service restart").length, 1)

    // A second update for the SAME desired identity must not restart OpenCode again.
    const second = await updateTargets(m.config)
    assert.equal(second.ok, false)
    const r2 = second.results.find((r) => r.name === "opencode")!
    assert.equal(r2.status, "failed")
    assert.match(r2.reason, /brokenHelper/)
    assert.equal(m.readCalls().filter((c) => c === "service restart").length, 1, "must not restart again for same desired identity")

    // Once the watched config changes (new desired identity) and the plugin loads after restart, one restart recovers it.
    writeFileSync(join(m.repo, "cfg", "opencode.json"), '{"v":2}\n')
    m.setResponses({ pluginResponses: [FAILED_PLUGIN, ACTIVE_PLUGIN] })
    const third = await updateTargets(m.config)
    assert.equal(third.ok, true)
    assert.equal(third.results.find((r) => r.name === "opencode")?.status, "current")
    assert.equal(m.readCalls().filter((c) => c === "service restart").length, 2)
  })

  it("shows since when a refresh waits and which session holds it up in wotter status text and --json without mutating or restarting", async () => {
    const t0 = Date.parse("2026-12-22T15:51:00.000Z")
    const t1 = Date.parse("2026-12-26T13:09:40.000Z")
    let now = t0

    const m = createOpencodeMachine({
      activeResponses: [{ ses_stalled_4f55e1: { type: "running" } }],
      pluginResponses: [FAILED_PLUGIN],
    })

    // First busy deferral records `since = t0` and blocker `ses_stalled_4f55e1`.
    const d1 = await updateTargets(m.config, { nowMs: () => now })
    assert.equal(d1.ok, true)
    assert.equal(d1.results.find((r) => r.name === "opencode")?.status, "deferred")

    // Second deferral days later preserves original `since = t0`.
    now = t1
    const d2 = await updateTargets(m.config, { nowMs: () => now })
    assert.equal(d2.results.find((r) => r.name === "opencode")?.status, "deferred")

    const callsBeforeStatus = m.readCalls().length
    const pendingBeforeStatus = readFileSync(m.pendingFile, "utf8")

    // Text output shows both wait timestamp and blocking session.
    let textOut = ""
    const textCode = await runCli(["status", "--config", m.cfgPath, "opencode"], {
      io: { out: (t) => { textOut += t }, err: () => {} },
    })
    assert.equal(textCode, 0)
    assert.match(textOut, /^deferred\s+service\s+opencode/)
    assert.match(textOut, /2026-12-22T15:51:00\.000Z/)
    assert.match(textOut, /ses_stalled_4f55e1/)

    // JSON output exposes structured deferredSince and deferredBy alongside reason.
    let jsonOut = ""
    const jsonCode = await runCli(["status", "--config", m.cfgPath, "--json", "opencode"], {
      io: { out: (t) => { jsonOut += t }, err: () => {} },
    })
    assert.equal(jsonCode, 0)
    const parsed = JSON.parse(jsonOut) as {
      targets: { name: string; status: string; reason: string; deferredSince?: string; deferredBy?: string[] }[]
    }
    const target = parsed.targets[0]!
    assert.equal(target.status, "deferred")
    assert.equal(target.deferredSince, "2026-12-22T15:51:00.000Z")
    assert.deepEqual(target.deferredBy, ["ses_stalled_4f55e1"])
    assert.match(target.reason, /2026-12-22T15:51:00\.000Z/)
    assert.match(target.reason, /ses_stalled_4f55e1/)

    // `wotter status` never restarts or reloads a service and never mutates persisted state.
    assert.equal(m.readCalls().length, callsBeforeStatus, "wotter status must not invoke opencode")
    assert.equal(readFileSync(m.pendingFile, "utf8"), pendingBeforeStatus)

    // Once active sessions clear and refresh succeeds, deferral metadata is cleared from status.
    m.setResponses({ activeResponses: [{}], pluginResponses: [ACTIVE_PLUGIN] })
    const recovered = await updateTargets(m.config, { nowMs: () => t1 + 1000 })
    assert.equal(recovered.ok, true)
    assert.equal(existsSync(m.pendingFile), false)
    const afterStatus = inspectTargets(m.config).find((s) => s.name === "opencode")!
    assert.equal(afterStatus.status, "current")
    assert.equal(afterStatus.deferredSince, undefined)
    assert.equal(afterStatus.deferredBy, undefined)
  })

  it("never restarts or mutates services during wotter status when outdated or failed", async () => {
    const m = createOpencodeMachine({
      activeResponses: [{}],
      pluginResponses: [FAILED_PLUGIN],
    })

    // Outdated state: wotter status must not call opencode or write state.
    let out = ""
    assert.equal(
      await runCli(["status", "--config", m.cfgPath, "opencode"], { io: { out: (t) => { out += t }, err: () => {} } }),
      0,
    )
    assert.match(out, /^outdated\s+service\s+opencode/)
    assert.equal(m.readCalls().length, 0, "wotter status on outdated service must not invoke opencode")
    assert.equal(existsSync(join(m.stateDir, "state.json")), false)

    // Failed state (after reload + one-shot fallback restart failed): wotter status must still never restart.
    await updateTargets(m.config)
    const callsAfterUpdate = m.readCalls().length
    const stateBeforeStatus = readFileSync(join(m.stateDir, "state.json"), "utf8")
    let failedOut = ""
    assert.equal(
      await runCli(["status", "--config", m.cfgPath, "opencode"], {
        io: { out: (t) => { failedOut += t }, err: () => {} },
      }),
      0,
    )
    assert.match(failedOut, /^failed\s+service\s+opencode/)
    assert.equal(m.readCalls().length, callsAfterUpdate, "wotter status on failed service must not invoke opencode")
    assert.equal(readFileSync(join(m.stateDir, "state.json"), "utf8"), stateBeforeStatus)
  })

  it("refuses invalid fallbackRestartCommand configurations loudly (SRQ-WOT-004)", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotter-fallback-cfg-"))
    tempDirs.push(dir)
    const writeCfg = (target: Record<string, unknown>) => {
      const p = join(dir, "cfg.json")
      writeFileSync(p, JSON.stringify({ repoRoot: dir, targets: [target] }))
      return loadConfig(p)
    }

    // Missing busyCheck -> refused.
    const noBusy = writeCfg({
      name: "svc",
      kind: "service",
      refreshCommand: ["echo", "reload"],
      fallbackRestartCommand: ["echo", "restart"],
      healthCheck: { command: ["true"] },
    })
    assert.equal(noBusy.ok, false)
    assert.match(noBusy.reason, /busyCheck.*healthCheck/)

    // Missing healthCheck -> refused.
    const noHealth = writeCfg({
      name: "svc",
      kind: "service",
      refreshCommand: ["echo", "reload"],
      fallbackRestartCommand: ["echo", "restart"],
      busyCheck: { exitNonZeroWhenBusyCommand: ["true"] },
    })
    assert.equal(noHealth.ok, false)
    assert.match(noHealth.reason, /busyCheck.*healthCheck/)

    // Paired with unit instead of refreshCommand -> refused.
    const withUnit = writeCfg({
      name: "svc",
      kind: "service",
      unit: "demo",
      fallbackRestartCommand: ["echo", "restart"],
      busyCheck: { checkUnitChildren: true },
      healthCheck: { command: ["true"] },
    })
    assert.equal(withUnit.ok, false)
    assert.match(withUnit.reason, /refreshCommand/)
  })

  it("clears fallbackRestartedIdentity on manual recovery and preserves fallbackRestarted when packageDir build check fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotter-fallback-state-"))
    tempDirs.push(dir)
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    mkdirSync(join(repo, "pkg", "src"), { recursive: true })
    writeFileSync(join(repo, "pkg", "src", "index.ts"), "export const a = 1\n")
    writeFileSync(join(repo, "addr.json"), JSON.stringify({ pid: 4242 }))

    const cfgPath = join(dir, "cfg.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          {
            name: "svc-pkg",
            kind: "service",
            packageDir: "pkg",
            pidAddressFile: "addr.json",
            refreshCommand: ["fake-reload"],
            fallbackRestartCommand: ["fake-restart"],
            busyCheck: { exitNonZeroWhenBusyCommand: ["fake-idle"] },
            healthCheck: { command: ["fake-health"] },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return
    const svc = loaded.config.targets[0]!
    assert.equal(svc.kind, "service")
    if (svc.kind !== "service") return

    // 1. Reload health check fails -> fallback restart + health check succeed -> loaded build check fails:
    //    fallbackRestarted must STILL be true so the next run does not restart in a loop.
    let healthCalls = 0
    const outcome = await updateServiceTarget(
      svc,
      "desired-build-1",
      loaded.config,
      {
        run: async (cmd) => {
          if (cmd[0] === "fake-health") {
            healthCalls += 1
            return { exitCode: healthCalls === 1 ? 1 : 0, stdout: "", stderr: healthCalls === 1 ? "unhealthy" : "" }
          }
          return { exitCode: 0, stdout: "", stderr: "" }
        },
      },
      {
        readLoadedBuild: () => ({
          entry: "/fake/cli.js",
          buildDir: "/fake",
          identity: "stale-old-build",
          startedAt: 100,
          builtAt: 90,
          replacedAfterStart: false,
        }),
      },
      undefined,
      "desired-build-1",
    )
    assert.equal(outcome.status, "failed")
    assert.equal(outcome.fallbackRestarted, true)
    assert.match(outcome.reason, /did not load expected build/)

    // 2. When a service manually transitions back to current, updateTargets clears stale fallbackRestartedIdentity.
    const desired = inspectTargets(loaded.config, {
      deps: {
        readLoadedBuild: () => ({
          entry: "/fake/cli.js",
          buildDir: "/fake",
          identity: "ignored",
          startedAt: 100,
          builtAt: 90,
          replacedAfterStart: false,
        }),
      },
    })[0]!.desiredIdentity!
    writeWotterState(stateDir, {
      appliedIdentity: {},
      failures: {},
      fallbackRestartedIdentity: { "svc-pkg": desired },
    })
    const recovered = await updateTargets(loaded.config, {
      inspectDeps: {
        readLoadedBuild: () => ({
          entry: "/fake/cli.js",
          buildDir: "/fake",
          identity: desired,
          startedAt: 100,
          builtAt: 90,
          replacedAfterStart: false,
        }),
      },
    })
    assert.equal(recovered.ok, true)
    assert.equal(recovered.results[0]?.action, "unchanged")
    assert.equal(readWotterState(stateDir).fallbackRestartedIdentity?.["svc-pkg"], undefined)
  })
})
