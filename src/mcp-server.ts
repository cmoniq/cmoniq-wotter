/**
 * Zero-dependency JSON-RPC 2.0 stdio MCP server for the Cmoniq control plane (`wotter mcp`, SRQ-WOT-009).
 *
 * Speaks newline-delimited JSON-RPC 2.0 over stdin/stdout and exposes strictly the 5 tools in
 * `mcp-tools.ts` (`wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, `wotter_toggle`).
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { AGENTIC_IDES } from "@cmoniq/cmoniq-ide-adapter"
import { connectFrom } from "@cmoniq/cmoniq-logging"
import { defaultConfigPath } from "./config.js"
import { applyControlPlanePlan, type ApplyDeps } from "./control-plane-apply.js"
import { runControlPlaneToggle } from "./control-plane-toggle.js"
import { createControlPlanePlan, PLAN_ACTIONS, type PlanAction, type PlanDeps } from "./control-plane-plan.js"
import { probeHealthTargets } from "./inspect-health.js"
import { inspectTargets, type InspectDeps } from "./inspect-targets.js"
import { runWotterDoctor } from "./lifecycle.js"
import {
  TOOL_WOTTER_APPLY,
  TOOL_WOTTER_DISCOVER,
  TOOL_WOTTER_PLAN,
  TOOL_WOTTER_STATUS,
  TOOL_WOTTER_TOGGLE,
  WOTTER_MCP_TOOLS,
  WOTTER_MCP_TOOLS_BY_NAME,
} from "./mcp-tools.js"
import { discoverCmoniq, loadBundledCatalog, type BundledCatalog } from "./user-catalog.js"
import { attachWotterTargetUiLinks } from "./ui-link.js"
import { resolveWotterConfig } from "./user-config.js"

export const JSONRPC_VERSION = "2.0"
export const MCP_PROTOCOL_VERSION = "2024-11-05"
export const JSONRPC_PARSE_ERROR = -32700
export const JSONRPC_INVALID_REQUEST = -32600
export const JSONRPC_METHOD_NOT_FOUND = -32601
export const JSONRPC_INVALID_PARAMS = -32602

export interface JsonRpcRequest {
  readonly jsonrpc?: string
  readonly id?: string | number | null
  readonly method: string
  readonly params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  readonly jsonrpc: typeof JSONRPC_VERSION
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string }
}

/** Injectable dependencies for deterministic hermetic MCP server tests. */
export interface WotterMcpDeps {
  readonly env?: NodeJS.ProcessEnv
  readonly configPath?: string
  readonly explicitConfig?: boolean
  readonly catalog?: BundledCatalog
  readonly planDeps?: PlanDeps
  readonly applyDeps?: ApplyDeps
  readonly inspectDeps?: InspectDeps
  readonly fetchImpl?: typeof fetch
}

const NOTIFICATION_METHODS = new Set(["notifications/initialized", "notifications/cancelled"])

function readWotterVersion(): string {
  let cursor = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth <= 3; depth += 1) {
    const candidate = join(cursor, "package.json")
    if (existsSync(candidate)) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown }
        if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim()
      } catch {
        break
      }
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return "0.0.0"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function rejectExtraArgs(args: Record<string, unknown>, allowed: readonly string[], toolName: string): string | null {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      return `REFUSED: unknown or disallowed argument "${key}" for ${toolName}. Allowed arguments: ${allowed.join(", ")}.`
    }
  }
  return null
}

function toolOk(payload: unknown): { readonly content: readonly { readonly type: "text"; readonly text: string }[]; readonly isError: false } {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], isError: false }
}

function toolErr(message: string): { readonly content: readonly { readonly type: "text"; readonly text: string }[]; readonly isError: true } {
  return { content: [{ type: "text", text: message }], isError: true }
}

