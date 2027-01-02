import { renderTaskybaraPauseInnerHtml, type TaskybaraPauseSnapshot } from "./taskybara-pause.js"
import { CLIENT_MAP_SCRIPT } from "./ui-client-map.js"
import { COCKPIT_SWITCHER_SCRIPT } from "./ui-cockpit-switcher.js"
import { buildClientScript, UI_AUTO_REFRESH_MS } from "./ui-client-script.js"
import { INFO_DIALOG_SCRIPT } from "./ui-info-dialog.js"
import {
  CLOSE_ICON_SVG,
  renderCockpitInnerHtml,
  THEME_TOGGLE_HTML,
  type CockpitUiEntry,
} from "./ui-cockpit.js"
import { PAGE_STYLES } from "./ui-styles.js"

export { UI_AUTO_REFRESH_MS }

const MAP_TRIGGER_ICON_SVG = `<svg class="lc-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="3.5" cy="4" r="1.6"/><circle cx="12.5" cy="4" r="1.6"/><circle cx="8" cy="12" r="1.6"/><line x1="5.1" y1="4" x2="10.9" y2="4"/><line x1="4.4" y1="5.4" x2="7.1" y2="10.6"/><line x1="11.6" y1="5.4" x2="8.9" y2="10.6"/></svg>`

const PAGE_SCRIPT = `${buildClientScript()}
  ${CLIENT_MAP_SCRIPT}
  ${COCKPIT_SWITCHER_SCRIPT}
  ${INFO_DIALOG_SCRIPT}
  void refreshAvailableCockpits(false);
  initSystemMapDialog();
})();
`

