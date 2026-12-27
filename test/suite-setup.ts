/**
 * The machine of a test run: loaded before every test file (`node --test --import`).
 *
 * Isolates XDG roots and the tools registry, and removes ambient host variables
 * (`WOTTER_REPO_ROOT`, `WOTTER_HOSTNAME`, `WOTTER_ASSUME_SYSTEMD`,
 * `TASKYBARA_PENDING_REFRESH_FILE`) so tests never read or write the developer's host
 * config or live `~/.local/state/wotter` unless the test passes those variables explicitly.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Ambient host variables cleared before every wotter test process runs. */
export const MACHINE_ENV = [
  "WOTTER_REPO_ROOT",
  "WOTTER_HOSTNAME",
  "WOTTER_ASSUME_SYSTEMD",
  "TASKYBARA_PENDING_REFRESH_FILE",
] as const

const machine = mkdtempSync(join(tmpdir(), "wotter-suite-machine-"))

process.env.XDG_CONFIG_HOME = join(machine, "config")
process.env.XDG_STATE_HOME = join(machine, "state")
process.env.XDG_CACHE_HOME = join(machine, "cache")
process.env.CMONIQ_TOOLS_FILE = join(machine, "config", "cmoniq", "cmoniq-tools.json")

for (const name of MACHINE_ENV) {
  delete process.env[name]
}

process.on("exit", () => {
  rmSync(machine, { recursive: true, force: true })
})
