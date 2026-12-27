import type { TargetStatus, WotterTarget } from "./types.js"

/** One UI service surfaced in wotter's read-only Service Cockpit. */
export interface CockpitUiEntry {
  readonly name: string
  readonly scope: "local" | "online"
  readonly uiUrl: string
  readonly uiLabel: string
  readonly status?: TargetStatus
  readonly reason?: string
}

/** Custom 16x16 open-external icon (own flex slot, never glued Unicode arrows). */
export const OPEN_EXTERNAL_SVG =
  '<svg class="cockpit-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H3.5v9h9v-3"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/></svg>'

/** Map wotter target status onto canonical Ligne Claire `data-tone` values. */
export function statusToTone(status: string): string {
  if (status === "current") return "good"
  if (status === "outdated" || status === "stale") return "warn"
  if (status === "failed") return "bad"
  if (status === "deferred") return "open"
  return "other"
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/** Format an HTTP(S) URL cleanly as host[:port][/path] for compact card display. */
export function displayUiAddress(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const path = parsed.pathname === "/" ? "" : parsed.pathname
    return `${parsed.host}${path}`
  } catch {
    return rawUrl
  }
}

/** Extract all configured local and online targets that declare an HTTP(S) `uiUrl`. */
export function extractCockpitEntries(targets: readonly WotterTarget[]): readonly CockpitUiEntry[] {
  const entries: CockpitUiEntry[] = []
  for (const target of targets) {
    if ((target.kind !== "service" && target.kind !== "health-check") || !target.uiUrl) continue
    entries.push({
      name: target.name,
      scope: target.kind === "service" ? "local" : "online",
      uiUrl: target.uiUrl,
      uiLabel: target.uiLabel ?? target.name,
    })
  }
  return entries
}

function renderCardHtml(entry: CockpitUiEntry): string {
  const status = entry.status ?? "unknown"
  const tone = statusToTone(status)
  const badgeText = entry.status ?? "checking"
  const address = displayUiAddress(entry.uiUrl)
  const scopeText = entry.scope === "local" ? "Local" : "Online"
  const detail =
    entry.status && entry.status !== "current" && entry.reason
      ? `<p class="lc-small-print lc-mono wot-reason">${escapeHtml(entry.reason)}</p>`
      : ""
  return `<article class="lc-card is-compact cockpit-card-inner" data-target="${escapeHtml(entry.name)}">` +
    `<div class="lc-card-head">` +
    `<div class="cockpit-card-meta">` +
    `<h4>${escapeHtml(entry.uiLabel)}</h4>` +
    `<span class="lc-small-print lc-mono">${escapeHtml(entry.name)} &middot; ${escapeHtml(address)}</span>` +
    `</div>` +
    `<span class="lc-telemetry-tag" data-tone="${escapeHtml(tone)}">${escapeHtml(badgeText)}</span>` +
    `</div>` +
    detail +
    `<div class="lc-card-foot">` +
    `<span class="lc-kind-badge is-quiet">${scopeText}</span>` +
    `<a class="lc-docs-link" href="${escapeHtml(entry.uiUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeHtml(entry.uiLabel)} in new tab"><span>Open</span>${OPEN_EXTERNAL_SVG}</a>` +
    `</div>` +
    `</article>`
}

function renderScopeSection(heading: string, entries: readonly CockpitUiEntry[]): string {
  if (entries.length === 0) return ""
  return `<div class="cockpit-group">` +
    `<h3 class="lc-group-label">${escapeHtml(heading)} (${entries.length})</h3>` +
    `<div class="cockpit-grid">${entries.map(renderCardHtml).join("")}</div>` +
    `</div>`
}

/** Render initial server-side HTML for the read-only Service Cockpit so links are clickable immediately. */
export function renderCockpitInnerHtml(entries: readonly CockpitUiEntry[]): string {
  const head =
    `<header class="lc-panel-head">` +
    `<h2 id="cockpit-heading">Service Cockpit</h2>` +
    `<span class="lc-small-print lc-mono">${entries.length} UI service(s)</span>` +
    `</header>`
  if (entries.length === 0) {
    return `${head}<div class="lc-panel-body"><div class="lc-empty-state"><p class="lc-small-print">No targets declare a uiUrl in this wotter configuration.</p></div></div>`
  }
  const local = entries.filter((entry) => entry.scope === "local")
  const online = entries.filter((entry) => entry.scope === "online")
  return `${head}<div class="lc-panel-body cockpit-body">${renderScopeSection("Local UIs", local)}${renderScopeSection("Online UIs", online)}</div>`
}
