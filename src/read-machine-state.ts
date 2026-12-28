/** What a plan asks the machine before it chooses its steps (SRQ-WOT-008). */
import { existsSync } from "node:fs"
import { cmoniqToolsPath, readCmoniqServiceOwner, readCmoniqToolsRegistry, supervisorCommand, type CmoniqServiceVerb } from "@cmoniq/cmoniq-config"
import { spawnSyncCommand } from "./spawn-command.js"

const CONFIG_CHECK_TIMEOUT_MS = 5000

/** `<tool> check` is the read-only command with which a tool accepts or refuses its configuration. */
export function defaultIsToolConfigured(binName: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const res = spawnSyncCommand(binName, ["check"], { encoding: "utf8", timeout: CONFIG_CHECK_TIMEOUT_MS, env })
    return !res.error && res.status === 0
  } catch {
    return false
  }
}

/**
 * The command that asks the supervisor of a service to act on it, or `undefined` when the tools
 * registry names the tool itself as the owner of its service.
 */
export function readSupervisorCommand(tool: string, verb: CmoniqServiceVerb, env: NodeJS.ProcessEnv): readonly string[] | undefined {
  return supervisorCommand(readCmoniqServiceOwner(cmoniqToolsPath(env), tool), verb)
}

/** The tools that rizzstructions governs already; a second `rizzstructions adopt` refuses them. */
export function readGovernedTools(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return new Set()
  const tools = readCmoniqToolsRegistry(registryPath).tools ?? {}
  return new Set(Object.keys(tools).filter((name) => tools[name]?.governedBy === "rizzstructions"))
}
