# Wotter UI — Structural Design

## 1. Primary user jobs
- **Job 1 (primary — triage):** Within `< 3` seconds, see whether any managed workstation or board target is `failed`, `outdated`, `stale`, or `deferred`, read why, and copy the exact CLI fix command (`wotter update <target>` or health drill-down command).
- **Job 2 (primary — launch):** Open any local Cmoniq dev cockpit in `1` click (or any local/online board app in `<= 2` interactions via the folded Board strip or `Ctrl+K`).
- **Job 3 (secondary — inspect):** Drill into any target's desired vs. observed build identity, reason, and dependency graph without wading through 65+ healthy green rows.

## 2. Screen archetype
- **Archetype:** `A3 — Status Cockpit (Summary-First Monitor)` (`05_documentation/06_design/screen-archetypes.md`), `Operate` mode — **Layout A: Attention-First Operator Home + Compact Launcher Strip**.
- **Why:** A real workstation carries ~70+ managed targets (~6 local dev cockpits, ~10 online board apps, ~55 packages/services/decks/slots). Separating local cockpits from folded board apps, elevating non-current items into a single Focal #1 triage block, and collapsing healthy inventory into quiet category fold-cards keeps the page calm at 70+ targets and eliminates double-listing.

## 3. Screen anatomy & primary flow
- **Top bar (`lc-top-bar`):** Left = `.lc-brand-switcher` wrapping the theme-reactive `.lc-brand-lockup` (`wotter` dark/light SVG; clickable live cockpits switcher with chevron/count and `Ctrl+K` / `/` when sibling cockpits are running, static non-interactive brandmark when `0` are live) + live ticking relative freshness readout (`Read-only · Checked just now · Poll 60s`, switching to a warning dot on offline/fetch failure). Right (2 controls) = `Refresh` (`r`, displays `Checking…` while probing) and canonical `.lc-theme-toggle` (plus `Open full` in `?embed=pane`).
- **Quick Overview band (`lc-summary-strip` + `taskybara` status):**
  - Single compact horizontal band pairing the clickable **`lc-summary-strip`** Quick Overview (`Needs attention`, `Healthy`, `Local UIs`, `Board & Online`, `Services & MCP`, `Builds & Decks`) with the quiet `taskybara pause: inactive` pill (zero duplicate text summary row above the strip; when `paused` or `error`, `#taskybara-pause` expands to a full-width `lc-panel` callout above the strip).
- **Zone 1 — Workspace Launchers (`lc-panel`):**
  - *Local Dev Cockpits (always visible):* Compact symmetric 3×2 grid of physical tactile `<a class="lc-button wot-launch-btn">` keycaps (`kind === "service"` or `127.0.0.1`/`localhost` `uiUrl`) with 2 px ink contours, `--shadow-button` skirt shadow, hover lift, and active press depression. Each button shows its canonical **theme-reactive brandmark lockup** (`Reqcoon`, `Rizzstructions`, `Rattorney`, `Tracehound Pro`, `Cmoniq` umbrella mark) + semantic status dot + concise mono address + quiet borderless external-arrow cue (no redundant `CURRENT`/`LOCAL` pills).
  - *Board & Online Services (folded `lc-disclosure` inside the launcher panel):* Collapsed by default when all online apps are `current` (`Board & online services · N healthy`); auto-expands if any online app is non-current. Displays physical tactile `<a class="lc-button wot-launch-btn">` buttons with canonical Cmoniq/Board brandmarks (`Pigeonhold`, `Cmoniq`, `Board`) and crisp Ligne Claire service icons (`Forgejo`, `Webmail`, `Immich Photos`, `Vaultwarden`, `ntfy Alerts`).
