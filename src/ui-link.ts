/**
 * Structured IDE-browser clickable UI deep-link builders for wotter CLI & MCP outputs (SRQ-CFG-013).
 *
 * Emits target-specific `#target=<name>` deep links via `@cmoniq/cmoniq-config` `buildToolUiLink()`
 * whenever a target is non-current (`failed`, `outdated`, `stale`, `deferred`) and wotter's
 * direct loopback `uiUrl` is registered in `cmoniq-tools.json`.
 */
import { buildToolUiLink, type ToolUiLink } from "@cmoniq/cmoniq-config"

const WOTTER_TOOL_KEY = "wotter"

/** Target statuses that warrant an actionable wotter Target Detail Drawer UI handoff link. */
export const ATTENTION_TARGET_STATUSES: ReadonlySet<string> = new Set([
  "failed",
  "outdated",
  "stale",
  "deferred",
])

export interface TargetLinkInput {
  readonly name: string
  readonly status?: string
  readonly uiLabel?: string
}

/** Build a target-specific `?embed=pane#target=<name>` UI link for one non-current target. */
export function buildWotterTargetUiLink(
  target: TargetLinkInput,
  env?: NodeJS.ProcessEnv,
): ToolUiLink | undefined {
  const status = target.status ?? ""
  if (!ATTENTION_TARGET_STATUSES.has(status)) return undefined
  const display = target.uiLabel && target.uiLabel !== target.name ? target.uiLabel : target.name
  return buildToolUiLink(
    WOTTER_TOOL_KEY,
    {
      hash: { target: target.name },
      label: `Inspect ${display} (${status})`,
      moment: "target-attention",
    },
    { env, embed: "pane" },
  )
}

/** Attach `uiLink` onto every non-current target when wotter's UI is registered in `cmoniq-tools.json`. */
export function attachWotterTargetUiLinks<T extends TargetLinkInput>(
  targets: readonly T[],
  env?: NodeJS.ProcessEnv,
): readonly (T & { readonly uiLink?: ToolUiLink })[] {
  return targets.map((target) => {
    const uiLink = buildWotterTargetUiLink(target, env)
    return uiLink ? { ...target, uiLink } : target
  })
}
