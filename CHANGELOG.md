# Changelog

All notable changes to `@cmoniq/cmoniq-wotter` are documented in this file.

## 0.9.1 - 2027-01-02

### Changed

- Added secondary-zone framing, glance-bar summaries, and refined above-the-fold layout in the Service Cockpit Web UI, and refreshed the bundled User Mode catalog.
- Unified control-plane plan refusal payloads across `wotter plan` and `wotter apply`.

### Fixed

- Ordered published package versions by full semver precedence so `wotter plan ... --newest` selects the newest stable version even when the registry holds prereleases.

### Documentation

- Clarified `wotter plan update` behavior in `docs/quickstart.md` and bundled `use-wotter` guidance: `<tool> update` and `<tool> doctor` run for every planned tool that provides them, while `wotter` itself skips a nested `wotter update` step under `wotter apply`'s single-flight lock.

## 0.9.0 - 2027-01-01

### Added

- Added read-only `--check` verification mode to the standalone bundled-assets builder (`build_user_assets.mjs --check`).

### Fixed

- Rewrote same-origin `Origin` headers to the upstream origin in the `*.localhost` Service Cockpit reverse proxy so proxied local tool UIs accept authenticated requests cleanly.
- Fixed UI layout jumps and status-digest glitches in the Service Cockpit.

### Documentation

- Updated `README.md` and `llms.txt` with tested-set pack pinning and shared live interface map companion info, and tightened documented user workflows (`WORKFLOWS.md`).

## 0.8.0 - 2026-12-31

### Added

- Automatically fall back to a user-owned npm prefix when the global npm prefix is read-only.
- Add an explicit `workspaceDepsMode` option for host-managed dependencies.

### Documentation

- Document the `workspaceDepsMode` option in the reference docs.

## 0.7.0 - 2026-12-31

### added

- update every planned tool with its doctor, plan the versions of the tested set, and wire the MCP server of wotter only when it is planned (SRQ-WOT-011, SRQ-WOT-012, SRQ-WOT-013)
- proxy opt-in reqcoon Requirements and Workflows layers on shared map (SRQ-WOT-006)
- own the stale mcp server diagnosis and guidance (SRQ-WOT-001)
- add wotter WORKFLOWS.md, DESIGN.md link, and proof tags (SRQ-WOT-001, SRQ-WOT-004, SRQ-WOT-006, SRQ-WOT-007)

### changed

- update interface map, packed integration check, and SRQ verification cells (SRQ-WOT-001, SRQ-WOT-003, SRQ-RIZ-040)
- cut over runtime to wotter-owned stale MCP guidance and remove old policy (SRQ-WOT-001, SRQ-RIZ-040, SRQ-RIZ-086)
- hide taskybara batch-pause widget when taskybara is unregistered (SRQ-WOT-006)

### fixed

- build the sensitive environment fixture at runtime so the public leak scan stays clean (SRQ-HRN-116, SRQ-WOT-001)

### Documentation

- document wotter stale MCP ownership, inter-poll clearing facts, and generic runtime routing (SRQ-WOT-001, SRQ-WOT-003, SRQ-RIZ-040)
- name the tested versions and the doctor of every planned tool in the docs (SRQ-WOT-011, SRQ-WOT-012, SRQ-WOT-013)
- document opt-in reqcoon map layer proxy routes in wotter reference (SRQ-WOT-006)
- record the stale mcp server decision, its silence cases and its build and process facts (SRQ-WOT-001)

## 0.6.0 - 2026-12-30

### Added

- Mount the `@cmoniq/cmoniq-map` System Map with a live health layer and optional local private overlay in the `wotter` web interface.
- Support an opt-in `uiHost` bind address in `wotter` while keeping loopback (`127.0.0.1`) as the default.
- Redesign Needs Attention triage cards with a `Create task` action (`POST /api/tasks`) and align `wotter` UI styles.

### Changed

- Require `@cmoniq/cmoniq-rizzler` `^0.8.0`.

### Fixed

- Align CLI `wotter update` health hysteresis with `wotter serve` and log `serve` lock skips at `INFO`.
- Report command health-check timeouts explicitly.

### Documentation

- Document the `wotter` System Map endpoints and private overlay, the opt-in `uiHost` setting, and Needs Attention triage cards (`POST /api/tasks`).

## 0.5.0 - 2026-12-29

### Added

