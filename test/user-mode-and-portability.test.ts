import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"
import { inspectNpmPackageTarget, updateNpmPackageTarget } from "../src/inspect-npm.js"
import { acquireAtomicFileLock, LOCK_FILENAME } from "../src/state-lock.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { buildDesignTokenCss } from "../src/ui-tokens.js"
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
      assert.match(html, /Service Cockpit/)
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
})
