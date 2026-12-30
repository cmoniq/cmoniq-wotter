| Command | Purpose |
|---|---|
| `wotter discover [problem] [--json]` | Read-only pack and CLI matching from the bundled Cmoniq catalog (installs nothing). |
| `wotter plan <install\|update\|uninstall> [pack\|tool...] [--ide <name>] [--wire-mcp] [--approve-settings] [--json]` | Run read-only preflight checks (Node.js, npm prefix, editor settings SHA-256 baseline) and save a 15-minute TTL plan with deterministic `planId` and `planHash`; the plan names exact package versions, `touchedPaths`, and `nextSteps`. |
| `wotter apply <planId> [--hash <planHash>] [--json]` | Verify and execute only the allowlisted steps recorded in an unexpired, unconsumed plan, then verify health and editor-settings preservation; `nextSteps` names what is left for the developer, and `warnings` what the tools warned about. |
| `wotter install <pack\|tool...> [--yes] [--ide <name>] [--wire-mcp] [--approve-settings] [--json]` | Shorthand for `plan install` (and `apply` when `--yes` is passed). |
| `wotter toggle <enable\|disable> [--ide <name>] [<tool>] [--json]` | Atomically toggle Cmoniq tool enablement in `~/.config/cmoniq/cmoniq-tools.json`. |
| `wotter projects [--json]` | List the projects in which agent sessions ran in the last 90 days, with the number of sessions and the day of the last one; takes only the directory and the time from the session stores. The paths can hold the names of customers: ask the developer before you run it. |
| `wotter mcp [--config <path>]` | Start the 5-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, `wotter_toggle`). |
| `wotter init [--config <path>] [--yes] [--force] [--ide <name>] [--json]` | Preview setup without `--yes`; with `--yes`, write starter `~/.config/wotter/config.json`, register `wotter` in the Cmoniq tools registry, and install bundled skills. |
| `wotter status [--versions] [--check-updates] [--json] [<target>...]` | Read-only check comparing desired vs observed identity for matching wotter targets (`current`, `outdated`, `stale`, `deferred`, `failed`, `unknown`). |
| `wotter update [--json] [--force] [--wait] [<target>...]` | Acquire the single-flight lock (waiting when `--wait` is passed) and update outdated targets in dependency order. |
| `wotter doctor [--config <path>] [--ide <name>] [--json]` | Read-only health check across configuration, Cmoniq tools registry entry, bundled skills, and local target state (exits `1` if any check fails). |
| `wotter uninstall [pack\|tool...] [--yes] [--config <path>] [--purge] [--json]` | Uninstall a Cmoniq pack/tool (with positional targets), or remove wotter's bundled skills and registry entry while preserving `config.json` unless `--purge` is passed. |
| `wotter check [--config <path>] [--json]` | Validate configuration syntax, keys, `repoRoot` readability, probe definitions, and acyclic target dependencies without mutating anything. |
| `wotter serve [--config <path>]` | Run `wotter update` periodically at `pollIntervalSeconds` (default `60`s) and serve the loopback Service Cockpit & status Web UI on `http://127.0.0.1:<uiPort>` (default `4176`, `0` disables; read-only status routes plus scoped `POST /api/tasks` to create `rattorney` investigation tasks). |

- **Exit codes:** `0` succeeded, `1` target failure, refused plan/apply, or active single-flight lock, `2` unknown command, flag, or unallowlisted target (loud refusal with nearest valid match).
