---
name: "use-wotter"
description: "Discovers, plans, installs, updates, and monitors local Cmoniq packs and workstation services via wotter (and its cmoniq alias). Use when installing or updating Cmoniq packs, checking outdated builds, npm packages, IDE plugin slots, skills, or services, or refreshing services safely. Not for landing branches or editing IDE user settings directly."
license: "Apache-2.0"
---

# Using `wotter`

## What `wotter` manages

`wotter` (also callable as `cmoniq`) is the dual-mode local control plane and version updater for Cmoniq tools and workstation services:

- **User Mode (zero-config default):** When no workstation `repoRoot` config is configured, `wotter` discovers Cmoniq packs (`discover`), generates auditable `planId` + `planHash` install/update/uninstall plans (`plan` / `apply`), toggles per-IDE tool enablement (`toggle`), exposes a 5-tool stdio MCP server (`wotter mcp`), and tracks installed `npm-package`, `skills-rizzplay`, `ide-plugin-slot`, and daemon `service` targets from `~/.config/cmoniq/cmoniq-tools.json`.
- **Workstation Mode (`config.json` with `repoRoot`):** Monitors and updates seven target kinds (`package-build`, `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, `service`, `mcp-server`, and read-only `health-check` probes over HTTP(S), commands, or local systemd user units/timers) in dependency order.
- **Configuration & state:** Optional `~/.config/wotter/config.json`; runtime state, lock, and plans live under `$XDG_STATE_HOME/wotter/` (`state.json`, `update.lock`, `plans/`).

## Commands and exit codes

| Command | Purpose |
|---|---|
| `wotter discover [problem] [--json]` | Read-only pack and CLI matching from the bundled Cmoniq catalog (installs nothing). |
| `wotter plan <install\|update\|uninstall> [pack\|tool...] [--ide <name>] [--wire-mcp] [--approve-settings] [--newest] [--json]` | Run read-only preflight checks (Node.js, npm prefix, editor settings SHA-256 baseline) and save a 15-minute TTL plan with deterministic `planId` and `planHash`; the plan names exact package versions (of the tested set, or the newest published ones with `--newest`), `touchedPaths`, and `nextSteps`. An update plan runs `<tool> update` and then `<tool> doctor` where the tool has them. |
| `wotter apply <planId> [--hash <planHash>] [--json]` | Verify and execute only the allowlisted steps recorded in an unexpired, unconsumed plan, then verify health and editor-settings preservation; `nextSteps` names what is left for the developer, and `warnings` what the tools warned about. |
| `wotter install <pack\|tool...> [--yes] [--ide <name>] [--wire-mcp] [--approve-settings] [--newest] [--json]` | Shorthand for `plan install` (and `apply` when `--yes` is passed). |
| `wotter toggle <enable\|disable> [--ide <name>] [<tool>] [--json]` | Atomically toggle Cmoniq tool enablement in `~/.config/cmoniq/cmoniq-tools.json`. |
| `wotter projects [--json]` | List the projects in which agent sessions ran in the last 90 days, with the number of sessions and the day of the last one; takes only the directory and the time from the session stores. The paths can hold the names of customers: ask the developer before you run it. |
| `wotter mcp [--config <path>]` | Start the 5-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, `wotter_toggle`). |
| `wotter init [--config <path>] [--yes] [--force] [--ide <name>] [--json]` | Preview setup without `--yes`; with `--yes`, write starter `~/.config/wotter/config.json`, register `wotter` in the Cmoniq tools registry, and install bundled skills. |
| `wotter status [--versions] [--check-updates] [--json] [<target>...]` | Read-only check comparing desired vs observed identity for matching wotter targets (`current`, `outdated`, `stale`, `deferred`, `failed`, `unknown`). |
| `wotter update [--json] [--force] [--wait] [<target>...]` | Acquire the single-flight lock (waiting when `--wait` is passed) and update outdated targets in dependency order. |
| `wotter doctor [--config <path>] [--ide <name>] [--json]` | Read-only health check across configuration, Cmoniq tools registry entry, bundled skills, and local target state (exits `1` if any check fails). |
| `wotter uninstall [pack\|tool...] [--yes] [--config <path>] [--purge] [--json]` | Uninstall a Cmoniq pack/tool (with positional targets), or remove wotter's bundled skills and registry entry while preserving `config.json` unless `--purge` is passed. |
| `wotter check [--config <path>] [--json]` | Validate configuration syntax, keys, `repoRoot` readability, probe definitions, and acyclic target dependencies without mutating anything. |
| `wotter map check [--json]` | Show the state of the personal map extension and every connection check result; exits `1` when the extension is `invalid` or at least one result is `wrong`, `0` otherwise. |
| `wotter serve [--config <path>]` | Run `wotter update` periodically at `pollIntervalSeconds` (default `60`s) and serve the loopback Service Cockpit & status Web UI on `http://127.0.0.1:<uiPort>` (default `4176`, `0` disables; read-only status routes plus scoped `POST /api/tasks` to create `rattorney` investigation tasks). |

- **Exit codes:** `0` succeeded, `1` target failure, refused plan/apply, or active single-flight lock, `2` unknown command, flag, or unallowlisted target (loud refusal with nearest valid match).

> [!NOTE]
>
> **Act on drift reported by wotter status**: wotter status never mutates anything: run wotter update for outdated targets, fix the inline failure reason before retrying failed targets, and leave deferred busy services for idle retry.

## Dependency order and safety invariants

`wotter update` enforces five invariants:

1. **Phase and dependency order** — A named update includes its transitive prerequisites. With named wotter targets, `--force` applies only to those names. `package-build` targets compile and stamp first (when `workspaceDepsMode` is `"offline-install"` or omitted, refreshing workspace dependencies in place via `npm install --offline --no-audit --no-fund --no-package-lock` when `package.json` or `package-lock.json` changed; when `workspaceDepsMode` is `"external"`, never invoking `npm install`, failing loudly when `node_modules` is absent in `repoRoot`, and compiling outdated packages directly against host-managed dependencies) -> `ide-plugin-slot` and `skills-rizzplay` sync next -> `service` targets start (`required: true`) or refresh with pre-checks, health checks, and loaded-PID build-identity verification -> `mcp-server` (read-only stale-process reporting to `rizzstructions`) and `health-check` targets probe read-only last (command and systemd-unit probes run sequentially).
2. **Single-flight lock** — Linux `flock` (and an atomic exclusive lockfile with stale-PID recovery on macOS and Windows) protects the state directory. A concurrent update exits `1` unless `--wait` is passed to wait for the active updater to finish.
3. **Failure handling** — A failed local prerequisite blocks dependent targets while independent targets still update; remote `health-check` failures never block local updates. A matching PID stamp alone cannot clear a failed health check. In `wotter serve`, unchanged build/optional failures stay suppressed until sources change or `wotter update --force <target>` runs, while `required: true` services retry automatically on bounded exponential backoff (`2`m to `30`m cap) without duplicating identical failure logs.
4. **Busy deferral** — If a running service reports active work, `wotter` records it in `pending-refresh.json` and reports `deferred` without forcing a restart.
5. **Self-restart** — When `wotter.service` updates `pkg-wotter` on disk, `wotter serve` releases its lock and schedules an external `systemd-run --user --on-active=1s systemctl --user restart wotter.service` restart (or the unit that `tools.wotter.serviceOwner` names).

> [!IMPORTANT]
>
> **Recover cleanly when wotter update fails or hits the single-flight lock**: Upstream failures leave dependent targets untouched and wotter serve skips retrying unchanged failing identities; fix the upstream cause first and rerun wotter update, or wait if the single-flight lock is held.

> [!NOTE]
>
> **Respect busy service deferral after wotter update**: A deferred service has active work in flight and is already queued in pending-refresh.json; do not force-restart it manually while busy.

> [!IMPORTANT]
>
> **Use wotter update instead of raw service restarts or reloads**: Do not restart, stop, or reload managed services or OpenCode manually: run wotter update <target> so pre-checks, busy deferral, health checks, and loaded build-identity verification all run.

> [!WARNING]
>
> **Verify plan and scope before mutating wotter control-plane state**: Before wotter apply, toggle, or uninstall: inspect the generated plan and --hash, confirm target/IDE scope, never pass --purge without explicit approval, and work through nextSteps afterwards: run what says "run now", tell the developer the rest and every entry of warnings.
