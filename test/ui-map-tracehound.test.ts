import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { createLogger } from "@cmoniq/cmoniq-logging"
import type { LayerSnapshot } from "@cmoniq/cmoniq-map"
import type { WotterConfig } from "../src/types.js"
import {
  ACTIVITY_LAYER_ENDPOINT,
  ACTIVITY_LAYER_ID,
  fetchTracehoundActivityLayer,
  resolveTracehoundActivitySource,
} from "../src/ui-map.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { resolveWotterConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(prefix = "wotter-tracehound-layer-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function writeToolsRegistry(homeDir: string, tools: Record<string, unknown>): NodeJS.ProcessEnv {
  const cfgDir = join(homeDir, ".config", "cmoniq")
  mkdirSync(cfgDir, { recursive: true })
  const toolsPath = join(cfgDir, "cmoniq-tools.json")
  writeFileSync(toolsPath, JSON.stringify({ version: 1, tools }), "utf8")
  return {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
    CMONIQ_TOOLS_FILE: toolsPath,
  }
}

async function startStubTracehoundServer(handler: (reqUrl: string) => { status: number; body: string }) {
  const server: Server = createServer((req, res) => {
    const out = handler(req.url ?? "/")
    res.writeHead(out.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
    res.end(out.body)
  })
  await new Promise<void>((res, rej) => {
    server.once("error", rej)
    server.listen(0, UI_BIND_HOST, () => res())
  })
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://${UI_BIND_HOST}:${port}`,
    close: () =>
      new Promise<void>((res) => {
        server.closeAllConnections?.()
        server.close(() => res())
      }),
  }
}

async function startUiOnFreePort(
  options: Omit<Parameters<typeof startStatusUiServer>[0], "config"> & { readonly config: WotterConfig },
) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await new Promise<number>((res, rej) => {
      const srv = createServer()
      srv.listen(0, UI_BIND_HOST, () => {
        const addr = srv.address()
        const p = typeof addr === "object" && addr ? addr.port : 0
        srv.close(() => res(p))
      })
      srv.once("error", rej)
    })
    const started = await startStatusUiServer({ ...options, config: { ...options.config, uiPort: port } })
    if (started) return started
  }
  throw new Error("Could not bind wotter status UI on an ephemeral loopback port.")
}