async function dispatchToolCall(
  toolName: string,
  rawArgs: unknown,
  deps: WotterMcpDeps,
): Promise<{ readonly content: readonly { readonly type: "text"; readonly text: string }[]; readonly isError: boolean }> {
  const args = rawArgs === undefined ? {} : rawArgs
  if (!isRecord(args)) return toolErr(`REFUSED: arguments for ${toolName} must be a JSON object.`)
  const env = deps.env ?? process.env
  const catalog = deps.catalog ?? loadBundledCatalog()

  if (toolName === TOOL_WOTTER_DISCOVER) {
    const extra = rejectExtraArgs(args, ["problem"], toolName)
    if (extra) return toolErr(extra)
    if (args.problem !== undefined && typeof args.problem !== "string") {
      return toolErr(`REFUSED: "problem" must be a string.`)
    }
    return toolOk(discoverCmoniq(catalog, args.problem))
  }

  if (toolName === TOOL_WOTTER_STATUS) {
    const extra = rejectExtraArgs(args, ["checkUpdates", "includeDoctor"], toolName)
    if (extra) return toolErr(extra)
    if (args.checkUpdates !== undefined && typeof args.checkUpdates !== "boolean") {
      return toolErr(`REFUSED: "checkUpdates" must be a boolean.`)
    }
    if (args.includeDoctor !== undefined && typeof args.includeDoctor !== "boolean") {
      return toolErr(`REFUSED: "includeDoctor" must be a boolean.`)
    }
    const configPath = deps.configPath ?? defaultConfigPath(env)
    const resolved = resolveWotterConfig(configPath, {
      explicitConfig: Boolean(deps.explicitConfig),
      env,
      catalog,
    })
    if (!resolved.ok) return toolErr(resolved.reason)
    const local = inspectTargets(resolved.config, {
      deps: { ...deps.inspectDeps, env, checkNpmUpdates: Boolean(args.checkUpdates) },
    })
    const targets = await probeHealthTargets(resolved.config, local, { fetchImpl: deps.fetchImpl })
    const doctor = args.includeDoctor
      ? runWotterDoctor({
          env,
          configPath,
          explicitConfig: Boolean(deps.explicitConfig),
          inspectDeps: deps.inspectDeps,
        })
      : undefined
    return toolOk({
      mode: resolved.config.mode ?? "user",
      uiUrl: resolved.config.uiPort > 0 ? `http://127.0.0.1:${resolved.config.uiPort}/` : null,
      targets: attachWotterTargetUiLinks(targets, env),
      ...(doctor ? { doctor } : {}),
    })
  }

  if (toolName === TOOL_WOTTER_PLAN) {
    const extra = rejectExtraArgs(args, ["action", "target", "ide", "wireMcp", "approveSettings", "newest"], toolName)
    if (extra) return toolErr(extra)
    if (typeof args.action !== "string" || !(PLAN_ACTIONS as readonly string[]).includes(args.action)) {
      return toolErr(`REFUSED: "action" must be one of: ${PLAN_ACTIONS.join(", ")}.`)
    }
    let targets: string[] = []
    if (typeof args.target === "string") {
      targets = [args.target]
    } else if (Array.isArray(args.target) && args.target.every((t) => typeof t === "string")) {
      targets = [...args.target]
    } else if (args.target !== undefined) {
      return toolErr(`REFUSED: "target" must be a string or array of strings.`)
    }
    if (args.ide !== undefined && (typeof args.ide !== "string" || !(AGENTIC_IDES as readonly string[]).includes(args.ide))) {
      return toolErr(`REFUSED: "ide" must be one of: ${AGENTIC_IDES.join(", ")}.`)
    }
    if (args.wireMcp !== undefined && typeof args.wireMcp !== "boolean") return toolErr(`REFUSED: "wireMcp" must be a boolean.`)
    if (args.approveSettings !== undefined && typeof args.approveSettings !== "boolean") {
      return toolErr(`REFUSED: "approveSettings" must be a boolean.`)
    }
    if (args.newest !== undefined && typeof args.newest !== "boolean") {
      return toolErr(`REFUSED: "newest" must be a boolean.`)
    }

    const res = createControlPlanePlan(
      {
        action: args.action as PlanAction,
        targets,
        ...(args.ide ? { ide: args.ide as AgenticIde } : {}),
        wireMcp: Boolean(args.wireMcp),
        approveSettings: Boolean(args.approveSettings),
        newest: Boolean(args.newest),
      },
      { env, catalog, ...deps.planDeps },
    )
    if (!res.ok) return toolErr(res.reason)
    return toolOk(res.plan)
  }

  if (toolName === TOOL_WOTTER_APPLY) {
    const extra = rejectExtraArgs(args, ["planId", "planHash"], toolName)
    if (extra) return toolErr(extra)
    if (typeof args.planId !== "string" || args.planId.trim().length === 0) {
      return toolErr(`REFUSED: "planId" is required and must be a non-empty string.`)
    }
    if (typeof args.planHash !== "string" || args.planHash.trim().length === 0) {
      return toolErr(`REFUSED: "planHash" is required and must be a non-empty string.`)
    }
    const res = await applyControlPlanePlan(
      { planId: args.planId.trim(), expectedHash: args.planHash.trim(), requireHash: true },
      { env, ...deps.applyDeps },
    )
    if (res.refused) return toolErr(res.reason)
    return res.ok ? toolOk(res) : { content: [{ type: "text", text: JSON.stringify(res, null, 2) }], isError: true }
  }

  if (toolName === TOOL_WOTTER_TOGGLE) {
    const extra = rejectExtraArgs(args, ["enabled", "ide", "tool"], toolName)
    if (extra) return toolErr(extra)
    if (typeof args.enabled !== "boolean") return toolErr(`REFUSED: "enabled" must be a boolean.`)
    if (args.ide !== undefined && typeof args.ide !== "string") return toolErr(`REFUSED: "ide" must be a string.`)
    if (args.tool !== undefined && typeof args.tool !== "string") return toolErr(`REFUSED: "tool" must be a string.`)
    const res = runControlPlaneToggle({
      enabled: args.enabled,
      ...(args.ide ? { ide: args.ide } : {}),
      ...(args.tool ? { tool: args.tool } : {}),
      env,
    })
    if (!res.ok) return toolErr(res.reason)
    return toolOk(res)
  }

  return toolErr(`REFUSED: unknown tool "${toolName}".`)
}

