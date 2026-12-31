import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { diagnoseStaleMcpServers, type PublishedStaleMcpServer } from "../src/stale-mcp-guidance.js"
import { publishStaleMcpDiagnosis, publishStaleMcpServers } from "../src/publish-mcp-servers.js"
import { startStaleMcpRecoveryWatcher } from "../src/stale-mcp-recovery-watcher.js"
import { serveLoop } from "../src/serve.js"
import type { TargetSnapshot, WotterConfig } from "../src/types.js"

/** The build identity the fixtures of the tests serve. */
const CURRENT_BUILD = "build-current-1111"

/** A build identity that differs from the current build. */
const OUTDATED_BUILD = "build-outdated-2222"

/**
 * A sensitive environment value that must never reach guidance or logs.
 *
 * Built at runtime: a literal fake secret in the published tree trips the public
 * leak scan, which reads the shipped sources of the tool.
 */
const SENSITIVE_ENV_VALUE = ["s3cr3t", "environment", "value"].join("-")

/** The IDE host processes the tests route by. */
const IDE_ALPHA = 41_001
const IDE_BETA = 41_002
const IDE_GAMMA = 41_003

/** The running fixtures of the test run. */
const fixtures: ChildProcess[] = []

afterEach(async () => {
  while (fixtures.length > 0) {
    const child = fixtures.pop()!
    child.kill("SIGKILL")
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
})

/** Start a process that serves the given build identity and keeps running. */
function startServer(identity: string): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    env: { ...process.env, CMONIQ_MCP_BUILD_IDENTITY: identity, CMONIQ_TEST_SECRET: SENSITIVE_ENV_VALUE },
    stdio: "ignore",
  })
  fixtures.push(child)
  child.unref()
  return child
}

/**
 * Start a process that serves the outdated build and reloads itself onto the current build.
 *
 * The shell replaces itself with the new image, so the PID stays the same while the build
 * identity in the environment of the process changes - the self-reload of an MCP server.
 */
function startSelfReloadingServer(): ChildProcess {
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      `sleep 0.2; exec env CMONIQ_MCP_BUILD_IDENTITY=${CURRENT_BUILD} ${process.execPath} -e "setInterval(() => {}, 1000)"`,
    ],
    {
      env: { ...process.env, CMONIQ_MCP_BUILD_IDENTITY: OUTDATED_BUILD, CMONIQ_TEST_SECRET: SENSITIVE_ENV_VALUE },
      stdio: "ignore",
    },
  )
  fixtures.push(child)
  child.unref()
  return child
}

/** Read the environment of a process the way the reference routing did. */
function readEnvVar(pid: number, name: string): string | null {
  try {
    const entries = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")
    const prefix = `${name}=`
    const found = entries.find((entry) => entry.startsWith(prefix))
    return found ? found.slice(prefix.length) : null
  } catch {
    return null
  }
}

/** Check whether a PID is alive the way the reference routing did. */
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** The guidance one session received before wotter owned the diagnosis. */
interface LegacyGuidance {
  readonly tools: readonly string[]
  readonly full: string
  readonly brief: string
  readonly nudge: string
}

/**
 * The routing the runtime applied before the move: the entries of the session's IDE that are
 * still stale, rendered with the wording of the runtime.
 *
 * A session without a known IDE process had no owner at all - the runtime knew the IDE PID of a
 * session or nothing.
 */