- `wotter projects` lists the projects in which your agent sessions ran in the last 90 days. It reads only the directory and the time of each session.
- `wotter apply` names the next onboarding step and, for each IDE, how to activate the hooks in a running session.
- `wotter apply` shows the warnings of the tools that it runs, also when every step succeeded. In the JSON output they are in the field `warnings`.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.10.0`, `@cmoniq/cmoniq-ide-adapter` `^0.16.0`, and `@cmoniq/cmoniq-rizzler` `^0.7.0`.
- Move cockpit navigation links into the left brand switcher in the web UI.
- Share health-check probe results between serve cycles and the status UI to avoid duplicate checks.

### Fixed

- Adding a pack works when `rizzstructions` is already installed. Before, `wotter apply` reported a failure.
- Uninstalling a pack works when some of its tools are not installed. They are left out and named. If a registered tool no longer answers, `wotter` refuses before the first step and names the repair.
- `wotter status` no longer calls services and skills outdated right after an install.
- `wotter update` no longer fails while quotapus waits for its configuration.
- On Windows, `wotter apply` no longer reports a failure for a settings file that a tool changes by design, and subprocess `.cmd`/`.bat` shims now run through `@cmoniq/cmoniq-config`.
- `wotter doctor` names each outdated skill file.
- The systemd unit works with spaces in `PATH`, and wotter restarts itself without a long delay after an update.
- An open dashboard no longer repeats every health check.
- Honor disabled IDEs from `cmoniq-tools.json`, scope desktop-only UIs cleanly, and decouple `rizzstructions` restarts from hardcoded host assumptions.
- Invoke the freshly built workspace `rizzler` CLI during deck checks and compiles.

## 0.4.0 - 2026-12-28

### Added

- MCP and command line results carry a link (`uiLink`) to each target that needs attention. The web page opens that target from its address and has a compact view for IDE panes (`?embed=pane`).

### Changed

- `wotter` starts a service through the owner that the tools registry names. A service that a systemd user unit runs is started with `systemctl`, and the plan shows that command.
- `wotter init` keeps the recorded owner and page address of wotter, and `wotter serve` restarts itself through the recorded unit.
- A service target with a `unit` can name its `tool`. The unit in the tools registry then takes precedence.
- The open steps after an install of squirrelevant say that a new Claude Code session starts its service after a restart, and that every other IDE needs `squirrelevant serve` first.
- The description of the `wotter_apply` tool says that the approval was given when wotter was installed and its MCP server connected, and asks the agent to report every change and open step.
- The web page clears old content as soon as it loads something new, and the layout no longer jumps.

### Fixed

- On Windows, `wotter` starts `npm` and the tools, which are `.cmd` files there. Before, it could not plan an install or an update, could not uninstall, and reported installed tools as missing.

### Documentation

- List what an install may do, so that you can decide before you install.
- Say that wotter is optional, and show each step with and without it.

## 0.3.0 - 2026-12-28

### Fixed

- `wotter plan update` and a repeated `wotter plan install` work on a machine that is already set up. Before, both stopped at a tool that `rizzstructions` already governs.
- The `capacity` and `full` packs install. Every tool runs its own `init`, and a tool that needs its configuration first (such as `quotapus` without a provider key) is installed without its service; the output names the step that is left.
- `rizzstructions adopt wotter` is no longer refused: `wotter init` registers what `rizzstructions` needs to deliver the rules of `wotter`.
- A service counts as started only when it answers. A service that already runs is not started twice.
- Settings files that a tool changes by design are named in the plan and no longer fail `wotter apply` or `wotter uninstall`.
- `wotter serve` reports a health problem only after two failed checks in a row and gives remote services 5 seconds to answer.

### Changed

- `wotter plan install` and `wotter plan update` name the exact package versions they install, and the rollback of an update returns to the version found before.
- `wotter plan` lists the files it may change. `wotter apply` lists what is left for you to do, and a failed `wotter apply` prints the commands that undo it.
- The local web interface groups the inventory, shows decisions that need attention with their directions, and keeps the status fresh while it is open.

### Added

- Short local addresses: `wotter serve` offers the web interfaces of your tools as `http://<tool>.localhost`.

### Documentation

- The guides describe services, settings changes, the steps left after an install, and the short local addresses.

## 0.2.1 - 2026-12-28

### Changed

- Rework the Service Cockpit UI into an attention-first cockpit with a Quick Overview summary strip, compact launchers with brandmarks/icons, a quiet inventory, a target detail drawer, chip counts, a leaner top bar, flattened cards, folded current SHA hashes, and stacked narrow-viewport (`375px`) tables.
- Standardize lowercase tool labels across UI and configuration docs, document cross-platform lockfile behavior in the bundled skill, and require `@cmoniq/cmoniq-ide-adapter` `^0.14.0` and `@cmoniq/cmoniq-rizzler` `^0.5.0`.