/** Render Layout A: Attention-First Operator Home, Compact Local/Board Launcher Strip, Quiet Inventory, Detail Drawer. */
export function renderStatusPage(
  tokenCss: string,
  initialPause?: TaskybaraPauseSnapshot,
  initialCockpitEntries: readonly CockpitUiEntry[] = [],
  options: { readonly embedPane?: boolean; readonly taskybaraRegistered?: boolean } = {},
): string {
  const embedPane = Boolean(options.embedPane)
  const pauseState = initialPause?.state ?? "running"
  const hidePauseWidget = pauseState === "running" && options.taskybaraRegistered === false
  const pauseToneAttr = pauseState === "paused" ? ' data-tone="warn"' : pauseState === "error" ? ' data-tone="bad"' : ""
  const pauseHiddenAttr = hidePauseWidget ? " hidden" : ""
  const initialPauseHtml = initialPause && !hidePauseWidget ? renderTaskybaraPauseInnerHtml(initialPause) : ""
  const initialCockpitHtml = renderCockpitInnerHtml(initialCockpitEntries, { embedPane })
  return `<!doctype html>
<html lang="en"${embedPane ? ' data-embed="pane"' : ""}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/svg+xml" href="/assets/wotter.svg">
  <title>wotter — operator cockpit &amp; status</title>
  <style>
${tokenCss}
${PAGE_STYLES}
  </style>
</head>
<body class="lc-drafting-grid">
  <header class="lc-top-bar wot-topbar">
    <div class="wot-brand">
      <div class="lc-brand-switcher">
        <h1 class="lc-bar-name wot-brand-title">
          <button id="cockpits-menu-btn" class="lc-brand-switcher-trigger" type="button" disabled aria-haspopup="true" aria-expanded="false" aria-controls="cockpits-popover">
            <span class="lc-brand-lockup">
              <img class="lc-brand-lockup-img is-dark" src="/assets/lockup-dark.svg" alt="wotter" height="32">
              <img class="lc-brand-lockup-img is-light" src="/assets/lockup-light.svg" alt="wotter" height="32">
            </span>
            <span class="sr-only">wotter</span>
            <span class="lc-brand-switcher-cue" aria-hidden="true">
              <svg class="lc-brand-switcher-caret" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.25 6 7.75 9.5 4.25"/></svg>
              <span id="cockpits-count" class="lc-count" data-tone="accent">0</span>
            </span>
          </button>
        </h1>
        <div id="cockpits-popover" class="lc-popover lc-brand-switcher-popover" hidden>
          <div class="lc-brand-switcher-head">
            <span class="lc-group-label">Live cockpits</span>
            <button id="cockpits-palette-trigger" class="lc-text-button" type="button" title="Open quick-jump palette (Ctrl+K)"><kbd class="lc-kbd">Ctrl+K</kbd></button>
          </div>
          <nav id="cockpit-links" class="lc-row-list lc-brand-switcher-list" aria-label="Live Cmoniq cockpits"></nav>
        </div>
      </div>
      <span id="meta" class="lc-small-print lc-mono wot-meta lc-pane-hide" aria-live="polite">Loading status...</span>
    </div>
    <div class="controls">
      <a id="open-full-link" class="lc-button lc-button-small lc-pane-only" href="/" target="_blank" rel="noopener noreferrer">Open full</a>
      <button id="refresh-btn" class="lc-button" type="button" title="Refresh live status (r)">Refresh</button>
      <button id="map-open-btn" class="lc-map-trigger" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="map-dialog" title="Open System Map">${MAP_TRIGGER_ICON_SVG}<span class="lc-top-bar-label">Map</span></button>
      ${THEME_TOGGLE_HTML}
      <button id="info-open-btn" class="lc-info-trigger lc-pane-hide" type="button" aria-label="Explain wotter cockpit" aria-haspopup="dialog" aria-expanded="false" aria-controls="info-modal-layer" title="How to read wotter">i</button>
    </div>
  </header>

  <main class="shell">
    <section id="error-box" class="lc-explain-box bad" role="alert" hidden>
      <div>
        <strong class="lc-explain-label">Status unavailable</strong>
        <p id="error-detail"></p>
      </div>
      <button id="retry-btn" class="lc-button lc-button-small" type="button">Retry</button>
    </section>

    <section id="loading-state" class="lc-loading" role="status" aria-live="polite">
      <span class="lc-loading-icon" aria-hidden="true"></span>
      <span id="loading-label" class="lc-loading-label">Loading live target status…</span>
    </section>

    <div id="overview-band" class="wot-overview-band" hidden>
      <section id="overview-strip" class="lc-glance-bar" aria-label="Quick overview" hidden></section>
      <section id="taskybara-pause" class="lc-batch-gate" data-state="${pauseState}"${pauseToneAttr}${pauseHiddenAttr} aria-label="taskybara batch pause">${initialPauseHtml}</section>
    </div>

    <div id="cockpit-grid" class="wot-cockpit-grid" data-has-attention="false">
      <section id="attention-section" class="lc-zone is-compact wot-attention-section" aria-label="Targets needing attention" hidden></section>

      <section id="cockpit" class="lc-zone is-compact wot-launcher" data-tone="secondary" aria-labelledby="cockpit-heading" hidden>${initialCockpitHtml}</section>
    </div>

    <section id="inventory-section" class="lc-zone is-quiet is-compact wot-inventory" aria-label="Healthy inventory" hidden></section>
  </main>

  <div id="map-modal-layer" class="lc-modal-layer" hidden>
    <div id="map-modal-scrim" class="lc-modal-scrim"></div>
    <section id="map-dialog" class="lc-map-dialog" role="dialog" aria-modal="true" aria-labelledby="map-heading" tabindex="-1">
      <header class="lc-map-dialog-head">
        <div class="lc-map-dialog-title-wrap">
          <h2 id="map-heading" class="lc-map-dialog-title">System Map</h2>
          <span id="map-meta" class="lc-small-print lc-mono">Loading map…</span>
        </div>
        <div class="lc-map-dialog-actions">
          <button id="map-refresh-btn" class="lc-button lc-button-small" type="button">Refresh</button>
          <button id="map-close-btn" class="lc-icon-button is-quiet" type="button" aria-label="Close System Map">${CLOSE_ICON_SVG}</button>
        </div>
      </header>
      <div class="lc-map-dialog-body">
        <div id="map-mount" class="wot-map-mount">
          <div class="lc-loading" role="status" aria-live="polite">
            <span class="lc-loading-icon" aria-hidden="true"></span>
            <span class="lc-loading-label">Loading interface map…</span>
          </div>
        </div>
      </div>
    </section>
  </div>

  <div id="detail-backdrop" class="lc-drawer-backdrop" hidden></div>
  <aside
    id="detail-drawer"
    class="lc-drawer-shell edge-right wot-detail-drawer"
    data-open="false"
    aria-hidden="true"
    role="dialog"
    aria-modal="true"
    aria-labelledby="detail-title"
  >
    <div class="lc-drawer-panel wot-detail-panel">
      <header class="lc-panel-head wot-detail-head">
        <div class="wot-detail-head-main">
          <div id="detail-badges" class="wot-head-inline"></div>
          <h2 id="detail-title">Target details</h2>
        </div>
        <button id="detail-close-btn" class="lc-icon-button is-quiet" type="button" aria-label="Close target details">${CLOSE_ICON_SVG}</button>
      </header>
      <div id="detail-body" class="wot-detail-body"></div>
    </div>
  </aside>

  <div id="info-modal-layer" class="lc-modal-layer" hidden>
    <div id="info-modal-scrim" class="lc-modal-scrim"></div>
    <section id="info-dialog" class="lc-info-dialog" role="dialog" aria-modal="true" aria-labelledby="info-breadcrumbs" tabindex="-1">
      <header class="lc-info-dialog-head">
        <div class="lc-info-head-left">
          <button id="info-back-btn" class="lc-button lc-button-small lc-info-back" type="button" hidden>Back</button>
          <nav id="info-breadcrumbs" class="lc-info-breadcrumbs" aria-label="Guide location"></nav>
        </div>
        <button id="info-close-btn" class="lc-button lc-button-small" type="button">Close</button>
      </header>
      <div id="info-dialog-body" class="lc-info-dialog-body"></div>
    </section>
  </div>

  <dialog id="cockpits-palette" class="lc-dialog cockpit-switch-dialog" aria-labelledby="cockpits-palette-title">
    <header class="lc-info-dialog-head">
      <h2 class="lc-info-dialog-title" id="cockpits-palette-title">Command palette</h2>
      <button id="cockpits-palette-close" class="lc-button lc-button-small" type="button">Close</button>
    </header>
    <div class="lc-dialog-body cockpit-switch-dialog-body">
      <label class="sr-only" for="cockpits-palette-search">Filter cockpits and quick actions</label>
      <input id="cockpits-palette-search" class="lc-input" type="search" placeholder="Jump to cockpit or run action…" autocomplete="off">
      <div id="cockpits-palette-list" class="cockpit-switch-list" aria-label="Cockpits and quick actions"></div>
      <p id="cockpits-palette-empty" class="lc-small-print" hidden></p>
    </div>
    <div class="lc-dialog-foot cockpit-switch-foot">
      <span class="lc-small-print"><kbd class="lc-kbd">↑↓</kbd> select · <kbd class="lc-kbd">↵</kbd> run · <kbd class="lc-kbd">Esc</kbd> close</span>
    </div>
  </dialog>

  <div id="wot-toast" class="lc-toast" role="status" aria-live="polite" hidden></div>

  <script>
${PAGE_SCRIPT}
  </script>
</body>
</html>
`
}