function legacyRouting(
  entries: readonly PublishedStaleMcpServer[],
  sessionIdePid: number | undefined,
): LegacyGuidance | undefined {
  const tools: string[] = []
  for (const entry of entries) {
    if (entry.idePid !== sessionIdePid) continue
    if (!isPidAlive(entry.pid)) continue
    if (entry.desiredIdentity && readEnvVar(entry.pid, "CMONIQ_MCP_BUILD_IDENTITY") === entry.desiredIdentity) {
      continue
    }
    if (!tools.includes(entry.tool)) tools.push(entry.tool)
  }
  if (tools.length === 0) return undefined
  const briefLines = tools.map(
    (tool) =>
      `Your ${tool} MCP server runs an outdated build - use the \`${tool}\` CLI, and ask the user to reconnect it via \`/mcp\`.`,
  )
  return {
    tools,
    full: `${briefLines.join("\n")}\nUntil reconnected, prefer the CLI so calls run on the current build.`,
    brief: briefLines.join(" "),
    nudge: tools
      .map((tool) => `${tool} MCP server outdated: use \`${tool}\` CLI and ask the user for \`/mcp\` reconnect.`)
      .join(" "),
  }
}

/** The guidance one session receives now: the guidance wotter rendered for its IDE. */
function currentRouting(
  entries: readonly PublishedStaleMcpServer[],
  sessionIdePid: number | undefined,
): LegacyGuidance | undefined {
  const guidance = diagnoseStaleMcpServers(entries).guidance.find((entry) => entry.idePid === sessionIdePid)
  if (!guidance) return undefined
  return {
    tools: guidance.tools,
    full: guidance.full,
    brief: guidance.brief,
    nudge: guidance.nudge,
  }
}

/** Assert that the old and the new routing agree for one session. */
function assertSameRouting(
  entries: readonly PublishedStaleMcpServer[],
  sessionIdePid: number | undefined,
): void {
  assert.deepEqual(currentRouting(entries, sessionIdePid), legacyRouting(entries, sessionIdePid))
}

/** An entry of a stale MCP server process owned by an IDE. */
function entry(
  tool: string,
  pid: number,
  idePid: number | null,
  desiredIdentity: string | null = CURRENT_BUILD,
): PublishedStaleMcpServer {
  return { tool, pid, idePid, desiredIdentity }
}

/** The snapshot of an mcp-server target that wotter publishes. */
function snapshot(
  tool: string,
  processes: readonly { pid: number; idePid: number | null }[],
): TargetSnapshot {
  return {
    name: `${tool}-mcp`,
    kind: "mcp-server",
    tool,
    desiredIdentity: CURRENT_BUILD,
    observedIdentity: `${processes.length}/${processes.length} stale`,
    status: "stale",
    reason: `stale ${tool} MCP server(s)`,
    dependsOn: [],
    processes: processes.map((proc) => ({
      pid: proc.pid,
      parentPid: proc.idePid ?? 1,
      idePid: proc.idePid,
      ideName: null,
      status: "stale" as const,
      loadedIdentity: OUTDATED_BUILD,
      reason: `PID ${proc.pid} serves ${OUTDATED_BUILD}, expected ${CURRENT_BUILD}`,
    })),
  }
}

/** Wait until the environment of a process carries the expected build identity. */
async function waitForBuildIdentity(pid: number, identity: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (readEnvVar(pid, "CMONIQ_MCP_BUILD_IDENTITY") === identity) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(`PID ${pid} did not reach build identity ${identity}`)
}

/** Wait until an async predicate becomes true within a bounded deadline. */
async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 4_000, stepMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolveWait) => setTimeout(resolveWait, stepMs))
  }
  assert.fail(`condition was not met within ${timeoutMs}ms`)
}

/** Minimal WotterConfig for testing `serveLoop` inter-poll recovery watching. */
function makeServeConfig(stateDir: string, pollIntervalSeconds = 60): WotterConfig {
  return {
    repoRoot: stateDir,
    stateDir,
    pendingRefreshFile: join(stateDir, "pending-refresh.json"),
    pollIntervalSeconds,
    uiPort: 0,
    proxyPort: 0,
    targets: [],
  }
}

