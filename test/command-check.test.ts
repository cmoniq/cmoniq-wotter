import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../src/config.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectTargets } from "../src/inspect-targets.js"

/** The target tool-commands of the workstation configuration, probed with a PATH that holds only the given commands. */

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const savedPath = process.env.PATH
const tempDirs: string[] = []

afterEach(() => {
  process.env.PATH = savedPath
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

/** Probe the target on a machine with these commands; a command answers with the given shell line. */
async function probe(commands: Readonly<Record<string, string>>) {
  const dir = mkdtempSync(join(tmpdir(), "wotter-commands-"))
  tempDirs.push(dir)
  const bin = join(dir, "bin")
  const repo = join(dir, "repo")
  mkdirSync(bin)
  cpSync(join(PACKAGE, "scripts"), join(repo, "08_devOps_projects", "wotter", "scripts"), { recursive: true })
  const all = { node: `exec ${JSON.stringify(process.execPath)} "$@"`, ...commands }
  for (const [name, line] of Object.entries(all)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${line}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  process.env.PATH = [bin, "/usr/bin", "/bin"].join(delimiter)

  const monorepoCfg = resolve(PACKAGE, "../../02_configs/wotter/workstation.json")
  const fallbackDeclared = {
    name: "tool-commands",
    kind: "health-check",
    healthCheck: { command: ["node", "08_devOps_projects/wotter/scripts/check_commands.mjs", "rizzler", "readmeerkat"], timeoutMs: 12000 },
  }
  const declared = existsSync(monorepoCfg)
    ? (JSON.parse(readFileSync(monorepoCfg, "utf8")) as { targets: Record<string, unknown>[] }).targets.find(
        ({ name }) => name === "tool-commands",
      )
    : fallbackDeclared
  assert.ok(declared, "workstation.json declares the target tool-commands")
  const path = join(dir, "config.json")
  writeFileSync(path, JSON.stringify({
    repoRoot: repo, stateDir: join(dir, "state"), pendingRefreshFile: join(dir, "pending.json"),
    targets: [{ name: "tool-commands", kind: "health-check", healthCheck: declared.healthCheck }],
  }))
  const loaded = loadConfig(path)
  assert.ok(loaded.ok)
  const probed = await probeHealthTargets(loaded.config, inspectTargets(loaded.config))
  return probed.find(({ name }) => name === "tool-commands")!
}

describe("SRQ-WOT-005: the commands that agents call by name", () => {
  it("is current when rizzler and readmeerkat both answer", async () => {
    assert.equal((await probe({ rizzler: "echo 0.4.0", readmeerkat: "echo 0.1.0" })).status, "current")
  })

  for (const [missing, present] of [["rizzler", "readmeerkat"], ["readmeerkat", "rizzler"]] as const) {
    it(`fails and names only ${missing} when ${missing} is not on the PATH`, async () => {
      const { status, reason } = await probe({ [present]: "echo 1.0.0" })
      assert.equal(status, "failed")
      assert.match(reason, new RegExp(`${missing} is not on the PATH`))
      assert.doesNotMatch(reason, new RegExp(`${present} is not`))
      assert.match(reason, /ln -sf/)
    })
  }

  it("fails with the exit code when a command is there but does not run", async () => {
    const { status, reason } = await probe({ rizzler: "exit 3", readmeerkat: "echo 0.1.0" })
    assert.equal(status, "failed")
    assert.match(reason, /rizzler --version ended with exit code 3/)
  })
})
