# Changelog

All notable changes to `@cmoniq/cmoniq-wotter` are documented in this file.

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
