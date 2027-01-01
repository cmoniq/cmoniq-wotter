import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { readBuildIdentity, readPackageBuildIdentity } from "../src/build-identity.js"
import { loadConfig } from "../src/config.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { acquireSingleFlightLock, readWotterState } from "../src/state-lock.js"
import { updateTargets, type UpdateOptions } from "../src/update-targets.js"

/** SRQ-WOT-001..004: exercise real stamps and state with no workstation commands. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "wotter-regression-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = (name: string, value: string) => writeFileSync(join(root, name), value)
  for (const dir of ["lib", "app", "other"]) {
    mkdirSync(join(root, dir, "src"), { recursive: true })
    mkdirSync(join(root, dir, "dist"), { recursive: true })
    file(dir + "/src/index.ts", "v1")
  }
  file("package-lock.json", "{}")
  file("app/package.json", JSON.stringify({ bin: "dist/src/cli.js" }))
  mkdirSync(join(root, "app/dist/src"))
  file("app/dist/src/cli.js", "")
  file("app/dist/current", "123456abcdef\n")
  const published = join(root, "app/dist/build-123456abcdef/src")
  mkdirSync(published, { recursive: true })
  file("address.json", '{"pid":42}')
  const packages = ["lib", "other", "app"].map(name => ({
    name, kind: "package-build", packageDir: name, dependsOn: name === "app" ? ["lib"] : [],
  }))
  const service = {
    name: "server", kind: "service", packageDir: "app", dependsOn: ["app"],
    pidAddressFile: "address.json", refreshCommand: ["refresh"], healthCheck: { command: ["health"] },
  }
  function parse(extra = {}) {
    file("config.json", JSON.stringify({
      repoRoot: root, stateDir: join(root, "state"), pendingRefreshFile: join(root, "pending"),
      targets: [...packages, { ...service, ...extra }],
    }))
    return loadConfig(join(root, "config.json"))
  }
  function config(extra = {}) {
    const result = parse(extra)
    assert.equal(result.ok, true)
    return result.config
  }
  const commands: string[] = []
  const fail = new Set<string>()
  let running: string | null = "previous"
  const inspectDeps = {
    readLoadedBuild: () => ({
      entry: join(published, "cli.js"), buildDir: published,
      identity: running, startedAt: 0, builtAt: 0, replacedAfterStart: false,
    }),
  }
  const options: UpdateOptions = {
    filterNames: ["server"], inspectDeps,
    runner: {
      async run(command, opts) {
        const name = command[1] === "run" ? opts!.cwd!.split("/").pop()! : command.join(" ")
        commands.push(name)
        if (name === "refresh") running = readBuildIdentity(published)
        return { exitCode: fail.has(name) ? 1 : 0, stdout: "", stderr: "fixture failure" }
      },
    },
  }
  const update = (extra = {}, flags = {}) => {
    commands.length = 0
    return updateTargets(config(extra), { ...options, ...flags })
  }
  const status = (extra = {}) => inspectTargets(config(extra), { deps: inspectDeps }).find(s => s.name === "server")!
  return { root, file, published, commands, fail, parse, config, update, status }
}

const ci = "npm install --offline --no-audit --no-fund --no-package-lock"

test("filtered service updates build the prerequisite chain and verify the published CLI (WF-WOT-04)", async t => {
  const f = fixture(t)
  assert.ok((await f.update()).ok)
  assert.deepEqual(f.commands, [ci, "lib", "app", "refresh", "health"])
  assert.equal(f.status().status, "current")
  const id = readBuildIdentity(f.published)
  assert.ok(id)
  assert.equal(id, readPackageBuildIdentity(join(f.root, "app")))
  await f.update()
  assert.deepEqual(f.commands, [])
  f.file("lib/src/index.ts", "v2")
  f.fail.add("lib")
  assert.equal((await f.update()).ok, false)
  assert.deepEqual(f.commands, ["lib"])
  f.fail.clear()
  await f.update()
  assert.deepEqual(f.commands, ["lib", "app", "refresh", "health"])
  assert.notEqual(readBuildIdentity(f.published), id)
  rmSync(join(f.published, "build-identity.json"))
  await f.update()
  assert.deepEqual(f.commands, ["app"])
  await f.update({}, { force: true })
  assert.deepEqual(f.commands, ["refresh", "health"])
})

test("a lockfile-only edit refreshes dependencies once and retries after a changed lockfile", async t => {
  const f = fixture(t)
  await f.update()
  f.file("package-lock.json", '{"version":2}')
  f.fail.add(ci)
  assert.equal((await f.update({}, { filterNames: [] })).ok, false)
  assert.deepEqual(f.commands, [ci])
  f.fail.clear()
  f.file("package-lock.json", '{"version":3}')
  assert.ok((await f.update({}, { skipUnchangedFailures: true })).ok)
  assert.deepEqual(f.commands, [ci, "lib", "app", "refresh", "health"])
  await f.update()
  assert.deepEqual(f.commands, [])
})

test("configuration and upstream changes refresh the deployment independently of the PID stamp", async t => {
  const f = fixture(t)
  const extra = { watchPaths: ["settings"], dependsOn: ["app", "other"] }
  f.file("settings", "one")
  assert.ok((await f.update(extra)).ok)
  const first = f.status(extra)
  assert.equal(first.status, "current")
  assert.notEqual(first.desiredIdentity, first.expectedBuildIdentity)
  f.file("settings", "two")
  assert.equal(f.status(extra).status, "outdated")
  assert.ok((await f.update(extra)).ok)
  assert.deepEqual(f.commands, ["refresh", "health"])
  f.file("other/src/index.ts", "v2")
  await f.update(extra)
  assert.deepEqual(f.commands, ["other", "refresh", "health"])
  assert.equal(f.status(extra).status, "current")
  for (const dir of ["rizzdeck", "skills"]) {
    mkdirSync(join(f.root, "app", dir))
    f.file("app/" + dir + "/example", "new")
    await f.update(extra)
    assert.deepEqual(f.commands, ["app", "refresh", "health"])
  }
})

test("a matching PID cannot clear a failed health check without a verified retry", async t => {
  const f = fixture(t)
  f.fail.add("health")
  assert.equal((await f.update()).ok, false)
  assert.equal(f.status().status, "failed")
  assert.match(f.status().reason, /health check failed/)
  const skipped = await f.update({}, { skipUnchangedFailures: true })
  assert.equal(skipped.results.at(-1)?.action, "skipped-unchanged-failure")
  assert.deepEqual(f.commands, [])
  assert.equal(f.status().status, "failed")
  f.fail.clear()
  assert.ok((await f.update({}, { force: true })).ok)
  assert.equal(f.status().status, "current")
})

test("a missing or invalid PID cannot count as a verified refresh", async t => {
  const f = fixture(t)
  for (const value of ["", "{}", '{"pid":-1}', '{"pid":1.5}']) {
    f.file("address.json", value)
    const result = await f.update({}, { force: true })
    assert.equal(result.ok, false)
    assert.match(result.results.at(-1)!.reason, /no PID/)
    assert.equal(readWotterState(f.config().stateDir).appliedIdentity.server, undefined)
  }
})

test("incomplete or conflicting probes are refused before any update", t => {
  const f = fixture(t)
  for (const extra of [
    { busyCheck: {} }, { busyCheck: { command: ["status"] } }, { busyCheck: { jsonEmptyArrayField: "active" } },
    { busyCheck: { jsonEmptyObjectField: "data" } },
    { busyCheck: { command: ["status"], jsonEmptyArrayField: "active", jsonEmptyObjectField: "data" } },
    { busyCheck: { command: ["status"], jsonEmptyObjectField: "" } },
    { busyCheck: { checkUnitChildren: true } }, { pidAddressFile: undefined },
    { healthCheck: {} }, { healthCheck: { url: "invalid" } }, { healthCheck: { command: ["ok"], url: "http://localhost" } },
    { healthCheck: { url: "http://localhost", expectJsonField: "state" } },
  ]) assert.equal(f.parse(extra).ok, false, JSON.stringify(extra))
  assert.equal(existsSync(f.config().stateDir), false)
})

test("a contender cannot steal a live kernel lock or an incomplete legacy PID marker", t => {
  const f = fixture(t)
  const dir = f.config().stateDir
  const holder = acquireSingleFlightLock(dir)!
  try {
    rmSync(holder.lockPath)
    assert.equal(spawnSync("flock", ["-n", dir, "true"]).status, 1)
    assert.equal(acquireSingleFlightLock(dir), null)
  } finally {
    holder.release()
  }
  f.file("state/update.lock", "")
  assert.equal(acquireSingleFlightLock(dir), null)
  f.file("state/update.lock", '{"pid":2147483647}')
  const recovered = acquireSingleFlightLock(dir)
  assert.ok(recovered)
  recovered.release()
})

test("acquireSingleFlightLock with waitSeconds waits for a live holder to release and times out when still held", async t => {
  const f = fixture(t)
  const dir = f.config().stateDir
  mkdirSync(dir, { recursive: true })

  // Hold the kernel flock in a short-lived child process for 100ms, then release.
  const shortHolder = spawn("flock", [dir, "sh", "-c", "sleep 0.1"])
  await new Promise(r => setTimeout(r, 25))
  const waited = acquireSingleFlightLock(dir, { waitSeconds: 3 })
  assert.ok(waited, "expected waiting lock acquisition to succeed after short holder exits")
  waited.release()
  await new Promise(r => shortHolder.once("close", r))

  // Hold the lock longer than waitSeconds -> returns null cleanly on timeout.
  const longHolder = spawn("flock", [dir, "sh", "-c", "sleep 2"])
  t.after(() => longHolder.kill())
  await new Promise(r => setTimeout(r, 25))
  const timedOut = acquireSingleFlightLock(dir, { waitSeconds: 1 })
  assert.equal(timedOut, null)
  longHolder.kill()
})

/**
 * SRQ-WOT-002: every package build runs the standard build of its package.
 *
 * `pkg-cmoniq-site` once carried a `buildCommand` override that named `build:public`, because the
 * build of the site used to rewrite the committed personal system map. The site builds the public
 * site only now, so the override is gone - and a per-target override is a special case that hides
 * which build a package really runs.
 *
 * The invariant has two halves: no package build of the shipped configuration overrides the
 * standard `npm run build`, and the standard build of the site is the public build, which writes
 * only gitignored outputs and never the tracked map in `05_documentation/00_site/static/system-map/`.
 */
