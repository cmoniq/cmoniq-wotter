import assert from "node:assert/strict"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { runCli } from "../src/cli.js"
import { serveLoop } from "../src/serve.js"
import { createMapConnectionCheckStore } from "../src/ui-map-check.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { buildUserModeConfig } from "../src/user-config.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-map-check-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function installFakeBin(binDir: string, toolName: string): void {
  mkdirSync(binDir, { recursive: true })
  const path = join(binDir, toolName)
  writeFileSync(path, "#!/bin/sh\nexit 0\n", "utf8")
  chmodSync(path, 0o755)
}

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.listen(0, UI_BIND_HOST, () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
    srv.once("error", reject)
  })
}

function makeEnv(dir: string, tools: readonly string[]): { readonly env: NodeJS.ProcessEnv; readonly xdgConfig: string } {
  const xdgConfig = join(dir, "xdg-cfg")
  const binDir = join(dir, "bin")
  const registryPath = join(xdgConfig, "cmoniq", "cmoniq-tools.json")
  for (const tool of tools) {
    installFakeBin(binDir, tool)
    upsertCmoniqToolEntry(registryPath, tool, {
      package: `@cmoniq/cmoniq-${tool}`,
      enabled: true,
    })
  }
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_STATE_HOME: join(dir, "xdg-state"),
    CMONIQ_TOOLS_FILE: registryPath,
    PATH: binDir,
  }
  return { env, xdgConfig }
}

