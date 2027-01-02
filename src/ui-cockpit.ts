import type { TargetKind, TargetStatus, WotterTarget } from "./types.js"
import { EXTERNAL_SERVICE_ICONS, resolveUiBrand } from "./ui-brands.js"
import { LAUNCHERS_ICON_SVG } from "./ui-structure-icons.js"

/** One UI service surfaced in wotter's read-only Workspace Launchers strip. */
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

/** Custom 16x16 copy-to-clipboard icon for CLI remediation buttons (own flex slot). */
export const COPY_ICON_SVG =
  '<svg class="cockpit-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>'

/** Custom 16x16 create-task icon for Needs Attention rattorney task triggers (own flex slot). */
export const TASK_ICON_SVG =
  '<svg class="cockpit-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 5.25v5.5M5.25 8h5.5"/></svg>'

/** Canonical quiet empty-state icon (`.lc-empty-icon` inside `.lc-empty-state`). */
export const EMPTY_ICON_SVG =
  '<span class="lc-empty-icon" aria-hidden="true"><svg class="lc-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="7.5"/><path d="M7 10.2l2 2 4-4.4"/></svg></span>'

/** Custom 16x16 close icon for slide-over detail drawer. */
export const CLOSE_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>'

/** Custom 16x16 right chevron for Healthy Inventory inspect rows (own flex slot, no glued arrows). */
export const CHEVRON_RIGHT_SVG =
  '<svg class="cockpit-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>'

/** Canonical Ligne Claire sun/moon theme switch markup (core.css `.lc-theme-toggle`). */
export const THEME_TOGGLE_HTML =
  '<button id="theme-btn" class="lc-theme-toggle" type="button" role="switch" aria-checked="true" aria-label="Dark mode">' +
  '<svg class="lc-theme-ico lc-ico-sun" viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><circle cx="9" cy="9" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 1.8v2M9 14.2v2M1.8 9h2M14.2 9h2M3.9 3.9l1.4 1.4M12.7 12.7l1.4 1.4M14.1 3.9l-1.4 1.4M5.3 12.7l-1.4 1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
  '<span class="lc-theme-track" aria-hidden="true"><span class="lc-theme-thumb"></span></span>' +
  '<svg class="lc-theme-ico lc-ico-moon" viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><path d="M13.8 11.4A5.8 5.8 0 0 1 6.6 4.2a5.8 5.8 0 1 0 7.2 7.2Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>' +
  "</button>"

/** Ordered inventory category titles for wotter's collapsed Healthy Inventory section. */
export const INVENTORY_GROUPS: readonly (readonly [TargetKind, string, string])[] = [
  ["service", "Local Services", "Service"],
  ["mcp-server", "MCP Servers", "MCP server"],
  ["health-check", "Health Checks", "Health check"],
  ["package-build", "DevOps Package Builds", "Package build"],
  ["npm-package", "Installed Cmoniq CLIs", "CLI"],
  ["ide-plugin-slot", "IDE Plugin Slots", "IDE slot"],
  ["skills-rizzplay", "Skills & Rizzplays", "Skill deck"],
]

/** Attention-first status priority (SRQ-WOT-006): broken and drifted targets precede healthy ones. */
export const STATUS_PRIORITY: Readonly<Record<string, number>> = {
  failed: 0,
  outdated: 1,
  stale: 2,
  deferred: 3,
  unknown: 4,
  current: 5,
}

/** Return a copy of items sorted attention-first (failed -> outdated -> stale -> deferred -> unknown -> current). */
export function sortAttentionFirst<T extends { readonly name: string; readonly status?: string; readonly uiLabel?: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const rankDiff = (STATUS_PRIORITY[a.status ?? "unknown"] ?? 4) - (STATUS_PRIORITY[b.status ?? "unknown"] ?? 4)
    if (rankDiff !== 0) return rankDiff
    return (a.uiLabel ?? a.name).localeCompare(b.uiLabel ?? b.name)
  })
}