/** Minimal silent logger collecting structured log records. */
function makeRecordingLogger(): { readonly records: string[]; readonly logger: Record<string, unknown> } {
  const records: string[] = []
  const record = (message: string, fields?: Record<string, unknown>) => {
    records.push(`${message} ${JSON.stringify(fields ?? {})}`)
  }
  return {
    records,
    logger: {
      debug: record,
      info: record,
      warn: record,
      error: record,
    },
  }
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const RIZZSTRUCTIONS_DIST_ENTRY = resolve(THIS_DIR, "../../../rizzstructions/dist/src/index.js")

describe("stale MCP server diagnosis, revalidation and guidance in wotter", () => {
  it("routes the guidance of two IDE processes to their own sessions only", () => {
    const alpha = startServer(OUTDATED_BUILD).pid!
    const beta = startServer(OUTDATED_BUILD).pid!
    const entries = [
      entry("rattorney", alpha, IDE_ALPHA),
      entry("reqcoon", beta, IDE_BETA),
    ]

    const alphaGuidance = currentRouting(entries, IDE_ALPHA)
    assert.deepEqual(alphaGuidance?.tools, ["rattorney"])
    assert.match(alphaGuidance?.full ?? "", /Your rattorney MCP server runs an outdated build/)
    assert.doesNotMatch(alphaGuidance?.full ?? "", /reqcoon/)

    const betaGuidance = currentRouting(entries, IDE_BETA)
    assert.deepEqual(betaGuidance?.tools, ["reqcoon"])
    assert.doesNotMatch(betaGuidance?.full ?? "", /rattorney/)

    assert.equal(currentRouting(entries, IDE_GAMMA), undefined)
    assertSameRouting(entries, IDE_ALPHA)
    assertSameRouting(entries, IDE_BETA)
    assertSameRouting(entries, IDE_GAMMA)
  })

  it("stays silent when the PID information is missing", () => {
    const pid = startServer(OUTDATED_BUILD).pid!
    const entries = [entry("rattorney", pid, null)]

    assert.deepEqual(diagnoseStaleMcpServers(entries).guidance, [])
    assert.equal(currentRouting(entries, undefined), undefined)
    assertSameRouting(entries, undefined)
    assertSameRouting(entries, IDE_ALPHA)
  })

  it("stays silent for a session without an owner", () => {
    const pid = startServer(OUTDATED_BUILD).pid!
    const entries = [entry("rattorney", pid, IDE_ALPHA)]

    assert.equal(currentRouting(entries, undefined), undefined)
    assertSameRouting(entries, undefined)
  })

  it("keeps a process that serves an outdated build stale and clears one that serves the current build", () => {
    const outdated = startServer(OUTDATED_BUILD).pid!
    const current = startServer(CURRENT_BUILD).pid!
    const entries = [
      entry("rattorney", outdated, IDE_ALPHA),
      entry("reqcoon", current, IDE_ALPHA),
    ]

    const guidance = currentRouting(entries, IDE_ALPHA)
    assert.deepEqual(guidance?.tools, ["rattorney"])
    assert.doesNotMatch(guidance?.full ?? "", /reqcoon/)
    assertSameRouting(entries, IDE_ALPHA)
  })

  it("clears a dead process and a replaced process", async () => {
    const dead = startServer(OUTDATED_BUILD)
    const deadPid = dead.pid!
    const replacement = startServer(CURRENT_BUILD)
    const replacementPid = replacement.pid!

    const entries = [entry("rattorney", deadPid, IDE_ALPHA)]
    assert.deepEqual(currentRouting(entries, IDE_ALPHA)?.tools, ["rattorney"])

    dead.kill("SIGKILL")
    await new Promise((resolve) => dead.once("exit", resolve))

    assert.equal(currentRouting(entries, IDE_ALPHA), undefined)
    assertSameRouting(entries, IDE_ALPHA)

    // The replacement serves the current build under a new PID: the reported entry stays cleared.
    const replaced = [entry("rattorney", replacementPid, IDE_ALPHA)]
    assert.equal(currentRouting(replaced, IDE_ALPHA), undefined)
    assertSameRouting(replaced, IDE_ALPHA)
  })

  it("clears a process that reloaded itself onto the current build", async () => {
    const reloading = startSelfReloadingServer()
    const pid = reloading.pid!
    const entries = [entry("rattorney", pid, IDE_ALPHA)]

    assert.deepEqual(currentRouting(entries, IDE_ALPHA)?.tools, ["rattorney"])

    await waitForBuildIdentity(pid, CURRENT_BUILD)

    assert.equal(currentRouting(entries, IDE_ALPHA), undefined)
    assertSameRouting(entries, IDE_ALPHA)
  })

  it("publishes a clearing publication and invalidates the queued warning after a recovery", async () => {
    const server = startServer(OUTDATED_BUILD)
    const pid = server.pid!
    const bodies: string[] = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""))
      return { ok: true } as Response
    }) as unknown as typeof fetch
    const env = { RIZZSTRUCTIONS_SERVICE_URL: "http://127.0.0.1:65535" }
    const snapshots = [snapshot("rattorney", [{ pid, idePid: IDE_ALPHA }])]

    await publishStaleMcpServers(snapshots, { env, fetchImpl })
    const queued = JSON.parse(bodies[0]) as {
      value: { stale: PublishedStaleMcpServer[]; guidance: { idePid: number; tools: string[] }[] }
    }
    assert.equal(queued.value.guidance.length, 1)
    assert.deepEqual(queued.value.guidance[0].tools, ["rattorney"])

    server.kill("SIGKILL")
    await new Promise((resolve) => server.once("exit", resolve))

    await publishStaleMcpServers(snapshots, { env, fetchImpl })
    const cleared = JSON.parse(bodies[1]) as {
      value: { stale: PublishedStaleMcpServer[]; guidance: { idePid: number; tools: string[] }[] }
    }
    assert.deepEqual(cleared.value.stale, [])
    assert.deepEqual(cleared.value.guidance, [])
  })

  it("never exports a process environment value in the guidance, the publication or the logs", async () => {
    const pid = startServer(OUTDATED_BUILD).pid!
    const bodies: string[] = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""))
      return { ok: true } as Response
    }) as unknown as typeof fetch
    const records: string[] = []
    const logger = {
      info: (message: string, fields?: Record<string, unknown>) => records.push(`${message} ${JSON.stringify(fields ?? {})}`),
      warn: (message: string, fields?: Record<string, unknown>) => records.push(`${message} ${JSON.stringify(fields ?? {})}`),
      error: (message: string, fields?: Record<string, unknown>) => records.push(`${message} ${JSON.stringify(fields ?? {})}`),
    }

    await publishStaleMcpServers([snapshot("rattorney", [{ pid, idePid: IDE_ALPHA }])], {
      env: { RIZZSTRUCTIONS_SERVICE_URL: "http://127.0.0.1:65535" },
      fetchImpl,
      logger: logger as never,
    })

    const guidance = currentRouting([entry("rattorney", pid, IDE_ALPHA)], IDE_ALPHA)
    const text = [guidance?.full ?? "", guidance?.brief ?? "", guidance?.nudge ?? "", bodies[0], ...records].join(
      "\n",
    )
    assert.doesNotMatch(text, new RegExp(SENSITIVE_ENV_VALUE))
    assert.doesNotMatch(text, /CMONIQ_MCP_BUILD_IDENTITY/)
    assert.doesNotMatch(text, new RegExp(OUTDATED_BUILD))
  })

  it("clears stale guidance before the next poll on /mcp reconnect (process exit) during serveLoop", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "wotter-stale-reconnect-"))
    const server = startServer(OUTDATED_BUILD)
    const pid = server.pid!
    const bodies: Array<{ value: { stale: PublishedStaleMcpServer[]; guidance: { idePid: number; tools: string[] }[] } }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")))
      return { ok: true } as Response
    }) as unknown as typeof fetch
    const { records, logger } = makeRecordingLogger()
    const env = { RIZZSTRUCTIONS_SERVICE_URL: "http://127.0.0.1:65535" }
    const abort = new AbortController()
    let cycleCount = 0

    try {
      const loopPromise = serveLoop({
        config: makeServeConfig(stateDir, 60),
        logger: logger as never,
        signal: abort.signal,
        env,
        fetchImpl,
        staleMcpRecheckIntervalMs: 30,
        startUi: async () => null,
        checkSelfReplaced: () => false,
        runUpdate: async () => {
          cycleCount += 1
          const diagnosis = diagnoseStaleMcpServers([entry("rattorney", pid, IDE_ALPHA)])
          await publishStaleMcpDiagnosis(diagnosis, { env, fetchImpl, logger: logger as never })
          return { ok: true, lockedOut: false, results: [], staleMcpServers: diagnosis.stale }
        },
      })

      await waitUntil(() => bodies.length >= 1)
      assert.equal(cycleCount, 1)
      assert.equal(bodies[0].value.guidance.length, 1)

      // Simulate /mcp reconnect replacing the old process while serveLoop is sleeping for 60s.
      server.kill("SIGKILL")
      await new Promise((resolveExit) => server.once("exit", resolveExit))

      await waitUntil(() => bodies.length >= 2)
      assert.equal(cycleCount, 1, "clearing publication must happen before the next 60s poll cycle")
      assert.deepEqual(bodies[1].value.stale, [])
      assert.deepEqual(bodies[1].value.guidance, [])

      abort.abort()
      await loopPromise

      const combined = [JSON.stringify(bodies), ...records].join("\n")
      assert.doesNotMatch(combined, new RegExp(SENSITIVE_ENV_VALUE))
      assert.doesNotMatch(combined, new RegExp(OUTDATED_BUILD))
    } finally {
      abort.abort()
      rmSync(stateDir, { recursive: true, force: true })
    }
  })

  it("clears stale guidance before the next poll on self-reload during serveLoop", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "wotter-stale-reload-"))
    const server = startSelfReloadingServer()
    const pid = server.pid!
    const bodies: Array<{ value: { stale: PublishedStaleMcpServer[]; guidance: { idePid: number; tools: string[] }[] } }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")))
      return { ok: true } as Response
    }) as unknown as typeof fetch
    const { records, logger } = makeRecordingLogger()
    const env = { RIZZSTRUCTIONS_SERVICE_URL: "http://127.0.0.1:65535" }
    const abort = new AbortController()
    let cycleCount = 0

    try {
      const loopPromise = serveLoop({
        config: makeServeConfig(stateDir, 60),
        logger: logger as never,
        signal: abort.signal,
        env,
        fetchImpl,
        staleMcpRecheckIntervalMs: 30,
        startUi: async () => null,
        checkSelfReplaced: () => false,
        runUpdate: async () => {
          cycleCount += 1
          const diagnosis = diagnoseStaleMcpServers([entry("rattorney", pid, IDE_ALPHA)])
          await publishStaleMcpDiagnosis(diagnosis, { env, fetchImpl, logger: logger as never })
          return { ok: true, lockedOut: false, results: [], staleMcpServers: diagnosis.stale }
        },
      })

      await waitUntil(() => bodies.length >= 1)
      assert.equal(cycleCount, 1)
      assert.equal(bodies[0].value.guidance.length, 1)

      // The server self-reloads onto CURRENT_BUILD ~200ms after spawn while serveLoop is in its 60s sleep.
      await waitUntil(() => bodies.length >= 2)
      assert.equal(cycleCount, 1, "self-reload must clear stale guidance before the next 60s poll cycle")
      assert.deepEqual(bodies[1].value.stale, [])
      assert.deepEqual(bodies[1].value.guidance, [])

      abort.abort()
      await loopPromise

      const combined = [JSON.stringify(bodies), ...records].join("\n")
      assert.doesNotMatch(combined, new RegExp(SENSITIVE_ENV_VALUE))
      assert.doesNotMatch(combined, new RegExp(OUTDATED_BUILD))
    } finally {
      abort.abort()
      rmSync(stateDir, { recursive: true, force: true })
    }
  })

  it("retries clearing publication on the next recovery tick when rizzstructions is briefly unreachable", async () => {
    const server = startServer(OUTDATED_BUILD)
    const pid = server.pid!
    let attempts = 0
    const watcher = startStaleMcpRecoveryWatcher([entry("rattorney", pid, IDE_ALPHA)], {
      env: { RIZZSTRUCTIONS_SERVICE_URL: "http://127.0.0.1:65535" },
      recheckIntervalMs: 25,
      fetchImpl: (async () => {
        attempts += 1
        return { ok: attempts >= 2 } as Response
      }) as unknown as typeof fetch,
    })

    try {
      server.kill("SIGKILL")
      await new Promise((resolveExit) => server.once("exit", resolveExit))

      await waitUntil(() => !watcher.active)
      assert.ok(attempts >= 2, "watcher should retry clearing publication until accepted")
    } finally {
      await watcher.stop()
    }
  })

  it("passes routing comparison and inter-poll reconnect/self-reload checks against the cut-over rizzstructions runtime", async (t) => {
    if (!existsSync(RIZZSTRUCTIONS_DIST_ENTRY)) {
      t.skip(`rizzstructions dist not built at ${RIZZSTRUCTIONS_DIST_ENTRY}`)
      return
    }

    const rizz = (await import(pathToFileURL(RIZZSTRUCTIONS_DIST_ENTRY).href)) as {
      startRizzstructionsService: (opts: {
        configDir: string
        port: number
        announce: boolean
        env: NodeJS.ProcessEnv
      }) => Promise<{ url: string; close(): Promise<void> }>
    }

    const dir = mkdtempSync(join(tmpdir(), "wotter-cutover-rizz-"))
    const configDir = join(dir, "config")
    const stateDir = join(dir, "state")
    mkdirSync(configDir, { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(configDir, "targets.json"), JSON.stringify({ general: { reminders: [] }, targets: {} }))
    const toolsFile = join(dir, "cmoniq-tools.json")
    writeFileSync(toolsFile, JSON.stringify({ version: 1, tools: { wotter: { enabled: true } } }))
    const rizzEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CMONIQ_TOOLS_FILE: toolsFile,
      RIZZSTRUCTIONS_STATE_DIR: stateDir,
      RIZZSTRUCTIONS_CONFIG_DIR: configDir,
      RIZZSTRUCTIONS_SERVICE_AUTOSTART: "0",
    }
    const service = await rizz.startRizzstructionsService({
      configDir,
      port: 0,
      announce: false,
      env: rizzEnv,
    })
    const wotterEnv: NodeJS.ProcessEnv = { ...process.env, RIZZSTRUCTIONS_SERVICE_URL: service.url }

    const askRuntime = async (session: string, idePid?: number): Promise<string | undefined> => {
      const res = await fetch(`${service.url}/event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          program: "claude-code",
          session,
          moments: ["prompt"],
          ...(idePid !== undefined ? { idePid } : {}),
          configDir,
        }),
      })
      assert.equal(res.status, 200)
      const body = (await res.json()) as { deliveries: Array<{ id: string; text: string }> }
      return body.deliveries.find((d) => d.id === "stale-mcp-server")?.text
    }

    const assertRuntimeMatchesLegacy = async (
      entries: readonly PublishedStaleMcpServer[],
      sessionPrefix: string,
      idePid: number | undefined,
    ): Promise<void> => {
      const diagnosis = diagnoseStaleMcpServers(entries)
      const ok = await publishStaleMcpDiagnosis(diagnosis, { env: wotterEnv })
      assert.equal(ok, true)
      const delivered = await askRuntime(`${sessionPrefix}-${idePid ?? "none"}`, idePid)
      const expected = legacyRouting(entries, idePid)
      if (!expected) {
        assert.equal(delivered, undefined)
      } else {
        assert.ok(delivered, `expected stale-mcp-server delivery for IDE ${idePid}`)
        assert.ok(delivered.includes(expected.full), "cut-over runtime must deliver exact wotter-rendered full guidance")
      }
    }

    const abort = new AbortController()
    try {
      // 1. Routing comparison matrix against the live cut-over runtime.
      const alpha = startServer(OUTDATED_BUILD)
      const beta = startServer(OUTDATED_BUILD)
      const current = startServer(CURRENT_BUILD)
      const twoIdeEntries = [
        entry("rattorney", alpha.pid!, IDE_ALPHA),
        entry("reqcoon", current.pid!, IDE_ALPHA),
        entry("reqcoon", beta.pid!, IDE_BETA),
      ]
      await assertRuntimeMatchesLegacy(twoIdeEntries, "cmp-two", IDE_ALPHA)
      await assertRuntimeMatchesLegacy(twoIdeEntries, "cmp-two", IDE_BETA)
      await assertRuntimeMatchesLegacy(twoIdeEntries, "cmp-two", IDE_GAMMA)
      await assertRuntimeMatchesLegacy(twoIdeEntries, "cmp-two", undefined)

      // Missing IDE PID stays silent on the cut-over runtime.
      await assertRuntimeMatchesLegacy([entry("rattorney", alpha.pid!, null)], "cmp-missing-pid", IDE_ALPHA)
      await assertRuntimeMatchesLegacy([entry("rattorney", alpha.pid!, null)], "cmp-missing-pid", undefined)

      // 2. End-to-end serveLoop inter-poll reconnect AND self-reload clearing on the live cut-over runtime.
      const reconnectProc = startServer(OUTDATED_BUILD)
      const reloadProc = startSelfReloadingServer()
      const { logger } = makeRecordingLogger()
      let cycles = 0
      const loopPromise = serveLoop({
        config: makeServeConfig(join(dir, "wotter-state"), 60),
        logger: logger as never,
        signal: abort.signal,
        env: wotterEnv,
        staleMcpRecheckIntervalMs: 30,
        startUi: async () => null,
        checkSelfReplaced: () => false,
        runUpdate: async () => {
          cycles += 1
          const diagnosis = diagnoseStaleMcpServers([
            entry("rattorney", reconnectProc.pid!, IDE_ALPHA),
            entry("reqcoon", reloadProc.pid!, IDE_BETA),
          ])
          await publishStaleMcpDiagnosis(diagnosis, { env: wotterEnv, logger: logger as never })
          return { ok: true, lockedOut: false, results: [], staleMcpServers: diagnosis.stale }
        },
      })

      await waitUntil(() => cycles === 1)
      assert.match((await askRuntime("live-alpha", IDE_ALPHA)) ?? "", /Your rattorney MCP server runs an outdated build/)
      assert.match((await askRuntime("live-beta", IDE_BETA)) ?? "", /Your reqcoon MCP server runs an outdated build/)

      // Reconnect (process exit) clears IDE_ALPHA while IDE_BETA still awaits its self-reload.
      reconnectProc.kill("SIGKILL")
      await new Promise((resolveExit) => reconnectProc.once("exit", resolveExit))

      await waitUntil(async () => {
        const alphaText = await askRuntime("live-alpha", IDE_ALPHA)
        const betaText = await askRuntime("live-beta", IDE_BETA)
        return alphaText === undefined && betaText === undefined
      })

      assert.equal(cycles, 1, "both reconnect and self-reload must clear stale guidance on cut-over runtime before cycle 2")
      abort.abort()
      await loopPromise
    } finally {
      abort.abort()
      await service.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
