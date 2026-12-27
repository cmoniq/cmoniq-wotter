import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, it } from "node:test"
import {
  CODEX_PLUGIN_REF,
  codexCachedPluginFiles,
  codexConfigPath,
  installIdePlugin,
} from "@cmoniq/cmoniq-ide-adapter"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-codex-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function codexConfigWithTrustHash(hash: string): string {
  return [
    '[marketplaces.cmoniq]',
    'source_type = "local"',
    'source = "/tmp/cmoniq"',
    '',
    `[hooks.state."${CODEX_PLUGIN_REF}:hooks/hooks.json:session_start:0:0"]`,
    'trusted_hash = "sha256:1111"',
    `trusted_content_hash = "${hash}"`,
    '',
  ].join("\n")
}

describe("Codex plugin cache sync and stale hook-trust warning", () => {
  it("detects stale Codex cache, refreshes via codex plugin add, warns until re-trusted, and preserves config.toml", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const homeDir = join(dir, "home")
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    mkdirSync(join(homeDir, ".codex"), { recursive: true })

    const modulePath = join(repo, "ide-dist", "index.js")
    writeFileSync(modulePath, "export {}\n")

    const env = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") }
    const configTomlPath = codexConfigPath(env)
    const oldTrustToml = codexConfigWithTrustHash("sha256:old-content-hash")
    writeFileSync(configTomlPath, oldTrustToml, "utf8")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          { name: "slot-codex", kind: "ide-plugin-slot", ide: "codex", modulePath: "ide-dist/index.js" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    // Write marketplace files only, leaving the Codex cache stale/missing.
    installIdePlugin({ ides: ["codex"], modulePath, env, registerWithIde: false })
    const beforeRefresh = inspectTargets(loaded.config, { deps: { env } })
    assert.equal(beforeRefresh[0].status, "outdated")
    assert.match(beforeRefresh[0].reason, /codex plugin cache/i)

    // Mock `codex plugin add cmoniq-ide-adapter@cmoniq` copying marketplace plugin into cache.
    const addMarketplace = `codex plugin marketplace add ${join(homeDir, ".codex", "plugins", "cmoniq")}`
    const executed: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        executed.push(command.join(" "))
        if (command.join(" ") === addMarketplace) return { exitCode: 0, stdout: "Added marketplace\n", stderr: "" }
        if (command[0] === "codex" && command[1] === "plugin" && command[2] === "add") {
          const cached = codexCachedPluginFiles(modulePath, env)
          const cacheRoot = dirname(dirname(cached[0].path))
          mkdirSync(cacheRoot, { recursive: true })
          cpSync(
            join(homeDir, ".codex", "plugins", "cmoniq", "plugins", "cmoniq-ide-adapter"),
            cacheRoot,
            { recursive: true },
          )
          return { exitCode: 0, stdout: "Added plugin\n", stderr: "" }
        }
        return { exitCode: 1, stdout: "", stderr: "unexpected command" }
      },
    }

    const summary = await updateTargets(loaded.config, { runner, inspectDeps: { env } })
    assert.equal(summary.ok, true)
    assert.deepEqual(executed, [addMarketplace, `codex plugin add ${CODEX_PLUGIN_REF}`])
    assert.equal(readFileSync(configTomlPath, "utf8"), oldTrustToml)

    // Status is now current, but warns that config.toml still has the pre-refresh trust hash.
    const afterRefresh = inspectTargets(loaded.config, { deps: { env } })
    assert.equal(afterRefresh[0].status, "current")
    assert.match(afterRefresh[0].reason, /WARNING: Codex hook trust in config\.toml is stale/)

    // Simulate user re-trusting hooks in Codex / ChatGPT app -> warning clears automatically.
    writeFileSync(configTomlPath, codexConfigWithTrustHash("sha256:new-content-hash"), "utf8")
    const afterRetrust = inspectTargets(loaded.config, { deps: { env } })
    assert.equal(afterRetrust[0].status, "current")
    assert.doesNotMatch(afterRetrust[0].reason, /WARNING: Codex hook trust/)
  })

  it("marks slot-codex as failed when codex plugin add fails", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const homeDir = join(dir, "home")
    mkdirSync(join(repo, "ide-dist"), { recursive: true })
    mkdirSync(join(homeDir, ".codex"), { recursive: true })
    writeFileSync(join(repo, "ide-dist", "index.js"), "export {}\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        targets: [
          { name: "slot-codex", kind: "ide-plugin-slot", ide: "codex", modulePath: "ide-dist/index.js" },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const env = { ...process.env, HOME: homeDir, XDG_CONFIG_HOME: join(homeDir, ".config") }
    const runner: CommandRunner = {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "codex binary unavailable" }
      },
    }

    const summary = await updateTargets(loaded.config, { runner, inspectDeps: { env } })
    assert.equal(summary.ok, false)
    assert.equal(summary.results[0].status, "failed")
    assert.match(summary.results[0].reason, /codex plugin marketplace add .* failed \(exit 1\): codex binary unavailable/)
  })
})