describe("SRQ-WOT-019: wotter map check [--json] (WF-WOT-04)", () => {
  it("reports absent extension and exits 0 when recommendations are followed or proposed", async () => {
    const dir = makeTempDir()
    const { env, xdgConfig } = makeEnv(dir, ["squirrelevant", "quotapus"])
    mkdirSync(join(xdgConfig, "squirrelevant"), { recursive: true })
    writeFileSync(
      join(xdgConfig, "squirrelevant", "config.json"),
      JSON.stringify({ nextHops: { "/v1/chat/completions": "http://127.0.0.1:8791" } }),
    )

    let jsonOut = ""
    let errOut = ""
    const code = await runCli(["map", "check", "--json"], {
      env,
      io: { out: (t) => { jsonOut += t }, err: (t) => { errOut += t } },
    })
    assert.equal(code, 0, errOut)
    const report = JSON.parse(jsonOut) as {
      ok: boolean
      extension: { state: string }
      results: { from: string; to: string; result: string }[]
    }
    assert.equal(report.ok, true)
    assert.equal(report.extension.state, "absent")
    assert.deepEqual(
      report.results.map((r) => `${r.from}->${r.to}:${r.result}`),
      ["squirrelevant->quotapus:proven"],
    )

    let textOut = ""
    const textCode = await runCli(["map", "check"], {
      env,
      io: { out: (t) => { textOut += t }, err: () => {} },
    })
    assert.equal(textCode, 0)
    assert.match(textOut, /Personal extension: absent/)
    assert.match(textOut, /\[proven\] squirrelevant -> quotapus \(http\)/)
  })

  it("exits 1 when the personal extension is invalid JSON without leaking private text", async () => {
    const dir = makeTempDir()
    const { env, xdgConfig } = makeEnv(dir, ["squirrelevant", "quotapus"])
    mkdirSync(join(xdgConfig, "cmoniq"), { recursive: true })
    writeFileSync(join(xdgConfig, "cmoniq", "map.json"), '{"secretHost":"top-secret.internal", broken')

    let stdout = ""
    const code = await runCli(["map", "check", "--json"], {
      env,
      io: { out: (t) => { stdout += t }, err: () => {} },
    })
    assert.equal(code, 1)
    assert.equal(stdout.includes("top-secret.internal"), false, "must never leak private extension text")
    const report = JSON.parse(stdout) as { ok: boolean; extension: { state: string; reason: string } }
    assert.equal(report.ok, false)
    assert.equal(report.extension.state, "invalid")
    assert.equal(report.extension.reason, "invalid_json")
  })

  it("exits 1 on wrong personal connection and exits 0 on differs/not-installed/not-checkable", async () => {
    const dir = makeTempDir()
    const { env, xdgConfig } = makeEnv(dir, ["squirrelevant", "quotapus"])
    mkdirSync(join(xdgConfig, "squirrelevant"), { recursive: true })
    writeFileSync(
      join(xdgConfig, "squirrelevant", "config.json"),
      JSON.stringify({ nextHops: { "/v1/chat/completions": "http://127.0.0.1:9791" } }),
    )
    mkdirSync(join(xdgConfig, "cmoniq"), { recursive: true })
    const mapFile = join(xdgConfig, "cmoniq", "map.json")

    // Own port matches settings -> differs -> exit 0.
    writeFileSync(
      mapFile,
      JSON.stringify({
        tools: {
          interfaces: [
            {
              from: "squirrelevant",
              to: "quotapus",
              type: "http",
              settings: [
                { file: "squirrelevant/config.json", key: ["nextHops", "/v1/chat/completions"], value: "http://127.0.0.1:9791" },
              ],
            },
          ],
        },
      }),
    )
    let outDiffers = ""
    const differsCode = await runCli(["map", "check", "--json"], {
      env,
      io: { out: (t) => { outDiffers += t }, err: () => {} },
    })
    assert.equal(differsCode, 0)
    const differsReport = JSON.parse(outDiffers) as { ok: boolean; results: { result: string }[] }
    assert.equal(differsReport.ok, true)
    assert.equal(differsReport.results[0]?.result, "differs")

    // Personal extension names a value the file does not have -> wrong -> exit 1.
    writeFileSync(
      mapFile,
      JSON.stringify({
        tools: {
          interfaces: [
            {
              from: "squirrelevant",
              to: "quotapus",
              type: "http",
              settings: [
                { file: "squirrelevant/config.json", key: ["nextHops", "/v1/chat/completions"], value: "http://127.0.0.1:8791" },
              ],
            },
          ],
        },
      }),
    )
    let outWrong = ""
    const wrongCode = await runCli(["map", "check", "--json"], {
      env,
      io: { out: (t) => { outWrong += t }, err: () => {} },
    })
    assert.equal(wrongCode, 1)
    const wrongReport = JSON.parse(outWrong) as { ok: boolean; results: { result: string }[] }
    assert.equal(wrongReport.ok, false)
    assert.equal(wrongReport.results[0]?.result, "wrong")
  })

  it("refuses unknown map subcommands with exit code 2", async () => {
    let stderr = ""
    const code = await runCli(["map", "bogus"], {
      io: { out: () => {}, err: (t) => { stderr += t } },
    })
    assert.equal(code, 2)
    assert.match(stderr, /REFUSED:.*bogus/)
  })
})