/** Pure JSON-RPC 2.0 message handler for `wotter mcp`. Returns null for notifications. */
export async function handleWotterMcpMessage(
  msg: JsonRpcRequest,
  deps: WotterMcpDeps = {},
): Promise<JsonRpcResponse | null> {
  if (msg.id === undefined || NOTIFICATION_METHODS.has(msg.method)) return null
  const id = msg.id ?? null

  if (msg.method === "initialize") {
    return {
      jsonrpc: JSONRPC_VERSION,
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "wotter", version: readWotterVersion() },
      },
    }
  }
  if (msg.method === "ping") return { jsonrpc: JSONRPC_VERSION, id, result: {} }
  if (msg.method === "tools/list") return { jsonrpc: JSONRPC_VERSION, id, result: { tools: WOTTER_MCP_TOOLS } }

  if (msg.method === "tools/call") {
    const params = msg.params
    if (!isRecord(params) || typeof params["name"] !== "string") {
      return { jsonrpc: JSONRPC_VERSION, id, error: { code: JSONRPC_INVALID_PARAMS, message: 'tools/call requires params.name string.' } }
    }
    const toolName = params["name"]
    if (!WOTTER_MCP_TOOLS_BY_NAME.has(toolName)) {
      return { jsonrpc: JSONRPC_VERSION, id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: `Unknown tool "${toolName}".` } }
    }
    const result = await dispatchToolCall(toolName, params["arguments"], deps)
    return { jsonrpc: JSONRPC_VERSION, id, result }
  }

  return { jsonrpc: JSONRPC_VERSION, id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: `Unknown method "${msg.method}".` } }
}

/** Parse one raw JSON-RPC line and return the response object (or null for notifications/blank lines). */
export async function handleWotterMcpLine(rawLine: string, deps: WotterMcpDeps = {}): Promise<JsonRpcResponse | null> {
  const trimmed = rawLine.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (err) {
    return {
      jsonrpc: JSONRPC_VERSION,
      id: null,
      error: { code: JSONRPC_PARSE_ERROR, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
    }
  }
  if (!isRecord(parsed) || typeof parsed["method"] !== "string") {
    return {
      jsonrpc: JSONRPC_VERSION,
      id: isRecord(parsed) && (typeof parsed["id"] === "string" || typeof parsed["id"] === "number") ? parsed["id"] : null,
      error: { code: JSONRPC_INVALID_REQUEST, message: "Invalid JSON-RPC 2.0 request object." },
    }
  }
  return handleWotterMcpMessage(parsed as unknown as JsonRpcRequest, deps)
}

/** Run the newline-delimited stdio JSON-RPC 2.0 loop for `wotter mcp`. */
export async function runWotterMcpStdio(
  options: WotterMcpDeps & { readonly input?: NodeJS.ReadableStream; readonly output?: NodeJS.WritableStream } = {},
): Promise<void> {
  connectFrom("agents", "mcp")
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  let remainder = ""
  const queue: string[] = []
  let draining = false
  let ended = false

  await new Promise<void>((resolveDone, rejectDone) => {
    const drain = async () => {
      if (draining) return
      draining = true
      try {
        while (queue.length > 0) {
          const line = queue.shift()!
          const response = await handleWotterMcpLine(line, options)
          if (response) output.write(`${JSON.stringify(response)}\n`)
        }
        if (ended && remainder.length > 0) {
          const trailing = remainder
          remainder = ""
          const response = await handleWotterMcpLine(trailing, options)
          if (response) output.write(`${JSON.stringify(response)}\n`)
        }
      } catch (err) {
        rejectDone(err)
        return
      } finally {
        draining = false
        if (queue.length > 0) void drain()
        else if (ended) resolveDone()
      }
    }

    input.setEncoding?.("utf8")
    input.on("data", (chunk: string | Buffer) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const parts = (remainder + text).split("\n")
      remainder = parts.pop() ?? ""
      for (const part of parts) queue.push(part.endsWith("\r") ? part.slice(0, -1) : part)
      void drain()
    })
    input.on("end", () => {
      ended = true
      if (!draining) void drain()
    })
    input.on("error", rejectDone)
    input.resume()
  })
}
