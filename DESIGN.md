# Wotter UI — Structural Design

## 1. Primary user jobs
- **Job 1 (primary):** Check local/online service health and open any live Cmoniq UI in `<= 2` clicks (under 10 seconds).
- **Job 2 (secondary):** Spot which managed target is `failed`, `outdated`, `stale`, or `deferred` and read why so the right CLI update action (`wotter update`) is clear.

## 2. Screen archetype
- **Archetype:** `A3 — Status Cockpit (Summary-First Monitor)` (`05_documentation/06_design/screen-archetypes.md`), `Operate` mode.
- **Why:** Wotter is a strictly read-only health monitor and service launcher; putting non-current alerts and one-click cockpit launches ahead of healthy inventory directly serves Job 1 and Job 2.

## 3. Screen anatomy & primary flow
- **Top bar:** Left = `32×32` `wotter` brand mark + `wotter` title + concise status timestamp (`Read-only · Checked HH:MM · Poll 60s`). Right (max 3–4 controls) = live `Cockpits` switcher (`Ctrl+K` quick-jump), `Refresh`, canonical `.lc-theme-toggle` sun-moon switch, and reserved `i` guide trigger (planned for a later pass).
- **Primary canvas / queue:**
  1. Compact, non-clickable health/attention line at the top (plus a quiet `taskybara` batch pause status badge when `inactive`, expanding to a callout only when `paused` or `error`).
  2. **Service Cockpit** launch grid (local and online targets declaring `uiUrl`), ordered **attention-needed first** (`failed` → `outdated` / `stale` → `deferred` → `current`) using a single `lc-panel` with hairline-divided cells rather than nested bordered cards.
  3. Compact filter chips carrying live counts (`Needs attention N`, `All N`, `UI services N`, `Services`, `MCP servers`, `Health checks`, `CLIs`, `Packages`, `Slots & decks`) — replacing the separate 7-tile KPI strip.
  4. Grouped target tables/lists ordered by attention needed first (sections with non-current targets float above all-healthy sections; UI targets avoid repeating full cockpit card chrome).
- **Detail / action surface:** Inline status reason for non-current targets; folded `lc-disclosure` details for `Desired` / `Observed` hashes and raw registry paths; `Ctrl+K` cockpit quick-jump `<dialog>`.
- **Primary flow (`<= 2` interactions):**
  - *Open a service:* Scan Service Cockpit → click `Open` (1 click), or press `Ctrl+K` → `Enter`.
  - *Diagnose drift:* Read top non-current item or click `Needs attention` chip (1 click) → inspect reason / expand folded SHA comparison (2nd click).

## 4. Disclosure budget
- **Always visible (Tier 1):** Target label/name, status tag, `Open` external link (when `uiUrl` exists), non-current failure/drift reason, and live counts directly on filter chips.
- **On-demand pane / drawer (Tier 2):** Kind/attention filter chip selection, live `Cockpits` popover, and expanded `taskybara` batch pause facts (`Reason`, `Since`, `By`) only when actively paused or errored.
- **Folded in place (Tier 3):** `Desired` vs `Observed` commit/version SHAs (especially for `current` targets), raw filesystem paths (`cmoniq-tools.json`), and healthy-only detail diagnostics (`lc-disclosure`).
- **Modal only (Tier 4):** `Ctrl+K` cockpit quick-jump palette (`lc-dialog`), and reserved `lc-info-dialog` (`i` guide, deferred to a later pass). Never stack modals.

## 5. Cardinality & edge states
- **Empty (`0` targets / `0` `uiUrl`s):** Calm empty state explaining how targets or `uiUrl` entries are configured in wotter, without rendering empty zero-filled KPI cards.
- **Typical load:** 6–10 UI services in Service Cockpit and 12–25 managed targets across the seven target kinds.
- **Dense (`30–200+` targets) / long text:** Attention-first ordering keeps `failed`, `outdated`, `stale`, and `deferred` targets above healthy rows regardless of total count; long target names, SHA digests, and health-probe URLs wrap cleanly (`overflow-wrap: anywhere`) without clipping. At `375px`, 5-column tables collapse into stacked scannable rows (no horizontal table scrolling) with `>= 44×44px` touch targets.
- **Offline / error / read-only:** Strictly read-only loopback server (`GET`/`HEAD` only; mutating methods return `405`). Failed `/api/status` fetches or unreadable `cmoniq-tools.json` registries show an explicit status error banner (with raw file paths folded to Tier 3) without silently clearing the screen.

## 6. Anti-goals & flavor overrides
- **Explicit anti-goals:**
  - Strictly read-only — zero restart, reload, update, or pause mutation buttons in the Web UI (all mutations stay in `wotter` / `taskybara` CLI).
  - No separate 7-tile KPI banner duplicating counts already shown on filter chips and section headings.
  - No search box for the target list (small bounded target set; `Ctrl+K` covers cockpit quick-jump).
  - No bordered cards nested inside `lc-panel` frames, and no full-width `taskybara` pause panel when pause is `inactive`.
- **Flavor / visual overrides:** None (pure Ligne Claire core from `05_documentation/00_site/static/design-system/` and wotter's standalone `design-system/` bundle, plus `wotter.svg` brand mark).
