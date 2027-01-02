import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { runCli } from "../src/cli.js"
import { loadBundledCatalog } from "../src/user-catalog.js"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-tested-versions-"))
  tempDirs.push(dir)
  return dir
}

function makeIsolatedEnv(dir: string): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
  }
}

const catalog = loadBundledCatalog()

function testedVersionOf(packageName: string): string {
  const tool = catalog.tools.find((t) => t.packageName === packageName)
  assert.ok(tool, `the catalog holds ${packageName}`)
  return tool.testedVersion
}

/** The version that follows the tested one in the registry. */
function newerVersionOf(packageName: string): string {
  const [core, prerelease] = testedVersionOf(packageName).split("-", 2)
  const parts = core.split(".").map((part) => Number.parseInt(part, 10) || 0)
  const next = `${parts[0] ?? 0}.${parts[1] ?? 0}.${(parts[2] ?? 0) + 1}`
  return prerelease === undefined ? next : `${next}-${prerelease}`
}

/** The published versions of a package: the tested one and the one after it. */
function publishedVersionsOf(packageName: string): readonly string[] {
  return [testedVersionOf(packageName), newerVersionOf(packageName)]
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-012: a plan names the versions of the tested set, `--newest` the newest published ones (WF-WOT-06)", () => {
  it("names the tested version of every tool of the pack", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    let planOut = ""
    const planCode = await runCli(["plan", "install", "core", "--json"], {
      env,
      planDeps: {
        stateDir: join(dir, "state"),
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        readPublishedVersions: (packageName: string) => publishedVersionsOf(packageName),
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      packages: string[]
      packageVersions: { packageName: string; version: string; source: string }[]
      steps: { kind: string; command: string[] }[]
    }
    assert.deepEqual(plan.packages, ["@cmoniq/cmoniq-rattorney", "@cmoniq/cmoniq-rizzstructions"])
    for (const entry of plan.packageVersions) {
      assert.equal(entry.source, "tested-set")
      assert.equal(entry.version, testedVersionOf(entry.packageName))
    }
    const npmStep = plan.steps.find((s) => s.kind === "npm-install")
    assert.ok(
      npmStep?.command.includes(`@cmoniq/cmoniq-rattorney@${testedVersionOf("@cmoniq/cmoniq-rattorney")}`),
      "the npm step names the tested version",
    )
  })

  it("names the newest published version of every tool of the pack with `--newest`", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    let planOut = ""
    const planCode = await runCli(["plan", "install", "core", "--newest", "--json"], {
      env,
      planDeps: {
        stateDir: join(dir, "state"),
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        readPublishedVersions: (packageName: string) => publishedVersionsOf(packageName),
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      packageVersions: { packageName: string; version: string; source: string }[]
    }
    for (const entry of plan.packageVersions) {
      assert.equal(entry.source, "newest-published")
      assert.equal(entry.version, newerVersionOf(entry.packageName))
    }
  })

  it("names the newest published version when the tested version is not published yet", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    let planOut = ""
    const planCode = await runCli(["plan", "install", "core", "--json"], {
      env,
      planDeps: {
        stateDir: join(dir, "state"),
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        // The registry knows only the version before the tested one.
        readPublishedVersions: (packageName: string) => [newerVersionOf(packageName)],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      packageVersions: { packageName: string; version: string; source: string }[]
    }
    for (const entry of plan.packageVersions) {
      assert.equal(entry.source, "newest-published")
      assert.equal(entry.version, newerVersionOf(entry.packageName))
    }
  })

  it("names the newest published version when the registry holds prereleases", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)

    let planOut = ""
    const planCode = await runCli(["plan", "install", "core", "--newest", "--json"], {
      env,
      planDeps: {
        stateDir: join(dir, "state"),
        probeNpmPrefix: () => ({ prefix: dir, writable: true }),
        // The registry holds a release and two prereleases whose numbers order numerically.
        readPublishedVersions: () => ["2.0.0-rc.9", "2.0.0-rc.10", "1.9.0"],
        readInstalledVersion: () => null,
        isToolConfigured: () => true,
      },
      io: { out: (t) => { planOut += t }, err: () => {} },
    })
    assert.equal(planCode, 0)
    const plan = JSON.parse(planOut) as {
      packageVersions: { packageName: string; version: string; source: string }[]
    }
    for (const entry of plan.packageVersions) {
      assert.equal(entry.source, "newest-published")
      assert.equal(entry.version, "2.0.0-rc.10")
    }
  })
})