/** Map wotter target status onto canonical Ligne Claire `st-*` telemetry classes. */
export function statusToTelemetryClass(status: string): string {
  if (status === "current") return "st-aligned"
  if (status === "outdated" || status === "stale") return "st-stale"
  if (status === "failed") return "st-drifted"
  if (status === "deferred") return "st-unimplemented"
  return "st-orphan"
}

/** Classify a UI target as local (loopback host, `*.localhost`, or local service) vs online/board. */
export function isLocalUiTarget(kind: string, uiUrl: string): boolean {
  if (kind === "service") return true
  try {
    const host = new URL(uiUrl).hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host.endsWith(".localhost")
  } catch {
    return false
  }
}

/** Derive a safe, copyable CLI remediation or inspection command for a target (strictly read-only UI). */
export function remediationCommandForTarget(target: {
  readonly name: string
  readonly kind: string
  readonly status?: string
  readonly reason?: string
}): string {
  const reason = target.reason ?? ""
  const runMatch = /\brun:\s*([a-zA-Z0-9._/:@ -]+?)(?:\)|;|$)/.exec(reason)
  if (runMatch?.[1]) {
    const extracted = runMatch[1].trim()
    if (extracted.length > 0) return extracted
  }
  if (target.kind === "health-check") {
    return `wotter status ${target.name}`
  }
  return `wotter update ${target.name}`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/** Format an HTTP(S) URL cleanly as host[:port][/path] for compact launcher display. */
export function displayUiAddress(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")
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
      scope: isLocalUiTarget(target.kind, target.uiUrl) ? "local" : "online",
      uiUrl: target.uiUrl,
      uiLabel: target.uiLabel ?? target.name,
    })
  }
  return entries
}

function renderBrandHtml(name: string, uiLabel: string): { readonly brandHtml: string; readonly role?: string } {
  const brand = resolveUiBrand(name, uiLabel)
  if (brand.kind === "lockup" && brand.slug) {
    return {
      brandHtml:
        `<span class="lc-brand-lockup">` +
        `<img class="lc-brand-lockup-img is-dark" src="/assets/brands/lockup-${escapeHtml(brand.slug)}-dark.svg" alt="${escapeHtml(uiLabel)}" height="24">` +
        `<img class="lc-brand-lockup-img is-light" src="/assets/brands/lockup-${escapeHtml(brand.slug)}-light.svg" alt="${escapeHtml(uiLabel)}" height="24">` +
        `</span><span class="sr-only">${escapeHtml(uiLabel)}</span>`,
      role: brand.subLabel,
    }
  }
  if (brand.kind === "cmoniq") {
    return {
      brandHtml:
        `<img class="wot-cmoniq-mark" src="/assets/brands/cmoniq-wordmark.svg" alt="${escapeHtml(uiLabel)}" height="20">` +
        `<span class="sr-only">${escapeHtml(uiLabel)}</span>`,
      role: brand.subLabel,
    }
  }
  const iconSvg = EXTERNAL_SERVICE_ICONS[brand.iconKey ?? "globe"] ?? EXTERNAL_SERVICE_ICONS.globe
  return { brandHtml: `${iconSvg}<span class="lc-launcher-label">${escapeHtml(uiLabel)}</span>`, role: brand.subLabel }
}

/** Propagate `?embed=pane` onto an HTTP(S) cockpit URL when rendered in embedded pane mode. */
export function appendEmbedPaneParam(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl
    if (!parsed.searchParams.has("embed")) parsed.searchParams.set("embed", "pane")
    return parsed.toString()
  } catch {
    return rawUrl
  }
}

function formatStatusWord(status: string): string {
  return status.length > 0 ? status.charAt(0).toUpperCase() + status.slice(1) : "Unknown"
}

