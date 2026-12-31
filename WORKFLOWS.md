# wotter UI — Anticipated User Workflows

Anticipated user workflows for `wotter`'s loopback Service Cockpit (`GET /`, `?embed=pane`, `#target=<name>`) and built-in `*.localhost` host router, bridging UI-agnostic use cases (`.specify/use-cases/UC-WOT-*.md`) to static screen anatomy ([DESIGN.md](./DESIGN.md)), Attention Moments, and executable proof tests (`05_documentation/06_design/user-workflows.md`).

All seven managed target kinds (`service`, `mcp-server`, `health-check`, `package-build`, `ide-plugin-slot`, `skills-rizzplay`, `npm-package`) and all `taskybara` batch pause states share **one unified triage and inspection workflow** (`WF-WOT-01`) with a compact variants table. Separate workflows exist only where the operator job and interaction surface are structurally distinct: workspace launching & cross-cockpit switching (`WF-WOT-02`) and independent System Map exploration with its asynchronous Health layer (`WF-WOT-03`).

---

## `WF-WOT-01` — Triage non-current targets, file a `rattorney` task, and inspect target details

- **Kind:** `ui`
- **Traces to:** `UC-WOT-001`, `UC-WOT-002`, `SRQ-WOT-001`, `SRQ-WOT-004`, `SRQ-WOT-006`
- **Actor & surfaces:** Operator / developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`)
- **Trigger:** Operator opens `/` (or follows a target deep link `/#target=<name>` / `/?embed=pane#target=<name>` from `wotter` CLI/MCP JSON or the System Map) to check workstation & board health
- **Interaction budget:** `0` interactions to scan non-current targets and `taskybara` batch pause state; `1` click to `Create task` (`POST /api/tasks`) or open the Target Detail Drawer (`Details` / row click); `1` key (`r`) to force a live re-probe
- **Success criterion:** Non-current targets sort strictly by severity (`failed` → `outdated` → `stale` → `deferred` → `unknown`) above collapsed healthy inventory; `Create task` transitions cleanly in place to `Task <shortId>` (or `Created <shortId>`) with `.lc-toast` feedback without mutating any `wotter` target; opening a target renders `What to do`, copyable CLI command, and `Desired` vs. `Observed` build identity, and closing restores keyboard focus
- **Proof:** `test/status-ui.test.ts` (`WF-WOT-01`), `test/status-ui-loading.test.ts` (`WF-WOT-01`), `test/ui-create-task.test.ts` (`WF-WOT-01`), `test/ui-polish.test.ts` (`WF-WOT-01`), `test/ui-embed-and-uilink.test.ts` (`WF-WOT-01`)
- **Connections:** `user -> wotter (http)`, `wotter -> rattorney (cli)`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1 | `/` Initial Load | Open `/` (or press `r` / click `Refresh` in top bar) | Hides stale sections behind `#loading-state` (`.lc-loading`, `role="status"`) while fetching `GET /api/status` (or `?refresh=1`); `Refresh` shows `Checking…`; `15s` background poll compares status digest so unchanged ticks never re-render | — | `/` Operator Cockpit |
| 2 | `/` Quick Overview Band (`#overview-band`) | Scan status counts & `taskybara` batch gate (`lc-batch-gate`), or click a `lc-summary-strip` jump cell (`Needs attention`, `Healthy`, `Local UIs`, `Remote & Online`, `Services & MCP`, `Builds & Decks`) | Smooth-scrolls to the target zone and auto-expands the matching `Remote & online services` disclosure or Healthy Inventory category groups; `paused`/`error` batch gate promotes full-width above the strip | 1. Scan / Triage (issues present) | `/` Needs Attention or Healthy Inventory |
| 3a | `/` Needs Attention (`.lc-triage-card`) | Read target diagnostic, `Kind`, and amber `Blocks` blast radius, then click `Create task` | Sends loopback `POST /api/tasks` (`{ targetName }`) invoking `rattorney task create`; button shows `Creating…`, then swaps in place to `Task <shortId>` link (or disabled `Created <shortId>`) with `.lc-toast` confirmation (`4500ms`) and zero layout shift | 1. Scan / Triage (issues present) | `/` Needs Attention |
| 3b *(opt)* | `/` Healthy Inventory (`#inventory-section`) | Expand a collapsed `lc-inventory-group` fold-card (or click `Expand all` / `Collapse all`) and click any `.lc-inventory-row` | Fold-card header shows per-category `current` ratio, breakdown note, and attention cross-links without duplicating non-current targets; expanded rows show boxed marks and truncated observed SHAs | 2. Scan / All Clear (`0` issues) | `/` Target Detail Drawer |
| 4 | `/` Target Detail Drawer (`#detail-drawer`) | Click `Details` on a triage card, click an inventory row, or navigate to `/#target=<name>` | Slides open right-edge modal drawer (`role="dialog"`, `aria-modal="true"`), mirrors `#target=<name>` via `history.replaceState`, focuses close button, and renders `What to do` guidance (non-current), `Copy command` (`Copied!` for `1800ms`), `Open UI` (if present), and `Identities & dependencies` (`lc-identity-diff`, open when non-current) | 3. Inspect / Target Drawer | `/` Target Detail Drawer |
| 5 | `/` Target Detail Drawer | Click `Close`, click `.lc-drawer-backdrop`, or press `Escape` | Closes drawer (`aria-hidden="true"`), removes `#target=` hash (keeping `#open-full-link` synced), and restores keyboard focus to the originating card or row | 1. Scan / Triage (issues present) | `/` Operator Cockpit |

