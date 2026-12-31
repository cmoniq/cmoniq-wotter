import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { createServer } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import {
  computePackageSourceIdentity,
  readBuildIdentityRecord,
  resolveScriptToken,
  stampPackageBuild,
  writeBuildIdentity,
} from "../src/build-identity.js"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import type { RunningProcessCandidate } from "../src/inspect-mcp-server.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-mcp-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("mcp-server target detection, stale reporting, and rizzstructions publication", () => {
  it("resolves symlinked bin entrypoints (like ~/.local/bin/rattorney) to their dist .js file", () => {
    const dir = makeTempDir()
    const targetJs = join(dir, "dist", "src", "cli", "main.js")
    const binLink = join(dir, "rattorney")
    mkdirSync(join(dir, "dist", "src", "cli"), { recursive: true })
    writeFileSync(targetJs, "#!/usr/bin/env node\n", "utf8")
    symlinkSync(targetJs, binLink)

    assert.equal(resolveScriptToken(binLink), targetJs)
    assert.equal(resolveScriptToken("--readonly"), null)
  })

  it("preserves identitySince across same-content rebuilds so running servers are not marked stale", async () => {
    const dir = makeTempDir()
    const buildDir = join(dir, "dist")
    writeBuildIdentity(buildDir, "1111111111111111")
    const first = readBuildIdentityRecord(buildDir)!
    await new Promise((r) => setTimeout(r, 20))

    // Same identity rewritten (e.g. wotter update --force on unchanged sources): identitySince stays.
    writeBuildIdentity(buildDir, "1111111111111111")
    const second = readBuildIdentityRecord(buildDir)!
    assert.equal(second.identity, "1111111111111111")
    assert.equal(second.identitySince, first.identitySince)

    // Different identity updates identitySince.
    await new Promise((r) => setTimeout(r, 20))
    writeBuildIdentity(buildDir, "2222222222222222")
    const third = readBuildIdentityRecord(buildDir)!
    assert.equal(third.identity, "2222222222222222")
    assert.notEqual(third.identitySince, first.identitySince)
  })

  it("reports stale MCP servers with their IDE PID and marks self-reloaded (envIdentity) servers current", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const pkgDir = join(repo, "pkg-rat")
    const entryJs = join(pkgDir, "dist", "src", "cli", "main.js")
    mkdirSync(join(pkgDir, "src"), { recursive: true })
    mkdirSync(join(pkgDir, "dist", "src", "cli"), { recursive: true })
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "pkg-rat", bin: { rattorney: "./dist/src/cli/main.js" } }))
    writeFileSync(join(pkgDir, "src", "index.ts"), "export const v = 2\n")
    writeFileSync(entryJs, "console.log(2)\n")
    const currentId = stampPackageBuild(repo, "pkg-rat")!
    assert.ok(currentId)

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir: join(dir, "state"),
        targets: [
          { name: "pkg-rattorney", kind: "package-build", packageDir: "pkg-rat" },
          {
            name: "mcp-rattorney",
            kind: "mcp-server",
            tool: "rattorney",
            packageDir: "pkg-rat",
            commandMatch: ["mcp"],
            dependsOn: ["pkg-rattorney"],
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const now = Date.now()
    const processes: RunningProcessCandidate[] = [
      // Pre-rollout stale process started before identitySince (no envIdentity).
      {
        pid: 41001,
        parentPid: 31001,
        cmdline: ["node", entryJs, "mcp"],
        entryScript: entryJs,
        idePid: 31001,
        ideName: "claude",
        loaded: {
          entry: entryJs,
          buildDir: join(pkgDir, "dist", "src", "cli"),
          identity: currentId,
          envIdentity: null,
          identitySinceMs: now,
          startedAt: now - 60_000,
          builtAt: now,
          replacedAfterStart: true,
        },
      },
      // Self-reloaded process: started before rebuild (execve keeps starttime!), but envIdentity matches currentId.
      {
        pid: 41002,
        parentPid: 31002,
        cmdline: ["node", entryJs, "mcp"],
        entryScript: entryJs,
        idePid: 31002,
        ideName: "agy",
        loaded: {
          entry: entryJs,
          buildDir: join(pkgDir, "dist", "src", "cli"),
          identity: currentId,
          envIdentity: currentId,
          identitySinceMs: now,
          startedAt: now - 60_000,
          builtAt: now,
          replacedAfterStart: true,
        },
      },
      // Same-content rebuild: started after identitySince, even though builtAt (mtime) is newer.
      {
        pid: 41003,
        parentPid: 31003,
        cmdline: ["node", entryJs, "mcp"],
        entryScript: entryJs,
        idePid: 31003,
        ideName: "language_server",
        loaded: {
          entry: entryJs,
          buildDir: join(pkgDir, "dist", "src", "cli"),
          identity: currentId,
          envIdentity: null,
          identitySinceMs: now - 120_000,
          startedAt: now - 60_000,
          builtAt: now,
          replacedAfterStart: true,
        },
      },
    ]

    const snapshots = inspectTargets(loaded.config, { deps: { listProcesses: () => processes } })
    const mcp = snapshots.find((s) => s.name === "mcp-rattorney")!
    assert.equal(mcp.status, "stale")
    assert.equal(mcp.observedIdentity, "1/3 stale")
    assert.match(mcp.reason, /pid=41001 idePid=31001 \(claude\)/)
    assert.doesNotMatch(mcp.reason, /41002/)
    assert.doesNotMatch(mcp.reason, /41003/)
    assert.deepEqual(
      mcp.processes?.map((p) => [p.pid, p.idePid, p.status]),
      [
        [41001, 31001, "stale"],
        [41002, 31002, "current"],
        [41003, 31003, "current"],
      ],
    )
  })

  it("wotter update evaluates mcp-server targets read-only without failing exit code and publishes stale servers to rizzstructions", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const pkgDir = join(repo, "pkg-req")
    const entryJs = join(pkgDir, "dist", "src", "cli.js")
    mkdirSync(join(pkgDir, "src"), { recursive: true })
    mkdirSync(join(pkgDir, "dist", "src"), { recursive: true })
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "pkg-req", bin: { reqcoon: "./dist/src/cli.js" } }))
    writeFileSync(join(pkgDir, "src", "index.ts"), "export const r = 1\n")
    writeFileSync(entryJs, "console.log(1)\n")
    const currentId = computePackageSourceIdentity(repo, "pkg-req")!
    stampPackageBuild(repo, "pkg-req")

    const received: Array<{ url: string; body: unknown }> = []
    const stub = createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => { body += String(chunk) })
      req.on("end", () => {
        received.push({ url: req.url ?? "", body: JSON.parse(body) })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>((resolveListen) => stub.listen(0, "127.0.0.1", () => resolveListen()))
    const stubPort = (stub.address() as { port: number }).port
    let server: ChildProcess | undefined

    try {
      const cfgPath = join(dir, "config.json")
      writeFileSync(
        cfgPath,
        JSON.stringify({
          repoRoot: repo,
          stateDir: join(dir, "state"),
          targets: [
            { name: "pkg-reqcoon", kind: "package-build", packageDir: "pkg-req" },
            {
              name: "mcp-reqcoon",
              kind: "mcp-server",
              tool: "reqcoon",
              packageDir: "pkg-req",
              commandMatch: ["mcp"],
              dependsOn: ["pkg-reqcoon"],
            },
          ],
        }),
      )
      const loaded = loadConfig(cfgPath)
      assert.equal(loaded.ok, true)

      // The revalidation reads the live process, so the reported MCP server runs for real.
      const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
      server.unref()
      const serverPid = server.pid!

      const summary = await updateTargets(loaded.config, {
        runner: { run: async () => ({ exitCode: 0, stdout: "", stderr: "" }) },
        inspectDeps: {
          env: { ...process.env, RIZZSTRUCTIONS_SERVICE_URL: `http://127.0.0.1:${stubPort}` },
          listProcesses: () => [
            {
              pid: serverPid,
              parentPid: 42001,
              cmdline: ["node", entryJs, "mcp", "--readonly"],
              entryScript: entryJs,
              idePid: 42001,
              ideName: "codex",
              loaded: {
                entry: entryJs,
                buildDir: join(pkgDir, "dist", "src"),
                identity: "0000000000000000",
                envIdentity: "0000000000000000",
                identitySinceMs: Date.now(),
                startedAt: Date.now() - 10_000,
                builtAt: Date.now(),
                replacedAfterStart: true,
              },
            },
          ],
        },
      })

      // Read-only stale MCP servers never fail wotter update.
      assert.equal(summary.ok, true)
      const mcpResult = summary.results.find((r) => r.name === "mcp-reqcoon")!
      assert.equal(mcpResult.status, "stale")
      assert.equal(mcpResult.action, "unchanged")

      // Published machine-wide stale MCP state to rizzstructions.
      assert.equal(received.length, 1)
      assert.equal(received[0]!.url, "/state")
      assert.deepEqual(received[0]!.body, {
        program: "wotter",
        scope: "machine",
        namespace: "mcp-servers",
        value: {
          stale: [
            {
              tool: "reqcoon",
              pid: serverPid,
              idePid: 42001,
              desiredIdentity: currentId,
            },
          ],
          guidance: [
            {
              idePid: 42001,
              tools: ["reqcoon"],
              full: "Your reqcoon MCP server runs an outdated build - use the `reqcoon` CLI, and ask the user to reconnect it via `/mcp`.\nUntil reconnected, prefer the CLI so calls run on the current build.",
              brief:
                "Your reqcoon MCP server runs an outdated build - use the `reqcoon` CLI, and ask the user to reconnect it via `/mcp`.",
              nudge: "reqcoon MCP server outdated: use `reqcoon` CLI and ask the user for `/mcp` reconnect.",
            },
          ],
        },
      })
    } finally {
      server?.kill()
      await new Promise<void>((resolveClose) => stub.close(() => resolveClose()))
    }
  })

  it("refuses mcp-server target without commandMatch or with unknown keys", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const missingCmd = join(dir, "missing-cmd.json")
    writeFileSync(
      missingCmd,
      JSON.stringify({
        repoRoot: repo,
        targets: [{ name: "mcp-x", kind: "mcp-server", tool: "x", packageDir: "." }],
      }),
    )
    const res = loadConfig(missingCmd)
    assert.equal(res.ok, false)
    assert.match(res.reason, /commandMatch/)

    const badKey = join(dir, "bad-key.json")
    writeFileSync(
      badKey,
      JSON.stringify({
        repoRoot: repo,
        targets: [{ name: "mcp-x", kind: "mcp-server", tool: "x", packageDir: ".", commandMatch: ["mcp"], restart: true }],
      }),
    )
    const badRes = loadConfig(badKey)
    assert.equal(badRes.ok, false)
    assert.match(badRes.reason, /unknown configuration key "restart"/)
  })

  it("wotter check accepts workstation.json with mcp-rattorney, mcp-reqcoon, and mcp-converseal", async (t) => {
    const pkgRoot = join(import.meta.dirname, "../..")
    const monorepoRoot = join(pkgRoot, "../..")
    const cfgPath = join(monorepoRoot, "02_configs/wotter/workstation.json")
    if (!existsSync(cfgPath)) {
      t.skip("personal workstation.json is not present in the public repository")
      return
    }
    const loaded = loadConfig(cfgPath, { ...process.env, WOTTER_REPO_ROOT: monorepoRoot })
    assert.equal(loaded.ok, true)
    if (loaded.ok) {
      const mcpNames = loaded.config.targets.filter((target) => target.kind === "mcp-server").map((target) => target.name)
      assert.deepEqual(mcpNames, ["mcp-rattorney", "mcp-reqcoon", "mcp-converseal"])
    }
    let out = ""
    let err = ""
    const code = await runCli(["check", "--config", cfgPath], {
      env: { ...process.env, WOTTER_REPO_ROOT: monorepoRoot },
      io: {
        out: (t) => { out += t },
        err: (t) => { err += t },
      },
    })
    assert.equal(code, 0, err)
    assert.match(out, /^OK:/)
  })
})
