/**
 * Atomic runtime enablement toggles in `cmoniq-tools.json` (SRQ-WOT-008).
 */
import { existsSync } from "node:fs"
import {
  cmoniqToolsPath,
  readCmoniqToolsRegistry,
  writeCmoniqToolsRegistry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { AGENTIC_IDES, applyToolToggle, type AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { formatRefusal } from "./refusal.js"

/** Result returned by `runControlPlaneToggle`. */
export type ToggleResult =
  | {
      readonly ok: true
      readonly command: "toggle"
      readonly registryPath: string
      readonly enabled: boolean
      readonly ide: AgenticIde | null
      readonly tool: string | null
    }
  | { readonly ok: false; readonly reason: string }

/** Atomically toggle Cmoniq enablement globally, per-IDE, per-tool, or per-tool-per-IDE. */
export function runControlPlaneToggle(input: {
  readonly enabled: boolean
  readonly ide?: string
  readonly tool?: string
  readonly env?: NodeJS.ProcessEnv
}): ToggleResult {
  let ide: AgenticIde | undefined
  if (input.ide !== undefined) {
    if (!(AGENTIC_IDES as readonly string[]).includes(input.ide)) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: unknown IDE "${input.ide}" for toggle.`,
          received: input.ide,
          validOptions: AGENTIC_IDES,
          wayOut: `Pass one of: ${AGENTIC_IDES.join(", ")}.`,
        }),
      }
    }
    ide = input.ide as AgenticIde
  }

  const env = input.env ?? process.env
  const registryPath = cmoniqToolsPath(env)
  let current: CmoniqToolsRegistry
  try {
    current = existsSync(registryPath) ? readCmoniqToolsRegistry(registryPath) : { version: 1, tools: {} }
  } catch (err) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: could not read tools registry at ${registryPath}.`,
        received: err instanceof Error ? err.message : String(err),
        wayOut: `Fix malformed JSON in ${registryPath} and retry.`,
      }),
    }
  }

  const next = applyToolToggle(current, {
    enabled: input.enabled,
    ...(input.tool ? { tool: input.tool } : {}),
    ...(ide ? { ide } : {}),
  })
  if (!next.ok) return { ok: false, reason: next.error }
  connectTo("registry", "file")
  writeCmoniqToolsRegistry(registryPath, next.registry)

  return {
    ok: true,
    command: "toggle",
    registryPath,
    enabled: input.enabled,
    ide: ide ?? null,
    tool: input.tool ?? null,
  }
}