### Target-kind & batch-gate variants served by `WF-WOT-01`

| Kind / state | Surface representation | Specific guidance, command & ledger behavior |
|---|---|---|
| **Local services** (`service`) | Local Dev Cockpit launcher tile (`WF-WOT-02`) + Needs Attention or `Services` inventory group | Plain-language restart/unit guidance; defaults to `wotter update <name>`; drawer shows `Open UI`, `Desired` vs. `Observed` SHA, and `Blocks` dependents |
| **IDE MCP servers** (`mcp-server`) | Needs Attention or `MCP Servers` inventory group | Flags stale IDE-owned MCP processes; plain-language reconnect guidance without restarting live IDE sessions automatically |
| **Health checks & remote endpoints** (`health-check`) | Folded `Remote & online services` launcher (when `uiUrl` is external) + Needs Attention or `Health Checks` inventory group | Extracts explicit `run: <cmd>` from diagnostic when present, otherwise `wotter status <name>`; strips duplicate trailing `run:` from triage card body |
| **Workspace builds, plugin slots, skill decks & npm packs** (`package-build`, `ide-plugin-slot`, `skills-rizzplay`, `npm-package`) | Needs Attention (with `Blocks` blast radius) or collapsed category fold-cards (`Builds & Decks` overview jump) | Defaults to `wotter update <name>`; `lc-identity-diff` highlights `Drift detected` vs. `In sync` and lists `Depends on` / `Blocks` chain |
| **`taskybara` batch gate** (`running` / `paused` / `error`) | Compact height-matched `Batch active` cap when `running`; full-width amber `Paused` or red `registry read error` banner above the strip otherwise | Surfaces `Reason`, `Since`, `By`, and folded `Registry path` disclosure; strictly read-only in `wotter` UI |

