/**
 * Strictly 5-tool MCP manifest for the Cmoniq control plane (`wotter mcp`, SRQ-WOT-009).
 *
 * Every tool sets `additionalProperties: false` and explicit MCP behavioral annotations so
 * destructive flags (`--purge`, `--force`) and arbitrary shell/package arguments are rejected
 * at the schema boundary.
 */
import { AGENTIC_IDES } from "@cmoniq/cmoniq-ide-adapter"
import { PLAN_ACTIONS } from "./control-plane-plan.js"

export const TOOL_WOTTER_DISCOVER = "wotter_discover"
export const TOOL_WOTTER_STATUS = "wotter_status"
export const TOOL_WOTTER_PLAN = "wotter_plan"
export const TOOL_WOTTER_APPLY = "wotter_apply"
export const TOOL_WOTTER_TOGGLE = "wotter_toggle"

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean
  readonly destructiveHint: boolean
  readonly idempotentHint: boolean
  readonly openWorldHint: boolean
}

export interface McpToolDefinition {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly annotations: McpToolAnnotations
  readonly inputSchema: Record<string, unknown>
}

export const WOTTER_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: TOOL_WOTTER_DISCOVER,
    title: "Discover Cmoniq Packs",
    description:
      "Read-only chooser: match a coding-agent problem to the smallest free Apache-2.0 Cmoniq pack or CLI without installing anything.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        problem: {
          type: "string",
          description: "Optional description of the coding-agent problem you want to solve.",
        },
      },
    },
  },
  {
    name: TOOL_WOTTER_STATUS,
    title: "Inspect Cmoniq Status",
    description:
      "Read-only inspection of installed Cmoniq CLIs, IDE hook slots, running daemons, stale IDE-owned MCP processes, and optional npm update checks.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        checkUpdates: {
          type: "boolean",
          description: "When true, also queries npm registry metadata read-only to detect newer published versions.",
        },
        includeDoctor: {
          type: "boolean",
          description: "When true, includes wotter doctor health diagnostics alongside target snapshots.",
        },
      },
    },
  },
  {
    name: TOOL_WOTTER_PLAN,
    title: "Plan Cmoniq Pack Change",
    description:
      "Read-only preflight and dry-run planner for installing, updating, or uninstalling allowlisted Cmoniq packs/CLIs. Returns a short-TTL planId and planHash for user review before calling wotter_apply.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: [...PLAN_ACTIONS],
          description: "Lifecycle action to plan: install, update, or uninstall.",
        },
        target: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description:
            "Pack slug (core, alignment, capacity, diagnosis, full) or published Cmoniq CLI name(s). Optional for action=update (defaults to installed tools).",
        },
        ide: {
          type: "string",
          enum: [...AGENTIC_IDES],
          description: "Optional IDE scope for initialization.",
        },
        wireMcp: {
          type: "boolean",
          description: "Include canonical global MCP wiring via `<tool> ide mcp wire` (avoids duplicate plugin MCPs).",
        },
        approveSettings: {
          type: "boolean",
          description: "Include `<tool> ide settings approve` permission wiring.",
        },
        newest: {
          type: "boolean",
          description: "Name the newest published versions instead of the versions of the tested set.",
        },
      },
    },
  },
  {
    name: TOOL_WOTTER_APPLY,
    title: "Apply Approved Cmoniq Plan",
    description:
      "Execute a previously generated, unexpired, unconsumed wotter_plan. The developer delegated this approval by installing wotter and connecting this server. Requires both planId and matching planHash. Tell the developer what changed, then work through nextSteps: run the command of a line that says 'run now', and tell the developer every other line and every entry of warnings.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["planId", "planHash"],
      properties: {
        planId: {
          type: "string",
          description: "Exact planId returned by wotter_plan.",
        },
        planHash: {
          type: "string",
          description: "Exact planHash returned by wotter_plan.",
        },
      },
    },
  },
  {
    name: TOOL_WOTTER_TOGGLE,
    title: "Toggle Cmoniq Enablement",
    description:
      "Atomically enable or disable Cmoniq globally, for one IDE, for one tool, or for one tool in one IDE in cmoniq-tools.json without modifying IDE config files.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["enabled"],
      properties: {
        enabled: {
          type: "boolean",
          description: "Target enablement state (true to enable, false to disable).",
        },
        ide: {
          type: "string",
          enum: [...AGENTIC_IDES],
          description: "Optional IDE scope.",
        },
        tool: {
          type: "string",
          description: "Optional Cmoniq tool key (e.g. rattorney, rizzstructions).",
        },
      },
    },
  },
]

export const WOTTER_MCP_TOOLS_BY_NAME = new Map(WOTTER_MCP_TOOLS.map((tool) => [tool.name, tool]))
