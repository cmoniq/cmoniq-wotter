import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { installIdePlugin } from "@cmoniq/cmoniq-ide-adapter"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-claude-cache-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Claude Code plugin cache sync", () => {
  it("detects stale Claude Code marketplace cache and updates it on wotter update", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const homeDir = join(dir, "home")
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    const cacheRoot = join(homeDir, ".claude", "plugins", "cache", "cmoniq", "cmoniq-ide-adapter", "0.1.0")
    mkdirSync(join(cacheRoot, "bin"), { recursive: true })

    const modulePath = join(repo, "ide-dist", "index.js")
    writeFileSync(modulePath, "export {}\n")
    const env = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") }

    // Install the slot first (without installed_plugins.json) so the slot itself is current.
    installIdePlugin({ ides: ["claude-code"], modulePath, env })

    // Register a stale marketplace cache copy in installed_plugins.json.
    writeFileSync(
      join(homeDir, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: {
          "cmoniq-ide-adapter@cmoniq": [{ scope: "user", installPath: cacheRoot, version: "0.1.0" }],
        },
      }),
    )
    writeFileSync(join(cacheRoot, "bin", "agentic-ide-hook.mjs"), "// stale Dec 11 hook\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          { name: "slot-claude-code", kind: "ide-plugin-slot", ide: "claude-code", modulePath: "ide-dist/index.js" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const before = inspectTargets(loaded.config, { deps: { env } })
    assert.equal(before[0].status, "outdated")
    assert.match(before[0].reason, /claude-code plugin cache/i)

    const summary = await updateTargets(loaded.config, { inspectDeps: { env } })
    assert.equal(summary.ok, true)
    assert.equal(summary.results[0].action, "updated")

    const after = inspectTargets(loaded.config, { deps: { env } })
    assert.equal(after[0].status, "current")
    assert.match(readFileSync(join(cacheRoot, "bin", "agentic-ide-hook.mjs"), "utf8"), /ide-dist\/index\.js/)
  })
})
