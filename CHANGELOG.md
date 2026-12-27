# Changelog

All notable changes to `@cmoniq/cmoniq-wotter` are documented in this file.

## 0.1.0 - 2026-12-27

### Added

- Dual-mode local control plane and updater runnable as `wotter` or `cmoniq` on Linux, macOS, and Windows (Node.js >= 22).
- Zero-config User Mode deriving `npm-package`, `skills-rizzplay`, `ide-plugin-slot`, and daemon `service` targets automatically from `~/.config/cmoniq/cmoniq-tools.json` and the bundled Cmoniq pack catalog without requiring a repository checkout or `systemd`.
- Control-plane CLI commands (`discover`, `plan`, `apply`, `install`, `uninstall <pack|tool>`, and `toggle`) with strict allowlisting over published `@cmoniq/cmoniq-*` packs, read-only preflight checks (Node.js, writable npm prefix, editor settings SHA-256 baseline), 15-minute TTL plans with `planId` and `planHash` verification, and one-shot consumption.
- Five-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`wotter mcp`, manifest `server.json` as `io.github.cmoniq/wotter`, *"Cmoniq Manager (`wotter`)"*) exposing `wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, and `wotter_toggle` with explicit `planId` + `planHash` confirmation and zero destructive purge/force tools.
- Workstation Mode supporting declarative `config.json` monitoring and dependency-ordered updates across `package-build`, `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, `service`, `mcp-server`, and read-only `health-check` targets, cross-platform single-flight locking, busy service deferral, optional `reqcoon` `--versions` reporting, and the strictly read-only loopback Service Cockpit Web UI (`wotter serve`).
- Standard Cmoniq lifecycle commands (`init`, `doctor`, `uninstall`, `check`, `--version`), compiled `use-wotter` skill and rizzplay, and Apache-2.0 public documentation kit.
