import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../src/config.js"
import { expandConfigString, isHostSelected, systemdUserEnv } from "../src/config-env.js"
import { inspectTargets } from "../src/inspect-targets.js"
import { buildUserModeConfig } from "../src/user-config.js"

test("expandConfigString expands ${HOME}, ${REPO_ROOT}, and leading tilde", () => {
  const vars = { home: "/home/alice", repoRoot: "/home/alice/my-workspace" }
  assert.equal(expandConfigString("${HOME}/.config/squirrelevant/config.json", vars), "/home/alice/.config/squirrelevant/config.json")
  assert.equal(expandConfigString("${REPO_ROOT}", vars), "/home/alice/my-workspace")
  assert.equal(expandConfigString("~/state/file.json", vars), "/home/alice/state/file.json")
})

test("isHostSelected honors includedOnHosts and excludedOnHosts", () => {
  assert.equal(isHostSelected(undefined, undefined, "dev-laptop"), true)
  assert.equal(isHostSelected(["dev-desktop"], undefined, "dev-laptop"), false)
  assert.equal(isHostSelected(["dev-desktop", "dev-laptop"], undefined, "dev-laptop"), true)
  assert.equal(isHostSelected(undefined, ["dev-laptop"], "dev-laptop"), false)
  assert.equal(isHostSelected(["dev-laptop"], ["dev-laptop"], "dev-laptop"), false)
})

test("loadConfig expands ${REPO_ROOT}/${HOME} and filters targets by host", () => {
  const root = mkdtempSync(join(tmpdir(), "wotter-portable-"))
  const wotterDir = join(root, "08_devOps_projects", "wotter")
  const configDir = join(wotterDir, "config")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(wotterDir, "package.json"), JSON.stringify({ name: "wotter" }), "utf8")
  const configPath = join(configDir, "workstation.json")
  writeFileSync(
    configPath,
    JSON.stringify({
      repoRoot: "${REPO_ROOT}",
      targets: [
        { name: "pkg-a", kind: "package-build", packageDir: "08_devOps_projects/wotter" },
        {
          name: "desktop-only",
          kind: "service",
          unit: "desktop-only",
          includedOnHosts: ["dev-desktop"],
          dependsOn: ["pkg-a"],
        },
        {
          name: "shared-svc",
          kind: "service",
          unit: "squirrelevant",
          preCheckCommand: ["node", "cli.js", "--config", "${HOME}/.config/squirrelevant/config.json"],
          dependsOn: ["pkg-a", "desktop-only"],
        },
      ],
    }),
    "utf8",
  )

  try {
    const res = loadConfig(configPath, {
      HOME: "/home/tester",
      WOTTER_HOSTNAME: "dev-laptop",
    })
    assert.equal(res.ok, true)
    if (!res.ok) return
    assert.equal(res.config.repoRoot, root)
    assert.deepEqual(res.config.targets.map((t) => t.name), ["pkg-a", "shared-svc"])
    const shared = res.config.targets.find((t) => t.name === "shared-svc")
    assert.ok(shared && shared.kind === "service")
    assert.deepEqual(shared.preCheckCommand, ["node", "cli.js", "--config", "/home/tester/.config/squirrelevant/config.json"])
    assert.deepEqual(shared.dependsOn, ["pkg-a"])

    // When systemd is absent, unit service reports unknown cleanly instead of outdated.
    const prev = process.env.WOTTER_ASSUME_SYSTEMD
    process.env.WOTTER_ASSUME_SYSTEMD = "0"
    try {
      const snaps = inspectTargets(res.config, { deps: { env: { HOME: "/home/tester" } } })
      const svcSnap = snaps.find((s) => s.name === "shared-svc")
      assert.ok(svcSnap)
      assert.equal(svcSnap.status, "unknown")
      assert.match(svcSnap.reason, /systemd user session is not active/)
    } finally {
      if (prev === undefined) delete process.env.WOTTER_ASSUME_SYSTEMD
      else process.env.WOTTER_ASSUME_SYSTEMD = prev
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("systemdUserEnv defaults XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS on Linux", () => {
  const out = systemdUserEnv({})
  if (process.platform === "linux" && typeof process.getuid === "function") {
    const uid = process.getuid()
    assert.equal(out.XDG_RUNTIME_DIR, `/run/user/${uid}`)
    assert.equal(out.DBUS_SESSION_BUS_ADDRESS, `unix:path=/run/user/${uid}/bus`)
  }
})

test("loadConfig and buildUserModeConfig omit ide-plugin-slot targets for IDEs disabled in cmoniq-tools.json", () => {
  const root = mkdtempSync(join(tmpdir(), "wotter-disabled-ide-"))
  const wotterDir = join(root, "08_devOps_projects", "wotter")
  const configDir = join(wotterDir, "config")
  const home = join(root, "home")
  const toolsPath = join(home, ".config", "cmoniq", "cmoniq-tools.json")
  mkdirSync(configDir, { recursive: true })
  mkdirSync(join(home, ".config", "cmoniq"), { recursive: true })
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true })
  mkdirSync(join(home, ".codex"), { recursive: true })
  writeFileSync(join(home, ".codex", "installation_id"), "codex-host\n", "utf8")
  writeFileSync(join(wotterDir, "package.json"), JSON.stringify({ name: "wotter" }), "utf8")
  writeFileSync(
    toolsPath,
    JSON.stringify({
      version: 1,
      ides: { codex: { enabled: false } },
      tools: {
        rattorney: {
          package: "@cmoniq/cmoniq-rattorney",
          ideHooks: [{ id: "rattorney", entry: "/fake/rattorney.js", create: "createDefaultSessionContractTool" }],
        },
      },
    }),
    "utf8",
  )
  const configPath = join(configDir, "workstation.json")
  writeFileSync(
    configPath,
    JSON.stringify({
      repoRoot: "${REPO_ROOT}",
      targets: [
        { name: "pkg-a", kind: "package-build", packageDir: "08_devOps_projects/wotter" },
        { name: "slot-claude-code", kind: "ide-plugin-slot", ide: "claude-code", modulePath: "08_devOps_projects/wotter/package.json", dependsOn: ["pkg-a"] },
        { name: "slot-codex", kind: "ide-plugin-slot", ide: "codex", modulePath: "08_devOps_projects/wotter/package.json", dependsOn: ["pkg-a"] },
        { name: "after-slots", kind: "health-check", dependsOn: ["slot-claude-code", "slot-codex"], healthCheck: { url: "http://127.0.0.1:4176/healthz", expectStatus: 200 } },
      ],
    }),
    "utf8",
  )

  try {
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      CMONIQ_TOOLS_FILE: toolsPath,
      WOTTER_HOSTNAME: "dev-desktop",
    }
    const loaded = loadConfig(configPath, env)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return
    assert.deepEqual(
      loaded.config.targets.map((t) => t.name),
      ["pkg-a", "slot-claude-code", "after-slots"],
    )
    const after = loaded.config.targets.find((t) => t.name === "after-slots")
    assert.deepEqual(after?.dependsOn, ["slot-claude-code"])

    const userCfg = buildUserModeConfig({ env, ideAdapterModulePath: "/fake/ide-adapter.js" })
    const userSlots = userCfg.targets.filter((t) => t.kind === "ide-plugin-slot").map((t) => t.name)
    assert.deepEqual(userSlots, ["slot-claude-code"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
