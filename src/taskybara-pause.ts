import { cmoniqToolsPath, readCmoniqToolPause } from "@cmoniq/cmoniq-config"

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

/** Render the strictly read-only `taskybara` batch pause section HTML for initial `GET /` delivery. */
export function renderTaskybaraPauseInnerHtml(snapshot: TaskybaraPauseSnapshot): string {
  if (snapshot.state === "paused") {
    return [
      `<header class="lc-panel-head">`,
      `<h2>taskybara batch pause</h2>`,
      `<span class="lc-telemetry-tag" data-tone="warn">paused</span>`,
      `</header>`,
      `<div class="lc-panel-body"><dl class="lc-fact-list">`,
      `<div><dt>Reason</dt><dd>${escapeHtml(snapshot.reason)}</dd></div>`,
      `<div><dt>Since</dt><dd class="lc-mono">${escapeHtml(snapshot.since)}</dd></div>`,
      `<div><dt>By</dt><dd class="lc-mono">${escapeHtml(snapshot.by)}</dd></div>`,
      `</dl></div>`,
    ].join("")
  }
  if (snapshot.state === "error") {
    return [
      `<header class="lc-panel-head">`,
      `<h2>taskybara batch pause</h2>`,
      `<span class="lc-telemetry-tag" data-tone="bad">registry read error</span>`,
      `</header>`,
      `<div class="lc-panel-body"><p class="lc-small-print pause-detail">Could not read tools registry at <span class="lc-mono">${escapeHtml(snapshot.registryPath)}</span>: ${escapeHtml(snapshot.error)}</p></div>`,
    ].join("")
  }
  return [
    `<header class="lc-panel-head">`,
    `<h2>taskybara batch pause</h2>`,
    `<span class="lc-telemetry-tag" data-tone="good">inactive</span>`,
    `</header>`,
    `<div class="lc-panel-body"><p class="lc-small-print pause-detail">No global batch pause active in <span class="lc-mono">${escapeHtml(snapshot.registryPath)}</span>.</p></div>`,
  ].join("")
}
