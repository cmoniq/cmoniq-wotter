import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { runCli } from "../src/cli.js"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-mcp-wiring-"))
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

async function planSteps(args: string[], dir: string): Promise<{ kind: string; tool: string; command: string[] }[]> {
  const env = makeIsolatedEnv(dir)
  let planOut = ""
  const planCode = await runCli([...args, "--json"], {
    env,
    planDeps: {
      stateDir: join(dir, "state"),
      probeNpmPrefix: () => ({ prefix: dir, writable: true }),
      readPublishedVersions: () => ["1.0.0"],
      readInstalledVersion: () => null,
      isToolConfigured: () => true,
    },
    io: { out: (t) => { planOut += t }, err: () => {} },
  })
  assert.equal(planCode, 0)
  const plan = JSON.parse(planOut) as { steps: { kind: string; tool: string; command: string[] }[] }
  return plan.steps
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-WOT-013: the MCP server of wotter reaches an IDE only when the operator asks for it (WF-WOT-06)", () => {
  it("wires no MCP server of wotter for a pack that does not hold wotter", async () => {
    const dir = makeTempDir()
    const steps = await planSteps(["plan", "install", "core", "--wire-mcp"], dir)
    const wireSteps = steps.filter((s) => s.kind === "ide-mcp-wire")
    assert.ok(wireSteps.length > 0, "the plan wires the MCP servers of the planned tools")
    assert.ok(
      wireSteps.every((s) => !s.command.includes("wotter")),
      "no plan adds the MCP server of wotter to an IDE",
    )
  })

  it("wires the MCP server of wotter when the operator asks for wotter", async () => {
    const dir = makeTempDir()
    const steps = await planSteps(["plan", "install", "wotter", "rattorney", "--wire-mcp"], dir)
    const wireSteps = steps.filter((s) => s.kind === "ide-mcp-wire")
    assert.ok(
      wireSteps.some((s) => s.command.includes("--tool") && s.command.includes("wotter")),
      "the plan adds the MCP server of wotter to the IDE",
    )
  })
})
