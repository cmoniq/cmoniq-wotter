/** What a plan asks the machine before it chooses its steps (SRQ-WOT-008). */
import { existsSync } from "node:fs"
import { cmoniqToolsPath, readCmoniqServiceOwner, readCmoniqToolsRegistry, supervisorCommand, type CmoniqServiceVerb } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { isOtherCatalogTool } from "./catalog-tools.js"
import { spawnSyncCommand } from "./spawn-command.js"

const CONFIG_CHECK_TIMEOUT_MS = 5000

/** Registry key of the governance engine that adopts tool rizzdecks. */
export const RIZZSTRUCTIONS_TOOL = "rizzstructions"

/** `<tool> check` is the read-only command with which a tool accepts or refuses its configuration. */
export function defaultIsToolConfigured(binName: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const res = spawnSyncCommand(binName, ["check"], { encoding: "utf8", timeout: CONFIG_CHECK_TIMEOUT_MS, env })
    if (res.error) return false
    if (isOtherCatalogTool(binName)) connectTo(binName, "cli")
    return res.status === 0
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

/** Whether rizzstructions is already installed and enabled in the tools registry. */
export function isRizzstructionsInstalled(env: NodeJS.ProcessEnv): boolean {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return false
  const entry = readCmoniqToolsRegistry(registryPath).tools?.[RIZZSTRUCTIONS_TOOL]
  return entry !== undefined && entry.enabled !== false
}

/** The tools that rizzstructions governs already; a second `rizzstructions adopt` refuses them. */
export function readGovernedTools(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return new Set()
  const tools = readCmoniqToolsRegistry(registryPath).tools ?? {}
  return new Set(Object.keys(tools).filter((name) => tools[name]?.governedBy === RIZZSTRUCTIONS_TOOL))
}

/** Enabled tools already registered with a rizzdeck and push function but no explicit governor yet. */
export function readUnassignedRizzdeckTools(env: NodeJS.ProcessEnv): readonly string[] {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return []
  const tools = readCmoniqToolsRegistry(registryPath).tools ?? {}
  return Object.entries(tools)
    .filter(([name, entry]) =>
      name !== RIZZSTRUCTIONS_TOOL &&
      entry?.enabled !== false &&
      entry?.governedBy === undefined &&
      typeof entry?.rizzdeck === "string" &&
      entry.rizzdeck.trim().length > 0 &&
      typeof entry?.pushFunction?.entry === "string" &&
      entry.pushFunction.entry.trim().length > 0 &&
      typeof entry?.pushFunction?.push === "string" &&
      entry.pushFunction.push.trim().length > 0,
    )
    .map(([name]) => name)
    .sort()
}