test("SRQ-WOT-002: every package build runs the standard build, and the build of the site writes no tracked file", (t) => {
  const pkgRoot = join(import.meta.dirname, "../..")
  const monorepoRoot = join(pkgRoot, "../..")
  const cfgPath = join(monorepoRoot, "02_configs/wotter/workstation.json")
  if (!existsSync(cfgPath)) {
    t.skip("personal workstation.json is not present in the public repository")
    return
  }
  const loaded = loadConfig(cfgPath, { ...process.env, WOTTER_REPO_ROOT: monorepoRoot })
  assert.equal(loaded.ok, true)
  if (!loaded.ok) return
  const siteTarget = loaded.config.targets.find((target) => target.name === "pkg-cmoniq-site")
  assert.ok(siteTarget && siteTarget.kind === "package-build", "workstation.json must declare pkg-cmoniq-site")
  const overridden = loaded.config.targets.filter(
    (target) => target.kind === "package-build" && target.buildCommand !== undefined,
  )
  assert.deepEqual(
    overridden.map((target) => target.name),
    [],
    "every package build runs the standard npm run build; a per-target buildCommand is a special case",
  )
  assert.equal(
    siteTarget.buildCommand,
    undefined,
    "pkg-cmoniq-site runs the standard npm run build, so the build of the site cannot dirty a tracked file",
  )

  const sitePkgPath = join(loaded.config.repoRoot, "09_cmoniq_site/package.json")
  assert.ok(existsSync(sitePkgPath), "the site must sit next to the wotter configuration in the repository")
  const sitePkg = JSON.parse(readFileSync(sitePkgPath, "utf8")) as {
    readonly scripts?: Readonly<Record<string, string>>
  }
  const buildScript = sitePkg.scripts?.build ?? ""
  assert.notEqual(buildScript, "", "the site must have a build script")
  assert.doesNotMatch(buildScript, /--mode\s+personal/, "the build of the site must not run the personal build")
  assert.doesNotMatch(buildScript, /build:personal/, "the build of the site must not run the personal build")
  assert.doesNotMatch(
    buildScript,
    /system-map/,
    "the build of the site must not write the committed map in 05_documentation/00_site/static/system-map/",
  )
})
