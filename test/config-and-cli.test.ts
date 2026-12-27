import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { parseCliArgs } from "../src/cli-args.js"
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

describe("SRQ-WOT-004: strict configuration and CLI validation", () => {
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
})
