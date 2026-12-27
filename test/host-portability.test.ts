import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { loadConfig } from "../src/config.js"
import { expandConfigString, isHostSelected, systemdUserEnv } from "../src/config-env.js"
import { inspectTargets } from "../src/inspect-targets.js"

test("expandConfigString expands ${HOME}, ${REPO_ROOT}, and leading tilde", () => {
  const vars = { home: "/home/alice", repoRoot: "/home/alice/simon-workbench" }
  assert.equal(expandConfigString("${HOME}/.config/squirrelevant/config.json", vars), "/home/alice/.config/squirrelevant/config.json")
  assert.equal(expandConfigString("${REPO_ROOT}", vars), "/home/alice/simon-workbench")
  assert.equal(expandConfigString("~/state/file.json", vars), "/home/alice/state/file.json")
})

test("isHostSelected honors includedOnHosts and excludedOnHosts", () => {
  assert.equal(isHostSelected(undefined, undefined, "HMG70"), true)
  assert.equal(isHostSelected(["simon-desktop"], undefined, "HMG70"), false)
  assert.equal(isHostSelected(["simon-desktop", "HMG70"], undefined, "HMG70"), true)
  assert.equal(isHostSelected(undefined, ["HMG70"], "HMG70"), false)
  assert.equal(isHostSelected(["HMG70"], ["HMG70"], "HMG70"), false)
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
          includedOnHosts: ["simon-desktop"],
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
      WOTTER_HOSTNAME: "HMG70",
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