### Documentation

- Align the technical reference with live Service Cockpit routes, the MCP schema, and workstation service management.

## 0.2.0 - 2026-12-27

### Added

- Derive and inspect `mcp-server` targets automatically in zero-config User Mode for enabled MCP-capable Cmoniq CLIs (`rattorney`, `rizzstructions`, `reqcoon`, `converseal`, `wotter`) without requiring `repoRoot`.
- Emit detached `start-daemon` control-plane steps for every planned daemon-backed tool (`rizzstructions serve`, `squirrelevant serve`, `quotapus serve`) and symmetric uninstall plans (`<tool> uninstall` when supported followed by `npm uninstall -g`, preserving local data directories).
- Add per-command CLI help (`wotter help <command>` and `wotter <command> --help`) and `glama.json` server verification metadata alongside `server.json` (`io.github.cmoniq/wotter`).
- Require `@cmoniq/cmoniq-config@^0.8.0` for validated loopback Service Cockpit UI discovery and launch helpers.

### Fixed

- Supervise User Mode daemon services detached instead of blocking on foreground `serve` commands, and probe `rizzstructions` dynamically via `service.json` and `GET /healthz`.
- Fail loudly on malformed `cmoniq-tools.json` in User Mode, verify `observed === desiredVersion` after global npm updates to detect shadowed binaries on `PATH`, and fall back to the atomic lockfile when Linux `flock` is unavailable.
- Support zero-config User Mode cleanly in `wotter doctor`, `wotter check`, and MCP `wotter_status({ includeDoctor: true })` while continuing to refuse missing explicit `--config` files.
- Expand `${HOME}`, `${REPO_ROOT}`, and `~` in `fallbackRestartCommand`, preserve fallback state across post-restart build failures, clear stale fallback state on manual recovery, and forward `env` and `inspectDeps` in the Service Cockpit server and `wotter update`.
- Refuse repeated `--ide` flags on single-IDE subcommands, `--purge` with pack uninstall, `--ide` with bare self-uninstall, extra arguments on `--version`, and `--wire-mcp` / `--approve-settings` when no planned tool supports IDE CLI wiring.
- Capture editor SHA-256 baselines for OpenCode (`OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME`), Codex (`config.toml`), and Antigravity (`mcp_config.json`), lock before validating plans, persist `consumed: true` atomically before step 1, skip baseline checks only when `ide-settings-approve` executed, and walk parent directories in `wotter mcp` version lookup.
- Guard direct-entry CLI detection in `src/cli.ts` so programmatic ESM imports (`import("@cmoniq/cmoniq-wotter")`) succeed even when `process.argv[1]` is not a file path on disk.

## 0.1.0 - 2026-12-27

### Added

- Dual-mode local control plane and updater runnable as `wotter` or `cmoniq` on Linux, macOS, and Windows (Node.js >= 22).
- Zero-config User Mode deriving `npm-package`, `skills-rizzplay`, `ide-plugin-slot`, and daemon `service` targets automatically from `~/.config/cmoniq/cmoniq-tools.json` and the bundled Cmoniq pack catalog without requiring a repository checkout or `systemd`.
- Control-plane CLI commands (`discover`, `plan`, `apply`, `install`, `uninstall <pack|tool>`, and `toggle`) with strict allowlisting over published `@cmoniq/cmoniq-*` packs, read-only preflight checks (Node.js, writable npm prefix, editor settings SHA-256 baseline), 15-minute TTL plans with `planId` and `planHash` verification, and one-shot consumption.
- Five-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`wotter mcp`, manifest `server.json` as `io.github.cmoniq/wotter`, *"Cmoniq Manager (`wotter`)"*) exposing `wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, and `wotter_toggle` with explicit `planId` + `planHash` confirmation and zero destructive purge/force tools.
- Workstation Mode supporting declarative `config.json` monitoring and dependency-ordered updates across `package-build`, `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, `service`, `mcp-server`, and read-only `health-check` targets, cross-platform single-flight locking, busy service deferral, optional `reqcoon` `--versions` reporting, and the strictly read-only loopback Service Cockpit Web UI (`wotter serve`).
- Standard Cmoniq lifecycle commands (`init`, `doctor`, `uninstall`, `check`, `--version`), compiled `use-wotter` skill and rizzplay, and Apache-2.0 public documentation kit.
