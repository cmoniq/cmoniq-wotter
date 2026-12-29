import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { writeBuildIdentity } from "../src/build-identity.js"
import { loadConfig } from "../src/config.js"
import type { CommandRunner } from "../src/exec.js"
import { inspectTargets } from "../src/inspect-targets.js"
import {
  captureRizzlerDistSnapshot,
  isWorkspaceRizzlerMatchingLoaded,
  resolveWorkspaceRizzlerCli,
  runFreshRizzler,
} from "../src/run-rizzler-cli.js"
import { updateTargets } from "../src/update-targets.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-fresh-rizzler-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

/** Generate a tiny cross-platform ESM Node CLI emulating a freshly built workspace `rizzler`. */
function fakeRizzlerCliSource(opts: { acceptFutureField: boolean; logFile: string; refusalMessage?: string }): string {
  return `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
const argv = process.argv.slice(2)
appendFileSync(${JSON.stringify(opts.logFile)}, JSON.stringify({ argv }) + "\\n", "utf8")
const refusal = ${JSON.stringify(opts.refusalMessage ?? null)}
if (refusal) { process.stderr.write(refusal + "\\n"); process.exit(1) }
if (argv[0] !== "compile") { process.stderr.write("REFUSED: unexpected command\\n"); process.exit(2) }
const deckPath = argv[1]
const checkMode = argv.includes("--check")
const asJson = argv.includes("--json")
const skillsDir = argv.includes("--skills") ? argv[argv.indexOf("--skills") + 1] : undefined
const rizzplayFile = argv.includes("--rizzplay") ? argv[argv.indexOf("--rizzplay") + 1] : undefined
const manifest = JSON.parse(readFileSync(join(deckPath, "rizzdeck.json"), "utf8"))
if (!${JSON.stringify(opts.acceptFutureField)} && "futureSchemaField" in manifest) {
  process.stderr.write('REFUSED: unexpected field "futureSchemaField"\\n')
  process.exit(1)
}
const outputs = []
if (skillsDir) outputs.push({ path: join(skillsDir, "future-skill", "SKILL.md"), content: "# Future (" + String(manifest.futureSchemaField ?? "base") + ")\\n" })
if (rizzplayFile) outputs.push({ path: rizzplayFile, content: JSON.stringify({ tool: manifest.tool, futureSchemaField: manifest.futureSchemaField ?? null }) + "\\n" })
if (checkMode) {
  const drift = outputs.flatMap((o) => !existsSync(o.path) ? [{ path: o.path, state: "missing" }] : readFileSync(o.path, "utf8") !== o.content ? [{ path: o.path, state: "outdated" }] : [])
  if (asJson) process.stdout.write(JSON.stringify({ command: "compile", deck: deckPath, upToDate: drift.length === 0, drift }) + "\\n")
  process.exit(drift.length === 0 ? 0 : 1)
}
for (const o of outputs) { mkdirSync(dirname(o.path), { recursive: true }); writeFileSync(o.path, o.content, "utf8") }
if (asJson) process.stdout.write(JSON.stringify({ command: "compile", deck: deckPath, written: outputs.map((o) => o.path) }) + "\\n")
process.exit(0)
`
}

function seedFakeRizzlerPackage(
  pkgDir: string,
  opts: { acceptFutureField: boolean; logFile: string; refusalMessage?: string },
): string {
  const cliPath = join(pkgDir, "dist", "src", "cli.js")
  mkdirSync(join(pkgDir, "src"), { recursive: true })
  mkdirSync(dirname(cliPath), { recursive: true })
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: "@cmoniq/cmoniq-rizzler", version: "0.99.0", type: "module", bin: { rizzler: "dist/src/cli.js" } }),
  )
  writeFileSync(join(pkgDir, "src", "index.ts"), "export const schema = 2\n")
  writeFileSync(cliPath, fakeRizzlerCliSource(opts))
  return cliPath
}

function writeDeckManifest(deckRoot: string, extraFields: Record<string, unknown> = {}): void {
  mkdirSync(join(deckRoot, "rizzdeck", "slices"), { recursive: true })
  writeFileSync(join(deckRoot, "rizzdeck", "slices", "body.md"), "Follow the future rule.\n")
  writeFileSync(
    join(deckRoot, "rizzdeck", "rizzdeck.json"),
    JSON.stringify({
      schemaVersion: 1,
      tool: "future-tool",
      version: "1.0.0",
      ...extraFields,
      skills: [{
        id: "future-skill",
        title: "Future skill",
        description: { base: "Future skill for fresh-rizzler rebuild tests." },
        rizzplay: {
          always: false,
          priority: "normal",
          triggers: [{ pathContains: ["future"] }],
          forms: { brief: "Run the future rule.", nudge: "Follow future rule." },
        },
        sections: [{ id: "rules", heading: "Future rule", slices: [{ file: "slices/body.md" }] }],
      }],
    }),
  )
}

