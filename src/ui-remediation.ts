/**
 * Pure remediation guidance and diagnostic formatting helpers for wotter's
 * Needs Attention triage cards and slide-over Target Detail Drawer.
 */

export interface RemediationGuideInput {
  readonly name: string
  readonly kind: string
  readonly status?: string
  readonly reason?: string
  readonly uiUrl?: string
}

export interface RemediationGuide {
  readonly heading: string
  readonly instruction: string
}

/** Produce concrete, plain-language operator directions for a non-current wotter target. */
export function remediationGuideForTarget(
  target: RemediationGuideInput,
  blocks: readonly string[] = [],
): RemediationGuide {
  const reason = String(target.reason ?? "")
  const status = String(target.status ?? "unknown")
  const list = Array.isArray(blocks) ? blocks : []
  const blocksPreview =
    list.length <= 2 ? list.join(", ") : `${list[0]}, ${list[1]} (+${list.length - 2} more)`

  if (target.name === "worktrees-attention") {
    return {
      heading: "Clean up open worktrees",
      instruction:
        "Run the command below in a terminal to review and remove cleanable agent worktrees. For dirty ones, inspect the listed worktree first to commit or discard unfinished edits.",
    }
  }
  if (target.kind === "mcp-server") {
    const ideMatch = /\(([a-zA-Z0-9._-]{2,})\)(?!.*\([a-zA-Z0-9._-]{2,}\))/.exec(reason)
    const ideHint = ideMatch?.[1] ? ` (${ideMatch[1]})` : ""
    return {
      heading: "Reload stale MCP server",
      instruction: `An IDE session${ideHint} is still running an older MCP server process from before the latest build. Run the command below — or reload that IDE window — so tools pick up the current build.`,
    }
  }
  if (target.kind === "package-build") {
    if (list.length > 0) {
      return {
        heading: "Rebuild outdated package",
        instruction: `Source files changed since the last build, blocking ${list.length} downstream target${list.length === 1 ? "" : "s"} (${blocksPreview}). Run the command below in a terminal to rebuild this package first, then update any remaining affected services.`,
      }
    }
    return {
      heading: "Rebuild outdated package",
      instruction:
        "Source files changed since the last build. Run the command below in a terminal to rebuild this package and refresh its build identity.",
    }
  }
  if (target.kind === "service") {
    if (status === "deferred") {
      return {
        heading: "Wait for active session to finish",
        instruction:
          "Refresh is deferred because an active session is using this service. Wait until it goes idle, or run the command below once ready.",
      }
    }
    return {
      heading: "Restart or update service",
      instruction:
        "This service is stopped or running behind the latest build. Run the command below in a terminal to rebuild prerequisites and restart the unit cleanly.",
    }
  }
  if (target.kind === "ide-plugin-slot" || target.kind === "skills-rizzplay") {
    return {
      heading: "Re-sync compiled slot or skill deck",
      instruction:
        "Compiled skills or IDE plugin files differ from repository sources. Run the command below in a terminal to recompile and sync them.",
    }
  }
  if (target.kind === "npm-package") {
    return {
      heading: "Update installed CLI",
      instruction:
        "The globally installed CLI differs from the expected version. Run the command below in a terminal to update it.",
    }
  }
  if (target.kind === "health-check") {
    if (/\brun:\s*\S+/.test(reason)) {
      return {
        heading: "Run suggested cleanup",
        instruction:
          "This health check reported an actionable issue with a suggested command. Run the command below in a terminal, or click Details to see full diagnostics.",
      }
    }
    if (/\bLoadState=not-found\b/.test(reason)) {
      return {
        heading: "Install missing systemd unit",
        instruction:
          "This systemd user unit is not installed on this host (LoadState=not-found). Install or reconcile the missing unit via your workstation setup or upgrade script, then re-check with the command below.",
      }
    }
    if (target.uiUrl) {
      return {
        heading: "Inspect failing endpoint",
        instruction:
          "The live HTTP health check failed. Open the UI to check the service directly, or run the command below in a terminal for probe diagnostics.",
      }
    }
    return {
      heading: "Inspect failing health check",
      instruction:
        "This workstation health check failed. Run the command below in a terminal to view the full diagnostic output.",
    }
  }
  return {
    heading: "Inspect target status",
    instruction:
      "Status could not be verified automatically. Click Details to review identities and dependencies, or run the command below in a terminal.",
  }
}

/** Remove a redundant trailing `run: <cmd>` hint from a card reason when it duplicates the displayed CLI fix. */
export function formatAttentionReason(reason: string | undefined, command: string): string {
  const trimmed = String(reason ?? "").trim()
  if (trimmed.length === 0) return ""
  const expectedCmd = String(command ?? "").trim()
  if (expectedCmd.length === 0) return trimmed
  const parenMatch = /^(.*?)\s*\(\s*run:\s*([a-zA-Z0-9._/:@ -]+?)\s*\)$/.exec(trimmed)
  if (parenMatch && parenMatch[2] && parenMatch[2].trim() === expectedCmd) {
    return (parenMatch[1] ?? "").replace(/[;,\s]+$/, "").trim()
  }
  const suffixMatch = /^(.*?)(?:[;,]\s*|\s+)?\brun:\s*([a-zA-Z0-9._/:@ -]+?)$/.exec(trimmed)
  if (suffixMatch && suffixMatch[2] && suffixMatch[2].trim() === expectedCmd) {
    return (suffixMatch[1] ?? "").replace(/[;,\s]+$/, "").trim()
  }
  return trimmed
}
