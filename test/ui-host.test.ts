import assert from "node:assert/strict"
import { createServer } from "node:http"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"
import { DESIGN_TOKENS_REL_PATH } from "../src/ui-tokens.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-ui-host-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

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

const PKG_ROOT = resolve(import.meta.dirname, "../..")
const MONOREPO_ROOT = resolve(PKG_ROOT, "../..")
const HAS_MONOREPO_TOKENS = existsSync(join(MONOREPO_ROOT, DESIGN_TOKENS_REL_PATH))

describe("SRQ-WOT-006: opt-in uiHost bind address preserves 127.0.0.1 default", () => {
  it("refuses invalid uiHost values and binds explicit 0.0.0.0 while advertising a loopback registry URL", async () => {
    const dir = makeTempDir()
    const repoRoot = HAS_MONOREPO_TOKENS ? MONOREPO_ROOT : dir
    const port = await findFreePort()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }
    const pkgDir = HAS_MONOREPO_TOKENS ? "08_devOps_projects/wotter" : PKG_ROOT

    for (const badHost of ["", "   ", "http://0.0.0.0", "0.0.0.0:4176", "not-an-ip", 123]) {
      const badCfgPath = join(dir, `bad-host-${String(badHost).replace(/[^a-z0-9]/gi, "_")}.json`)
      writeFileSync(
        badCfgPath,
        JSON.stringify({
          repoRoot,
          uiPort: port,
          uiHost: badHost,
          stateDir: join(dir, "state"),
          targets: [{ name: "pkg-wotter", kind: "package-build", packageDir: pkgDir }],
        }),
      )
      const res = loadConfig(badCfgPath)
      assert.equal(res.ok, false, `uiHost=${JSON.stringify(badHost)} must be refused`)
      if (!res.ok) assert.match(res.reason, /REFUSED: "uiHost"/)
    }

    const cfgPath = join(dir, "container-ui.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot,
        uiPort: port,
        uiHost: "0.0.0.0",
        proxyPort: 0,
        stateDir: join(dir, "state"),
        targets: [{ name: "pkg-wotter", kind: "package-build", packageDir: pkgDir }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return
    assert.equal(loaded.config.uiHost, "0.0.0.0")

    const logger = createLogger({ name: "wotter-ui-host-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({
      config: loaded.config,
      logger,
      env,
      getSnapshots: async () => [],
    })
    assert.ok(ui)
    assert.equal(ui.host, "0.0.0.0")
    assert.equal(ui.port, port)
    try {
      const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`)
      assert.equal(healthRes.status, 200)
      assert.deepEqual(await healthRes.json(), { ok: true, service: "wotter" })
      const reg = readCmoniqToolsRegistry(registryPath)
      assert.equal(reg.tools.wotter?.uiUrl, `http://127.0.0.1:${port}`)
    } finally {
      await ui.close()
    }
  })
})
