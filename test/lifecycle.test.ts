/**
 * Lifecycle tests for wotter: init (preview + --yes), doctor --json, and uninstall (--purge).
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readCmoniqToolsRegistry, upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { idePluginSlot, resolveInterfaceModulePath } from "@cmoniq/cmoniq-ide-adapter"
import { rizzplayPath } from "@cmoniq/cmoniq-rizzler"
import { runCli } from "../src/cli.js"

const tempDirs: string[] = []
function makeMachine() {
  const root = mkdtempSync(join(tmpdir(), "wotter-lifecycle-"))
  tempDirs.push(root)
  const home = join(root, "home")
  const repo = join(root, "repo")
  const pkgDir = join(repo, "pkg-a")
  const xdgConfig = join(home, ".config")
  const configPath = join(xdgConfig, "wotter", "config.json")
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true })
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "pkg-a", version: "0.1.0" }))
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_STATE_HOME: join(home, ".local", "state"),
    CMONIQ_TOOLS_FILE: join(xdgConfig, "cmoniq", "cmoniq-tools.json"),
    CMON_LOG_DIR: join(root, "logs"),
  }
  return { root, home, repo, configPath, registryPath: env.CMONIQ_TOOLS_FILE!, env }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function capture(argv: readonly string[], env: NodeJS.ProcessEnv) {
  let stdout = ""
  let stderr = ""
  const code = await runCli(argv, {
    env,
    io: { out: (t) => { stdout += t }, err: (t) => { stderr += t } },
  })
  return { code, stdout, stderr }
}

describe("wotter lifecycle commands (init, doctor, uninstall) (WF-WOT-08)", () => {
  it("runs init preview, init --yes, doctor --json, uninstall (preserving config), and uninstall --purge", async () => {
    const m = makeMachine()

    const refused = await capture(["init", "--ide", "claude-code", "--json"], m.env)
    assert.equal(refused.code, 1)
    assert.equal(existsSync(m.configPath), false)
    assert.equal(existsSync(m.registryPath), false)
    const refusedPayload = JSON.parse(refused.stdout) as { ok: boolean; applied: boolean }
    assert.equal(refusedPayload.ok, false)
    assert.equal(refusedPayload.applied, false)

    // Pre-write a minimal valid workstation config so doctor inspects a local target deterministically.
    mkdirSync(join(m.home, ".config", "wotter"), { recursive: true })
    writeFileSync(
      m.configPath,
      JSON.stringify({
        repoRoot: m.repo,
        targets: [{ name: "pkg-a", kind: "package-build", packageDir: "pkg-a" }],
      }),
    )

    const init = await capture(["init", "--yes", "--ide", "claude-code", "--json"], m.env)
    assert.equal(init.code, 0, init.stderr)
    const initPayload = JSON.parse(init.stdout) as { command: string; ok: boolean; configWritten: boolean }
    assert.equal(initPayload.command, "init")
    assert.equal(initPayload.ok, true)
    assert.equal(initPayload.configWritten, false)

    const doctorOk = await capture(["doctor", "--ide", "claude-code", "--json"], m.env)
    assert.equal(doctorOk.code, 0, doctorOk.stderr)
    const doctorPayload = JSON.parse(doctorOk.stdout) as {
      command: string
      ok: boolean
      checks: Array<{ name: string; ok: boolean }>
    }
    assert.equal(doctorPayload.command, "doctor")
    assert.equal(doctorPayload.ok, true)
    assert.deepEqual(doctorPayload.checks.map((c) => c.name), ["config", "registry", "skills", "targets", "pretty-urls"])

    const uninstallKeep = await capture(["uninstall", "--json"], m.env)
    assert.equal(uninstallKeep.code, 0, uninstallKeep.stderr)
    assert.equal(existsSync(m.configPath), true)
    assert.equal((JSON.parse(readFileSync(m.registryPath, "utf8")) as { tools: Record<string, unknown> }).tools["wotter"], undefined)

    const doctorAfter = await capture(["doctor", "--ide", "claude-code", "--json"], m.env)
    assert.equal(doctorAfter.code, 1)

    const uninstallPurge = await capture(["uninstall", "--purge", "--json"], m.env)
    assert.equal(uninstallPurge.code, 0, uninstallPurge.stderr)
    assert.equal(existsSync(m.configPath), false)
  })

  it("registers a push function on init that rizzstructions can load and call", async () => {
    const m = makeMachine()
    assert.equal((await capture(["init", "--yes", "--ide", "claude-code"], m.env)).code, 0)
    const registered = readCmoniqToolsRegistry(m.registryPath).tools.wotter?.pushFunction
    assert.ok(registered, "the registry entry names no push function")
    const module = (await import(pathToFileURL(registered.entry).href)) as Record<string, (options: object) => { tool: string; files: readonly string[] }>
    const report = module[registered.push]!({ env: m.env, dryRun: true })
    assert.equal(report.tool, "wotter")
    assert.ok(report.files.length > 0)
  })

  it("writes User Mode starter config when absent, passes doctor immediately, reports --version, and refuses invalid flags", async () => {
    const m = makeMachine()
    const ver = await capture(["--version"], m.env)
    assert.equal(ver.code, 0, ver.stderr)
    assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/)

    const init = await capture(["init", "--yes", "--ide", "claude-code", "--json"], m.env)
    assert.equal(init.code, 0, init.stderr)
    assert.equal(existsSync(m.configPath), true)
    const starter = JSON.parse(readFileSync(m.configPath, "utf8")) as { mode?: string }
    assert.equal(starter.mode, "user")

    const doctorFresh = await capture(["doctor", "--ide", "claude-code", "--json"], m.env)
    assert.equal(doctorFresh.code, 0, doctorFresh.stderr)
    assert.equal((JSON.parse(doctorFresh.stdout) as { ok: boolean }).ok, true)

    const badFlag = await capture(["init", "--purge"], m.env)
    assert.equal(badFlag.code, 2)
    assert.match(badFlag.stderr, /unknown flag "--purge"/)

    const badIde = await capture(["doctor", "--ide", "bogus"], m.env)
    assert.equal(badIde.code, 2)
    assert.match(badIde.stderr, /unknown IDE "bogus"/)
  })

  it("succeeds in zero-config User Mode when default config.json is absent, while failing on missing explicit --config", async () => {
    const m = makeMachine()
    const init = await capture(["init", "--yes", "--ide", "claude-code", "--json"], m.env)
    assert.equal(init.code, 0, init.stderr)

    // Remove default config.json to enter zero-config User Mode while wotter remains initialized.
    rmSync(m.configPath, { force: true })
    assert.equal(existsSync(m.configPath), false)

    const doctorZeroConfig = await capture(["doctor", "--ide", "claude-code", "--json"], m.env)
    assert.equal(doctorZeroConfig.code, 0, doctorZeroConfig.stdout)
    const payload = JSON.parse(doctorZeroConfig.stdout) as {
      ok: boolean
      checks: Array<{ name: string; ok: boolean; detail: string }>
    }
    assert.equal(payload.ok, true)
    const configCheck = payload.checks.find((c) => c.name === "config")
    assert.equal(configCheck?.ok, true)
    assert.match(configCheck?.detail ?? "", /zero-config User Mode/)
    assert.ok(payload.checks.some((c) => c.name === "targets" && c.ok))

    // Explicit missing --config must still fail doctor.
    const explicitMissing = await capture(["doctor", "--config", join(m.root, "explicit-missing.json"), "--ide", "claude-code", "--json"], m.env)
    assert.equal(explicitMissing.code, 1)
    const missingPayload = JSON.parse(explicitMissing.stdout) as {
      ok: boolean
      checks: Array<{ name: string; ok: boolean; detail: string }>
    }
    assert.equal(missingPayload.ok, false)
    assert.equal(missingPayload.checks.find((c) => c.name === "config")?.ok, false)
  })

  it("passes rizzstructions doctor rizzplays:wotter after wotter init --yes and names concrete skill drift in wotter doctor", async (t) => {
    const m = makeMachine()
    const rizzstructionsCli = resolve(fileURLToPath(new URL("../../..", import.meta.url)), "rizzstructions", "dist", "src", "cli.js")
    if (!existsSync(rizzstructionsCli)) {
      t.skip("rizzstructions build not present in standalone checkout")
      return
    }
    const rizzConfigDir = join(m.root, "rizzstructions")
    mkdirSync(rizzConfigDir, { recursive: true })
    mkdirSync(join(m.home, ".config", "opencode", "plugins"), { recursive: true })
    const env: NodeJS.ProcessEnv = { ...m.env, RIZZSTRUCTIONS_CONFIG_DIR: rizzConfigDir }
    const slot = idePluginSlot("opencode", resolveInterfaceModulePath(), env)
    for (const file of slot.files) {
      mkdirSync(dirname(file.path), { recursive: true })
      writeFileSync(file.path, file.content, "utf8")
    }
    upsertCmoniqToolEntry(m.registryPath, "rizzstructions", {
      package: "@cmoniq/cmoniq-rizzstructions",
      enabled: true,
    })

    const init = await capture(["init", "--yes", "--ide", "opencode", "--json"], env)
    assert.equal(init.code, 0, init.stderr)

    const rizzDoc = spawnSync(process.execPath, [rizzstructionsCli, "doctor", "--json"], { env, encoding: "utf8" })
    const rizzPayload = JSON.parse(rizzDoc.stdout) as {
      checks: Array<{ name: string; ok: boolean; detail: string }>
    }
    const wotterRizzplayCheck = rizzPayload.checks.find((c) => c.name === "rizzplays:wotter")
    assert.ok(wotterRizzplayCheck, "expected rizzplays:wotter check in rizzstructions doctor output")
    assert.equal(wotterRizzplayCheck.ok, true, wotterRizzplayCheck.detail)

    // Remove wotter's rizzplay and confirm wotter doctor names concrete rizzplay drift instead of a generic message.
    rmSync(rizzplayPath(env, "wotter", "any"), { force: true })
    rmSync(rizzplayPath(env, "wotter", "tools+cli"), { force: true })
    const driftDoc = await capture(["doctor", "--ide", "opencode", "--json"], env)
    assert.equal(driftDoc.code, 1)
    const driftPayload = JSON.parse(driftDoc.stdout) as {
      checks: Array<{ name: string; ok: boolean; detail: string; remediation?: string }>
    }
    const skillsCheck = driftPayload.checks.find((c) => c.name === "skills")
    assert.equal(skillsCheck?.ok, false)
    assert.match(skillsCheck?.detail ?? "", /rizzplay missing/)
    assert.equal(skillsCheck?.remediation, "wotter init --yes")
  })

  it("imports the library entry cleanly when process.argv[1] does not exist on disk", () => {
    const entryUrl = pathToFileURL(fileURLToPath(new URL("../src/index.js", import.meta.url))).href
    const res = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(entryUrl)}); console.log(typeof m.runCli)`, "--", "nonexistent-eval-arg"],
      { encoding: "utf8" },
    )
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout.trim(), "function")
  })
})