describe("SRQ-WOT-020: wotter serve cyclic map check and connection marks on web UI map", () => {
  it("repeats the connection check in every wotter serve update cycle (WF-WOT-05)", async () => {
    const dir = makeTempDir()
    const { env } = makeEnv(dir, ["wotter"])
    const config = buildUserModeConfig({ env, uiPort: 0, stateDir: join(dir, "state") })
    const logger = createLogger({ name: "wotter-serve-map-test", logDir: join(dir, "logs"), console: false })

    let checkRuns = 0
    const baseStore = createMapConnectionCheckStore({ env })
    const trackingStore = {
      refresh() {
        checkRuns += 1
        return baseStore.refresh()
      },
      get(force?: boolean) {
        return baseStore.get(force)
      },
    }

    const cycles = await serveLoop({
      config,
      logger,
      env,
      maxCycles: 3,
      connectionCheckStore: trackingStore,
      runUpdate: async () => ({ ok: true, lockedOut: false, results: [] }),
      sleep: async () => {},
      startUi: async () => null,
    })

    assert.equal(cycles, 3)
    assert.equal(checkRuns, 3, "connection check must repeat once per serve update cycle")
  })

  it("marks wrong, not-installed, and not-checkable connections on the web UI map even when endpoints are not installed (WF-WOT-03)", async () => {
    const dir = makeTempDir()
    // Only squirrelevant and reqcoon are installed; quotapus and rattorney are NOT installed.
    const { env, xdgConfig } = makeEnv(dir, ["wotter", "squirrelevant", "reqcoon"])
    mkdirSync(join(xdgConfig, "squirrelevant"), { recursive: true })
    writeFileSync(
      join(xdgConfig, "squirrelevant", "config.json"),
      JSON.stringify({ nextHops: { "/v1/chat/completions": "http://localhost:8791" } }),
    )
    mkdirSync(join(xdgConfig, "cmoniq"), { recursive: true })
    const shopDir = join(dir, "shop")
    mkdirSync(shopDir, { recursive: true })
    writeFileSync(join(shopDir, "pay.ts"), "export const x = 'CHANGED'\n")
    writeFileSync(
      join(xdgConfig, "cmoniq", "map.json"),
      JSON.stringify({
        roots: { shop: shopDir, missing: join(dir, "does-not-exist") },
        tools: {
          components: [{ id: "shop" }, { id: "pay" }],
          interfaces: [
            { from: "shop", to: "pay", type: "http", src: ["shop:pay.ts"], proof: "PAY_URL" },
            { from: "pay", to: "shop", type: "http", src: ["missing:a.ts"], proof: "MISSING_ROOT" },
          ],
        },
      }),
    )

    const port = await findFreePort()
    const config = buildUserModeConfig({ env, uiPort: port, stateDir: join(dir, "state") })
    const logger = createLogger({ name: "wotter-ui-map-marks", logDir: join(dir, "logs"), console: false })
    const connectionCheckStore = createMapConnectionCheckStore({ env })
    connectionCheckStore.refresh()

    const server = await startStatusUiServer({
      config,
      logger,
      env,
      registerUi: false,
      connectionCheckStore,
      getSnapshots: async () => [],
    })
    assert.ok(server)
    try {
      const mapRes = await fetch(`http://127.0.0.1:${port}/api/map`)
      assert.equal(mapRes.status, 200)
      const mapPayload = (await mapRes.json()) as {
        map: {
          tools: {
            components: { id: string }[]
            interfaces: { from: string; to: string; type: string }[]
          }
        }
      }
      const partIds = new Set(mapPayload.map.tools.components.map((c) => c.id))
      const edgeKeys = new Set(mapPayload.map.tools.interfaces.map((e) => `${e.from}->${e.to}:${e.type}`))
      assert.equal(partIds.has("quotapus"), true, "uninstalled quotapus must stay visible for marked connection")
      assert.equal(edgeKeys.has("squirrelevant->quotapus:http"), true, "marked not-installed edge must stay on the map")

      const layerRes = await fetch(`http://127.0.0.1:${port}/api/map/layers/health`)
      assert.equal(layerRes.status, 200)
      const layer = (await layerRes.json()) as {
        status: string
        connections?: { from: string; to: string; type: string; state: string; text: string }[]
      }
      assert.equal(layer.status, "ready")
      const byKey = new Map((layer.connections ?? []).map((c) => [`${c.from}->${c.to}:${c.type}`, c]))
      assert.equal(byKey.get("squirrelevant->quotapus:http")?.state, "attention")
      assert.match(byKey.get("squirrelevant->quotapus:http")?.text ?? "", /not-installed/)
      assert.equal(byKey.get("shop->pay:http")?.state, "failed")
      assert.match(byKey.get("shop->pay:http")?.text ?? "", /wrong/)
      assert.equal(byKey.get("pay->shop:http")?.state, "attention")
      assert.match(byKey.get("pay->shop:http")?.text ?? "", /not-checkable/)
    } finally {
      await server.close()
    }
  })
})
