import { MCP_BUILD_IDENTITY_ENV, readProcessEnvVar } from "./build-identity.js"
import { isProcessAlive } from "./state-lock.js"

/**
 * Stale MCP server diagnosis, process revalidation and guidance (`t-e0c1ae`).
 *
 * wotter owns the whole decision about the IDE-owned stdio MCP servers that serve an outdated
 * build: it finds them, it revalidates every reported entry against the live process, and it
 * renders the guidance that the sessions of the owning IDE receive.
 */

/** One stale MCP server process wotter reports to the guidance runtime. */
export interface PublishedStaleMcpServer {
  readonly tool: string
  readonly pid: number
  readonly idePid: number | null
  readonly desiredIdentity: string | null
}

/** The guidance wotter renders for the sessions of one IDE owner. */
export interface StaleMcpGuidance {
  /** The IDE process that owns the outdated MCP servers; the runtime routes by this host identity. */
  readonly idePid: number
  /** The tools whose MCP server runs an outdated build, in the order wotter found them. */
  readonly tools: readonly string[]
  readonly full: string
  readonly brief: string
  readonly nudge: string
}

/** The verdict of revalidating one reported stale MCP server against the live process. */
export interface StaleMcpRevalidation {
  readonly entry: PublishedStaleMcpServer
  readonly stillStale: boolean
  /** Why the entry was kept or dropped; never names a value read from the process environment. */
  readonly reason: string
}

/** The stale MCP servers of the machine with the guidance their owning IDE sessions receive. */
export interface StaleMcpDiagnosis {
  readonly stale: readonly PublishedStaleMcpServer[]
  readonly guidance: readonly StaleMcpGuidance[]
  /** The reported entries that recovered and are therefore no longer warned about. */
  readonly cleared: readonly StaleMcpRevalidation[]
}

/**
 * Render the guidance for the MCP server tools that run an outdated build.
 *
 * The wording belongs to wotter, the tool that knows the build; the runtime only delivers it.
 */
export function renderStaleMcpGuidance(tools: readonly string[]): {
  readonly full: string
  readonly brief: string
  readonly nudge: string
} {
  const briefLines = tools.map(
    (tool) =>
      `Your ${tool} MCP server runs an outdated build - use the \`${tool}\` CLI, and ask the user to reconnect it via \`/mcp\`.`,
  )
  return {
    full: `${briefLines.join("\n")}\nUntil reconnected, prefer the CLI so calls run on the current build.`,
    brief: briefLines.join(" "),
    nudge: tools
      .map((tool) => `${tool} MCP server outdated: use \`${tool}\` CLI and ask the user for \`/mcp\` reconnect.`)
      .join(" "),
  }
}

/**
 * Revalidate one reported stale MCP server against the live process.
 *
 * Two facts end a warning: the process is gone (the IDE replaced it on a `/mcp` reconnect) and
 * the process now serves the desired build (it reloaded itself onto the current build). The
 * build identity is read from the one allowlisted environment variable and never leaves this
 * function as a value.
 */
export function revalidateStaleMcpServer(entry: PublishedStaleMcpServer): StaleMcpRevalidation {
  if (!isProcessAlive(entry.pid)) {
    return { entry, stillStale: false, reason: `PID ${entry.pid} is gone` }
  }
  if (entry.desiredIdentity) {
    const loadedIdentity = readProcessEnvVar(entry.pid, MCP_BUILD_IDENTITY_ENV)
    if (loadedIdentity === entry.desiredIdentity) {
      return { entry, stillStale: false, reason: `PID ${entry.pid} serves the desired build` }
    }
  }
  return { entry, stillStale: true, reason: `PID ${entry.pid} still serves an outdated build` }
}

/**
 * Diagnose the reported stale MCP servers: keep the ones that are still stale, render the
 * guidance per IDE owner, and report the ones that recovered.
 *
 * A stale server without a known IDE owner gets no guidance: a warning that cannot be targeted
 * would reach every session of the machine.
 */
export function diagnoseStaleMcpServers(
  entries: readonly PublishedStaleMcpServer[],
): StaleMcpDiagnosis {
  const revalidations = entries.map((entry) => revalidateStaleMcpServer(entry))
  const stale = revalidations.filter((check) => check.stillStale).map((check) => check.entry)
  const cleared = revalidations.filter((check) => !check.stillStale)

  const toolsByOwner = new Map<number, string[]>()
  for (const entry of stale) {
    if (entry.idePid === null) continue
    const tools = toolsByOwner.get(entry.idePid) ?? []
    if (!tools.includes(entry.tool)) tools.push(entry.tool)
    toolsByOwner.set(entry.idePid, tools)
  }

  const guidance = [...toolsByOwner.entries()].map(([idePid, tools]) => ({
    idePid,
    tools,
    ...renderStaleMcpGuidance(tools),
  }))

  return { stale, guidance, cleared }
}
