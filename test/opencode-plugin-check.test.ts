import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { updateTargets } from "../src/update-targets.js"

/**
 * The service opencode of the workstation configuration, refreshed against a fake `opencode` on the
 * PATH: a refresh counts only when OpenCode reports the Cmoniq plugin as active.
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

/** A machine whose OpenCode gives these answers to the plugin list, one per question; the last one repeats. */
function machine(answers: readonly unknown[], log = "") {
  const dir = mkdtempSync(join(tmpdir(), "wotter-opencode-"))
  tempDirs.push(dir)
  const bin = join(dir, "bin")
  const repo = join(dir, "repo")
  mkdirSync(bin)
  mkdirSync(join(repo, "cfg"), { recursive: true })
  mkdirSync(join(dir, "data", "opencode", "log"), { recursive: true })
  writeFileSync(join(dir, "data", "opencode", "log", "opencode.log"), log)
  writeFileSync(join(repo, "cfg", "opencode.json"), "{}\n")
  cpSync(join(PACKAGE, "scripts"), join(repo, "08_devOps_projects", "wotter", "scripts"), { recursive: true })
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers))
  const fake = join(bin, "opencode")
  writeFileSync(fake, `#!${process.execPath}
const fs = require("node:fs")
if (!process.argv.includes("/api/plugin")) process.exit(0)
const answers = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "answers.json"))}, "utf8"))
const count = ${JSON.stringify(join(dir, "count"))}
const asked = fs.existsSync(count) ? Number(fs.readFileSync(count, "utf8")) : 0
fs.writeFileSync(count, String(asked + 1))
const answer = answers[Math.min(asked, answers.length - 1)]
if (answer === null) { console.error("no server"); process.exit(1) }
console.log(JSON.stringify({ location: { directory: "/" }, data: answer }))
`)
  chmodSync(fake, 0o755)
  process.env.PATH = `${bin}${delimiter}${saved.PATH}`
  process.env.XDG_DATA_HOME = join(dir, "data")
  process.env.WOTTER_PLUGIN_WAIT_MS = "2000"

  const monorepoCfg = resolve(PACKAGE, "../../02_configs/wotter/workstation.json")
  const fallbackOpencode = {
    refreshCommand: ["opencode", "api", "location.reload"],
    healthCheck: { command: ["node", "08_devOps_projects/wotter/scripts/check_opencode_plugin.mjs", "cmoniq-ide-adapter.js"], timeoutMs: 25000 },
  }
  const opencodeEntry = existsSync(monorepoCfg)
    ? (JSON.parse(readFileSync(monorepoCfg, "utf8")) as { targets: Record<string, unknown>[] }).targets.find(
        ({ name }) => name === "opencode",
      ) ?? fallbackOpencode
    : fallbackOpencode
  const { healthCheck, refreshCommand } = opencodeEntry
  const path = join(dir, "config.json")
  writeFileSync(path, JSON.stringify({
    repoRoot: repo, stateDir: join(dir, "state"), pendingRefreshFile: join(dir, "pending.json"),
    targets: [{ name: "opencode", kind: "service", watchPaths: ["cfg"], refreshCommand, healthCheck }],
  }))
  const loaded = loadConfig(path)
  assert.ok(loaded.ok)
  return {
    refresh: async () => (await updateTargets(loaded.config)).results.find(({ name }) => name === "opencode")!,
    status: () => inspectTargets(loaded.config).find(({ name }) => name === "opencode")!,
    asked: () => (existsSync(join(dir, "count")) ? Number(readFileSync(join(dir, "count"), "utf8")) : 0),
  }
}

describe("SRQ-WOT-001, SRQ-WOT-002: the service opencode is healthy only with the Cmoniq plugin", () => {
  it("reports opencode as failed with the cause and the way out when the plugin does not load", async () => {
    const cause = "SyntaxError: Export named 'isCmoniqToolEnabledForIde' not found in module '/x/index.js'."
    const log = `level=WARN message="failed to load plugin" target=/other.js ref=err_other cause="Cause([Die(other)])"\n`
      + `level=WARN message="failed to load plugin" target=${PLUGIN} ref=err_1 cause="Cause([Die(${cause})])" http.span=9\n`
    const { refresh, status } = machine([[BUILTIN, plugin({ status: "failed", error: "Plugin failed to load", ref: "err_1" })]], log)
    const result = await refresh()
    assert.equal(result.status, "failed")
    assert.match(result.reason, /cmoniq-ide-adapter\.js/)
    assert.match(result.reason, /isCmoniqToolEnabledForIde' not found/)
    assert.match(result.reason, /opencode service restart.*wotter update opencode/s)
    assert.equal(status().status, "failed")
  })

  it("reports opencode as current when the plugin is active, also while the list is still empty after the reload", async () => {
    const { refresh, status, asked } = machine([[], [BUILTIN], [BUILTIN, plugin({ status: "active" })]])
    assert.equal((await refresh()).status, "current")
    assert.equal(status().status, "current")
    assert.equal(asked(), 3)
  })

  it("is not misled by another plugin that fails", async () => {
    const { refresh } = machine([[plugin({ status: "failed", error: "x" }, "/cfg/plugins/other.js"), plugin({ status: "active" })]])
    assert.equal((await refresh()).status, "current")
  })

  it("names the error of OpenCode when the log holds no cause", async () => {
    const { refresh } = machine([[plugin({ status: "failed", error: "Plugin failed to load", ref: "err_9" })]])
    const result = await refresh()
    assert.equal(result.status, "failed")
    assert.match(result.reason, /Plugin failed to load/)
  })

  it("reports opencode as failed when the plugin never appears or OpenCode does not answer", async () => {
    const missing = await machine([[BUILTIN]]).refresh()
    assert.equal(missing.status, "failed")
    assert.match(missing.reason, /did not list cmoniq-ide-adapter\.js/)
    const silent = await machine([null]).refresh()
    assert.equal(silent.status, "failed")
    assert.match(silent.reason, /no server/)
  })
})