describe("Cross-tool tracehound Activity layer in wotter (t-e49c18)", () => {
  it("resolves tracehound-pro HTTP or free tracehound CLI strictly from cmoniq-tools.json and rejects invalid/disabled/non-loopback entries", () => {
    const home = makeTempDir()
    assert.equal(resolveTracehoundActivitySource({ HOME: home, CMONIQ_TOOLS_FILE: join(home, "absent.json") }).kind, "unavailable")
    assert.equal(resolveTracehoundActivitySource(writeToolsRegistry(home, { wotter: { enabled: true } })).kind, "unavailable")
    assert.equal(resolveTracehoundActivitySource(writeToolsRegistry(home, { tracehound: { enabled: false } })).kind, "unavailable")
    assert.deepEqual(resolveTracehoundActivitySource(writeToolsRegistry(home, { tracehound: { enabled: true } })), { kind: "cli" })
    assert.deepEqual(
      resolveTracehoundActivitySource(writeToolsRegistry(home, { "tracehound-pro": { enabled: true, uiUrl: "http://127.0.0.1:4178/" } })),
      { kind: "http", baseUrl: "http://127.0.0.1:4178" },
    )
    const badHost = resolveTracehoundActivitySource(
      writeToolsRegistry(home, { "tracehound-pro": { enabled: true, uiUrl: "http://198.51.100.8:4178" } }),
    )
    assert.equal(badHost.kind, "unavailable")
    if (badHost.kind === "unavailable") assert.match(badHost.reason, /loopback/)
  })

  it("loads Activity via tracehound-pro HTTP or free tracehound CLI fallback and transitions to unavailable on timeout or error", async () => {
    const home = makeTempDir()
    const proEnv = writeToolsRegistry(home, { "tracehound-pro": { enabled: true, uiUrl: "http://127.0.0.1:4178" } })
    const httpSnap = await fetchTracehoundActivityLayer({
      env: proEnv,
      forceRefresh: true,
      fetchImpl: (async (url: string | URL) => {
        assert.equal(String(url), "http://127.0.0.1:4178/api/map/layers/activity?refresh=1")
        return new Response(
          JSON.stringify({
            id: "hijacked",
            name: "Activity",
            status: "ready",
            entries: [{ part: "wotter", state: "ok", text: "4 runs, 0 errors in 24h", link: "#view=inbox&program=wotter" }],
            connections: [{ from: "wotter", to: "reqcoon", type: "http", state: "ok", text: "Recorded in 24h" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }) as unknown as typeof fetch,
    })
    assert.equal(httpSnap.id, ACTIVITY_LAYER_ID)
    assert.equal(httpSnap.status, "ready")
    assert.equal(httpSnap.entries[0]?.link, "http://127.0.0.1:4178/#view=inbox&program=wotter")
    assert.equal(httpSnap.connections?.length, 1)

    // HTTP timeout returns unavailable with empty entries
    const timedOutHttp = await fetchTracehoundActivityLayer({
      env: proEnv,
      timeoutMs: 35,
      fetchImpl: ((_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted")
            err.name = "AbortError"
            rej(err)
          })
        })) as unknown as typeof fetch,
    })
    assert.equal(timedOutHttp.status, "unavailable")
    assert.match(timedOutHttp.reason ?? "", /timed out after 35 ms/i)
    assert.deepEqual(timedOutHttp.entries, [])

    // Free tracehound CLI fallback when tracehound-pro is absent
    const cliEnv = writeToolsRegistry(home, { tracehound: { enabled: true } })
    const cliSnap = await fetchTracehoundActivityLayer({
      env: cliEnv,
      runTracehoundCli: async (args) => {
        assert.deepEqual(args, ["map-layer", "--json"])
        return {
          ok: true,
          stdout: JSON.stringify({
            id: "tracehound",
            name: "Activity",
            status: "ready",
            entries: [{ part: "wotter", state: "attention", text: "2 runs, 1 error (from older build)" }],
            connections: [{ from: "wotter", to: "rattorney", type: "cli", state: "attention", text: "No recorded calls in 24h (here)" }],
          }),
        }
      },
    })
    assert.equal(cliSnap.status, "ready")
    assert.equal(cliSnap.entries[0]?.state, "attention")
    assert.equal(cliSnap.connections?.length, 1)

    // Free CLI failure -> unavailable with empty entries
    const cliFail = await fetchTracehoundActivityLayer({
      env: cliEnv,
      runTracehoundCli: async () => ({ ok: false, stdout: "", timedOut: true }),
    })
    assert.equal(cliFail.status, "unavailable")
    assert.deepEqual(cliFail.entries, [])
  })

  it("serves /api/map/layers/activity in wotter server and returns 503 unavailable when tracehound-pro stops (WF-WOT-03)", async () => {
    const stubPro = await startStubTracehoundServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: ACTIVITY_LAYER_ID,
        name: "Activity",
        status: "ready",
        entries: [{ part: "wotter", state: "ok", text: "3 runs, 0 errors in 24h", link: "#view=inbox&program=wotter" }],
        connections: [{ from: "wotter", to: "tracehound", type: "http", state: "ok", text: "Recorded in 24h" }],
      }),
    }))

    const home = makeTempDir("wotter-trh-e2e-")
    const env = writeToolsRegistry(home, {
      wotter: { enabled: true },
      "tracehound-pro": { enabled: true, uiUrl: stubPro.url },
    })
    const resolved = resolveWotterConfig(join(home, ".config", "wotter", "config.json"), { explicitConfig: false, env })
    assert.equal(resolved.ok, true)
    if (!resolved.ok) {
      await stubPro.close()
      return
    }
    const logger = createLogger({ name: "wotter-trh-e2e", logDir: join(home, "logs"), console: false })
    const ui = await startUiOnFreePort({
      config: resolved.config,
      logger,
      env,
      registerUi: false,
      getSnapshots: async () => [
        { name: "npm-wotter", kind: "npm-package", status: "current", desiredIdentity: "0.6.0", observedIdentity: "0.6.0", reason: "installed", dependsOn: [] },
      ],
    })
    try {
      const okRes = await fetch(`http://127.0.0.1:${ui.port}${ACTIVITY_LAYER_ENDPOINT}`)
      assert.equal(okRes.status, 200)
      const okSnap = (await okRes.json()) as LayerSnapshot
      assert.equal(okSnap.status, "ready")
      assert.equal(okSnap.entries[0]?.link, `${stubPro.url}/#view=inbox&program=wotter`)
      assert.equal(okSnap.connections?.length, 1)

      const postRes = await fetch(`http://127.0.0.1:${ui.port}${ACTIVITY_LAYER_ENDPOINT}`, { method: "POST" })
      assert.equal(postRes.status, 405)

      await stubPro.close()
      const downRes = await fetch(`http://127.0.0.1:${ui.port}${ACTIVITY_LAYER_ENDPOINT}`)
      assert.equal(downRes.status, 503)
      const downSnap = (await downRes.json()) as LayerSnapshot
      assert.equal(downSnap.status, "unavailable")
      assert.deepEqual(downSnap.entries, [])
    } finally {
      await stubPro.close()
      await ui.close()
      logger.close()
    }
  })
})