describe("SRQ-WOT-001 / SRQ-WOT-002: wotter invokes freshly built workspace rizzler CLI for deck targets", () => {
  it("uses the freshly rebuilt workspace rizzler CLI within the same wotter update process so decks with new schema fields compile and unblock downstream services", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const logFile = join(dir, "rizzler-invocations.jsonl")
    const rizzlerCliPath = seedFakeRizzlerPackage(join(repo, "pkg-rizzler"), { acceptFutureField: false, logFile })
    writeDeckManifest(join(repo, "deck-future"), { futureSchemaField: "v2-only" })

    const cfgPath = join(dir, "config.json")
    writeFileSync(cfgPath, JSON.stringify({
      repoRoot: repo,
      stateDir: join(dir, "state"),
      pendingRefreshFile: join(dir, "pending-refresh.json"),
      targets: [
        { name: "pkg-rizzler", kind: "package-build", packageDir: "pkg-rizzler", buildCommand: ["fake-build-rizzler"] },
        { name: "deck-future", kind: "skills-rizzplay", mode: "deck", deckDir: "deck-future", dependsOn: ["pkg-rizzler"] },
        { name: "svc-rizzstructions", kind: "service", refreshCommand: ["fake-refresh-rizzstructions"], dependsOn: ["deck-future"] },
      ],
    }))
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const ran: string[] = []
    const runner: CommandRunner = {
      async run(command) {
        ran.push(command.join(" "))
        if (command[0] === "fake-build-rizzler") {
          writeFileSync(rizzlerCliPath, fakeRizzlerCliSource({ acceptFutureField: true, logFile }))
          return { exitCode: 0, stdout: "built rizzler v2\n", stderr: "" }
        }
        return { exitCode: 0, stdout: "ok\n", stderr: "" }
      },
    }

    const summary = await updateTargets(loaded.config, { runner })
    assert.equal(summary.ok, true, JSON.stringify(summary.results, null, 2))
    assert.equal(summary.results.find((r) => r.name === "pkg-rizzler")?.action, "updated")
    assert.equal(summary.results.find((r) => r.name === "deck-future")?.action, "updated")
    assert.equal(summary.results.find((r) => r.name === "svc-rizzstructions")?.action, "updated")
    assert.equal(ran.includes("fake-refresh-rizzstructions"), true)

    const compiledSkill = join(repo, "deck-future", "skills", "future-skill", "SKILL.md")
    const compiledRizzplay = join(repo, "deck-future", "rizzplay", "future-tool.json")
    assert.match(readFileSync(compiledSkill, "utf8"), /v2-only/)
    assert.equal(JSON.parse(readFileSync(compiledRizzplay, "utf8")).futureSchemaField, "v2-only")

    const deckSnap = inspectTargets(loaded.config).find((s) => s.name === "deck-future")
    assert.equal(deckSnap?.status, "current", deckSnap?.reason)

    const invocations = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[] })
    assert.ok(invocations.length >= 3, `expected >=3 CLI invocations, got ${invocations.length}`)
    assert.equal(invocations.some((i) => i.argv.includes("--check") && i.argv.includes("--json")), true)
    assert.equal(invocations.some((i) => i.argv[0] === "compile" && !i.argv.includes("--check")), true)
  })

  it("surfaces workspace rizzler CLI errors loudly and skips downstream dependents on failure", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    seedFakeRizzlerPackage(join(repo, "08_devOps_projects", "rizzler"), {
      acceptFutureField: false,
      logFile: join(dir, "rizzler-fail.jsonl"),
      refusalMessage: "REFUSED: deck schema mismatch in test-broken",
    })
    writeDeckManifest(join(repo, "deck-broken"))

    const cfgPath = join(dir, "config.json")
    writeFileSync(cfgPath, JSON.stringify({
      repoRoot: repo,
      stateDir: join(dir, "state"),
      targets: [
        { name: "deck-broken", kind: "skills-rizzplay", mode: "deck", deckDir: "deck-broken" },
        { name: "svc-dependent", kind: "service", refreshCommand: ["fake-should-not-run"], dependsOn: ["deck-broken"] },
      ],
    }))
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)

    const brokenSnap = inspectTargets(loaded.config).find((s) => s.name === "deck-broken")
    assert.equal(brokenSnap?.status, "unknown")
    assert.match(brokenSnap!.reason, /deck schema mismatch in test-broken/)

    const ran: string[] = []
    const summary = await updateTargets(loaded.config, {
      runner: { async run(cmd) { ran.push(cmd.join(" ")); return { exitCode: 0, stdout: "", stderr: "" } } },
    })
    assert.equal(summary.ok, false)
    const deckRes = summary.results.find((r) => r.name === "deck-broken")
    assert.equal(deckRes?.action, "failed")
    assert.match(deckRes!.reason, /deck schema mismatch in test-broken/)
    assert.equal(summary.results.find((r) => r.name === "svc-dependent")?.action, "skipped-upstream-failed")
    assert.equal(ran.length, 0)
  })

  it("falls back to in-process rizzler cleanly when repoRoot has no workspace rizzler package", async () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    writeDeckManifest(join(repo, "deck-standalone"))

    const cfgPath = join(dir, "config.json")
    writeFileSync(cfgPath, JSON.stringify({
      repoRoot: repo,
      stateDir: join(dir, "state"),
      targets: [{ name: "deck-standalone", kind: "skills-rizzplay", mode: "deck", deckDir: "deck-standalone" }],
    }))
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    assert.equal(inspectTargets(loaded.config)[0]?.status, "outdated")

    const summary = await updateTargets(loaded.config)
    assert.equal(summary.ok, true)
    assert.equal(summary.results[0]?.action, "updated")
    assert.equal(existsSync(resolve(repo, "deck-standalone", "skills", "future-skill", "SKILL.md")), true)
    assert.equal(inspectTargets(loaded.config)[0]?.status, "current")
  })

  it("detects in-place sibling module rebuilds and build-identity changes, switching read-only checks from in-process to subprocess", () => {
    const dir = makeTempDir()
    const repo = join(dir, "repo")
    const pkgDir = join(repo, "08_devOps_projects", "rizzler")
    const cliPath = seedFakeRizzlerPackage(pkgDir, { acceptFutureField: true, logFile: join(dir, "in-place.jsonl") })
    const distSrc = dirname(cliPath)
    const validatorPath = join(distSrc, "validate-rizzdeck.js")
    writeFileSync(validatorPath, "export const validate = () => 'v1'\n")
    writeBuildIdentity(join(pkgDir, "dist"), "aaaaaaaaaaaaaaaa")
    writeBuildIdentity(distSrc, "aaaaaaaaaaaaaaaa")

    const resolved = resolveWorkspaceRizzlerCli(repo)
    assert.equal(resolved?.cliPath, cliPath)
    const snapshot = captureRizzlerDistSnapshot(cliPath, pkgDir)
    assert.ok(snapshot)
    assert.equal(isWorkspaceRizzlerMatchingLoaded(resolved!, snapshot), true)

    const unchangedRes = runFreshRizzler(["--version"], { repoRoot: repo, preferSubprocess: false, loadedSnapshot: snapshot })
    assert.equal(unchangedRes.source, "in-process")
    assert.equal(unchangedRes.exitCode, 0)

    // Updating a sibling .js file invalidates the snapshot even when cli.js is unchanged.
    writeFileSync(validatorPath, "export const validate = () => 'v2-with-adherence-checks'\n")
    assert.equal(isWorkspaceRizzlerMatchingLoaded(resolved!, snapshot), false)

    const deckRoot = join(repo, "deck-inline")
    writeDeckManifest(deckRoot, { futureSchemaField: "v2-only" })
    const rebuiltCheck = runFreshRizzler(
      ["compile", join(deckRoot, "rizzdeck"), "--skills", join(deckRoot, "skills"), "--check", "--json"],
      { repoRoot: repo, preferSubprocess: false, loadedSnapshot: snapshot },
    )
    assert.equal(rebuiltCheck.source, "subprocess")
    assert.equal(rebuiltCheck.cliPath, cliPath)
    assert.equal(JSON.parse(rebuiltCheck.stdout).upToDate, false)

    const snapshotAfterRebuild = captureRizzlerDistSnapshot(cliPath, pkgDir)
    assert.equal(isWorkspaceRizzlerMatchingLoaded(resolved!, snapshotAfterRebuild), true)
    writeBuildIdentity(join(pkgDir, "dist"), "bbbbbbbbbbbbbbbb")
    writeBuildIdentity(distSrc, "bbbbbbbbbbbbbbbb")
    assert.equal(isWorkspaceRizzlerMatchingLoaded(resolved!, snapshotAfterRebuild), false)

    const mutateRes = runFreshRizzler(
      ["compile", join(deckRoot, "rizzdeck"), "--skills", join(deckRoot, "skills")],
      { repoRoot: repo, preferSubprocess: true, loadedSnapshot: captureRizzlerDistSnapshot(cliPath, pkgDir) },
    )
    assert.equal(mutateRes.source, "subprocess")
    assert.equal(mutateRes.exitCode, 0)
    assert.equal(existsSync(join(deckRoot, "skills", "future-skill", "SKILL.md")), true)
  })
})
