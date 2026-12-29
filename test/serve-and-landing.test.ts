import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { stampPackageBuild } from "../src/build-identity.js"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { serveLoop } from "../src/serve.js"
import { readWotterState, writeWotterState } from "../src/state-lock.js"
import {
  computeRequiredServiceBackoffMs,
  REQUIRED_SERVICE_RETRY_INITIAL_MS,
  REQUIRED_SERVICE_RETRY_MAX_MS,
} from "../src/retry-backoff.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-serve-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

/** Two poll intervals: the default of wotter and another one, so a fixed number cannot pass. */
const DASHBOARD_POLL_INTERVALS_SECONDS = [60, 25]

describe("dashboard snapshot cache of wotter serve", () => {
  it("keeps a snapshot for one poll interval, so that open dashboards do not rerun every health check", async () => {
    for (const pollIntervalSeconds of DASHBOARD_POLL_INTERVALS_SECONDS) {
      const dir = makeTempDir()
      const cfgPath = join(dir, "wotter.json")
      writeFileSync(
        cfgPath,
        JSON.stringify({ mode: "user", pollIntervalSeconds, uiPort: 0, stateDir: join(dir, "state"), targets: [] }),
      )
      const loaded = loadConfig(cfgPath)
      assert.equal(loaded.ok, true)
      if (!loaded.ok) return

      const cacheTtls: (number | undefined)[] = []
      await serveLoop({
        config: loaded.config,
        logger: createLogger({ name: "wotter-test", logDir: join(dir, "logs"), console: false }),
        maxCycles: 1,
        runUpdate: async () => ({ ok: true, lockedOut: false, results: [], loggableChanges: 0 }),
        checkSelfReplaced: () => false,
        startUi: async (options) => {
          cacheTtls.push(options.snapshotCacheTtlMs)
          return null
        },
      })

      assert.deepEqual(cacheTtls, [pollIntervalSeconds * 1000])
    }
  })
})