- **Zone 2 — Needs Attention (standalone `lc-decision-card lc-attn-primary` perforated split slips, Focal #1 when non-empty):**
  - Rendered **only** when `>= 1` target is non-current (`failed` → `outdated` → `stale` → `deferred` → `unknown`), ordered strictly by severity, with a status `.lc-tally` breakdown and a **`Copy all fixes`** batch button in the section header whenever `>= 2` targets need attention.
  - Each target renders as an approved **`lc-decision-card`** split slip directly on the drafting grid (zero nested cards inside panels):
    - *Left reading plate (`.lc-decision-main`):* Status tag, kind badge, optional **`Blocks`** reverse-dependency blast-radius `lc-meta-chip`, `24×24` boxed Cmoniq mark + headline, unwrapped `Observed` diagnostic reason, and a semantic **`lc-explain-box`** (`bad`/`warn`/`open`) **"What to do"** operator direction callout explaining concrete remediation steps directly above the inline copyable CLI command (`lc-text-well is-inline`).
    - *Right plain perforated cardstock action stub (`.lc-decision-answers`):* Tactile **`Copy fix`** primary button (with clipboard SVG icon), optional **`Open UI`** link (if `uiUrl`), and quiet **`Inspect details`** drawer trigger.
  - Hidden completely when all targets are healthy so the Local Cockpits strip becomes the calm focal anchor.
- **Zone 3 — Healthy Inventory (`lc-fold-card lc-attn-quiet`, silenced baseline with per-category summaries):**
  - Collapsed-by-default category fold-cards (`Local Services`, `MCP Servers`, `Health Checks`, `DevOps Package Builds`, `IDE Plugin Slots`, `Skills & Rizzplays`, `Installed Cmoniq CLIs`) holding only `current` targets (zero duplication with Needs Attention), plus a quiet `Expand all` / `Collapse all` toggle.
  - Every collapsed fold-card header displays its own per-category **`.lc-tally`** (`healthy/total current` + any non-current counts above) and a concise category summary line (e.g., local UIs vs. background daemons, active MCP servers, synced IDE slots, core vs. tool decks, and any flagged targets in Needs Attention) so each group is scannable without opening.
  - Expanding any category reveals a flat print-editorial `lc-row-list` with column-aligned boxed `20×20` Cmoniq brand marks where clicking any row opens the Target Detail Drawer.
- **Zone 4 — Target Detail Drawer (`lc-drawer-shell edge-right`):**
  - Slide-over inspector showing boxed `24×24` tool mark, full target status, unwrapped reason, plain-language **"What to do"** guidance box (when non-current), copyable CLI command (`lc-text-well`), `Open UI` link (when present), and `Upstream` loopback address (when displayed via `*.localhost`), `Desired` / `Observed` identities + `Depends on` + reverse **`Blocks`** dependents (`lc-disclosure`, open for non-current items and folded for current ones).
- **Portable `*.localhost` pretty URLs (built into `wotter`):**
  - `wotter serve` embeds a zero-dependency loopback `*.localhost` host router (trying port `80` fail-open for port-free `http://wotter.localhost/`, `http://reqcoon.localhost/`, `http://rattorney.localhost/`, `http://rizzstructions.localhost/`, `http://tracehound.localhost/`, `http://cmoniq.localhost/`, and falling back cleanly to `http://<tool>.localhost:4176/` with zero `sudo` or `/etc/hosts` edits) and advertises its active proxy base in `cmoniq-tools.json` so sibling Cmoniq `Cockpits` switchers use pretty URLs automatically.
- **Primary flow (`<= 2` interactions):**
  - *Open a local cockpit:* Click anywhere on a Local Dev Cockpit tile (`1` click), or press `/` or `Ctrl+K` → `Enter`.
  - *Act on drift/failure:* Read **Needs Attention** immediately → click `Copy fix` or `Copy all fixes` (`1` click), press `r` to re-probe live, or click `Inspect` (`1` click) to view full SHA diff & dependency blast radius.

## 4. Moment & Attention Budget
| Moment | Focal #1 (<0.5 s) | Linked Target #2 / Sightline | Quiet Options (Tier 2) | Suppressed Layer (Tier 3) |
|---|---|---|---|---|
| **1. Scan / Triage (issues present)** | **Needs Attention** panel (`.lc-attn-primary`) with top `failed`/`stale`/`outdated` row and `Copy fix` button | `Inspect` / `Open` action on the same attention row | Local Dev Cockpits launch strip (`.lc-attn-option`), top bar controls | Collapsed Healthy Inventory fold-cards (`.lc-attn-quiet`), folded Board & online services disclosure, inactive `taskybara` badge |
| **2. Scan / All Clear (`0` issues)** | **Local Dev Cockpits** launch strip (1-click open to local tools) | Quiet all-healthy summary line (`All N targets current`) | Collapsed Board & online services disclosure, `Refresh`, `Ctrl+K` switcher | Collapsed Healthy Inventory fold-cards (`.lc-attn-quiet`), inactive `taskybara` badge |
| **3. Inspect / Target Drawer** | Open right-edge **Target Detail Drawer** (`--shadow-overlay`) with reason, SHA diff, and `Copy command` | Backdrop scrim & `Close` / `Esc` focus return to originating row | External `Open UI` link inside drawer | Underlying page behind `.lc-drawer-backdrop` |
| **4. Error / Offline** | Single `.lc-explain-box.bad` status fetch error banner with `Retry` button | Top bar `Refresh` button | Cached last-known launchers (if any) | Empty inventory sections suppressed until status recovers |

## 5. Disclosure budget
- **Always visible (Tier 1):** Top bar lockup + timestamp, quiet attention summary line, compact Local Dev Cockpits strip, and (when non-empty) the elevated **Needs Attention** triage rows with unwrapped reason + copyable CLI fix.
- **On-demand pane / drawer (Tier 2):** Right-edge Target Detail Drawer (`Inspect` / row click), live `Cockpits` popover, and expanded `taskybara` batch pause callout only when `paused` or `error`.
- **Folded in place (Tier 3):** Healthy Board & online services (`lc-disclosure`), all healthy inventory categories (collapsed `lc-fold-card lc-attn-quiet`), healthy `Desired`/`Observed` SHA digests, and raw `cmoniq-tools.json` paths.
- **Modal only (Tier 4):** `Ctrl+K` cockpit quick-jump palette (`lc-dialog`), and reserved `lc-info-dialog` (`i` guide, planned for a later pass). Never stack modals.

## 6. Cardinality, edge states & anti-goals
- **Empty (`0` targets / `0` `uiUrl`s):** Calm `.lc-empty-state` with `.lc-empty-icon` explaining how targets or `uiUrl`s are configured.
- **Typical / Dense (`70–200+` targets):** Tested against real 71-target workstation load (6 local UIs, 10 online board UIs, 55+ builds/services/decks/slots). Because healthy categories render collapsed by default and non-current items float to Focal #1, initial viewport height stays compact (~1 screen) at both `1280px` and `375px` with `0px` horizontal overflow and `>= 44×44px` touch targets below `880px`.
- **Responsive caching & read-only contract:** Strictly read-only loopback server (`GET`/`HEAD` only; mutating methods return `405`). Background `wotter serve` passes a short TTL snapshot cache with single-flight deduplication so `/api/status` responds instantaneously while `Refresh` (`?refresh=1`) forces a fresh probe.
- **Explicit anti-goals:**
  - Strictly read-only — zero update/restart/pause mutation endpoints in the Web UI (use 1-click `Copy fix` CLI commands instead).
  - No undifferentiated 20-tile cockpit wall mixing local dev tools with 10+ online board apps above the fold.
  - No double-listing non-current targets in both Needs Attention and Healthy Inventory, and no 7 stacked expanded tables of healthy `current` targets on initial load.
  - No 9-pill filter wall or stacked multi-row KPI card grids (overview stays a single compact horizontal `lc-summary-strip`).
- **Flavor / visual overrides:** None (pure Ligne Claire core from `05_documentation/00_site/static/design-system/` and wotter's standalone `design-system/` bundle, plus canonical Cmoniq brand lockups and marks).
