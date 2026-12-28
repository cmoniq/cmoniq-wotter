/** What a plan asks the machine before it chooses its steps (SRQ-WOT-008). */
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"

const CONFIG_CHECK_TIMEOUT_MS = 5000

/** `<tool> check` is the read-only command with which a tool accepts or refuses its configuration. */
export function defaultIsToolConfigured(binName: string, env: NodeJS.ProcessEnv): boolean {
  const res = spawnSync(binName, ["check"], { encoding: "utf8", timeout: CONFIG_CHECK_TIMEOUT_MS, env })
  return !res.error && res.status === 0
}

/** The tools that rizzstructions governs already; a second `rizzstructions adopt` refuses them. */
export function readGovernedTools(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return new Set()
  const tools = readCmoniqToolsRegistry(registryPath).tools ?? {}
  return new Set(Object.keys(tools).filter((name) => tools[name]?.governedBy === "rizzstructions"))
}