describe("SRQ-WOT-003: wotter serve interval loop, unchanged-failure suppression, and landing integration", () => {
  it("runs at configured interval, logs via cmon-logging, and skips repeated identical failures until sources change or --force", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(join(repo, "pkg-flaky", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-flaky", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-flaky", "src", "index.ts"), "export const v = 1\n")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        pollIntervalSeconds: 15,
        uiPort: 0,
        stateDir,
        targets: [{ name: "pkg-flaky", kind: "package-build", packageDir: "pkg-flaky" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let buildAttempts = 0
    let shouldFail = true
    const runner: CommandRunner = {
      async run(command) {
        if (command.join(" ") === "npm run build") {
          buildAttempts += 1
          if (shouldFail) return { exitCode: 1, stdout: "", stderr: "broken build" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }

    const sleepCalls: number[] = []
    const logger = createLogger({ name: "wotter-test", logDir, console: false })

    // Run 3 serve cycles with unchanged failing source -> build should run only ONCE!
    const cycles = await serveLoop({
      config: loaded.config,
      logger,
      maxCycles: 3,
      runUpdate: (cfg, opts) => updateTargets(cfg, { ...opts, runner }),
      sleep: async (ms) => {
        sleepCalls.push(ms)
      },
    })

    assert.equal(cycles, 3)
    assert.deepEqual(sleepCalls, [15_000, 15_000])
    assert.equal(buildAttempts, 1)

    // --force retries even when source identity has not changed.
    const forced = await updateTargets(loaded.config, { force: true, skipUnchangedFailures: true, runner, logger })
    assert.equal(forced.ok, false)
    assert.equal(buildAttempts, 2)

    // When source changes, the next serve cycle retries and succeeds.
    shouldFail = false
    writeFileSync(join(repo, "pkg-flaky", "src", "index.ts"), "export const v = 2\n")
    const recovered = await updateTargets(loaded.config, { skipUnchangedFailures: true, runner, logger })
    assert.equal(recovered.ok, true)
    assert.equal(buildAttempts, 3)
    assert.equal(recovered.results[0]?.action, "updated")
  })

  it("wires .rattorney/land.json to wotter update and retires legacy rebuild/refresh scripts", (t) => {
    const repoRoot = resolve(import.meta.dirname, "../../../..")
    const landPath = join(repoRoot, ".rattorney", "land.json")
    if (!existsSync(landPath)) {
      t.skip("monorepo .rattorney/land.json not present in standalone repository")
      return
    }
    const land = JSON.parse(readFileSync(landPath, "utf8")) as { after?: string[]; after_unlocked?: string[] }
    const postLand = [...(land.after ?? []), ...(land.after_unlocked ?? [])]
    assert.equal(
      postLand.some((cmd) => cmd.includes("wotter") && cmd.includes("update")),
      true,
      "expected .rattorney/land.json post-landing hook to invoke wotter update",
    )
    assert.equal(existsSync(join(repoRoot, "02_configs", "git", "rebuild_changed_packages.sh")), false)
    assert.equal(existsSync(join(repoRoot, "02_configs", "git", "refresh_services.mjs")), false)
    assert.equal(existsSync(join(repoRoot, "02_configs", "git", "build_identity.mjs")), false)
  })

  it("retries transient required-service failures with bounded exponential backoff while keeping non-required targets suppressed", async () => {
    assert.equal(computeRequiredServiceBackoffMs(1), REQUIRED_SERVICE_RETRY_INITIAL_MS)
    assert.equal(computeRequiredServiceBackoffMs(2), REQUIRED_SERVICE_RETRY_INITIAL_MS * 2)
    assert.equal(computeRequiredServiceBackoffMs(3), REQUIRED_SERVICE_RETRY_INITIAL_MS * 4)
    assert.equal(computeRequiredServiceBackoffMs(4), REQUIRED_SERVICE_RETRY_INITIAL_MS * 8)
    assert.equal(computeRequiredServiceBackoffMs(5), REQUIRED_SERVICE_RETRY_MAX_MS)
    assert.equal(computeRequiredServiceBackoffMs(20), REQUIRED_SERVICE_RETRY_MAX_MS)

    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const stateDir = join(dir, "state")
    const logDir = join(dir, "logs")
    mkdirSync(join(repo, "pkg-ui", "src"), { recursive: true })
    mkdirSync(join(repo, "pkg-ui", "dist"), { recursive: true })
    writeFileSync(join(repo, "pkg-ui", "package.json"), JSON.stringify({ name: "pkg-ui" }))
    writeFileSync(join(repo, "pkg-ui", "src", "index.ts"), "export const ui = 1\n")
    const pkgId = stampPackageBuild(repo, "pkg-ui")!
    assert.ok(pkgId)

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        stateDir,
        pendingRefreshFile: join(dir, "pending.json"),
        targets: [
          { name: "pkg-ui", kind: "package-build", packageDir: "pkg-ui" },
          {
            name: "svc-ui",
            kind: "service",
            required: true,
            unit: "svc-ui",
            packageDir: "pkg-ui",
            dependsOn: ["pkg-ui"],
            healthCheck: { url: "http://127.0.0.1:19998/healthz", expectStatus: 200, timeoutMs: 200 },
            postRestartDelayMs: 0,
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    let now = Date.parse("2026-12-25T12:00:00.000Z")
    let pid = 0
    let startAttempts = 0
    let shouldFailStart = true
    const inspectDeps = {
      readUnitPid: () => ({ active: pid > 0, pid }),
      readLoadedBuild: (runningPid: number) =>
        runningPid > 0
          ? { entry: "/fake/cli.js", buildDir: "/fake", identity: pkgId, startedAt: 1000, builtAt: 900, replacedAfterStart: false }
          : null,
    }
    const runner: CommandRunner = {
      async run(command) {
        if (command[0] === "systemctl" && command[3] === "svc-ui") {
          startAttempts += 1
          if (shouldFailStart) return { exitCode: 1, stdout: "", stderr: "transient port bind race" }
          pid = 800 + startAttempts
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    }
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    const events: string[] = []
    const logger = createLogger({
      name: "wotter-backoff-test",
      logDir,
      console: false,
      sinks: [{ write: (e) => { if (e.event) events.push(e.event) } }],
    })

    // Failure #1 at t=0 -> schedules nextRetryAt = +2m.
    const fail1 = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(fail1.ok, false)
    assert.equal(startAttempts, 1)
    const state1 = readWotterState(stateDir)
    assert.equal(state1.failures["svc-ui"]?.consecutiveFailures, 1)
    assert.equal(Date.parse(state1.failures["svc-ui"]!.nextRetryAt!), now + REQUIRED_SERVICE_RETRY_INITIAL_MS)

    // At t=+1m (before backoff window) -> suppressed cleanly.
    now += 60_000
    const suppressed1 = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(suppressed1.results.find((r) => r.name === "svc-ui")?.action, "skipped-unchanged-failure")
    assert.match(suppressed1.results.find((r) => r.name === "svc-ui")!.reason, /next retry at/)
    assert.equal(startAttempts, 1)

    // At t=+2m -> retries automatically; failure #2 doubles backoff to 4m without spamming error logs.
    now += 60_000
    const fail2 = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(fail2.ok, false)
    assert.equal(startAttempts, 2)
    assert.equal(events.filter((e) => e === "wotter.target.failed").length, 1)
    const state2 = readWotterState(stateDir)
    assert.equal(state2.failures["svc-ui"]?.consecutiveFailures, 2)
    assert.equal(Date.parse(state2.failures["svc-ui"]!.nextRetryAt!), now + REQUIRED_SERVICE_RETRY_INITIAL_MS * 2)

    // At t=+5m (3m after fail2, still under 4m) -> still suppressed.
    now += 3 * 60_000
    const suppressed2 = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(suppressed2.results.find((r) => r.name === "svc-ui")?.action, "skipped-unchanged-failure")
    assert.equal(startAttempts, 2)

    // At t=+6m (4m after fail2) -> transient issue clears and service recovers automatically!
    now += 60_000
    shouldFailStart = false
    const recovered = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(recovered.ok, true)
    assert.equal(startAttempts, 3)
    assert.equal(recovered.results.find((r) => r.name === "svc-ui")?.action, "updated")
    assert.equal(readWotterState(stateDir).failures["svc-ui"], undefined)

    // Legacy state.json failure record lacking nextRetryAt still retries once failedAt + 2m passes.
    pid = 0
    const legacyState = readWotterState(stateDir)
    legacyState.failures["svc-ui"] = {
      desiredIdentity: pkgId,
      reason: "legacy failure without nextRetryAt",
      failedAt: new Date(now - REQUIRED_SERVICE_RETRY_INITIAL_MS - 1000).toISOString(),
    }
    writeWotterState(stateDir, legacyState)
    const legacyRecovered = await updateTargets(loaded.config, {
      skipUnchangedFailures: true, runner, fetchImpl, inspectDeps, logger, nowMs: () => now,
    })
    assert.equal(legacyRecovered.ok, true)
    assert.equal(legacyRecovered.results.find((r) => r.name === "svc-ui")?.action, "updated")
  })

  it("declares always-on reqcoon-ui, rizzstructions-ui, and expanded online health checks in workstation.json", (t) => {
    const pkgRoot = resolve(import.meta.dirname, "../..")
    const monorepoRoot = resolve(pkgRoot, "../..")
    const cfgPath = join(monorepoRoot, "02_configs/wotter/workstation.json")
    if (!existsSync(cfgPath)) {
      t.skip("personal workstation.json is not present in the public repository")
      return
    }
    const loaded = loadConfig(cfgPath, {
      ...process.env,
      WOTTER_REPO_ROOT: monorepoRoot,
      WOTTER_HOSTNAME: "simon-desktop",
    })
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const byName = new Map(loaded.config.targets.map((t) => [t.name, t]))
    const reqcoonUi = byName.get("reqcoon-ui")
    assert.ok(reqcoonUi && reqcoonUi.kind === "service")
    assert.equal(reqcoonUi.required, true)
    assert.equal(reqcoonUi.unit, "reqcoon-ui")
    assert.equal(reqcoonUi.healthCheck?.url, "http://127.0.0.1:4173/healthz")

    const rizzUi = byName.get("rizzstructions-ui")
    assert.ok(rizzUi && rizzUi.kind === "service")
    assert.equal(rizzUi.required, true)
    assert.equal(rizzUi.unit, "rizzstructions-ui")
    assert.equal(rizzUi.healthCheck?.url, "http://127.0.0.1:4174/healthz")

    const sitePreview = byName.get("cmoniq-site-preview")
    assert.ok(sitePreview && sitePreview.kind === "service")
    assert.equal(sitePreview.required, true)
    assert.equal(sitePreview.healthCheck?.url, "http://127.0.0.1:4177/healthz")
    // The stamp lies in dist/ and the server runs from .build/, so the build target alone tells it to restart.
    assert.equal(sitePreview.packageDir, undefined)
    assert.deepEqual(sitePreview.dependsOn, ["pkg-cmoniq-site"])

    for (const name of [
      "cmoniq-site",
      "board-forgejo",
      "board-docs",
      "board-ai",
      "board-homepage",
      "board-mail",
      "board-outbox",
      "board-ntfy",
      "board-matrix",
      "board-photos",
      "board-vault",
      "board-rattorney",
      "board-quotapus",
      "board-reqcoon-records",
    ]) {
      const hc = byName.get(name)
      assert.ok(hc && hc.kind === "health-check", `expected health-check target "${name}" in workstation.json`)
      assert.ok(hc.healthCheck.url, `expected HTTP(S) URL on health-check target "${name}"`)
    }

    const hmgLoaded = loadConfig(cfgPath, {
      ...process.env,
      WOTTER_REPO_ROOT: monorepoRoot,
      WOTTER_HOSTNAME: "HMG70",
    })
    assert.equal(hmgLoaded.ok, true)
    if (!hmgLoaded.ok) return
    const hmgNames = new Set(hmgLoaded.config.targets.map((t) => t.name))
    for (const sharedUi of ["reqcoon-ui", "rizzstructions-ui", "rattorney-ui"]) {
      assert.ok(hmgNames.has(sharedUi), `expected "${sharedUi}" to remain enabled on HMG70`)
    }
    for (const desktopOnlyUi of [
      "tracehound-ui",
      "benchhound-ui",
      "cmoniq-site-preview",
      "cmoniq-design-preview",
      "cmoniq-tools-design-preview",
    ]) {
      assert.ok(!hmgNames.has(desktopOnlyUi), `expected "${desktopOnlyUi}" to be desktop-only and excluded on HMG70`)
    }
    assert.ok(hmgNames.has("slot-codex"), "slot-codex is controlled by cmoniq-tools.json rather than workstation.json includedOnHosts")
  })
})
