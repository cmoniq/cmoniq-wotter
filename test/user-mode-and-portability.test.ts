import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { pathToFileURL } from "node:url"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { installIdePlugin } from "@cmoniq/cmoniq-ide-adapter"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectNpmPackageTarget, updateNpmPackageTarget } from "../src/inspect-npm.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { acquireAtomicFileLock, acquireSingleFlightLock, LOCK_FILENAME, writeWotterState } from "../src/state-lock.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { buildDesignTokenCss } from "../src/ui-tokens.js"
import { updateTargets } from "../src/update-targets.js"
import { buildUserModeConfig, resolveWotterConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-user-mode-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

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

describe("SRQ-WOT-007: zero-config User Mode, npm-package targets, bundled tokens, and cross-platform seams", () => {
  it("declares both wotter and cmoniq CLI bin aliases in package.json", () => {
    const pkgPath = resolve(import.meta.dirname, "../../package.json")
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      bin?: Record<string, string>
      mcpName?: string
    }
    assert.equal(pkg.bin?.wotter, "./dist/src/cli.js")
    assert.equal(pkg.bin?.cmoniq, "./dist/src/cli.js")
    assert.equal(pkg.mcpName, "io.github.cmoniq/wotter")
  })

  it("derives User Mode targets automatically from cmoniq-tools.json without repoRoot or config.json", () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
    })
    upsertCmoniqToolEntry(registryPath, "rizzstructions", {
      package: "@cmoniq/cmoniq-rizzstructions",
      enabled: true,
      uiUrl: "http://127.0.0.1:8789/",
      uiLabel: "Playbook Studio",
    })

    const resolved = resolveWotterConfig(join(dir, "missing-default-config.json"), {
      explicitConfig: false,
      env,
    })
    assert.equal(resolved.ok, true)
    assert.equal(resolved.config.mode, "user")

    const names = resolved.config.targets.map((t) => `${t.kind}:${t.name}`)
    assert.ok(names.includes("npm-package:npm-rattorney"))
    assert.ok(names.includes("npm-package:npm-rizzstructions"))
    assert.ok(names.includes("skills-rizzplay:skills-rattorney"))
    assert.ok(names.includes("service:svc-rizzstructions"))

    const svc = resolved.config.targets.find((t) => t.name === "svc-rizzstructions")
    assert.equal(svc?.kind, "service")
    if (svc?.kind === "service") {
      assert.equal(svc.uiUrl, "http://127.0.0.1:8789/")
      assert.equal(svc.uiLabel, "Playbook Studio")
    }
  })

  it("inspects and updates npm-package targets deterministically with offline fallback", async () => {
    const target = {
      name: "npm-rattorney",
      kind: "npm-package" as const,
      tool: "rattorney",
      packageName: "@cmoniq/cmoniq-rattorney",
      dependsOn: [],
    }
    const emptyState = { appliedIdentity: {}, failures: {} }

    const current = inspectNpmPackageTarget(target, emptyState, {}, {
      readInstalledVersion: () => "0.12.0",
    })
    assert.equal(current.status, "current")
    assert.equal(current.observedIdentity, "0.12.0")

    const outdated = inspectNpmPackageTarget(target, emptyState, {}, {
      readInstalledVersion: () => "0.11.0",
      readLatestVersion: () => "0.12.0",
      checkNpmUpdates: true,
    })
    assert.equal(outdated.status, "outdated")
    assert.equal(outdated.desiredIdentity, "0.12.0")

    const missing = inspectNpmPackageTarget(target, emptyState, {}, {
      readInstalledVersion: () => null,
    })
    assert.equal(missing.status, "outdated")
    assert.match(missing.reason, /not installed/)

    const commands: string[][] = []
    let installedVersion: string | null = "0.11.0"
    const updated = await updateNpmPackageTarget(
      target,
      {
        run: async (cmd) => {
          commands.push([...cmd])
          installedVersion = "0.12.0"
          return { exitCode: 0, stdout: "added 1 package", stderr: "" }
        },
      },
      {},
      { readInstalledVersion: () => installedVersion },
    )
    assert.equal(updated.action, "updated")
    assert.equal(updated.observedIdentity, "0.12.0")
    assert.deepEqual(commands, [["npm", "install", "-g", "@cmoniq/cmoniq-rattorney@latest"]])
  })

  it("loads build-time bundled design tokens and serves the Service Cockpit without repoRoot", async () => {
    const dir = makeTempDir()
    const css = buildDesignTokenCss(join(dir, "no-monorepo-here"))
    assert.match(css, /--wot-bg:/)
    assert.match(css, /:root\[data-theme="light"\]/)

    const port = await findFreePort()
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
    }
    const config = buildUserModeConfig({ env, uiPort: port, stateDir: join(dir, "state") })
    const logger = createLogger({ name: "wotter-user-ui", logDir: join(dir, "logs"), console: false })
    const server = await startStatusUiServer({
      config,
      logger,
      env,
      registerUi: false,
    })
    assert.ok(server)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`)
      assert.equal(res.status, 200)
      const html = await res.text()
      assert.match(html, /--wot-bg:/)
      assert.match(html, /Workspace Launchers/)
    } finally {
      await server.close()
    }
  })

  it("enforces cross-platform atomic file lock contention, stale-PID recovery, and malformed marker protection", () => {
    const dir = makeTempDir()
    const stateDir = join(dir, "state")

    const first = acquireAtomicFileLock(stateDir)
    assert.ok(first)
    // Contender must be refused while live holder owns the lock.
    assert.equal(acquireAtomicFileLock(stateDir), null)
    first.release()

    // Reclaims dead-PID stale lock cleanly.
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, LOCK_FILENAME), JSON.stringify({ pid: 999_999_999, acquiredAt: new Date().toISOString() }))
    const reclaimed = acquireAtomicFileLock(stateDir)
    assert.ok(reclaimed)
    reclaimed.release()

    // Refuses to steal a malformed/incomplete lock marker.
    writeFileSync(join(stateDir, LOCK_FILENAME), "{incomplete")
    assert.equal(acquireAtomicFileLock(stateDir), null)
  })

  it("still refuses missing explicit --config and repo-backed targets without repoRoot per SRQ-WOT-004", async () => {
    const dir = makeTempDir()
    let stderr = ""
    const code = await runCli(["status", "--config", join(dir, "nonexistent.json")], {
      io: { out: () => {}, err: (t) => { stderr += t } },
    })
    assert.equal(code, 1)
    assert.match(stderr, /REFUSED:.*could not read configuration/)

    const repoTargetCfg = join(dir, "no-repo-root.json")
    writeFileSync(
      repoTargetCfg,
      JSON.stringify({
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "a" }],
      }),
    )
    const loaded = loadConfig(repoTargetCfg)
    assert.equal(loaded.ok, false)
    assert.match(loaded.reason, /"repoRoot" is missing or empty/)

    const userOnlyCfg = join(dir, "user-only.json")
    writeFileSync(
      userOnlyCfg,
      JSON.stringify({
        mode: "user",
        targets: [{ name: "npm-rattorney", kind: "npm-package", tool: "rattorney", packageName: "@cmoniq/cmoniq-rattorney" }],
      }),
    )
    const userLoaded = loadConfig(userOnlyCfg)
    assert.equal(userLoaded.ok, true)
    assert.equal(userLoaded.config.mode, "user")
  })

  it("supervises User Mode daemons detached with dynamic rizzstructions service.json /healthz and never blocks execFile", async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    const xdgState = join(dir, "xdg-state")
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: xdgState,
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "rizzstructions", {
      package: "@cmoniq/cmoniq-rizzstructions",
      enabled: true,
    })
    upsertCmoniqToolEntry(registryPath, "squirrelevant", {
      package: "@cmoniq/cmoniq-squirrelevant",
      enabled: true,
    })

    const resolved = resolveWotterConfig(join(dir, "absent-default.json"), {
      explicitConfig: false,
      env,
    })
    assert.equal(resolved.ok, true)
    if (!resolved.ok) return

    const rizzSvc = resolved.config.targets.find((t) => t.name === "svc-rizzstructions")
    assert.equal(rizzSvc?.kind, "service")
    if (rizzSvc?.kind === "service") {
      assert.equal(rizzSvc.detached, true)
      assert.equal(rizzSvc.healthCheck?.serviceAddressFile, join(xdgState, "rizzstructions", "service.json"))
      assert.equal(rizzSvc.healthCheck?.serviceAddressPath, "/healthz")
      assert.equal(rizzSvc.healthCheck?.url, undefined)
    }

    // Start a real loopback /healthz server representing rizzstructions on a dynamic port.
    const rizzServer: Server = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolveListen) => rizzServer.listen(0, UI_BIND_HOST, () => resolveListen()))
    const rizzPort = (rizzServer.address() as { port: number }).port

    let squirrRunning = false
    const detachedStarts: string[][] = []
    const blockingCommands: string[][] = []

    try {
      const summary = await updateTargets(resolved.config, {
        filterNames: ["svc-rizzstructions", "svc-squirrelevant"],
        runner: {
          run: async (cmd) => {
            blockingCommands.push([...cmd])
            return { exitCode: 1, stdout: "", stderr: "blocking runner must not execute foreground daemon serve" }
          },
        },
        startDetached: async (cmd) => {
          detachedStarts.push([...cmd])
          if (cmd[0] === "rizzstructions") {
            const addrDir = join(xdgState, "rizzstructions")
            mkdirSync(addrDir, { recursive: true })
            writeFileSync(
              join(addrDir, "service.json"),
              JSON.stringify({ url: `http://127.0.0.1:${rizzPort}`, pid: process.pid }),
            )
          }
          if (cmd[0] === "squirrelevant") {
            squirrRunning = true
          }
          return { ok: true, detail: "started detached" }
        },
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url === "http://127.0.0.1:8792/health") {
            return new Response(squirrRunning ? '{"status":"ok"}' : "down", { status: squirrRunning ? 200 : 503 })
          }
          return fetch(input, init)
        },
        inspectDeps: {
          env,
          readInstalledVersion: () => "0.12.0",
        },
      })

      assert.equal(summary.ok, true, JSON.stringify(summary.results))
      assert.deepEqual(blockingCommands, [], "foreground serve commands must never run through blocking execFile")
      assert.deepEqual(detachedStarts, [["rizzstructions", "serve"], ["squirrelevant", "serve"]])
      assert.equal(summary.results.find((r) => r.name === "svc-rizzstructions")?.action, "updated")
      assert.equal(summary.results.find((r) => r.name === "svc-squirrelevant")?.action, "updated")

      // Read-only probeHealthTargets reports healthy while live and failed once stopped.
      const liveSnaps = inspectTargets(resolved.config, {
        filterNames: ["svc-rizzstructions", "svc-squirrelevant"],
        deps: { env, readInstalledVersion: () => "0.12.0" },
      })
      const probedLive = await probeHealthTargets(resolved.config, liveSnaps, {
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url === "http://127.0.0.1:8792/health") return new Response('{"status":"ok"}', { status: 200 })
          return fetch(input, init)
        },
      })
      assert.equal(probedLive.find((s) => s.name === "svc-rizzstructions")?.status, "current")
      assert.equal(probedLive.find((s) => s.name === "svc-squirrelevant")?.status, "current")

      await new Promise<void>((resolveClose) => {
        rizzServer.closeAllConnections?.()
        rizzServer.close(() => resolveClose())
      })
      const probedStopped = await probeHealthTargets(resolved.config, liveSnaps, {
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url === "http://127.0.0.1:8792/health") return new Response("down", { status: 503 })
          return fetch(input, init)
        },
      })
      assert.equal(probedStopped.find((s) => s.name === "svc-rizzstructions")?.status, "failed")
      assert.equal(probedStopped.find((s) => s.name === "svc-squirrelevant")?.status, "failed")
    } finally {
      if (rizzServer.listening) {
        await new Promise<void>((resolveClose) => {
          rizzServer.closeAllConnections?.()
          rizzServer.close(() => resolveClose())
        })
      }
    }
  })

  it("refuses malformed cmoniq-tools.json in User Mode, catches shadowed npm desiredVersion, and falls back on missing flock", async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    writeFileSync(registryPath, "{ malformed json", "utf8")
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }

    const badResolve = resolveWotterConfig(join(dir, "absent-config.json"), {
      explicitConfig: false,
      env,
    })
    assert.equal(badResolve.ok, false)
    if (!badResolve.ok) assert.match(badResolve.reason, /REFUSED:.*malformed/)
    assert.throws(() => buildUserModeConfig({ env }), /REFUSED:.*malformed/)

    let stderr = ""
    const cliCode = await runCli(["status"], {
      env,
      io: { out: () => {}, err: (t) => { stderr += t } },
    })
    assert.equal(cliCode, 1)
    assert.match(stderr, /REFUSED:.*malformed/)

    // updateNpmPackageTarget fails loudly when observed !== desiredVersion (shadowed binary on PATH).
    const shadowed = await updateNpmPackageTarget(
      {
        name: "npm-rattorney",
        kind: "npm-package",
        tool: "rattorney",
        packageName: "@cmoniq/cmoniq-rattorney",
        desiredVersion: "0.12.0",
        dependsOn: [],
      },
      { run: async () => ({ exitCode: 0, stdout: "added 1 package", stderr: "" }) },
      {},
      { readInstalledVersion: () => "0.11.0" },
    )
    assert.equal(shadowed.action, "failed")
    assert.equal(shadowed.status, "failed")
    assert.match(shadowed.reason, /0\.11\.0.*0\.12\.0/)
    assert.match(shadowed.reason, /shadowed/)

    // acquireSingleFlightLock falls back to acquireAtomicFileLock when flock binary returns ENOENT.
    const lockStateDir = join(dir, "flock-fallback-state")
    const fallbackLock = acquireSingleFlightLock(lockStateDir, {
      flockBinary: "nonexistent-flock-binary-for-wotter-test",
    })
    assert.ok(fallbackLock)
    assert.equal(
      acquireSingleFlightLock(lockStateDir, { flockBinary: "nonexistent-flock-binary-for-wotter-test" }),
      null,
    )
    fallbackLock.release()
  })

  it("derives and inspects mcp-server targets in zero-config User Mode without requiring repoRoot", () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    const fakePkg = join(dir, "global-node-modules", "@cmoniq", "cmoniq-rattorney")
    const fakeDist = join(fakePkg, "dist", "src")
    const fakeBinDir = join(dir, "bin")
    mkdirSync(fakeDist, { recursive: true })
    mkdirSync(fakeBinDir, { recursive: true })
    writeFileSync(join(fakePkg, "package.json"), JSON.stringify({ name: "@cmoniq/cmoniq-rattorney", version: "0.12.0" }))
    writeFileSync(join(fakeDist, "cli.js"), "#!/usr/bin/env node\n")
    writeFileSync(
      join(fakePkg, "dist", "build-identity.json"),
      JSON.stringify({ identity: "newbuild12345678", builtAt: new Date().toISOString() }),
    )
    symlinkSync(join(fakeDist, "cli.js"), join(fakeBinDir, "rattorney"))

    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      PATH: fakeBinDir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "rattorney", { package: "@cmoniq/cmoniq-rattorney", enabled: true })
    upsertCmoniqToolEntry(registryPath, "reqcoon", { package: "@cmoniq/cmoniq-reqcoon", enabled: true })
    upsertCmoniqToolEntry(registryPath, "converseal", { package: "@cmoniq/cmoniq-converseal", enabled: true })
    upsertCmoniqToolEntry(registryPath, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: true })
    upsertCmoniqToolEntry(registryPath, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })

    const config = buildUserModeConfig({ env })
    const mcpTargets = config.targets.filter((t) => t.kind === "mcp-server")
    assert.deepEqual(
      mcpTargets.map((t) => t.name).sort(),
      ["mcp-converseal", "mcp-rattorney", "mcp-reqcoon", "mcp-rizzstructions"],
    )
    const mcpRattorney = mcpTargets.find((t) => t.name === "mcp-rattorney")
    assert.equal(mcpRattorney?.kind === "mcp-server" ? mcpRattorney.packageDir : undefined, fakePkg)

    // Detects stale running process for resolved packageDir and handles unresolved/empty hosts cleanly.
    const snapshots = inspectTargets(config, {
      deps: {
        env,
        readInstalledVersion: () => "0.12.0",
        listProcesses: () => [
          {
            pid: 5555,
            parentPid: 1000,
            cmdline: ["node", join(fakeDist, "cli.js"), "mcp"],
            entryScript: join(fakeDist, "cli.js"),
            loaded: {
              entry: join(fakeDist, "cli.js"),
              buildDir: join(fakePkg, "dist"),
              identity: "oldbuild00000000",
              envIdentity: "oldbuild00000000",
              startedAt: 1000,
              builtAt: 900,
              replacedAfterStart: false,
            },
            idePid: 1000,
            ideName: "claude",
          },
        ],
      },
    })
    const rattSnap = snapshots.find((s) => s.name === "mcp-rattorney")
    assert.equal(rattSnap?.status, "stale")
    assert.match(rattSnap?.reason ?? "", /pid=5555/)
    const reqSnap = snapshots.find((s) => s.name === "mcp-reqcoon")
    assert.equal(reqSnap?.status, "current")
    assert.equal(reqSnap?.observedIdentity, "0 running")

    // Non-Linux / zero-process host never crashes.
    const emptySnaps = inspectTargets(config, {
      deps: { env, readInstalledVersion: () => "0.12.0", listProcesses: () => [] },
    })
    assert.equal(emptySnaps.find((s) => s.name === "mcp-rattorney")?.status, "current")
  })

  it("keeps wotter update exit 0 and svc-quotapus unknown while quotapus is unconfigured, then starts it once configured", async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    const stateDir = join(dir, "state")
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })
    upsertCmoniqToolEntry(registryPath, "quotapus", { package: "@cmoniq/cmoniq-quotapus", enabled: true })

    // Seed a stale prior failure to confirm unconfigured quotapus clears stale failure overlays too.
    writeWotterState(stateDir, {
      appliedIdentity: {},
      failures: {
        "svc-quotapus": {
          desiredIdentity: "stale00000000000",
          reason: "health check failed: fetch failed",
          failedAt: new Date().toISOString(),
        },
      },
    })

    const config = buildUserModeConfig({ env, stateDir })
    let quotapusConfigured = false
    let squirrUp = false
    let quotapusUp = false
    const started: string[][] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "http://127.0.0.1:8792/health") return new Response('{"status":"ok"}', { status: squirrUp ? 200 : 503 })
      if (url === "http://127.0.0.1:8791/health") return new Response('{"status":"ok"}', { status: quotapusUp ? 200 : 503 })
      return new Response("not found", { status: 404 })
    }
    const startDetached = async (cmd: readonly string[]) => {
      started.push([...cmd])
      if (cmd[0] === "squirrelevant") squirrUp = true
      if (cmd[0] === "quotapus") quotapusUp = true
      return { ok: true, detail: "started detached" }
    }
    const inspectDeps = {
      env,
      readInstalledVersion: () => "0.7.1",
      isToolConfigured: (bin: string) => bin !== "quotapus" || quotapusConfigured,
    }

    // Before configuration: status reports svc-quotapus as unknown (neither outdated nor failed).
    const before = inspectTargets(config, { filterNames: ["svc-quotapus"], deps: inspectDeps })
    assert.equal(before[0]?.status, "unknown")
    assert.match(before[0]?.reason ?? "", /quotapus check/)

    // wotter update (both regular and --force) succeeds and never tries to launch quotapus serve.
    const updUnconfigured = await updateTargets(config, {
      filterNames: ["svc-squirrelevant", "svc-quotapus"],
      startDetached,
      fetchImpl,
      inspectDeps,
    })
    assert.equal(updUnconfigured.ok, true, JSON.stringify(updUnconfigured.results))
    assert.deepEqual(started, [["squirrelevant", "serve"]])
    assert.equal(updUnconfigured.results.find((r) => r.name === "svc-quotapus")?.action, "unchanged")
    assert.equal(updUnconfigured.results.find((r) => r.name === "svc-quotapus")?.status, "unknown")

    const forcedUnconfigured = await updateTargets(config, {
      force: true,
      filterNames: ["svc-quotapus"],
      startDetached,
      fetchImpl,
      inspectDeps,
    })
    assert.equal(forcedUnconfigured.ok, true)
    assert.deepEqual(started, [["squirrelevant", "serve"]])

    // Once quotapus check passes, status marks svc-quotapus outdated and update starts it cleanly.
    quotapusConfigured = true
    const ready = inspectTargets(config, { filterNames: ["svc-quotapus"], deps: inspectDeps })
    assert.equal(ready[0]?.status, "outdated")

    const updConfigured = await updateTargets(config, {
      filterNames: ["svc-quotapus"],
      startDetached,
      fetchImpl,
      inspectDeps,
    })
    assert.equal(updConfigured.ok, true, JSON.stringify(updConfigured.results))
    assert.deepEqual(started, [["squirrelevant", "serve"], ["quotapus", "serve"]])
    const after = await probeHealthTargets(
      config,
      inspectTargets(config, { filterNames: ["svc-quotapus"], deps: inspectDeps }),
      { fetchImpl },
    )
    assert.equal(after[0]?.status, "current")
  })

  it("propagates upgraded npm-package versions to dependent services so wotter status is immediately current after wotter update", async () => {
    const dir = makeTempDir()
    const registryPath = join(dir, "cmoniq-tools.json")
    const stateDir = join(dir, "state")
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "squirrelevant", { package: "@cmoniq/cmoniq-squirrelevant", enabled: true })

    const config = buildUserModeConfig({ env, stateDir })
    let installedVersion = "0.6.0"
    let running = false
    const fetchImpl: typeof fetch = async () => new Response('{"status":"ok"}', { status: running ? 200 : 503 })
    const startDetached = async () => { running = true; return { ok: true, detail: "started" } }
    const inspectDeps = { env, readInstalledVersion: () => installedVersion }

    // Initial update records 0.6.0.
    const first = await updateTargets(config, { filterNames: ["svc-squirrelevant"], startDetached, fetchImpl, inspectDeps })
    assert.equal(first.ok, true)

    // Forced npm upgrade to 0.7.0 must propagate 0.7.0 into desiredByName before svc-squirrelevant runs.
    const upgraded = await updateTargets(config, {
      force: true,
      filterNames: ["npm-squirrelevant", "svc-squirrelevant"],
      runner: {
        run: async () => {
          installedVersion = "0.7.0"
          return { exitCode: 0, stdout: "added 1 package", stderr: "" }
        },
      },
      startDetached,
      fetchImpl,
      inspectDeps,
    })
    assert.equal(upgraded.ok, true, JSON.stringify(upgraded.results))

    const statusSnaps = await probeHealthTargets(
      config,
      inspectTargets(config, { filterNames: ["npm-squirrelevant", "svc-squirrelevant"], deps: inspectDeps }),
      { fetchImpl },
    )
    assert.equal(statusSnaps.find((s) => s.name === "npm-squirrelevant")?.status, "current")
    assert.equal(statusSnaps.find((s) => s.name === "svc-squirrelevant")?.status, "current")
  })

  it("treats pushFunction-authored rizzplays with matching outer inputHash as current and refreshes via pushFunction when inputs change", async () => {
    const dir = makeTempDir()
    const home = join(dir, "home")
    const xdgCfg = join(home, ".config")
    const registryPath = join(xdgCfg, "cmoniq", "cmoniq-tools.json")
    const deckDir = join(dir, "rattorney-deck")
    const slicesDir = join(deckDir, "slices")
    const toolCfgDir = join(xdgCfg, "rattorney")
    const toolCfgPath = join(toolCfgDir, "config.json")
    mkdirSync(join(home, ".claude", "plugins"), { recursive: true })
    mkdirSync(slicesDir, { recursive: true })
    mkdirSync(toolCfgDir, { recursive: true })

    writeFileSync(join(slicesDir, "overview.md"), "# Overview\n\nRattorney rule.\n")
    writeFileSync(join(slicesDir, "worktrees.md"), "Worktree feature enabled.\n")
    writeFileSync(
      join(deckDir, "rizzdeck.json"),
      JSON.stringify({
        schemaVersion: 1,
        tool: "rattorney",
        version: "1.0.0",
        configDefaults: { features: { worktrees: false } },
        conditions: { worktrees: { eq: { path: "config.features.worktrees", value: true } } },
        skills: [
          {
            id: "use-rattorney",
            license: "Apache-2.0",
            title: "Using rattorney",
            description: { base: "Use rattorney." },
            rizzplay: { priority: "normal", forms: { brief: "B.", nudge: "N." } },
            sections: [
              { id: "overview", heading: "Overview", slices: [{ file: "slices/overview.md" }] },
              { id: "wt", heading: "Worktrees", slices: [{ file: "slices/worktrees.md", when: { condition: { name: "worktrees" } } }] },
            ],
          },
        ],
      }),
    )
    // Extra non-projected key mimics rattorney's config.json/charter.json fields omitted by rattorneySkillConfig.
    writeFileSync(toolCfgPath, JSON.stringify({ features: { worktrees: false }, store: { requests_db: "rattorney_requests" } }))

    const rizzlerEntry = import.meta.resolve("@cmoniq/cmoniq-rizzler")
    const configEntry = import.meta.resolve("@cmoniq/cmoniq-config")
    const pushModulePath = join(dir, "push-rattorney.mjs")
    writeFileSync(
      pushModulePath,
      [
        `import { readFileSync, existsSync } from "node:fs"`,
        `import { cmoniqToolsPath, readCmoniqToolsRegistry } from ${JSON.stringify(configEntry)}`,
        `import { loadRizzdeck, pushRizzplaysOfTool } from ${JSON.stringify(rizzlerEntry)}`,
        `export function pushRattorneyTestRizzplay(options = {}) {`,
        `  const env = options.env ?? process.env`,
        `  const reg = readCmoniqToolsRegistry(cmoniqToolsPath(env))`,
        `  const deck = loadRizzdeck(${JSON.stringify(deckDir)})`,
        `  const raw = existsSync(${JSON.stringify(toolCfgPath)}) ? JSON.parse(readFileSync(${JSON.stringify(toolCfgPath)}, "utf8")) : {}`,
        `  const projected = { features: { worktrees: Boolean(raw.features?.worktrees) } }`,
        `  const report = pushRizzplaysOfTool("rattorney", deck, ${JSON.stringify(deckDir)}, [${JSON.stringify(toolCfgPath)}], reg, env, Boolean(options.dryRun), projected)`,
        `  return { ...report, tool: "rattorney", dryRun: Boolean(options.dryRun) }`,
        `}`,
      ].join("\n"),
    )

    const env: NodeJS.ProcessEnv = {
      HOME: home,
      XDG_CONFIG_HOME: xdgCfg,
      XDG_STATE_HOME: join(home, ".local", "state"),
      CMONIQ_TOOLS_FILE: registryPath,
    }
    upsertCmoniqToolEntry(registryPath, "rizzstructions", { package: "@cmoniq/cmoniq-rizzstructions", enabled: true })
    upsertCmoniqToolEntry(registryPath, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
      governedBy: "rizzstructions",
      rizzdeck: deckDir,
      configFiles: [toolCfgPath],
      pushFunction: { entry: pushModulePath, push: "pushRattorneyTestRizzplay" },
    })
    installIdePlugin({ ides: ["claude-code"], env, registerWithIde: false })

    // Write the rizzplay via the tool's own pushFunction (same as `rizzstructions adopt rattorney`).
    const pushMod = (await import(pathToFileURL(pushModulePath).href)) as {
      pushRattorneyTestRizzplay: (opts: { env: NodeJS.ProcessEnv }) => { files: readonly string[] }
    }
    const pushed = pushMod.pushRattorneyTestRizzplay({ env })
    assert.equal(pushed.files.length, 1)

    const config = buildUserModeConfig({ env, stateDir: join(dir, "state") })
    const inspectDeps = { env, readInstalledVersion: () => "0.14.0" }

    // Immediately after push, wotter status must report skills-rattorney current (no false outdated).
    const fresh = inspectTargets(config, { filterNames: ["skills-rattorney"], deps: inspectDeps })
    assert.equal(fresh[0]?.status, "current", fresh[0]?.reason)

    // Changing config.json invalidates the outer inputHash -> wotter status reports outdated.
    writeFileSync(toolCfgPath, JSON.stringify({ features: { worktrees: true }, store: { requests_db: "rattorney_requests" } }))
    const stale = inspectTargets(config, { filterNames: ["skills-rattorney"], deps: inspectDeps })
    assert.equal(stale[0]?.status, "outdated")

    // wotter update invokes the tool's pushFunction -> skills-rattorney returns to current immediately.
    const updated = await updateTargets(config, { filterNames: ["skills-rattorney"], inspectDeps })
    assert.equal(updated.ok, true, JSON.stringify(updated.results))
    assert.equal(updated.results.find((r) => r.name === "skills-rattorney")?.action, "updated")
    const afterUpdate = inspectTargets(config, { filterNames: ["skills-rattorney"], deps: inspectDeps })
    assert.equal(afterUpdate[0]?.status, "current", afterUpdate[0]?.reason)
    // Verify the tool's projected compilation actually ran (new slice is present in the stored rizzplay).
    assert.match(readFileSync(pushed.files[0]!, "utf8"), /Worktree feature enabled\./)
  })
})
