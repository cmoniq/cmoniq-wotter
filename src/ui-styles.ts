/** Layout-only stylesheet for wotter's Service Cockpit & Status UI (all look rules come from components.css). */
export const PAGE_STYLES = `
body { margin: 0; min-height: 100vh; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.shell { max-width: 1180px; margin: 0 auto; padding: var(--space-5) var(--space-4); display: grid; gap: var(--space-4); }
.wot-topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3); }
.controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.cockpit-switch-anchor { position: relative; display: inline-flex; }
.cockpit-switch-popover { position: absolute; top: calc(100% + 8px); right: 0; z-index: 60; width: 300px; display: grid; gap: var(--space-2); }
.cockpit-switch-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.cockpit-switch-list { display: grid; gap: var(--space-2); }
.cockpit-switch-dialog { width: min(540px, calc(100vw - 24px)); }
.cockpit-switch-dialog-body { display: grid; gap: var(--space-3); }
.cockpit-body { display: grid; gap: var(--space-4); }
.cockpit-group { display: grid; gap: var(--space-2); }
.cockpit-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(255px, 100%), 1fr)); gap: var(--space-3); }
.cockpit-card-inner { display: flex; flex-direction: column; justify-content: space-between; gap: var(--space-3); min-width: 0; }
.cockpit-card-meta { display: grid; gap: var(--space-1); min-width: 0; }
.cockpit-ico { width: 14px; height: 14px; flex: 0 0 auto; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: var(--space-3); }
.filters { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.groups-stack { display: grid; gap: var(--space-4); }
.table-wrap { overflow-x: auto; }
.wot-table { width: 100%; border-collapse: collapse; }
.wot-table th, .wot-table td { text-align: left; padding: var(--space-2) var(--space-3); vertical-align: top; }
.target-cell { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.wot-reason { max-width: 440px; overflow-wrap: anywhere; }
.pause-detail { margin: 0; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .shell { padding: var(--space-3); }
}
`
