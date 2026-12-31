import type { Logger } from "@cmoniq/cmoniq-logging"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { isProcessAlive } from "./state-lock.js"
import {
  diagnoseStaleMcpServers,
  type PublishedStaleMcpServer,
  type StaleMcpDiagnosis,
} from "./stale-mcp-guidance.js"
import type { TargetLogState, TargetSnapshot, TargetUpdateResult } from "./types.js"

/** Namespace under which wotter publishes stale MCP servers to rizzstructions. */
const MCP_SERVERS_NAMESPACE = "mcp-servers"

/** Timeout in milliseconds for best-effort loopback publication to rizzstructions. */
const PUBLISH_TIMEOUT_MS = 1000

/** Injectable options for publishing stale MCP servers to rizzstructions. */
export interface PublishMcpServersOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly logger?: Logger
}

function rizzstructionsStateDir(env: NodeJS.ProcessEnv): string | undefined {
  const explicit = env.RIZZSTRUCTIONS_STATE_DIR?.trim()
  if (explicit) return explicit
  const xdg = env.XDG_STATE_HOME?.trim()
  if (xdg) return join(xdg, "rizzstructions")
  const home = env.HOME?.trim()
  if (home) return join(home, ".local", "state", "rizzstructions")
  return undefined
}

/** Resolve the path to rizzstructions's `service.json` address file, or undefined if no state root is set. */
export function rizzstructionsServiceAddressFile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const stateDir = rizzstructionsStateDir(env)
  return stateDir ? join(stateDir, "service.json") : undefined
}

/** Resolve the loopback URL of the running rizzstructions service, or undefined when not running. */
export function rizzstructionsServiceUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const direct = env.RIZZSTRUCTIONS_SERVICE_URL?.trim()
  if (direct) return direct.replace(/\/$/, "")
  const addrFile = rizzstructionsServiceAddressFile(env)
  if (!addrFile) return undefined
  try {
    const parsed = JSON.parse(readFileSync(addrFile, "utf8")) as {
      url?: unknown
      pid?: unknown
    }
    if (typeof parsed.url !== "string" || !parsed.url) return undefined
    if (typeof parsed.pid === "number" && parsed.pid > 0 && !isProcessAlive(parsed.pid)) return undefined
    return parsed.url.replace(/\/$/, "")
  } catch {
    return undefined
  }
}

/** Extract all stale MCP server entries across inspected `mcp-server` target snapshots. */
export function collectStaleMcpServers(snapshots: readonly TargetSnapshot[]): PublishedStaleMcpServer[] {
  const stale: PublishedStaleMcpServer[] = []
  for (const snap of snapshots) {
    if (snap.kind !== "mcp-server" || !snap.processes) continue
    const tool = snap.tool ?? snap.name
    for (const proc of snap.processes) {
      if (proc.status !== "stale") continue
      stale.push({
        tool,
        pid: proc.pid,
        idePid: proc.idePid,
        desiredIdentity: snap.desiredIdentity,
      })
    }
  }
  return stale
}

/** Convert an inspected mcp-server snapshot into a read-only update result and log status transitions. */
export function recordMcpServerObservation(
  snapshot: TargetSnapshot,
  lastLogged: Record<string, TargetLogState>,
  logger?: Logger,
): { readonly result: TargetUpdateResult; readonly loggableChange: number } {
  const prevStatus = lastLogged[snapshot.name]?.status
  let loggableChange = 0
  if (snapshot.status === "stale" && prevStatus !== "stale") {
    loggableChange = 1
    logger?.warn("wotter detected stale MCP server process(es)", {
      event: "wotter.mcp.stale",
      target: snapshot.name,
      reason: snapshot.reason,
    })
  } else if (snapshot.status === "current" && prevStatus === "stale") {
    loggableChange = 1
    logger?.info("wotter MCP server processes are current again", {
      event: "wotter.mcp.current",
      target: snapshot.name,
      reason: snapshot.reason,
    })
  }
  lastLogged[snapshot.name] = { status: snapshot.status, desiredIdentity: snapshot.desiredIdentity }
  return {
    loggableChange,
    result: {
      name: snapshot.name,
      kind: snapshot.kind,
      action: "unchanged",
      desiredIdentity: snapshot.desiredIdentity,
      observedIdentity: snapshot.observedIdentity,
      status: snapshot.status,
      reason: snapshot.reason,
    },
  }
}

/**
 * Publish an already-computed stale MCP server diagnosis to the local rizzstructions service.
 *
 * The snapshot carries the stale entries and the guidance wotter renders for the sessions of
 * the owning IDE. Best-effort and fail-open: an unreachable rizzstructions service never fails
 * a wotter update or recovery check.
 */
export async function publishStaleMcpDiagnosis(
  diagnosis: StaleMcpDiagnosis,
  options: PublishMcpServersOptions = {},
): Promise<boolean> {
  const env = options.env ?? process.env
  const url = rizzstructionsServiceUrl(env)
  if (!url) return false

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? PUBLISH_TIMEOUT_MS
  for (const cleared of diagnosis.cleared) {
    options.logger?.info("wotter cleared stale MCP server guidance", {
      event: "wotter.mcp.guidance.cleared",
      tool: cleared.entry.tool,
      pid: cleared.entry.pid,
      reason: cleared.reason,
    })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    connectTo("rizzstructions", "http")
    const res = await fetchImpl(`${url}/state`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        program: "wotter",
        scope: "machine",
        namespace: MCP_SERVERS_NAMESPACE,
        value: { stale: diagnosis.stale, guidance: diagnosis.guidance },
      }),
      signal: controller.signal,
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Diagnose and publish the latest stale MCP server snapshot to the local rizzstructions service.
 */
export async function publishStaleMcpServers(
  snapshots: readonly TargetSnapshot[],
  options: PublishMcpServersOptions = {},
): Promise<boolean> {
  return publishStaleMcpDiagnosis(diagnoseStaleMcpServers(collectStaleMcpServers(snapshots)), options)
}