- **Recovery & edge branches:**
  - **Status fetch failure / offline (`4. Error / Offline`):** `#error-box` (`lc-explain-box bad`, `role="alert"`) displays the HTTP/network failure with `Retry`, and `#meta` switches to a red dot (`Offline · last checked …`) while keeping any cached launchers visible (`4. Error / Offline`) → clicking `Retry` or pressing `r` forces `GET /api/status?refresh=1` and refreshes the System Map to rejoin Step 1.
  - **Task creation refusal or `rattorney` CLI error (`POST /api/tasks`):** Invalid JSON/missing `targetName` (`400`), unknown target (`404`), already-current target (`409`), body `> 8 KiB` (`413`), or missing/failing `rattorney` CLI (`502`) re-enables `Create task` and shows an error `.lc-toast` (`data-tone="bad"`) without changing target state → stays at Step 3a.
  - **All targets healthy (`0` non-current):** `#attention-section` stays hidden so Local Dev Cockpits become Focal #1 (`2. Scan / All Clear (\`0\` issues)`) above collapsed Healthy Inventory fold-cards.
  - **Empty target list (`0` configured targets):** Hides overview strip and renders calm `.lc-empty-state` explaining no managed targets are configured → exits cleanly.
  - **Disallowed HTTP methods:** Non-`GET`/`HEAD` requests to `/`, `/healthz`, `/api/status`, or `/api/cockpits` return `405` (`Allow: GET, HEAD`); non-`POST` to `/api/tasks` returns `405` (`Allow: POST`).
  - **Unknown `#target=<name>` hash or clipboard refusal:** Unmatched hash leaves drawer closed without error; blocked clipboard API flashes `Copy failed` (`1800ms`) so operator can copy directly from the `<pre>` command well.

```mermaid
stateDiagram-v2
  [*] --> Loading: Open / or press r (Refresh)
  Loading --> OfflineError: /api/status fetch fails
  OfflineError --> Loading: Click Retry or press r
  Loading --> AllClear: 0 non-current targets
  Loading --> IssuesPresent: >= 1 non-current target
  IssuesPresent --> CreatingTask: Click "Create task" (POST /api/tasks)
  CreatingTask --> IssuesPresent: 201 -> "Task <shortId>" + toast
  CreatingTask --> IssuesPresent: 4xx/502 -> re-enable button + error toast
  IssuesPresent --> TargetDrawer: Click "Details" or #target=<name>
  AllClear --> TargetDrawer: Expand inventory row or #target=<name>
  TargetDrawer --> IssuesPresent: Close / Escape / backdrop [issues present]
  TargetDrawer --> AllClear: Close / Escape / backdrop [0 issues]
```

---

## `WF-WOT-02` — Launch local or board cockpits and switch sibling tools

- **Kind:** `ui`
- **Traces to:** `UC-WOT-002`, `SRQ-WOT-006`, `SRQ-WOT-007`
- **Actor & surfaces:** Developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`), and built-in `*.localhost` loopback proxy (`:80` fail-open or `:4176`)
- **Trigger:** Developer wants to open a local Cmoniq dev cockpit, reach an online board app, switch directly to another live sibling cockpit, or trigger a cockpit quick action
- **Interaction budget:** `1` click on a Local Dev Cockpit tile; `<= 2` interactions via `Remote & online services` disclosure, top-bar `Cockpits` popover, or `Ctrl+K` / `/` Command Palette
- **Success criterion:** Target cockpit opens with active theme (`?theme=light|dark`) and pane mode (`?embed=pane`, `_self` in pane vs. `_blank` in full browser) preserved, using portable `http://<tool>.localhost/` URLs whenever the proxy is active
- **Proof:** `test/status-ui.test.ts` (`WF-WOT-02`), `test/ui-embed-and-uilink.test.ts` (`WF-WOT-02`), `test/ui-proxy.test.ts` (`WF-WOT-02`)
- **Connections:** `wotter -> reqcoon (http)`, `wotter -> rattorney (http)`, `wotter -> rizzstructions (http)`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1a | `/` Workspace Launchers (`#cockpit`) | Click a Local Dev Cockpit `.lc-launcher-tile` (or expand `Remote & online services` disclosure and click a remote tile) | Tiles tint semantically (`warn`/`bad`/`open`) when non-current; `Remote & online services` stays folded when all online apps are `current` and auto-expands on alerts (preserving manual toggle across polls); links carry active `?theme=` and `?embed=pane` (`_self` in pane, `_blank` in full mode) | 2. Scan / All Clear (`0` issues) | Target cockpit UI |
| 1b | `/` Top Bar Brand Switcher (`.lc-brand-switcher`) | Click the `wotter` brandmark button when sibling count `> 0` (or press `Escape` / click outside to close) | Opens `#cockpits-popover` listing live sibling cockpits probed via `GET /api/cockpits?refresh=1` (also refreshed on window `focus` and `visibilitychange`); shows brand lockup, address, and green status dot | 2. Scan / All Clear (`0` issues) | Sibling cockpit UI |
| 1c | `/` Command Palette (`<dialog id="cockpits-palette">`) | Press `Ctrl+K` / `Cmd+K` or `/` (or click `Ctrl+K` inside the popover), type filter query, use `↑`/`↓` + `Enter` (`Escape` cancels) | Filters live cockpits and quick actions (`Switch to Light/Dark theme`, `Refresh status`, `Jump to System Map`, `Open UI guide` `i` in full mode or `Open full window` in pane mode); `Enter` opens selected cockpit or executes action; cancel restores previous focus | 2. Scan / All Clear (`0` issues) | Sibling cockpit UI or in-page action |
| 2 | `http://<tool>.localhost/` Proxy *(when enabled)* | Navigate to a pretty sibling URL (`reqcoon.localhost`, `rattorney.localhost`, `cmoniq.localhost`, `wotter.localhost`) | Built-in zero-dependency loopback router forwards to the registered local service port, rewrites redirects/UI links to pretty `*.localhost` bases, and keeps `wotter.localhost` read-only (`405` on disallowed methods) | — | Target sibling service |

