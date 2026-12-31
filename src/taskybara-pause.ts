import { cmoniqToolsPath, readCmoniqToolEntry, readCmoniqToolPause } from "@cmoniq/cmoniq-config"

/** Tool key in `cmoniq-tools.json` whose batch pause state wotter displays read-only. */
const TASKYBARA_TOOL = "taskybara"

/** Read-only snapshot of `tools.taskybara.paused` for `GET /api/status` and `GET /` (SRQ-WOT-006). */
export type TaskybaraPauseSnapshot =
  | {
      readonly state: "running"
      readonly paused: false
      readonly registryPath: string
    }
  | {
      readonly state: "paused"
      readonly paused: true
      readonly registryPath: string
      readonly reason: string
      readonly since: string
      readonly by: string
    }
  | {
      readonly state: "error"
      readonly paused: null
      readonly registryPath: string
      readonly error: string
    }

/** Return true when `taskybara` is registered in `cmoniq-tools.json` (false when file/entry is absent or unreadable). */
export function isTaskybaraRegistered(env: NodeJS.ProcessEnv = process.env): boolean {
  const registryPath = cmoniqToolsPath(env)
  try {
    return readCmoniqToolEntry(registryPath, TASKYBARA_TOOL) !== undefined
  } catch {
    return false
  }
}

/**
 * Read `tools.taskybara.paused` from `$CMONIQ_TOOLS_FILE` or `<config root>/cmoniq/cmoniq-tools.json`.
 *
 * Strictly read-only: absent file, absent `taskybara` entry, or absent `paused` field returns
 * `state: "running"` (inactive); an existing unreadable or malformed registry returns
 * `state: "error"` so callers never report `taskybara` as running.
 */
export function readTaskybaraPauseSnapshot(env: NodeJS.ProcessEnv = process.env): TaskybaraPauseSnapshot {
  const registryPath = cmoniqToolsPath(env)
  try {
    const pause = readCmoniqToolPause(registryPath, TASKYBARA_TOOL)
    if (pause === undefined) {
      return { state: "running", paused: false, registryPath }
    }
    return {
      state: "paused",
      paused: true,
      registryPath,
      reason: pause.reason,
      since: pause.since,
      by: pause.by,
    }
  } catch (err) {
    return {
      state: "error",
      paused: null,
      registryPath,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/** Escape untrusted text for safe server-side HTML rendering. */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function renderRegistryPathFold(registryPath: string): string {
  return `<details class="lc-disclosure"><summary>Registry path</summary><div class="lc-disclosure-body lc-mono">${escapeHtml(registryPath)}</div></details>`
}

/** Render the strictly read-only `taskybara` batch pause gate HTML (`lc-batch-gate`) for initial `GET /` delivery. */
export function renderTaskybaraPauseInnerHtml(snapshot: TaskybaraPauseSnapshot): string {
  if (snapshot.state === "paused") {
    return [
      `<header class="lc-batch-gate-head">`,
      `<h2><span class="lc-dot" data-tone="warn" aria-hidden="true"></span><span>taskybara batch pause</span></h2>`,
      `<span class="lc-batch-gate-badge">Paused</span>`,
      `</header>`,
      `<div class="lc-batch-gate-body"><dl class="lc-fact-list">`,
      `<dt>Reason</dt><dd>${escapeHtml(snapshot.reason)}</dd>`,
      `<dt>Since</dt><dd class="lc-mono">${escapeHtml(snapshot.since)}</dd>`,
      `<dt>By</dt><dd class="lc-mono">${escapeHtml(snapshot.by)}</dd>`,
      `</dl>${renderRegistryPathFold(snapshot.registryPath)}</div>`,
    ].join("")
  }
  if (snapshot.state === "error") {
    return [
      `<header class="lc-batch-gate-head">`,
      `<h2><span class="lc-dot" data-tone="bad" aria-hidden="true"></span><span>taskybara batch pause</span></h2>`,
      `<span class="lc-batch-gate-badge">registry read error</span>`,
      `</header>`,
      `<div class="lc-batch-gate-body"><p class="lc-small-print lc-batch-gate-detail">Could not read tools registry: ${escapeHtml(snapshot.error)}</p>${renderRegistryPathFold(snapshot.registryPath)}</div>`,
    ].join("")
  }
  return `<span class="lc-dot" data-tone="good" aria-hidden="true"></span><span class="lc-batch-gate-compact"><span class="lc-batch-gate-kicker">taskybara</span><span class="lc-batch-gate-state">Batch active</span></span>`
}
