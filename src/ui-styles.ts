/** Layout-only stylesheet for wotter's Layout A Operator Cockpit (all look rules come from core.css, components.css & projects/wotter.css). */
export const PAGE_STYLES = `
body { margin: 0; min-height: 100vh; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.shell { max-width: 1240px; margin: 0 auto; padding: var(--space-3) var(--space-4) var(--space-6); display: grid; gap: var(--space-3); }

.wot-topbar { position: relative; z-index: 40; display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
.wot-brand { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.wot-brand-title { margin: 0; }
.wot-meta { display: inline-flex; align-items: center; gap: var(--space-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.controls { display: flex; flex-wrap: nowrap; align-items: center; gap: var(--space-2); flex: 0 0 auto; }
#refresh-btn { min-width: 96px; justify-content: center; }

.wot-overview-band { display: flex; flex-wrap: wrap; align-items: stretch; gap: var(--space-2) var(--space-3); }
.wot-overview-band > .lc-glance-bar { flex: 1 1 680px; }

.wot-cockpit-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); align-items: start; }
.wot-cockpit-grid[data-has-attention="true"] { grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr); }
.wot-cockpit-grid[data-has-attention="true"] #cockpit .lc-launcher-grid { grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap: var(--space-2); }

.wot-head-inline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.wot-attention-section { min-inline-size: 0; }
.wot-attn-stack { display: grid; gap: var(--space-2); }
.wot-attn-more { display: flex; align-items: center; justify-content: flex-start; padding-block-start: var(--space-1); }
.wot-attn-guide { display: grid; gap: var(--space-2); }

.wot-launcher { min-inline-size: 0; }
.wot-launcher-body { display: grid; gap: var(--space-2); }
.wot-map-panel { min-width: 0; }
.wot-map-body { min-width: 0; }
.wot-map-mount { min-width: 0; }
.wot-cmoniq-mark { display: block; block-size: 20px; inline-size: auto; flex: 0 0 auto; }
.wot-service-ico { display: block; inline-size: 20px; block-size: 20px; flex: 0 0 auto; }
.wot-drawer-mark { display: inline-block; inline-size: 24px; block-size: 24px; flex: 0 0 auto; }

.wot-inventory { min-inline-size: 0; }
.wot-inv-stack { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); align-items: start; }
.wot-cue-footer { margin-block-start: var(--space-1); }

.wot-detail-drawer { position: fixed; inset-block: 0; inset-inline-end: 0; width: min(460px, 100vw); max-width: 100vw; }
.wot-detail-drawer:not([data-open="true"]) { transform: translateX(100%); }
.wot-detail-panel { display: flex; flex-direction: column; width: 100%; height: 100%; }
.wot-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-2); }
.wot-detail-head-main { display: grid; gap: var(--space-1); min-width: 0; }
.wot-detail-head-main h2 { margin: 0; display: flex; align-items: center; gap: var(--space-2); overflow-wrap: anywhere; }
.wot-detail-body { flex: 1 1 auto; overflow-y: auto; padding: var(--space-4); display: grid; align-content: start; gap: var(--space-4); }
.wot-drawer-block { display: grid; gap: var(--space-2); justify-items: start; inline-size: 100%; }
.wot-drawer-block > .lc-text-well { inline-size: 100%; box-sizing: border-box; }
.wot-drawer-endpoint { overflow-wrap: anywhere; }
.wot-sha-fold { min-width: 0; width: 100%; }

.cockpit-switch-dialog { width: min(540px, calc(100vw - 24px)); }
.cockpit-switch-dialog-body { display: grid; gap: var(--space-3); }
.cockpit-switch-list { display: grid; gap: var(--space-3); }
.cockpit-switch-group { display: grid; gap: var(--space-1); }
.cockpit-switch-foot { justify-content: flex-start; }
.cockpit-ico { width: 14px; height: 14px; flex: 0 0 auto; }
.wot-specimen-stack { display: grid; gap: var(--space-2); inline-size: 100%; }
.wot-specimen-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }

@media (pointer: coarse) {
  .controls .lc-button, .lc-disclosure summary { min-height: 44px; min-width: 44px; }
}
@media (max-width: 1040px) {
  .wot-cockpit-grid[data-has-attention="true"] { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 880px) {
  .wot-inv-stack { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 720px) {
  .shell { padding: var(--space-3) var(--space-3) var(--space-6); }
  .wot-topbar { flex-wrap: wrap; gap: var(--space-2); padding: var(--space-2) var(--space-3); }
  .wot-brand { flex: 1 0 100%; flex-direction: column; align-items: flex-start; gap: 4px; }
  .wot-meta { white-space: normal; }
  .controls { flex-wrap: wrap; }
}
[data-embed="pane"] .wot-topbar { flex-wrap: nowrap; padding: 4px var(--space-3); gap: var(--space-2); }
[data-embed="pane"] .wot-brand { flex: 0 1 auto; flex-direction: row; align-items: center; }
[data-embed="pane"] .controls { flex-wrap: nowrap; }
[data-embed="pane"] .wot-cockpit-grid[data-has-attention="true"],
[data-embed="pane"] .wot-inv-stack { grid-template-columns: minmax(0, 1fr); }
@media (max-width: 640px) {
  .wot-overview-band > .lc-batch-gate[data-state="running"] { inline-size: 100%; justify-content: flex-start; }
}
`