- **Recovery & edge branches:**
  - **Zero sibling cockpits live:** `#cockpits-menu-btn` stays disabled as a static brandmark and hides the count badge; `Ctrl+K` / `/` still opens with in-page quick actions.
  - **Zero `uiUrl` targets configured:** `#cockpit` renders `.lc-empty-state` explaining no targets declare a `uiUrl` → exits cleanly.
  - **Empty Command Palette filter:** Displays `No cockpit or action matches "<query>".` inside `#cockpits-palette-empty` → clear query or press `Escape` to restore focus.
  - **Transient `/api/cockpits` probe failure:** Fails open silently without breaking the page or clearing existing tiles; retries on next popover open, window focus, or `Refresh`.
  - **Port `80` unavailable or `uiPort` busy/disabled (`SRQ-WOT-006`, `SRQ-WOT-007`):** Port `80` permission failure falls back cleanly to `:4176` (`*.localhost:4176`); invalid `proxyPort` or `uiPort` is refused at config load; `uiPort: 0` disables the UI and an occupied `uiPort` logs bind failure while scheduled `wotter serve` cycles continue.

---

## `WF-WOT-03` — Explore the shared System Map with the live Health layer

- **Kind:** `ui`
- **Traces to:** `UC-WOT-001`, `UC-WOT-002`, `SRQ-WOT-006`
- **Actor & surfaces:** Operator / developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`)
- **Trigger:** Operator scrolls to `#map-section` (or runs `Jump to System Map` from `Ctrl+K`) to inspect how installed Cmoniq tools and optional private systems connect and see live target health overlaid on each part
- **Interaction budget:** `0` clicks to read the structural map and live health badges; `1` click on a mapped part's `#target=<name>` link to drill into its Target Detail Drawer (`WF-WOT-01`)
- **Success criterion:** Structural map renders immediately from `GET /api/map` without waiting for health probes (merging optional `~/.config/cmoniq/map.json` strictly in memory with zero private names logged), live `Health` layer asynchronously overlays worst-state `✓` / `!` / `×` badges (leaving untargeted parts unmarked), opt-in `Requirements` and `Workflows` layers start off by default and load lazily via `wotter`'s loopback proxy to `reqcoon`, and any layer error or `10s` timeout transitions honestly to `"not available"` with cleared healthy signs
- **Proof:** `test/shared-map.test.ts` (`WF-WOT-03`), `test/ui-map-reqcoon.test.ts` (`WF-WOT-03`)
- **Connections:** `user -> wotter (http)`, `wotter -> reqcoon (http)`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1 | `/` System Map Panel (`#map-section`) | Scroll to System Map (or select `Jump to System Map` in `Ctrl+K`) | Fetches `GET /api/map` and `/assets/cmoniq-map/index.js` immediately (independent of `/api/status`), mounts `lc-map` filtered to installed tools + neutral parts, updates `#map-meta` (`N parts · M connections`), starts `Health` in `loading` state, and registers `Requirements` and `Workflows` off by default without calling `reqcoon` | 2. Scan / All Clear (`0` issues) | `/` System Map Panel |
| 2 | `/` System Map (`lc-map`) | Wait for async `GET /api/map/layers/health`, or toggle `Requirements` / `Workflows` on (or press `r` / `Refresh` for `?refresh=1`) | Streams worst-state badges per mapped part (`✓` / `!` / `×`), leaving unmarked parts clean; toggling `Requirements` or `Workflows` lazily proxies `GET /api/map/layers/requirements` or `/api/map/layers/workflows` to `tools.reqcoon.uiUrl` from `cmoniq-tools.json`; optional `~/.config/cmoniq/map.json` overlay merges strictly in memory | 1. Scan / Triage (issues present) | `/` System Map Panel |
| 3 *(opt)* | `/` System Map Part | Click a mapped part's `#target=<name>` link (or an external `reqcoon` layer `Open` link) | `#target=<name>` opens the right-edge Target Detail Drawer (`WF-WOT-01` Step 4); `reqcoon` layer links open the matching project or workflow in `reqcoon` Cockpit | 3. Inspect / Target Drawer | `/` Target Detail Drawer or `reqcoon` Cockpit |

