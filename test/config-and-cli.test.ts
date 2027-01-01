import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import * as wotterApi from "../src/index.js"
import { parseCliArgs, USAGE } from "../src/cli-args.js"
import { runCli } from "../src/cli.js"
import { loadConfig } from "../src/config.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-cfg-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("SRQ-WOT-004: strict configuration and CLI validation (WF-WOT-04)", () => {
  it("refuses unknown top-level config key with nearest valid option and way out", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        pollIntervalSecnds: 30,
        targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, false)
    assert.match(loaded.reason, /REFUSED:.*pollIntervalSecnds/)
    assert.match(loaded.reason, /nearest valid option: pollIntervalSeconds/)
    assert.match(loaded.reason, /way out:/)
  })

  it("refuses unknown target kind with nearest valid option", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [{ name: "svc", kind: "servce", unit: "foo" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, false)
    assert.match(loaded.reason, /received: "servce"/)
    assert.match(loaded.reason, /nearest valid option: service/)
  })

  it("refuses invalid pollIntervalSeconds and missing repoRoot", () => {
    const dir = makeTempDir()
    const missingCfg = join(dir, "missing-repo.json")
    writeFileSync(
      missingCfg,
      JSON.stringify({
        repoRoot: join(dir, "does-not-exist"),
        targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const missingRes = loadConfig(missingCfg)
    assert.equal(missingRes.ok, false)
    assert.match(missingRes.reason, /missing or unreadable/)

    const repo = join(dir, "repo")
    mkdirSync(repo)
    const badPollCfg = join(dir, "bad-poll.json")
    writeFileSync(
      badPollCfg,
      JSON.stringify({
        repoRoot: repo,
        pollIntervalSeconds: -5,
        targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const badPollRes = loadConfig(badPollCfg)
    assert.equal(badPollRes.ok, false)
    assert.match(badPollRes.reason, /pollIntervalSeconds/)
    assert.match(badPollRes.reason, /received: -5/)
  })

  it("refuses cyclic target dependencies naming the cycle", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const cfgPath = join(dir, "cycle.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [
          { name: "alpha", kind: "package-build", packageDir: "a", dependsOn: ["beta"] },
          { name: "beta", kind: "package-build", packageDir: "b", dependsOn: ["alpha"] },
        ],
      }),
    )
    const res = loadConfig(cfgPath)
    assert.equal(res.ok, false)
    assert.match(res.reason, /cyclic target dependency/i)
    assert.match(res.reason, /alpha -> beta -> alpha/)
  })

  it("refuses unknown CLI subcommand and unknown CLI flags with nearest match", async () => {
    const badCmd = parseCliArgs(["stats"], "/tmp/c.json")
    assert.equal(badCmd.kind, "refusal")
    assert.match(badCmd.reason, /unknown subcommand "stats"/)
    assert.match(badCmd.reason, /nearest valid option: status/)

    const badFlag = parseCliArgs(["update", "--forc"], "/tmp/c.json")
    assert.equal(badFlag.kind, "refusal")
    assert.match(badFlag.reason, /unknown flag "--forc"/)
    assert.match(badFlag.reason, /nearest valid option: --force/)

    const waitCmd = parseCliArgs(["update", "--wait"], "/tmp/c.json")
    assert.equal(waitCmd.kind, "command")
    assert.equal(waitCmd.command, "update")
    assert.equal(waitCmd.wait, true)

    const badWaitOnStatus = parseCliArgs(["status", "--wait"], "/tmp/c.json")
    assert.equal(badWaitOnStatus.kind, "refusal")

    let stderr = ""
    const code = await runCli(["updte"], {
      io: { out: () => {}, err: (t) => { stderr += t } },
    })
    assert.equal(code, 2)
    assert.match(stderr, /nearest valid option: update/)
  })

  it("refuses unknown target filter before mutating anything", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [{ name: "pkg-alpha", kind: "package-build", packageDir: "a" }],
      }),
    )
    let stderr = ""
    const code = await runCli(["status", "--config", cfgPath, "pkg-alpa"], {
      io: { out: () => {}, err: (t) => { stderr += t } },
    })
    assert.equal(code, 2)
    assert.match(stderr, /unknown target "pkg-alpa"/)
    assert.match(stderr, /nearest valid option: pkg-alpha/)
  })

  it("wotter status surfaces a failed health command's structured reason and drill-down command while keeping exit code fallback", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [
          {
            name: "worktrees-attention",
            kind: "health-check",
            healthCheck: {
              command: [
                process.execPath,
                "-e",
                'process.stderr.write("rattorney.worktree.cleaned\\n"); process.stdout.write(JSON.stringify({ reason: "2 worktrees need attention: 3dfb90fe (process 696762, idle 58 h), a2c71f9f (dirty, idle 12 h)", wayOut: "rattorney worktree clean" })); process.exit(1)',
              ],
              timeoutMs: 5000,
            },
          },
          {
            name: "bare-failure",
            kind: "health-check",
            healthCheck: {
              command: [process.execPath, "-e", 'process.stderr.write("boom\\n"); process.exit(3)'],
              timeoutMs: 5000,
            },
          },
        ],
      }),
    )

    let stdout = ""
    let stderr = ""
    const code = await runCli(["status", "--config", cfgPath], {
      io: {
        out: (t) => { stdout += t },
        err: (t) => { stderr += t },
      },
    })
    assert.equal(code, 0, stderr)
    assert.match(stdout, /worktrees-attention.*2 worktrees need attention: 3dfb90fe \(process 696762, idle 58 h\), a2c71f9f \(dirty, idle 12 h\)/)
    assert.match(stdout, /worktrees-attention.*rattorney worktree clean/)
    assert.doesNotMatch(stdout, /worktrees-attention.*rattorney\.worktree\.cleaned/)
    assert.match(stdout, /bare-failure.*health command exited 3: boom/)
  })

  it("isolates XDG roots in suite-setup, aligns uninstall/subcommand help, and matches docs/reference.md exports", async () => {
    assert.ok(process.env.XDG_STATE_HOME?.startsWith(tmpdir()), "suite-setup must isolate XDG_STATE_HOME under tmpdir")
    assert.match(USAGE, /wotter uninstall.*--ide <name>/)
    assert.match(USAGE, /--help \| -h/)

    let uninstallHelp = ""
    const helpCode = await runCli(["uninstall", "--help"], {
      io: { out: (t) => { uninstallHelp += t }, err: () => {} },
    })
    assert.equal(helpCode, 0)
    assert.match(uninstallHelp, /Usage \(wotter uninstall\):/)
    assert.match(uninstallHelp, /--ide/)

    let versionErr = ""
    const versionCode = await runCli(["--version", "--bogus"], {
      io: { out: () => {}, err: (t) => { versionErr += t } },
    })
    assert.equal(versionCode, 2)
    assert.match(versionErr, /REFUSED:.*--bogus/)

    let helpTopicErr = ""
    const topicCode = await runCli(["help", "bogus"], {
      io: { out: () => {}, err: (t) => { helpTopicErr += t } },
    })
    assert.equal(topicCode, 2)
    assert.match(helpTopicErr, /REFUSED:.*bogus/)

    const refPath = resolve(import.meta.dirname, "../../docs/reference.md")
    const refText = readFileSync(refPath, "utf8")
    const apiSection = refText.slice(refText.indexOf("## TypeScript Library API"))
    const exportedNames = [...apiSection.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)].map((m) => m[1]!)
    assert.ok(exportedNames.length >= 15)
    for (const name of exportedNames) {
      assert.equal(name in wotterApi, true, `docs/reference.md export "${name}" missing from src/index.ts`)
    }
  })

  it("expands ${HOME}, ${REPO_ROOT}, and ~ inside fallbackRestartCommand (SRQ-WOT-002 / SRQ-WOT-004)", () => {
    const dir = makeTempDir()
    const home = join(dir, "home")
    const repo = join(dir, "repo")
    mkdirSync(home, { recursive: true })
    mkdirSync(repo, { recursive: true })
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: repo,
        targets: [
          {
            name: "opencode",
            kind: "service",
            refreshCommand: ["${REPO_ROOT}/bin/reload"],
            fallbackRestartCommand: ["${HOME}/bin/restart", "~/cfg/opencode.json", "${REPO_ROOT}/scripts/restart.sh"],
            busyCheck: { exitNonZeroWhenBusyCommand: ["true"] },
            healthCheck: { command: ["true"] },
          },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath, { HOME: home })
    assert.equal(loaded.ok, true, loaded.ok ? "" : loaded.reason)
    if (!loaded.ok) return
    const svc = loaded.config.targets[0]!
    assert.equal(svc.kind, "service")
    if (svc.kind === "service") {
      assert.deepEqual(svc.fallbackRestartCommand, [
        join(home, "bin", "restart"),
        join(home, "cfg", "opencode.json"),
        join(repo, "scripts", "restart.sh"),
      ])
    }
  })

  it("refuses repeated --ide on single-IDE commands, --purge with pack uninstall, and --ide with bare uninstall", () => {
    for (const argv of [
      ["plan", "install", "core", "--ide", "claude-code", "--ide", "codex"],
      ["install", "core", "--ide", "claude-code", "--ide", "codex"],
      ["toggle", "disable", "--ide", "claude-code", "--ide", "codex"],
      ["uninstall", "core", "--ide", "claude-code", "--ide", "codex"],
    ]) {
      const res = parseCliArgs(argv, "/tmp/c.json")
      assert.equal(res.kind, "refusal", `expected refusal for ${argv.join(" ")}`)
      if (res.kind === "refusal") assert.match(res.reason, /at most one "--ide"/)
    }

    // Multi-IDE flags remain allowed on init and doctor.
    const multiInit = parseCliArgs(["init", "--yes", "--ide", "claude-code", "--ide", "codex"], "/tmp/c.json")
    assert.equal(multiInit.kind, "command")
    if (multiInit.kind === "command") assert.deepEqual(multiInit.ides, ["claude-code", "codex"])

    const purgePack = parseCliArgs(["uninstall", "core", "--purge", "--yes"], "/tmp/c.json")
    assert.equal(purgePack.kind, "refusal")
    if (purgePack.kind === "refusal") assert.match(purgePack.reason, /--purge.*cannot be combined/)

    const ideBare = parseCliArgs(["uninstall", "--ide", "claude-code"], "/tmp/c.json")
    assert.equal(ideBare.kind, "refusal")
    if (ideBare.kind === "refusal") assert.match(ideBare.reason, /--ide.*not bare/)
  })

  it("reports zero-config User Mode explicitly on wotter check when default config is absent and forwards inspectDeps on wotter update", async () => {
    const dir = makeTempDir()
    const env: NodeJS.ProcessEnv = {
      HOME: dir,
      XDG_CONFIG_HOME: join(dir, "xdg-cfg"),
      XDG_STATE_HOME: join(dir, "xdg-state"),
      CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
    }

    let textOut = ""
    const textCode = await runCli(["check"], {
      env,
      io: { out: (t) => { textOut += t }, err: () => {} },
    })
    assert.equal(textCode, 0)
    assert.match(textOut, /zero-config User Mode/)
    assert.match(textOut, /no config file/)

    let jsonOut = ""
    const jsonCode = await runCli(["check", "--json"], {
      env,
      io: { out: (t) => { jsonOut += t }, err: () => {} },
    })
    assert.equal(jsonCode, 0)
    const parsedCheck = JSON.parse(jsonOut) as { ok: boolean; mode: string; configExists: boolean }
    assert.equal(parsedCheck.ok, true)
    assert.equal(parsedCheck.mode, "user")
    assert.equal(parsedCheck.configExists, false)

    // Explicit missing --config must still fail.
    let errOut = ""
    const missingCode = await runCli(["check", "--config", join(dir, "missing.json")], {
      env,
      io: { out: () => {}, err: (t) => { errOut += t } },
    })
    assert.equal(missingCode, 1)
    assert.match(errOut, /REFUSED:/)

    // Forward options.inspectDeps into wotter update.
    const cfgPath = join(dir, "user-cfg.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mode: "user",
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "npm-rattorney",
            kind: "npm-package",
            tool: "rattorney",
            packageName: "@cmoniq/cmoniq-rattorney",
            desiredVersion: "0.12.0",
          },
        ],
      }),
    )
    let probeCalled = false
    let updateOut = ""
    const updateCode = await runCli(["update", "--config", cfgPath, "--json"], {
      env,
      inspectDeps: {
        readInstalledVersion: () => {
          probeCalled = true
          return "0.12.0"
        },
      },
      io: { out: (t) => { updateOut += t }, err: () => {} },
    })
    assert.equal(updateCode, 0)
    assert.equal(probeCalled, true)
    assert.equal(JSON.parse(updateOut).results[0]?.action, "unchanged")
  })

  it("validates workspaceDepsMode strictly and accepts offline-install, external, or omitted", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    mkdirSync(repo)

    for (const mode of ["offline-install", "external"] as const) {
      const cfgPath = join(dir, `mode-${mode}.json`)
      writeFileSync(
        cfgPath,
        JSON.stringify({
          repoRoot: repo,
          workspaceDepsMode: mode,
          targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
        }),
      )
      const loaded = loadConfig(cfgPath)
      assert.equal(loaded.ok, true)
      if (loaded.ok) assert.equal(loaded.config.workspaceDepsMode, mode)
    }

    const badPath = join(dir, "bad-deps-mode.json")
    writeFileSync(
      badPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: "externl",
        targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const bad = loadConfig(badPath)
    assert.equal(bad.ok, false)
    assert.match(bad.reason, /REFUSED:.*"workspaceDepsMode"/)
    assert.match(bad.reason, /received: "externl"/)
    assert.match(bad.reason, /nearest valid option: external/)
    assert.match(bad.reason, /way out:/)

    const nonStringPath = join(dir, "non-string-deps-mode.json")
    writeFileSync(
      nonStringPath,
      JSON.stringify({
        repoRoot: repo,
        workspaceDepsMode: true,
        targets: [{ name: "a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )
    const nonString = loadConfig(nonStringPath)
    assert.equal(nonString.ok, false)
    assert.match(nonString.reason, /REFUSED:.*"workspaceDepsMode"/)
  })
})
