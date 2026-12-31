<!-- generated: public-kit.docs-breadcrumb -->
<p align="left">
  <img src="../assets/icon.svg" alt="wotter" width="28" height="28" align="absmiddle" />
  &nbsp;&nbsp;
  <a href="../README.md">README</a> &nbsp;/&nbsp; <a href="quickstart.md">Quickstart</a> &nbsp;/&nbsp; <strong>Technical Reference</strong> &nbsp;/&nbsp; <a href="../llms.txt"><code>llms.txt</code></a>
</p>
<!-- /generated -->

# wotter Technical Reference

Complete CLI commands, flags, exit codes, User Mode and Workstation Mode configuration, 5-tool stdio MCP protocol, Service Cockpit HTTP surface, and TypeScript library exports for `@cmoniq/cmoniq-wotter`.

<!-- generated: public-kit.reference-jump -->
> **Jump to:** [CLI Commands](#cli-commands) · [Operating Modes & Configuration](#operating-modes--configuration) · [Plan, Apply & Single-Flight Locking](#plan-apply--single-flight-locking) · [Projects With Agent Sessions (wotter projects)](#projects-with-agent-sessions-wotter-projects) · [5-Tool Stdio MCP Server (wotter mcp)](#5-tool-stdio-mcp-server-wotter-mcp) · [Service Cockpit Web UI (wotter serve)](#service-cockpit-web-ui-wotter-serve) · [Bundled Skill & Rizzdeck](#bundled-skill--rizzdeck) · [TypeScript Library API](#typescript-library-api)
<!-- /generated -->

---

## CLI Commands

Both `wotter` and `cmoniq` invoke the same CLI entry point.

```text
wotter <command> [options]
```

| Command | Positional args | Specific flags | Description |
| :--- | :--- | :--- | :--- |
| `discover` | `[problem]` | `--json` | Match an optional problem description against the bundled Cmoniq pack catalog read-only |
| `plan` | `<install\|update\|uninstall> [pack\|tool...]` | `--ide`, `--wire-mcp`, `--approve-settings`, `--newest`, `--json` | Run read-only preflight checks and save a 15-minute TTL plan with deterministic `planId` and `planHash`; the plan names the versions of the tested set (`--newest` names the newest published versions) |
| `apply` | `<planId>` | `--hash`, `--json` | Verify `planId` (and `--hash` when provided) and run only the allowlisted steps recorded in the plan |
| `install` | `<pack\|tool...>` | `--yes`, `--ide`, `--wire-mcp`, `--approve-settings`, `--newest`, `--json` | Shorthand for `plan install` (applies immediately when `--yes` is passed) |
| `toggle` | `<enable\|disable> [<tool>]` | `--ide`, `--json` | Atomically enable or disable Cmoniq tools globally or per IDE in `cmoniq-tools.json` |
| `projects` | — | `--json` | List the [projects](#projects-with-agent-sessions-wotter-projects) in which agent sessions ran in the last 90 days |
| `mcp` | — | `--config` | Start the 5-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`io.github.cmoniq/wotter`) |
| `init` | — | `--config`, `--yes`, `--force`, `--ide`, `--json` | Preview setup without `--yes`; with `--yes`, write User Mode `config.json`, register `wotter`, and install bundled skills |
| `status` | `[<target>...]` | `--versions`, `--check-updates`, `--config`, `--json` | Read-only inspection comparing desired vs observed identity across matching targets |
| `update` | `[<target>...]` | `--config`, `--force`, `--wait`, `--json` | Acquire the single-flight lock and update outdated local targets in dependency order |
| `doctor` | — | `--config`, `--ide`, `--json` | Read-only diagnostic check across config, tools registry, bundled skills, and local targets |
| `uninstall` | `[pack\|tool...]` | `--yes`, `--ide`, `--config`, `--purge`, `--json` | Preview removal of a Cmoniq pack/tool when positionals are passed (add `--yes` to execute), or directly remove wotter's skills and registry entry when called with no positionals (`--purge` also deletes `config.json`). Tools of the pack that are not installed are left out and named; a tool that is registered but whose command does not answer refuses the uninstall before the first step |
| `check` | — | `--config`, `--json` | Strictly validate configuration keys, value types, probes, and acyclic dependencies without mutating disk |
| `map check` | — | `--json` | Report the state of the personal map extension and every connection check result; exits `1` on `invalid` extension or any `wrong` connection, `0` otherwise |
| `serve` | — | `--config` | Run periodic `wotter update` cycles (including cyclic map checks marking `wrong`, `not-installed`, and `not-checkable` connections on the map) and serve the loopback Service Cockpit Web UI (read-only status routes plus `POST /api/tasks` to file `rattorney` investigation tasks) |
| `help` | — | — | Print usage text and exit `0` |

### Options

Every command accepts `-h` / `--help`, and `wotter --version` prints the installed package version. Unknown commands, flags, or target filters exit `2` with the received value, nearest valid option, and recovery command.

| Flag | Commands | Value | Default / Behaviour |
| :--- | :--- | :--- | :--- |
| `--config <path>` | `status`, `update`, `serve`, `check`, `init`, `doctor`, `uninstall`, `mcp` | File path | `~/.config/wotter/config.json` (User Mode when absent and not passed explicitly) |
| `--ide <name>` | `plan`, `install`, `uninstall`, `toggle`, `init`, `doctor` | `opencode`, `claude-code`, `antigravity`, `codex` | All detected IDEs on the machine |
| `--wire-mcp` | `plan`, `install` | Boolean | Off; adds opt-in `<tool> ide mcp wire` steps for MCP-capable tools |
| `--approve-settings` | `plan`, `install` | Boolean | Off; adds opt-in `<tool> ide settings approve` steps |
| `--newest` | `plan`, `install` | Boolean | Off; the plan names the newest published versions instead of the versions of the tested set |
| `--hash <planHash>` | `apply` | Hex string | Verifies the persisted plan's SHA-256 content hash before execution |
| `--yes` | `init`, `install`, `uninstall` | Boolean | Required to mutate disk instead of previewing for `init`, `install`, and `uninstall <pack\|tool...>` (self-uninstall `wotter uninstall` without targets runs directly and preserves `config.json` unless `--purge` is passed) |
| `--force` | `init`, `update` | Boolean | Overwrite existing `config.json` (`init`) or retry current/failed targets (`update`) |
| `--wait` | `update` | Boolean | Wait up to the lock budget when another `wotter update` holds the single-flight lock |
| `--purge` | `uninstall` | Boolean | Also remove `config.json` when uninstalling `wotter` itself |
| `--versions` | `status` | Boolean | Query `reqcoon report --json` (8s timeout) to annotate matching targets with system version ID, optional name, and checkout alignment |
| `--check-updates` | `status` | Boolean | Query npm registry metadata for `npm-package` targets to report available updates |
| `--json` | Most commands | Boolean | Emit structured JSON on `stdout` (diagnostics and refusals go to `stderr`) |

### Exit Codes

| Exit code | Meaning |
| :--- | :--- |
| `0` | Success — result written to `stdout` |
| `1` | Runtime failure, refused plan/apply, unhealthy `doctor`, target update failure, or active single-flight lock |
| `2` | Invalid CLI usage (unknown subcommand, unknown flag, unknown target filter, or unallowlisted pack/tool) |

---

## Operating Modes & Configuration

`wotter` operates in two modes without changing commands:

1. **User Mode (default when `~/.config/wotter/config.json` is absent or sets `"mode": "user"` with `"targets": []`):**
   - Requires no `repoRoot` and no `systemd`; works on Linux, macOS, and Windows.
   - Derives `npm-package`, `skills-rizzplay`, `ide-plugin-slot`, daemon `service`, optional web-UI `health-check` (reporting unreachable web UIs as `unknown` without failing exit code), and `mcp-server` targets directly from `~/.config/cmoniq/cmoniq-tools.json` (overridable via `$CMONIQ_TOOLS_FILE`) and the build-time bundled catalog (`dist/assets/catalog.json`).
2. **Workstation Mode (declarative `config.json` with `repoRoot` and explicit `targets`):**
   - Monitors and updates all seven target kinds: `package-build`, `npm-package`, `ide-plugin-slot`, `skills-rizzplay`, `service`, `mcp-server`, and `health-check`.
   - Unknown keys, unreadable `repoRoot`, incomplete health/busy checks, or cyclic `dependsOn` graphs are refused before mutating any target.

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `mode` | inferred | `"user"` (zero-config or user-managed targets) or `"workstation"` (repository-backed targets) |
| `workspaceDepsMode` | `"offline-install"` | How `package-build` targets handle workspace dependency refreshes: `"offline-install"` runs `npm install --offline --no-audit --no-fund --no-package-lock` in `repoRoot` when `package.json` or `package-lock.json` changes; `"external"` declares host-managed dependencies (never runs `npm install`, fails with `external workspace dependency refresh required` if `node_modules` is absent in `repoRoot`, skips deps-only rebuilds of already-`current` targets, and compiles outdated targets directly) |
| `repoRoot` | required in Workstation Mode | Readable repository checkout path (`${REPO_ROOT}`, `${HOME}`, and `~` supported) |
| `pollIntervalSeconds` | `60` | Positive integer interval between `wotter serve` cycles |
| `uiPort` | `4176` | Loopback (`127.0.0.1`) port for the Service Cockpit Web UI (`0` disables) |
| `uiHost` | `127.0.0.1` | Optional bind IP literal or `localhost` for the Service Cockpit Web UI (e.g. `0.0.0.0` inside a container behind a host `127.0.0.1` port publish) |
| `proxyPort` | `80` in `serve` | Optional loopback port for the built-in `*.localhost` pretty-URL host router (`0` disables; fails open to `uiPort` if port 80 is privileged or occupied) |
| `stateDir` | `$XDG_STATE_HOME/wotter` | Directory for `state.json`, `update.lock`, and persisted `plans/` |
| `pendingRefreshFile` | `$XDG_STATE_HOME/taskybara/pending-refresh.json` | Marker file recording busy-deferred service refreshes |
| `targets` | `[]` in User Mode; required non-empty in Workstation Mode | Managed target definitions (`name`, `kind`, optional `dependsOn`, optional `includedOnHosts` / `excludedOnHosts`, and kind-specific fields) |

---

## Plan, Apply & Single-Flight Locking

- **Allowlist enforcement:** `wotter plan` accepts only packs (`core`, `alignment`, `capacity`, `diagnosis`, `full`) and published free `@cmoniq/cmoniq-*` CLIs from the bundled catalog. Preview-only and arbitrary third-party packages are refused with exit code `2`.
- **Plan persistence & verification:** Plans expire after 15 minutes (`TTL`), are stored under `<stateDir>/plans/<planId>.json`, carry a deterministic SHA-256 `planHash`, and are marked consumed after `apply` so replays are refused with zero side effects.
- **Steps of an install or update:** one `npm install -g` with exact versions, `<tool> init --yes --json`, `rizzstructions adopt` for every tool that `rizzstructions` does not govern yet, and the start of each service. A repeated install and an update therefore run on a machine that is already set up.
- **Services:** A service counts as started only when it answers at its health address within 10 seconds. A service that already answers is not started twice. When the tools registry names a systemd user unit as the `serviceOwner` of a tool, `wotter` asks that unit with `systemctl --user` to start or restart the service, and neither starts nor stops the process itself. In `config.json`, a `service` target with a `unit` can set `tool` (and `ownerField`: `serviceOwner` or `uiServiceOwner`) to follow the recorded unit; its own `unit` applies while the registry records none. A tool whose `<tool> check` refuses its configuration (such as `quotapus` without a provider key) is installed without its service and its functional checks.
- **What is left to do:** `nextSteps` in the plan and in the result of `apply` (and `Afterwards:` / `Still to do or to know:` in the text output) lists missing configuration, services that keep an old version, services that still run after an uninstall, and the tools an uninstall left out because they are not installed. The result of `apply` starts with the entries that the `init` of a tool prints in its own field `nextSteps`. An entry with the scope `project`, such as `rizzstructions onboard`, is named with the project of the current directory; for all other projects the line names `wotter projects`.
- **Warnings:** `warnings` in the result of `apply` (and `Warnings:` in the text output) lists each `WARNING:` that a tool wrote on stderr while its command succeeded, with the name of the tool. A warning does not make `apply` fail.
- **Reload:** `reloadInstructions` in the result of `apply` names, for each IDE that the plan reached, the step that activates the hooks in a running session, such as `/reload-plugins` in Claude Code.
- **Failure:** `apply` stops at the first failed step, rolls nothing back and prints the rollback commands. The rollback of an update reinstalls the version found before the plan.
- **Editor-settings preservation:** Preflight hashes existing editor settings files (workspace `.claude/settings.json`, `~/.claude/settings.json`, `~/.config/opencode/opencode.json` or `$OPENCODE_CONFIG_DIR/opencode.json`, `~/.codex/config.toml` or `$CODEX_HOME/config.toml`, and `~/.gemini/config/mcp_config.json`) and post-apply verification checks that they are unchanged. Settings files that a planned tool changes by design (`expectedSettingsChanges`, today only for `squirrelevant`) are listed in `touchedPaths` and skipped by the check.
- **Single-flight locking:** Uses `flock` on Linux and an atomic exclusive lockfile with stale-PID recovery on macOS and Windows.

---

## Projects With Agent Sessions (`wotter projects`)

`wotter projects` lists every project in which an agent session ran in the last 90 days, with the number of sessions and the day of the last one. Sessions of subagents are not counted.

- **What counts as a project:** the root of the git repository that contains the directory of the session. For a linked worktree it is the root of the main repository, and without a git repository the directory itself. The home directory, temporary directories, removed directories and folders that only hold projects are left out.
- **What is read:** only the working directory and the time of a session. No prompt, answer or title leaves a session store, and no session is changed.

| IDE | Session store |
| :--- | :--- |
| Claude Code | `~/.claude/projects/` |
| Codex | `sessions/` and `archived_sessions/` in `~/.codex/` or `$CODEX_HOME` |
| OpenCode | `opencode/opencode.db` in `~/.local/share/` or `$XDG_DATA_HOME` |
| Antigravity | `conversation_summaries.db` in the `antigravity*` folders of `~/.gemini/` |

With `--json`, the field `projects` holds one entry per project, the latest session first:

```json
{
  "command": "projects",
  "days": 90,
  "projects": [{ "path": "/home/you/shop", "sessions": 12, "lastSession": "2026-12-05" }],
  "unreadableStores": []
}
```

A session store that cannot be read is named in `unreadableStores` and as a warning on `stderr`. The exit code stays `0`, and the projects of that IDE can be missing in the list.

---

## 5-Tool Stdio MCP Server (`wotter mcp`)

`wotter mcp` speaks strictly newline-delimited JSON-RPC 2.0 over stdio (`server.json`: `io.github.cmoniq/wotter`, title `"Cmoniq Manager (wotter)"`) and exposes exactly five tools:

| MCP tool | Annotations | Behaviour |
| :--- | :--- | :--- |
| `wotter_discover` | `readOnlyHint: true`, `idempotentHint: true` | Match an optional problem to free Cmoniq packs and published CLIs |
| `wotter_status` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` | Inspect desired vs observed state across managed targets (optional `checkUpdates` queries npm registry metadata read-only; optional `includeDoctor` includes `wotter doctor` diagnostics) |
| `wotter_plan` | `readOnlyHint: true` | Run preflight checks and return a 15-minute `planId`, `planHash`, steps, `touchedPaths`, `nextSteps`, and rollback commands |
| `wotter_apply` | `destructiveHint: false`, `openWorldHint: true` | Execute a previously generated plan — requires both `planId` and matching `planHash`; returns step results, checks, `warnings`, and `nextSteps` |
| `wotter_toggle` | `destructiveHint: false`, `idempotentHint: true` | Atomically enable or disable Cmoniq tools globally or per IDE in `cmoniq-tools.json` |

Destructive `--purge` and `--force` operations are never exposed over MCP, and `wotter mcp` never proxies or duplicates tool-specific MCP servers (`rattorney`, `rizzstructions`, `reqcoon`).

---

## Service Cockpit Web UI (`wotter serve`)

When `uiPort > 0`, `wotter serve` binds strictly to `127.0.0.1:<uiPort>` (failing open without aborting scheduled updates if the port is occupied) and registers its UI entry (`uiUrl`, `uiLabel`, `uiHealthPath: "/healthz"`, with `ephemeral: true` on non-default ports) in `cmoniq-tools.json` on startup:

- `GET /` — Single-page HTML Service Cockpit styled from build-time bundled design tokens featuring the attention-first `Needs Attention` split triage cards (`Create task`, optional `Open UI`, `Details`), compact `Workspace Launchers` (local dev cockpits + folded board/online apps), embedded `System Map` (`@cmoniq/cmoniq-map`) with wotter's live health layer, live sibling cockpit switcher, collapsed `Healthy Inventory` fold-cards, slide-over target detail drawer (holding remediation notes and copyable CLI fix commands on demand), and `taskybara` pause status (zero target/service/registry mutating controls).
- `GET /healthz` — Lightweight JSON liveness check (`{ "ok": true, "service": "wotter" }`) without running target probes.
- `GET /api/cockpits` — Live read-only discovery of running sibling Cmoniq cockpits registered in `cmoniq-tools.json` (pass `?refresh=1` to bypass the discovery cache).
- `GET /api/status` — JSON status across all targets and `taskybara` tools-registry pause state (pass `?refresh=1` to bypass any short snapshot cache and force a live probe).
- `GET /api/map` — Immediate JSON map document composing `@cmoniq/cmoniq-map`'s public connections with an optional local private overlay from `~/.config/cmoniq/map.json` (overridable via `$CMONIQ_MAP_FILE`, never logged), filtered to installed Cmoniq tools plus neutral and custom private parts; responds without waiting for health probes.
- `GET /api/map/layers/health` — Live `Health` layer snapshot mapping `wotter status` target states (`ok`, `attention`, `failed`) onto visible map parts, leaving untargeted parts unmarked, and returning HTTP `503` with `status: "unavailable"` and empty entries whenever the layer fails or is unavailable (pass `?refresh=1` to force a fresh probe).
- `GET /api/map/layers/requirements` and `GET /api/map/layers/workflows` — Opt-in loopback proxy routes (off by default in the UI, loaded lazily on toggle) forwarding to `tools.reqcoon.uiUrl` from `cmoniq-tools.json` (`?refresh=1` forwarded when requested), returning HTTP `503` with `status: "unavailable"` and empty entries whenever `reqcoon` is absent, disabled, unreachable, timed out, or reports non-ready.
- `GET /assets/cmoniq-map/<file>.js` — Strictly allowlisted browser ESM modules served directly from the installed `@cmoniq/cmoniq-map` package.
- `POST /api/tasks` — Scoped loopback action accepting `{ "targetName": "<name>" }` for a non-current target (`400`/`404`/`409` on invalid, unknown, or already-`current` targets), invoking `rattorney task create` on `PATH` to open an investigation, fix, and double-loop evaluation task (`201` with `{ task }`, `502` on `rattorney` failure) without mutating any wotter target, local service, or `cmoniq-tools.json`. Any non-`POST` method on `/api/tasks` returns HTTP `405` with `Allow: POST`.
- Any method other than `GET` or `HEAD` on all other `wotter` routes (`127.0.0.1:<uiPort>`, `localhost`, `wotter.localhost`) returns HTTP `405` with `Allow: GET, HEAD`.
- **Built-in `*.localhost` pretty URLs:** `wotter serve` also routes RFC 6761 `<tool>.localhost` subdomains strictly to registered loopback Cmoniq UIs (from `config.targets` and `cmoniq-tools.json`) with zero external reverse proxy or `/etc/hosts` edits. It attempts loopback port `80` (`proxyPort`) fail-open for zero-port URLs (`http://wotter.localhost/`, `http://reqcoon.localhost/`, `http://rattorney.localhost/`, `http://rizzstructions.localhost/`, `http://tracehound.localhost/`) and falls back cleanly to `http://<tool>.localhost:<uiPort>/` when port `80` is privileged or occupied, advertising its active `uiProxyUrl` in `cmoniq-tools.json` so sibling `Cockpits` switchers use pretty URLs automatically.

---

## Bundled Skill & Rizzdeck

`skills/use-wotter/SKILL.md` and `rizzplay/wotter.json` are compiled from `rizzdeck/` via `@cmoniq/cmoniq-rizzler`. `wotter init --yes` registers the push function with which `rizzstructions` refreshes `rizzplay/wotter.json`, and installs the bundled skill for detected IDEs (deferring to `rizzstructions` when `rizzstructions` manages an IDE).

---

## TypeScript Library API

Importing `@cmoniq/cmoniq-wotter` exports the domain and control-plane modules:

- **Control plane & catalog:** `loadBundledCatalog`, `discoverCmoniq`, `resolveCatalogTargets`, `createControlPlanePlan`, `applyControlPlanePlan`, `runControlPlaneToggle`
- **MCP server:** `WOTTER_MCP_TOOLS`, `handleWotterMcpMessage`, `handleWotterMcpLine`, `runWotterMcpStdio`
- **Configuration & modes:** `loadConfig`, `sortTargets`, `buildUserModeConfig`, `resolveWotterConfig`, `defaultConfigPath`
- **Inspection & updates:** `inspectTargets`, `inspectNpmPackageTarget`, `updateNpmPackageTarget`, `updateTargets`, `serveLoop`, `acquireAtomicFileLock`
- **Stale MCP server guidance & recovery:** `diagnoseStaleMcpServers`, `revalidateStaleMcpServer`, `renderStaleMcpGuidance`, `publishStaleMcpServers`, `publishStaleMcpDiagnosis`, `startStaleMcpRecoveryWatcher` (see [Stale MCP Server Diagnosis and Guidance](./stale-mcp-guidance.md))
- **Lifecycle & CLI:** `runWotterInit`, `runWotterDoctor`, `runWotterUninstall`, `parseCliArgs`, `runCli`

<!-- generated: public-kit.docs-footer -->
---

<p align="center">
  <a href="quickstart.md">&larr; Back to Quickstart</a> &nbsp;&middot;&nbsp; <a href="../README.md">README</a>
  <br /><br />
  <img src="../assets/cmoniq-wordmark.svg" alt="Cmoniq" height="20" />
</p>
<!-- /generated -->
