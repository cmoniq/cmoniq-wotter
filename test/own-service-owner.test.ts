/** wotter keeps and uses the recorded owner of its own service — SRQ-RZL-014, SRQ-RZL-015. */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { readCmoniqToolEntry, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { runWotterInit, WOTTER_TOOL } from "../src/lifecycle.js"
import {
  buildSelfRestartCommand,
  readOwnUnit,
  scheduleSelfRestart,
  SELF_RESTART_ON_ACTIVE,
  SELF_RESTART_TIMER_ACCURACY,
} from "../src/serve.js"

const UNIT_OWNER = { kind: "systemd-user", unit: "monitor.service" } as const

function prepareMachine(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "wotter-owner-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const registryPath = join(home, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), CMONIQ_TOOLS_FILE: registryPath }
  const init = () => assert.ok(runWotterInit({ env, configPath: join(home, "config.json"), yes: true, force: false, ides: ["claude-code"] }).ok)
  return { env, registryPath, init }
}

test("TST-RZL-014: init names wotter as the owner, and a repeated init keeps the recorded unit and the page address", (t) => {
  const { env, registryPath, init } = prepareMachine(t)
  init()
  assert.deepEqual(readCmoniqToolEntry(registryPath, WOTTER_TOOL)?.serviceOwner, { kind: "tool" })
  const uiUrl = "http://127.0.0.1:4176"
  upsertCmoniqToolEntry(registryPath, WOTTER_TOOL, { ...readCmoniqToolEntry(registryPath, WOTTER_TOOL), serviceOwner: UNIT_OWNER, uiUrl })
  init()
  const entry = readCmoniqToolEntry(registryPath, WOTTER_TOOL)
  assert.deepEqual(entry?.serviceOwner, UNIT_OWNER)
  assert.equal(entry?.uiUrl, uiUrl)
  assert.equal(readOwnUnit(env), "monitor.service")
})

test("TST-RZL-015: without a recorded unit, or with a broken registry, wotter restarts its default unit", (t) => {
  const { env, registryPath } = prepareMachine(t)
  assert.equal(readOwnUnit(env), "wotter.service")
  writeFileSync(registryPath, "{broken")
  assert.equal(readOwnUnit(env), "wotter.service")
})

test("SRQ-WOT-003: self-restart schedules systemd-run with tight AccuracySec=100ms timer accuracy and logs failures (WF-WOT-05)", async (t) => {
  const { env, registryPath } = prepareMachine(t)
  const logDir = mkdtempSync(join(tmpdir(), "wotter-self-restart-log-"))
  t.after(() => rmSync(logDir, { recursive: true, force: true }))
  upsertCmoniqToolEntry(registryPath, WOTTER_TOOL, { serviceOwner: UNIT_OWNER })

  assert.deepEqual(buildSelfRestartCommand("monitor.service"), [
    "systemd-run",
    "--user",
    `--on-active=${SELF_RESTART_ON_ACTIVE}`,
    `--timer-property=AccuracySec=${SELF_RESTART_TIMER_ACCURACY}`,
    "systemctl",
    "--user",
    "restart",
    "monitor.service",
  ])

  const invoked: string[][] = []
  const events: string[] = []
  const logger = createLogger({
    name: "wotter-self-restart-test",
    logDir,
    console: false,
    sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
  })

  const ok = await scheduleSelfRestart(
    logger,
    {
      async run(command) {
        invoked.push([...command])
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    },
    env,
  )
  assert.equal(ok, true)
  assert.deepEqual(invoked, [
    [
      "systemd-run",
      "--user",
      "--on-active=1s",
      "--timer-property=AccuracySec=100ms",
      "systemctl",
      "--user",
      "restart",
      "monitor.service",
    ],
  ])
  assert.equal(events.length, 0)

  const failed = await scheduleSelfRestart(
    logger,
    {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "Failed to start transient timer unit" }
      },
    },
    env,
  )
  assert.equal(failed, false)
  assert.deepEqual(events, ["wotter.serve.self_restart_failed"])
})
