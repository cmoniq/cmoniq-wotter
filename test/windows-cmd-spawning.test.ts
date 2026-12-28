import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { runPreflightChecks } from "../src/control-plane-types.js"
import { defaultCommandRunner, startDetachedProcess } from "../src/exec.js"
import { defaultReadInstalledVersion, defaultReadLatestVersion } from "../src/inspect-npm.js"
import { defaultIsToolConfigured } from "../src/read-machine-state.js"
import { prepareCommandInvocation, resolveWindowsExecutable } from "../src/spawn-command.js"
import type { TargetSnapshot, WotterConfig } from "../src/types.js"
import { withVersions } from "../src/versions.js"

const tempDirs: string[] = []

function makeTempDir(prefix = "wotter-win-cmd-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function waitForFile(filePath: string, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return existsSync(filePath)
}

/**
 * Create a realistic npm-style Windows bin folder inside a path with spaces and cmd metacharacters.
 * Includes an extensionless POSIX shell stub alongside the `.cmd` shim (matching real npm global
 * installs) so any broken resolver that picks the extensionless stub fails loudly.
 */
function createWinBinFixtures(root: string): {
  readonly binDir: string
  readonly prefixDir: string
  readonly env: NodeJS.ProcessEnv
} {
  const binDir = join(root, "dir with spaces & parens (1)")
  const prefixDir = join(root, "global prefix")
  mkdirSync(binDir, { recursive: true })
  mkdirSync(prefixDir, { recursive: true })

  const nodeExe = process.execPath

  // Fake npm.cmd + extensionless POSIX `npm` stub
  writeFileSync(join(binDir, "npm"), "#!/bin/sh\necho POSIX-STUB-MUST-NOT-RUN\nexit 99\n")
  writeFileSync(
    join(binDir, "fake-npm.js"),
    [
      "const args = process.argv.slice(2);",
      "if (args[0] === 'prefix' && args[1] === '-g') {",
      `  process.stdout.write(${JSON.stringify(prefixDir)} + '\\n');`,
      "  process.exit(0);",
      "}",
      "if (args[0] === 'view' && args[2] === 'version') {",
      "  process.stdout.write('0.13.0\\n');",
      "  process.exit(0);",
      "}",
      "process.stderr.write('unexpected args: ' + JSON.stringify(args));",
      "process.exit(2);",
    ].join("\n"),
  )
  writeFileSync(join(binDir, "npm.cmd"), `@ECHO OFF\r\n"${nodeExe}" "%~dp0\\fake-npm.js" %*\r\n`)

  // Fake Cmoniq CLI `.cmd` + extensionless POSIX stub
  writeFileSync(join(binDir, "fake-cli"), "#!/bin/sh\necho POSIX-STUB-MUST-NOT-RUN\nexit 99\n")
  writeFileSync(
    join(binDir, "fake-cli.js"),
    [
      "const fs = require('node:fs');",
      "const args = process.argv.slice(2);",
      "if (args[0] === '--version') { process.stdout.write('1.2.3\\n'); process.exit(0); }",
      "if (args[0] === 'check') { process.exit(process.env.FAKE_CHECK_FAIL === '1' ? 1 : 0); }",
      "if (args[0] === 'echo-json') { process.stdout.write(JSON.stringify(args.slice(1)) + '\\n'); process.exit(0); }",
      "if (args[0] === 'write-marker' && args[1]) { fs.writeFileSync(args[1], 'started'); process.exit(0); }",
      "process.exit(3);",
    ].join("\n"),
  )
  writeFileSync(join(binDir, "fake-cli.cmd"), `@ECHO OFF\r\n"${nodeExe}" "%~dp0\\fake-cli.js" %*\r\n`)

  // Fake reqcoon.cmd + extensionless POSIX stub
  writeFileSync(join(binDir, "reqcoon"), "#!/bin/sh\nexit 99\n")
  writeFileSync(
    join(binDir, "fake-reqcoon.js"),
    [
      "const payload = { systems: [{ id: 'wotter', rootDir: 'pkg', systemVersion: { id: 'v1.0.0', name: 'win-ok', matchesCheckout: true } }] };",
      "process.stdout.write(JSON.stringify(payload) + '\\n');",
    ].join("\n"),
  )
  writeFileSync(join(binDir, "reqcoon.cmd"), `@ECHO OFF\r\n"${nodeExe}" "%~dp0\\fake-reqcoon.js" %*\r\n`)

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binDir};${process.env.SystemRoot ?? "C:\\Windows"}\\System32`,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  }
  return { binDir, prefixDir, env }
}

describe("Cross-platform command resolution and Windows .cmd preparation (SRQ-WOT-007, SRQ-WOT-008)", () => {
  it("passes commands through unchanged on POSIX platforms", () => {
    const prepared = prepareCommandInvocation("npm", ["prefix", "-g"], { platform: "linux", env: { PATH: "/usr/bin" } })
    assert.deepEqual(prepared, {
      command: "npm",
      args: ["prefix", "-g"],
      windowsVerbatimArguments: false,
      windowsHide: false,
    })
  })

  it("ignores extensionless POSIX stubs and resolves .cmd/.exe honoring PATHEXT and case-insensitive env keys", () => {
    const root = makeTempDir()
    const binA = join(root, "Author Software", "bin")
    const binB = join(root, "fallback bin")
    mkdirSync(binA, { recursive: true })
    mkdirSync(binB, { recursive: true })

    // Extensionless POSIX stub alongside .cmd shim (exact npm global layout)
    writeFileSync(join(binA, "npm"), "#!/bin/sh\n")
    writeFileSync(join(binA, "npm.cmd"), "@ECHO OFF\r\n")
    // Both .exe and .cmd present for another tool
    writeFileSync(join(binA, "dual.cmd"), "@ECHO OFF\r\n")
    writeFileSync(join(binA, "dual.exe"), "MZ")
    // A directory with the same name must never be picked as an executable
    mkdirSync(join(binA, "subdir.cmd"), { recursive: true })
    writeFileSync(join(binB, "subdir.cmd"), "@ECHO OFF\r\n")

    const env: NodeJS.ProcessEnv = {
      Path: `"${binA}";${binB}`,
      PathExt: ".COM;.EXE;.BAT;.CMD;.PS1",
      comspec: "C:\\Windows\\System32\\cmd.exe",
    }

    assert.equal(resolveWindowsExecutable("npm", env), join(binA, "npm.cmd"))
    assert.equal(resolveWindowsExecutable("dual", env), join(binA, "dual.exe"))
    assert.equal(resolveWindowsExecutable("subdir", env), join(binB, "subdir.cmd"))
    assert.equal(resolveWindowsExecutable("missing-tool", env), undefined)

    // Reversing PATHEXT selects .cmd over .exe
    assert.equal(
      resolveWindowsExecutable("dual", { ...env, PathExt: ".CMD;.EXE" }),
      join(binA, "dual.cmd"),
    )

    // Direct .exe runs without cmd.exe wrapper
    const exePrepared = prepareCommandInvocation("dual", ["--version"], { platform: "win32", env })
    assert.deepEqual(exePrepared, {
      command: join(binA, "dual.exe"),
      args: ["--version"],
      windowsVerbatimArguments: false,
      windowsHide: true,
    })

    // .cmd runs via ComSpec /d /s /c with windowsVerbatimArguments
    const cmdPrepared = prepareCommandInvocation("npm", ["view", "@cmoniq/cmoniq-rattorney", "version"], {
      platform: "win32",
      env,
    })
    assert.equal(cmdPrepared.command, "C:\\Windows\\System32\\cmd.exe")
    assert.equal(cmdPrepared.args[0], "/d")
    assert.equal(cmdPrepared.args[1], "/s")
    assert.equal(cmdPrepared.args[2], "/c")
    assert.equal(cmdPrepared.windowsVerbatimArguments, true)
    assert.equal(cmdPrepared.windowsHide, true)
    assert.match(cmdPrepared.args[3]!, /Author\^ Software/)

    // Unresolved binary passes through verbatim so Node emits natural ENOENT
    const missingPrepared = prepareCommandInvocation("missing-tool", ["--help"], { platform: "win32", env })
    assert.deepEqual(missingPrepared, {
      command: "missing-tool",
      args: ["--help"],
      windowsVerbatimArguments: false,
      windowsHide: true,
    })
  })

  it("resolves relative path commands with separators against cwd", () => {
    const root = makeTempDir()
    const sub = join(root, "tools dir")
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(sub, "helper.bat"), "@ECHO OFF\r\n")

    const resolved = resolveWindowsExecutable("tools dir/helper", {}, root)
    assert.equal(resolved, join(sub, "helper.bat"))
  })

  it("refuses CR, LF, and NUL control characters when preparing a Windows batch invocation", () => {
    const root = makeTempDir()
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, "tool.cmd"), "@ECHO OFF\r\n")
    const env: NodeJS.ProcessEnv = { PATH: root }

    for (const bad of ["ok\necho PWNED", "ok\recho PWNED", "ok\0rest"]) {
      assert.throws(
        () => prepareCommandInvocation("tool", [bad], { platform: "win32", env }),
        /REFUSED: cannot safely pass command argument/,
      )
    }
  })
})

describe("Windows .cmd shim execution across wotter subprocess call sites (SRQ-WOT-007, SRQ-WOT-008)", { skip: process.platform !== "win32" }, () => {
  it("resolves npm.cmd in runPreflightChecks and defaultReadLatestVersion even in a directory with spaces", () => {
    const root = makeTempDir()
    const { prefixDir, env } = createWinBinFixtures(root)

    const preflight = runPreflightChecks({ env, cwd: root })
    assert.equal(preflight.npmPrefix, prefixDir)
    assert.equal(preflight.npmPrefixWritable, true)
    assert.deepEqual(preflight.blockers, [])

    assert.equal(defaultReadLatestVersion("@cmoniq/cmoniq-rattorney", env), "0.13.0")
  })

  it("resolves <tool>.cmd in defaultReadInstalledVersion and defaultIsToolConfigured", () => {
    const root = makeTempDir()
    const { env } = createWinBinFixtures(root)

    assert.equal(defaultReadInstalledVersion("fake-cli", "@cmoniq/cmoniq-fake", env), "1.2.3")
    assert.equal(defaultIsToolConfigured("fake-cli", env), true)
    assert.equal(defaultIsToolConfigured("fake-cli", { ...env, FAKE_CHECK_FAIL: "1" }), false)
  })

  it("executes <tool>.cmd via defaultCommandRunner preserving adversarial arguments without shell injection", async () => {
    const root = makeTempDir()
    const { env } = createWinBinFixtures(root)
    const adversarialArgs = [
      "@cmoniq/cmoniq-rattorney@0.13.0",
      "simplicity-first,testing-and-reliability",
      "hello world",
      "a&echo PWNED",
      "a|echo PWNED",
      '"&echo PWNED',
      'a"&echo PWNED',
      'a\\"&echo PWNED',
      "a^&echo PWNED",
      "a&&echo PWNED",
      "%OS%",
      "!OS!",
      "C:\\foo bar\\",
      "",
    ]

    const res = await defaultCommandRunner.run(["fake-cli", "echo-json", ...adversarialArgs], { env, cwd: root })
    assert.equal(res.exitCode, 0, `stderr: ${res.stderr}`)
    assert.ok(!res.stdout.includes("\nPWNED"), `shell injection triggered: ${res.stdout}`)
    assert.deepEqual(JSON.parse(res.stdout.trim()), adversarialArgs)

    // Control characters that cmd.exe cannot escape must fail loudly instead of splitting commands.
    const refused = await defaultCommandRunner.run(["fake-cli", "echo-json", "ok\necho PWNED"], { env, cwd: root })
    assert.equal(refused.exitCode, 1)
    assert.match(refused.stderr, /REFUSED: cannot safely pass command argument/)
  })

  it("starts a detached .cmd shim via startDetachedProcess", async () => {
    const root = makeTempDir()
    const { env } = createWinBinFixtures(root)
    const markerPath = join(root, "detached marker file.txt")

    const started = await startDetachedProcess(["fake-cli", "write-marker", markerPath], env)
    assert.equal(started.ok, true, started.detail)
    assert.equal(await waitForFile(markerPath), true, "detached .cmd did not write marker file")
    assert.equal(readFileSync(markerPath, "utf8"), "started")
  })

  it("resolves reqcoon.cmd in withVersions", async () => {
    const root = makeTempDir()
    const { env } = createWinBinFixtures(root)
    const config: WotterConfig = {
      mode: "workstation",
      repoRoot: root,
      pollIntervalSeconds: 60,
      uiPort: 0,
      stateDir: join(root, "state"),
      pendingRefreshFile: join(root, "pending.json"),
      targets: [
        {
          name: "pkg-wotter",
          kind: "package-build",
          packageDir: "pkg",
          buildCommand: ["npm", "run", "build"],
          dependsOn: [],
        },
      ],
    }
    const snapshots: TargetSnapshot[] = [
      {
        name: "pkg-wotter",
        kind: "package-build",
        desiredIdentity: "abc",
        observedIdentity: "abc",
        status: "current",
        reason: "ok",
        dependsOn: [],
      },
    ]

    const enriched = await withVersions(config, snapshots, env)
    assert.deepEqual(enriched[0]?.systemVersion, {
      system: "wotter",
      id: "v1.0.0",
      name: "win-ok",
      matchesCheckout: true,
    })
  })
})
