/** Layout-only stylesheet for wotter's Layout A Operator Cockpit (all look rules come from components.css & core.css). */
export const PAGE_STYLES = `
body { margin: 0; min-height: 100vh; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.shell { max-width: 1180px; margin: 0 auto; padding: var(--space-4) var(--space-4) var(--space-7); display: grid; gap: var(--space-4); }

.wot-topbar { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
.wot-brand { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.wot-brand-title { margin: 0; }
.wot-meta { display: inline-flex; align-items: center; gap: var(--space-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.controls { display: flex; flex-wrap: nowrap; align-items: center; gap: var(--space-2); flex: 0 0 auto; }
#refresh-btn { min-width: 96px; justify-content: center; }

.wot-overview-band { display: flex; flex-wrap: wrap; align-items: stretch; gap: var(--space-2) var(--space-3); }
.wot-overview-band > .lc-summary-strip { flex: 1 1 680px; }
.wot-pause-compact { display: inline-flex; align-items: center; flex: 0 0 auto; }
.wot-pause-expanded { flex: 1 0 100%; order: -1; }
.wot-pause-body { display: grid; gap: var(--space-3); }
.pause-detail { margin: 0; overflow-wrap: anywhere; }

.wot-head-inline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.wot-attention-section { display: grid; gap: var(--space-3); }
.wot-attn-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
.wot-attn-stack { display: grid; gap: var(--space-3); }
.wot-attn-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.wot-attn-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.wot-attn-title h3 { margin: 0; overflow-wrap: anywhere; }
.wot-attn-reason { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2); margin: 0; overflow-wrap: anywhere; }
.wot-attn-guide { display: grid; gap: var(--space-2); }
.wot-fix-cmd { display: block; width: 100%; overflow-wrap: anywhere; }

.wot-launcher-body { display: grid; gap: var(--space-3); }
.wot-local-grid,
.wot-online-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); }
.lc-button.wot-launch-btn { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: var(--space-3); }
.wot-launch-open { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.wot-launch-main { display: grid; gap: 4px; justify-items: start; min-width: 0; flex: 1 1 auto; }
.wot-launch-title { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.wot-launch-label { overflow-wrap: anywhere; }
.wot-launch-lockup .lc-brand-lockup-img { block-size: 26px; max-inline-size: 100%; }
.wot-cmoniq-mark { display: block; block-size: 20px; inline-size: auto; flex: 0 0 auto; }
.wot-service-ico { display: block; inline-size: 20px; block-size: 20px; flex: 0 0 auto; }
.wot-row-mark { display: block; inline-size: 20px; block-size: 20px; flex: 0 0 auto; }
.wot-cockpit-mark { display: block; inline-size: 22px; block-size: 22px; flex: 0 0 auto; }
.wot-drawer-mark { display: inline-block; inline-size: 24px; block-size: 24px; flex: 0 0 auto; }
.wot-launch-addr { margin: 0; overflow-wrap: anywhere; }

.wot-inventory { display: grid; gap: var(--space-3); }
.wot-inv-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
.wot-inv-stack { display: grid; gap: var(--space-2); }
.wot-inv-summary { display: grid; gap: 3px; width: 100%; }
.wot-inv-summary-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--space-1) var(--space-3); }
.wot-inv-summary-note { margin: 0; overflow-wrap: anywhere; }
.wot-inv-body { padding: 0; }
.wot-inv-row { width: 100%; }
.wot-inv-lead { display: flex; align-items: center; gap: var(--space-2); flex: 1 1 16ch; min-width: 0; }
.wot-inv-row-meta { display: inline-flex; align-items: center; gap: var(--space-3); flex: 0 0 auto; }

.wot-detail-drawer { position: fixed; inset-block: 0; inset-inline-end: 0; width: min(460px, 100vw); max-width: 100vw; }
.wot-detail-drawer:not([data-open="true"]) { transform: translateX(100%); }
.wot-detail-panel { display: flex; flex-direction: column; width: 100%; height: 100%; }
.wot-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-2); }
.wot-detail-head-main { display: grid; gap: var(--space-1); min-width: 0; }
.wot-detail-head-main h2 { margin: 0; display: flex; align-items: center; gap: var(--space-2); overflow-wrap: anywhere; }
.wot-detail-body { flex: 1 1 auto; overflow-y: auto; padding: var(--space-4); display: grid; align-content: start; gap: var(--space-4); }
.wot-drawer-block { display: grid; gap: var(--space-2); justify-items: start; }
.wot-drawer-endpoint { overflow-wrap: anywhere; }
.wot-sha-fold { min-width: 0; width: 100%; }

.cockpit-switch-anchor { position: relative; display: inline-flex; }
.cockpit-switch-popover { position: absolute; top: calc(100% + 8px); right: 0; z-index: 60; width: 300px; display: grid; gap: var(--space-2); }
.cockpit-switch-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.cockpit-switch-list { display: grid; gap: var(--space-2); }
.cockpit-switch-dialog { width: min(540px, calc(100vw - 24px)); }
.cockpit-switch-dialog-body { display: grid; gap: var(--space-3); }
.cockpit-ico { width: 14px; height: 14px; flex: 0 0 auto; }

@media (max-width: 900px) {
  .wot-local-grid,
  .wot-online-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (pointer: coarse) {
  .controls .lc-button, .wot-launch-btn, .lc-decision-answers .lc-button, .lc-decision-answers .lc-docs-link, .lc-disclosure summary, .wot-inv-row { min-height: 44px; min-width: 44px; }
}
@media (max-width: 720px) {
  .shell { padding: var(--space-3) var(--space-3) var(--space-6); }
  .wot-topbar { flex-wrap: wrap; gap: var(--space-2); padding: var(--space-2) var(--space-3); }
  .wot-brand { flex: 1 0 100%; flex-direction: column; align-items: flex-start; gap: 4px; }
  .wot-meta { white-space: normal; }
  .controls { flex-wrap: wrap; }
}
@media (max-width: 640px) {
  .wot-local-grid,
  .wot-online-grid { grid-template-columns: 1fr; }
  .wot-inv-row-meta { width: 100%; justify-content: space-between; }
}
`
