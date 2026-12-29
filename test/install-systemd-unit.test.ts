import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { readCmoniqToolEntry } from "@cmoniq/cmoniq-config"

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const scriptPath = join(packageRoot, "scripts", "install_systemd_unit.sh")

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-unit-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("wotter scripts/install_systemd_unit.sh", () => {
  it("emits quoted Environment=\"PATH=...\" with $HOME/.local/bin and strips raw WSL Windows whitespace paths", () => {
    const dir = makeTempDir()
    const fakeHome = join(dir, "home")
    const fakeEntry = join(dir, "cli.js")
    mkdirSync(fakeHome, { recursive: true })
    writeFileSync(fakeEntry, "// entry\n")

    const wslPath = [
      "/usr/local/bin",
      "/usr/bin",
      "/mnt/c/Program Files/PowerShell/7",
      "/mnt/c/Users/Dev/AppData/Local/Programs/Microsoft VS Code/bin",
      `${fakeHome}/.local/bin`,
    ].join(delimiter)

    const defaultUnit = spawnSync(
      "bash",
      [scriptPath, "--print-unit", "--entry", fakeEntry, "--node", "/usr/bin/node"],
      {
        cwd: tmpdir(),
        env: { ...process.env, HOME: fakeHome, PATH: wslPath, WSL_DISTRO_NAME: "Ubuntu-24.04" },
        encoding: "utf8",
      },
    )
    assert.equal(defaultUnit.status, 0, defaultUnit.stderr)
    assert.match(defaultUnit.stdout, new RegExp(`Environment="PATH=[^"]*${fakeHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.local/bin[^"]*"`))
    assert.doesNotMatch(defaultUnit.stdout, /Environment=PATH=/)
    assert.doesNotMatch(defaultUnit.stdout, /Program Files/)
    assert.doesNotMatch(defaultUnit.stdout, /VS Code/)
    assert.doesNotMatch(defaultUnit.stdout, /\/mnt\/c\//)
    assert.match(defaultUnit.stdout, /Environment="WSL_DISTRO_NAME=Ubuntu-24\.04"/)
    assert.doesNotMatch(defaultUnit.stdout, /\/usr\/bin:.*\/usr\/bin/)

    const customNodeUnit = spawnSync(
      "bash",
      [scriptPath, "--print-unit", "--entry", fakeEntry, "--node", "/opt/nvm/node-v22/bin/node"],
      {
        cwd: tmpdir(),
        env: { ...process.env, HOME: fakeHome, PATH: wslPath },
        encoding: "utf8",
      },
    )
    assert.equal(customNodeUnit.status, 0, customNodeUnit.stderr)
    assert.match(customNodeUnit.stdout, /Environment="PATH=\/opt\/nvm\/node-v22\/bin:/)
  })

  it("registers wotter uiUrl/uiLabel/uiHealthPath from an unrelated CWD and fails loudly on registration error", () => {
    const dir = makeTempDir()
    const fakeHome = join(dir, "home")
    const fakeBin = join(dir, "bin")
    const fakeEntry = join(dir, "cli.js")
    const configPath = join(fakeHome, ".config", "wotter", "config.json")
    const registryPath = join(fakeHome, ".config", "cmoniq", "cmoniq-tools.json")
    mkdirSync(join(fakeHome, ".config", "wotter"), { recursive: true })
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(fakeEntry, "// entry\n")
    writeFileSync(configPath, JSON.stringify({ uiPort: 4299 }))
    writeFileSync(join(fakeBin, "systemctl"), "#!/bin/sh\nexit 0\n")
    chmodSync(join(fakeBin, "systemctl"), 0o755)

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: join(fakeHome, ".config"),
      CMONIQ_TOOLS_FILE: registryPath,
      PATH: `${fakeBin}${delimiter}${process.env["PATH"] ?? ""}`,
    }

    const installed = spawnSync(
      "bash",
      [scriptPath, "--no-start", "--unit", "wotter-test", "--config", configPath, "--entry", fakeEntry, "--node", process.execPath],
      { cwd: tmpdir(), env, encoding: "utf8" },
    )
    assert.equal(installed.status, 0, installed.stderr)
    const entry = readCmoniqToolEntry(registryPath, "wotter")
    assert.equal(entry?.uiUrl, "http://127.0.0.1:4299")
    assert.equal(entry?.uiLabel, "wotter Cockpit")
    assert.equal(entry?.uiHealthPath, "/healthz")
    assert.deepEqual(entry?.serviceOwner, { kind: "systemd-user", unit: "wotter-test.service" })

    // Corrupt tools registry must fail loudly instead of succeeding under `|| true`.
    writeFileSync(registryPath, "{not valid json", "utf8")
    const failed = spawnSync(
      "bash",
      [scriptPath, "--no-start", "--unit", "wotter-test", "--config", configPath, "--entry", fakeEntry, "--node", process.execPath],
      { cwd: tmpdir(), env, encoding: "utf8" },
    )
    assert.notEqual(failed.status, 0, "expected loud failure when cmoniq-tools.json cannot be updated")
    assert.match(failed.stderr, /ERROR|SyntaxError|JSON/i)
  })
})