- **Recovery & edge branches:**
  - **Health layer error, stopped server, or `10s` timeout (`AbortController`):** Transitions the `Health` layer to `status: "unavailable"`, clears all prior badges (`entries: []`), and reports `"not available"` with the failure/timeout reason so stale green signs never mislead → pressing `r` / `Refresh` / `Retry` re-fetches `/api/map/layers/health?refresh=1` to rejoin Step 2.
  - **Unavailable `reqcoon` layer (unregistered, disabled, missing/non-loopback `uiUrl`, stopped, HTTP error, or `10s` timeout):** `GET /api/map/layers/requirements` and `/api/map/layers/workflows` return HTTP `503` with `status: "unavailable"` and `entries: []`, keeping `Health` unaffected while reporting `"not available"` with the explicit reason → toggling off/on or pressing `r` / `Refresh` retries.
  - **Malformed private overlay (`~/.config/cmoniq/map.json`):** Keeps the public interface map rendered and appends `· private map unreadable` in `#map-meta` without leaking private filenames or raw JSON content.
  - **Initial `GET /api/map` failure:** Replaces `#map-mount` with a single `.lc-explain-box.bad` (`role="alert"`, `System map unavailable`) and sets `#map-meta` to `Unavailable` → `Refresh` / `Retry` attempts reload to rejoin Step 1.
  - **Disallowed HTTP methods on map endpoints:** Non-`GET`/`HEAD` requests to `/api/map`, `/api/map/layers/health`, `/api/map/layers/requirements`, or `/api/map/layers/workflows` return `405` (`Allow: GET, HEAD`).

```mermaid
stateDiagram-v2
  [*] --> LoadingStructure: Mount #map-section (GET /api/map)
  LoadingStructure --> MapUnavailable: /api/map fails
  MapUnavailable --> LoadingStructure: Refresh / Retry
  LoadingStructure --> LayerLoading: Map rendered -> GET /api/map/layers/health
  LayerLoading --> LayerReady: 200 status=ready -> paint ✓ / ! / ×
  LayerLoading --> LayerUnavailable: Error / non-ready / 10s timeout -> "not available" [signs cleared]
  LayerReady --> LayerLoading: Refresh (r) -> ?refresh=1
  LayerReady --> LayerUnavailable: Poll fails or server stops -> "not available" [signs cleared]
  LayerUnavailable --> LayerLoading: Refresh / Retry / next poll
  LayerReady --> TargetDrawerWF01: Click part #target=<name> link
```
