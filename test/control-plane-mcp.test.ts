import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, it } from "node:test"
import { readCmoniqToolsRegistry, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runWotterInit } from "../src/lifecycle.js"
import { handleWotterMcpLine, handleWotterMcpMessage, runWotterMcpStdio, type JsonRpcResponse } from "../src/mcp-server.js"
import { WOTTER_MCP_TOOLS } from "../src/mcp-tools.js"

/** The version the stubbed npm registry answers for every package. */
const PLANNED_VERSION = "1.4.0"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-mcp-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function makeIsolatedEnv(dir: string): NodeJS.ProcessEnv {
  return {
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, "xdg-config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: join(dir, "cmoniq-tools.json"),
  }
}

describe("SRQ-WOT-009: 5-tool control-plane stdio MCP server (wotter mcp) and server.json (WF-WOT-07)", () => {
  it("ships valid server.json matching io.github.cmoniq/wotter and exposes exactly 5 annotated tools", async () => {
    const serverJsonPath = resolve(import.meta.dirname, "../../server.json")
    const pkgJsonPath = resolve(import.meta.dirname, "../../package.json")
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version: string }
    const manifest = JSON.parse(readFileSync(serverJsonPath, "utf8")) as {
      name: string
      title: string
      version: string
      packages: { registryType: string; identifier: string; version: string; transport: { type: string }; packageArguments: { value: string }[] }[]
    }
    assert.equal(manifest.name, "io.github.cmoniq/wotter")
    assert.equal(manifest.title, "Cmoniq Manager (wotter)")
    assert.equal(manifest.version, pkg.version)
    assert.equal(manifest.packages[0]?.identifier, "@cmoniq/cmoniq-wotter")
    assert.equal(manifest.packages[0]?.version, pkg.version)
    assert.equal(manifest.packages[0]?.transport.type, "stdio")
    assert.equal(manifest.packages[0]?.packageArguments[0]?.value, "mcp")

    const init = await handleWotterMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" })
    assert.equal((init?.result as { serverInfo: { name: string; version: string } }).serverInfo.name, "wotter")
    assert.equal((init?.result as { serverInfo: { name: string; version: string } }).serverInfo.version, pkg.version)
    assert.equal(await handleWotterMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null)

    const list = await handleWotterMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    const tools = (list?.result as { tools: typeof WOTTER_MCP_TOOLS }).tools
    assert.deepEqual(
      tools.map((t) => t.name),
      ["wotter_discover", "wotter_status", "wotter_plan", "wotter_apply", "wotter_toggle"],
    )
    for (const tool of tools) {
      assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must forbid extra properties`)
      assert.equal(tool.annotations.destructiveHint, false, `${tool.name} must not expose destructive operations`)
    }
    // Verify no tool-specific MCPs (rattorney/rizzstructions/reqcoon) are proxied.
    assert.equal(tools.some((t) => /rattorney|rizzstructions|reqcoon/.test(t.name)), false)
  })

  it("enforces two-step wotter_plan -> wotter_apply with planHash, refuses purge/force/replay, and runs over stdio", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const stateDir = join(dir, "state")
    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
    })

    const ran: string[][] = []
    const deps = {
      env,
      planDeps: {
        stateDir,
        cwd: dir,
        nodeVersion: "v22.19.0",
        probeNpmPrefix: () => ({ prefix: dir, writable: true }), readPublishedVersions: () => [PLANNED_VERSION], readInstalledVersion: () => null, isToolConfigured: () => true,
      },
      applyDeps: {
        stateDir,
        runner: {
          run: async (cmd: readonly string[]) => {
            ran.push([...cmd])
            return { exitCode: 0, stdout: '{"ok":true}', stderr: "" }
          },
        },
        serviceHealthCheck: () => null,
        startDetached: async () => ({ ok: true, detail: "started" }),
      },
      inspectDeps: {
        readInstalledVersion: () => "0.11.0",
        readLatestVersion: () => "0.12.0",
      },
    }

    // Reject disallowed destructive flags (--purge / --force) at the MCP boundary.
    const purgeCall = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "wotter_plan", arguments: { action: "uninstall", target: "rattorney", purge: true } },
      },
      deps,
    )
    assert.equal((purgeCall?.result as { isError: boolean }).isError, true)
    assert.match((purgeCall?.result as { content: { text: string }[] }).content[0]!.text, /disallowed argument "purge"/)

    const forcePlanCall = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: { name: "wotter_plan", arguments: { action: "install", target: "core", force: true } },
      },
      deps,
    )
    assert.equal((forcePlanCall?.result as { isError: boolean }).isError, true)
    assert.match((forcePlanCall?.result as { content: { text: string }[] }).content[0]!.text, /disallowed argument "force"/)

    const forceApplyCall = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: { name: "wotter_apply", arguments: { planId: "plan-0001", planHash: "abcdef0123456789", force: true } },
      },
      deps,
    )
    assert.equal((forceApplyCall?.result as { isError: boolean }).isError, true)
    assert.match((forceApplyCall?.result as { content: { text: string }[] }).content[0]!.text, /disallowed argument "force"/)

    // Status with checkUpdates detects outdated npm package cleanly.
    const statusRes = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "wotter_status", arguments: { checkUpdates: true } },
      },
      deps,
    )
    const statusJson = JSON.parse((statusRes?.result as { content: { text: string }[] }).content[0]!.text) as {
      mode: string
      targets: { name: string; status: string; desiredIdentity: string }[]
    }
    assert.equal(statusJson.mode, "user")
    assert.equal(statusJson.targets.find((t) => t.name === "npm-rattorney")?.status, "outdated")
    assert.equal(statusJson.targets.find((t) => t.name === "npm-rattorney")?.desiredIdentity, "0.12.0")

    // Plan -> Apply over live newline-delimited stdio streams.
    const planCall = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "wotter_plan", arguments: { action: "install", target: "core", wireMcp: true } },
      },
      deps,
    )
    const plan = JSON.parse((planCall?.result as { content: { text: string }[] }).content[0]!.text) as {
      planId: string
      planHash: string
    }

    // Missing planHash is refused with zero executions.
    const missingHash = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "wotter_apply", arguments: { planId: plan.planId } },
      },
      deps,
    )
    assert.equal((missingHash?.result as { isError: boolean }).isError, true)
    assert.equal(ran.length, 0)

    // Full stdio loop with discover, apply, replay-refusal, and toggle.
    const input = new PassThrough()
    const output = new PassThrough()
    const chunks: string[] = []
    output.on("data", (chunk) => chunks.push(chunk.toString("utf8")))

    const loopPromise = runWotterMcpStdio({ ...deps, input, output })
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 20, method: "ping" })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "wotter_discover", arguments: { problem: "quota limits" } } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "wotter_apply", arguments: { planId: plan.planId, planHash: plan.planHash } } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 23, method: "tools/call", params: { name: "wotter_apply", arguments: { planId: plan.planId, planHash: plan.planHash } } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 24, method: "tools/call", params: { name: "wotter_toggle", arguments: { enabled: false, ide: "claude-code", tool: "rattorney" } } })}\n`)
    input.end()
    await loopPromise

    const responses = chunks
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as JsonRpcResponse)
    assert.equal(responses.length, 5)
    assert.deepEqual(responses[0]?.result, {})
    const discoverJson = JSON.parse((responses[1]?.result as { content: { text: string }[] }).content[0]!.text) as {
      recommendedPack: { slug: string }
    }
    assert.equal(discoverJson.recommendedPack.slug, "capacity")
    assert.equal((responses[2]?.result as { isError: boolean }).isError, false)
    assert.equal((responses[3]?.result as { isError: boolean }).isError, true) // replay refused
    assert.equal((responses[4]?.result as { isError: boolean }).isError, false)
    assert.equal(readCmoniqToolsRegistry(env.CMONIQ_TOOLS_FILE!).tools["rattorney"]?.ides?.["claude-code"], false)

    // Invalid JSON returns parse error -32700 cleanly.
    const badJson = await handleWotterMcpLine("{not-json", deps)
    assert.equal(badJson?.error?.code, -32700)
  })

  it("succeeds on wotter_status({ includeDoctor: true }) in zero-config User Mode", async () => {
    const dir = makeTempDir()
    const env = makeIsolatedEnv(dir)
    const configPath = join(dir, "xdg-config", "wotter", "config.json")
    mkdirSync(join(dir, ".claude", "plugins"), { recursive: true })
    const init = runWotterInit({ env, configPath, yes: true, force: false, ides: ["claude-code"] })
    assert.equal(init.ok, true)
    rmSync(configPath, { force: true })

    upsertCmoniqToolEntry(env.CMONIQ_TOOLS_FILE!, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      enabled: true,
    })

    const res = await handleWotterMcpMessage(
      {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: { name: "wotter_status", arguments: { includeDoctor: true } },
      },
      {
        env,
        configPath,
        explicitConfig: false,
        inspectDeps: {
          readInstalledVersion: () => "0.12.0",
          listProcesses: () => [],
        },
      },
    )
    const result = res?.result as { isError: boolean; content: { text: string }[] }
    assert.equal(result.isError, false)
    const payload = JSON.parse(result.content[0]!.text) as {
      mode: string
      targets: { name: string; kind: string }[]
      doctor?: { ok: boolean; checks: { name: string; ok: boolean; detail: string }[] }
    }
    assert.equal(payload.mode, "user")
    assert.ok(payload.targets.some((t) => t.name === "mcp-rattorney" && t.kind === "mcp-server"))
    assert.equal(payload.doctor?.ok, true)
    assert.match(payload.doctor?.checks.find((c) => c.name === "config")?.detail ?? "", /zero-config User Mode/)
  })
})