function renderLauncherCellHtml(entry: CockpitUiEntry, embedPane = false): string {
  const status = entry.status ?? "unknown"
  const tone = status === "current" ? "good" : status === "outdated" || status === "stale" ? "warn" : status === "failed" ? "bad" : status === "deferred" ? "open" : "other"
  const address = displayUiAddress(entry.uiUrl)
  const href = embedPane ? appendEmbedPaneParam(entry.uiUrl) : entry.uiUrl
  const targetAttrs = embedPane ? ' target="_self"' : ' target="_blank" rel="noopener noreferrer"'
  const ariaLabel = embedPane ? `Open ${entry.uiLabel}` : `Open ${entry.uiLabel} in new tab`
  const showAlert = Boolean(entry.status && entry.status !== "current")
  const cellToneAttr = showAlert ? ` data-tone="${escapeHtml(tone)}"` : ""
  const { brandHtml, role } = renderBrandHtml(entry.name, entry.uiLabel)
  const statusHtml = showAlert
    ? `<span class="lc-launcher-status is-alert" data-tone="${escapeHtml(tone)}"><span class="lc-dot" data-tone="${escapeHtml(tone)}" aria-hidden="true"></span><span>${escapeHtml(formatStatusWord(status))}</span></span>`
    : `<span class="lc-launcher-status" data-tone="${escapeHtml(tone)}"><span class="lc-dot" data-tone="${escapeHtml(tone)}" aria-hidden="true"></span></span>`
  const roleHtml = role ? `<span class="lc-launcher-role">${escapeHtml(role)}</span>` : ""
  return `<a class="lc-launcher-tile" href="${escapeHtml(href)}"${targetAttrs} data-target="${escapeHtml(entry.name)}"${cellToneAttr} aria-label="${escapeHtml(ariaLabel)}">` +
    `<span class="lc-launcher-head">` +
    `<span class="lc-launcher-brand">${brandHtml}</span>` +
    statusHtml +
    `</span>` +
    `<span class="lc-launcher-foot">` +
    `<span class="lc-launcher-meta"><span class="lc-launcher-addr">${escapeHtml(address)}</span>${roleHtml}</span>` +
    `<span class="lc-launcher-open" aria-hidden="true">${OPEN_EXTERNAL_SVG}</span>` +
    `</span>` +
    `</a>`
}

/** Render initial server-side HTML for Layout A Workspace Launchers (tactile local strip + folded Board strip). */
export function renderCockpitInnerHtml(
  entries: readonly CockpitUiEntry[],
  options: { readonly embedPane?: boolean } = {},
): string {
  const embedPane = Boolean(options.embedPane)
  const local = sortAttentionFirst(entries.filter((e) => e.scope === "local"))
  const online = sortAttentionFirst(entries.filter((e) => e.scope === "online"))
  const summaryParts: string[] = []
  if (local.length > 0) summaryParts.push(`${local.length} local`)
  if (online.length > 0) summaryParts.push(`${online.length} online`)
  const head =
    `<header class="lc-zone-head">` +
    `<div class="lc-zone-lead">` +
    `<span class="lc-zone-mark" aria-hidden="true">${LAUNCHERS_ICON_SVG}</span>` +
    `<h2 id="cockpit-heading">Workspace Launchers</h2>` +
    `<span class="lc-count" data-tone="secondary">${entries.length}</span>` +
    `<span class="lc-zone-caption">1-click open</span>` +
    `</div>` +
    `<div class="lc-zone-actions"><span class="lc-small-print lc-mono">${summaryParts.join(" · ") || "0 UIs"}</span></div>` +
    `</header>`
  if (entries.length === 0) {
    return `${head}<div class="lc-zone-body"><div class="lc-empty-state">${EMPTY_ICON_SVG}<p class="lc-small-print">No targets declare a uiUrl in this wotter configuration.</p></div></div>`
  }
  const localHtml =
    local.length > 0
      ? `<div class="lc-launcher-grid" aria-label="Local dev cockpits">${local.map((e) => renderLauncherCellHtml(e, embedPane)).join("")}</div>`
      : ""
  const onlineHtml =
    online.length > 0
      ? `<details class="lc-disclosure wot-board-fold">` +
        `<summary>Remote &amp; online services · ${online.length}</summary>` +
        `<div class="lc-disclosure-body"><div class="lc-launcher-grid">${online.map((e) => renderLauncherCellHtml(e, embedPane)).join("")}</div></div>` +
        `</details>`
      : ""
  return `${head}<div class="lc-zone-body wot-launcher-body">${localHtml}${onlineHtml}</div>`
}
