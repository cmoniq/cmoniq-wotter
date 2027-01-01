import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"
import { probeHealthTargets } from "../src/inspect-health.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { updateTargets } from "../src/update-targets.js"
import { buildUserModeConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-user-health-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-021: User Mode health-check targets derived from tools registry (WF-WOT-04)", () => {
  it("derives health-check targets only for enabled non-wotter tools with uiUrl + uiHealthPath and no service target", () => {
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
      uiUrl: "http://127.0.0.1:8787/",
      uiLabel: "Rattorney UI",
      uiHealthPath: "/health",
    })
    upsertCmoniqToolEntry(registryPath, "reqcoon", {
      package: "@cmoniq/cmoniq-reqcoon",
      enabled: true,
      uiUrl: "http://127.0.0.1:4173",
      uiHealthPath: "/api/health",
    })
    upsertCmoniqToolEntry(registryPath, "tracehound-pro", {
      package: "@cmoniq/cmoniq-tracehound-pro",
      enabled: true,
      uiUrl: "http://127.0.0.1:4174",
      uiHealthPath: "/healthz",
    })
    upsertCmoniqToolEntry(registryPath, "benchhound", {
      package: "@cmoniq/cmoniq-benchhound",
      enabled: true,
      uiUrl: "http://127.0.0.1:4175",
      uiHealthPath: "/health",
    })
    // Excluded: wotter itself.
    upsertCmoniqToolEntry(registryPath, "wotter", {
      package: "@cmoniq/cmoniq-wotter",
      enabled: true,
      uiUrl: "http://127.0.0.1:4176",
      uiHealthPath: "/api/health",
    })
    // Excluded: rizzstructions already has a derived service target.
    upsertCmoniqToolEntry(registryPath, "rizzstructions", {
      package: "@cmoniq/cmoniq-rizzstructions",
      enabled: true,
      uiUrl: "http://127.0.0.1:8789",
      uiHealthPath: "/healthz",
    })
    // Excluded: disabled tool.
    upsertCmoniqToolEntry(registryPath, "reqflect", {
      package: "@cmoniq/cmoniq-reqflect",
      enabled: false,
      uiUrl: "http://127.0.0.1:4177",
      uiHealthPath: "/health",
    })
    // Excluded: uiUrl without uiHealthPath.
    upsertCmoniqToolEntry(registryPath, "converseal", {
      package: "@cmoniq/cmoniq-converseal",
      enabled: true,
      uiUrl: "http://127.0.0.1:4178",
    })

    const config = buildUserModeConfig({ env })
    const healthTargets = config.targets.filter((target) => target.kind === "health-check")
    assert.deepEqual(
      healthTargets.map((target) => ({
        name: target.name,
        tool: target.tool,
        url: target.healthCheck.url,
        optionalWebUi: target.optionalWebUi,
      })),
      [
        { name: "health-benchhound", tool: "benchhound", url: "http://127.0.0.1:4175/health", optionalWebUi: true },
        { name: "health-rattorney", tool: "rattorney", url: "http://127.0.0.1:8787/health", optionalWebUi: true },
        { name: "health-reqcoon", tool: "reqcoon", url: "http://127.0.0.1:4173/api/health", optionalWebUi: true },
        { name: "health-tracehound-pro", tool: "tracehound-pro", url: "http://127.0.0.1:4174/healthz", optionalWebUi: true },
      ],
    )
  })

  it("reports a stopped rattorney web interface as unknown without failing wotter status or update", async () => {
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
      uiUrl: "http://127.0.0.1:8787",
      uiLabel: "Rattorney UI",
      uiHealthPath: "/health",
    })

    const refusingFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED")
    }
    const config = buildUserModeConfig({ env })
    const inspected = inspectTargets(config, {
      filterNames: ["health-rattorney"],
      deps: { env, readInstalledVersion: () => "0.12.0" },
    })
    const probed = await probeHealthTargets(config, inspected, { fetchImpl: refusingFetch })
    assert.equal(probed.length, 1)
    assert.equal(probed[0]?.name, "health-rattorney")
    assert.equal(probed[0]?.kind, "health-check")
    assert.equal(probed[0]?.status, "unknown")
    assert.match(probed[0]?.reason ?? "", /web interface does not run/i)

    const summary = await updateTargets(config, {
      filterNames: ["health-rattorney"],
      fetchImpl: refusingFetch,
      inspectDeps: { env, readInstalledVersion: () => "0.12.0" },
    })
    assert.equal(summary.ok, true)
    const healthRes = summary.results.find((item) => item.name === "health-rattorney")
    assert.equal(healthRes?.status, "unknown")
    assert.equal(healthRes?.action, "unchanged")
    assert.match(healthRes?.reason ?? "", /web interface does not run/i)

    let stdout = ""
    let stderr = ""
    const exitCode = await runCli(["status", "--json", "health-rattorney"], {
      env,
      fetchImpl: refusingFetch,
      inspectDeps: { env, readInstalledVersion: () => "0.12.0" },
      io: { out: (t) => { stdout += t }, err: (t) => { stderr += t } },
    })
    assert.equal(exitCode, 0, stderr)
    const parsed = JSON.parse(stdout) as { targets: { name: string; status: string; reason: string }[] }
    assert.equal(parsed.targets[0]?.status, "unknown")
    assert.match(parsed.targets[0]?.reason ?? "", /web interface does not run/i)

    // When the web interface answers 200, the same target reports current.
    const healthyFetch: typeof fetch = async () => new Response("ok", { status: 200 })
    const healthyProbed = await probeHealthTargets(config, inspected, { fetchImpl: healthyFetch })
    assert.equal(healthyProbed[0]?.status, "current")
  })
})
