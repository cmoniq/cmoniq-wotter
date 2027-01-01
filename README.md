<!-- generated: public-kit.readme-header -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/lockup-light.svg" />
    <img src="./assets/lockup-light.svg" alt="wotter by Cmoniq — Local control plane, installer, and version updater for Cmoniq packs and services" width="704" height="110" />
  </picture>
</p>

<p align="center"><strong>Discover, plan, install, update, and monitor your local Cmoniq packs and services from one CLI and 5-tool MCP control plane — with tested-set pinning, explicit plan-and-apply approval, and zero setup sprawl.</strong></p>

<p align="center">
  <img src="./assets/badges.svg" alt="Apache-2.0 · Node.js >= 22 · Zero-Config CLI · 5-Tool MCP" width="574" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@cmoniq/cmoniq-wotter"><img src="https://img.shields.io/npm/v/%40cmoniq%2Fcmoniq-wotter?style=flat-square&amp;color=0EB39C&amp;label=npm" alt="npm version" /></a>
  &nbsp;
  <a href="https://github.com/cmoniq/cmoniq-wotter/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cmoniq/cmoniq-wotter/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI status" /></a>
</p>

<p align="center">
  <a href="docs/quickstart.md"><strong>Quickstart</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="docs/reference.md"><strong>Technical Reference</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="llms.txt"><strong><code>llms.txt</code> (For Agents)</strong></a>
</p>
<!-- /generated -->

---

**wotter** (`@cmoniq/cmoniq-wotter`, also runnable as `cmoniq`) is the dual-mode local control plane, pack manager, and version updater for the Cmoniq AI-engineering toolset. With zero configuration, it matches your workflow pain to the smallest free Cmoniq pack, previews exact package versions and changes under a `planId` and `planHash`, installs and updates npm CLIs, IDE plugin slots, and local daemons in dependency order, and exposes a strict 5-tool stdio MCP server (`wotter mcp`) for agentic IDEs.

<!-- generated: public-kit.readme-glance -->
- **Why** — Zero-config User Mode · Explicit plan-and-apply safety · 5-tool stdio MCP control plane · Workstation Mode & loopback Service Cockpit → [more](#why-wotter)
- **Better with** — <img src="./assets/companions/reqcoon.svg" alt="" width="20" height="20" align="absmiddle" /> reqcoon → [gains](#better-with-cmoniq)
- **Start** — `npm install -g @cmoniq/cmoniq-wotter` then `wotter init --yes` → [Get Started](#get-started)
- **Surface** — `wotter discover` · `wotter plan` · `wotter apply` · `wotter install` · `wotter projects` · `wotter toggle` · `wotter mcp` · `wotter status` · `wotter update` · `wotter serve` · `wotter init` / `doctor` / `check` / `uninstall` → [Interface Surface](#interface-surface)
<!-- /generated -->

```text
WITHOUT wotter — manually installing, initializing, wiring, and updating 4-8 CLIs one by one:
  npm install -g ... -> init each tool -> start daemons -> adopt rizzdecks -> check updates by hand

WITH wotter (or cmoniq) — one auditable control plane for every Cmoniq pack and local service:
  1. wotter discover "my agent builds the wrong thing"   match your pain to the smallest free pack
  2. wotter plan install core                            preflight Node/npm + SHA-256 editor baseline
  3. wotter apply <planId> --hash <planHash>             install, init, adopt, start daemons, verify
  4. wotter status --check-updates / wotter update       keep packages, IDE slots, and services current
```

<p align="center"><sub><em>Zero-config pack installation, explicit plan-and-apply approval, and continuous local health monitoring.</em></sub></p>

## Why wotter

- **Zero-config User Mode** — run `wotter` (or `cmoniq`) on Linux, macOS, or Windows without writing a config file; targets are derived automatically from `~/.config/cmoniq/cmoniq-tools.json` and the bundled Cmoniq pack catalog.
- **Explicit plan-and-apply safety** — `wotter plan` validates every target against the bundled `@cmoniq/cmoniq-*` allowlist, records a SHA-256 baseline of pre-existing editor settings, and persists a 15-minute TTL plan with a checksum (`planHash`) before `wotter apply` touches disk. The plan names every package version, every settings file a tool changes by design, and the commands that undo it.
- **5-tool stdio MCP control plane** — `wotter mcp` (`io.github.cmoniq/wotter`) gives Claude Code, OpenCode, Antigravity, and Codex read-only discovery/status plus a two-step `wotter_plan` -> `wotter_apply` flow under the approval you gave when you installed `wotter`, without exposing destructive `--purge` or `--force` flags.
- **Workstation Mode & loopback Service Cockpit** — add a declarative `~/.config/wotter/config.json` to build local repositories, sync IDE plugin slots, supervise services with busy-work deferral, inspect stale MCP servers, and triage every status in the loopback Web UI (`wotter serve`) with one-click `rattorney` task creation.

## Do You Need wotter?

No. `wotter` installs, updates and removes Cmoniq tools together and shows you what is out of step. Every tool also installs and runs without it, and no tool needs `wotter` afterwards.

| Step | With `wotter` | Without `wotter` |
|---|---|---|
| Install | `wotter plan install core`, then `wotter apply` | `npm install -g` and `<tool> init --yes` for each tool, or a [setup prompt](https://cmoniq.eu/install/) for your agent |
| Update | `wotter plan update`, then `wotter apply` | `npm install -g <package>@latest`, `<tool> update` and `<tool> doctor` where the tool has them, and a restart of its service |
| See what is out of date | `wotter status --check-updates` | `npm outdated -g` |
| Remove | `wotter uninstall <tool> --yes` | `<tool> uninstall`, then `npm uninstall -g <package>` |

[What an install may do](docs/quickstart.md#what-an-install-may-do) lists what you approve when you install `wotter`.

<!-- generated: public-kit.readme-companions -->
## Better with Cmoniq

wotter works alone. Each tool below adds a gain when used together with wotter.

<details>
<summary><img src="./assets/companions/reqcoon.svg" alt="" width="20" height="20" align="absmiddle" />&nbsp; <strong>+ reqcoon</strong> — See which recorded version each build belongs to, whether each build matches the code, and focus workflow lenses on the shared interface map.</summary>

With `--versions`, wotter asks reqcoon for the recorded versions and shows the matching version next to each build, and the wotter Service Cockpit can overlay reqcoon workflow lenses on the shared interface map.

```bash
wotter plan install alignment
wotter apply <planId> --hash <planHash>
```

→ [github.com/cmoniq/cmoniq-reqcoon](https://github.com/cmoniq/cmoniq-reqcoon)

</details>

**Shared with other Cmoniq tools:**

- **A guide for your agent** (rizzstructions): Your agent gets the guide to the tool when the work calls for the tool. You install no extra skill.
- **Details of a run** (tracehound): Hunt down the details of a run of the tool: logged steps, warnings and refusals, in order.

<sub>All Cmoniq tools: <a href="https://cmoniq.eu">cmoniq.eu</a></sub>
<!-- /generated -->

## Get Started

Requires **Node.js >= 22**. Runs 100% locally on Linux, macOS, and Windows.

```bash
npm install -g @cmoniq/cmoniq-wotter             # 1. Install the wotter / cmoniq CLI
wotter init --yes                                # 2. Write User Mode config, register tool, and install skills
wotter doctor --json                             # 3. Verify configuration, registry, skills, and local targets
wotter discover "my agent builds the wrong thing" # 4. Match a problem to the smallest fitting free pack
wotter plan install core                         # 5. Preview exact steps, SHA-256 baseline, and rollback
```

### MCP Client Config

Add `wotter mcp` (`io.github.cmoniq/wotter`) to your MCP client configuration for the 5-tool plan-and-apply control plane:

```json
{
  "mcpServers": {
    "wotter": {
      "command": "wotter",
      "args": ["mcp"]
    }
  }
}
```

[![wotter MCP server on Glama](https://glama.ai/mcp/servers/cmoniq/cmoniq-wotter/badges/score.svg)](https://glama.ai/mcp/servers/cmoniq/cmoniq-wotter)

Browse the `wotter` listing on [Glama](https://glama.ai/mcp/servers/cmoniq/cmoniq-wotter) to inspect its quality score and metadata, or test MCP servers with the [Glama MCP Inspector](https://glama.ai/mcp/inspector).

> [!TIP]
> Ready to apply your first pack or connect `wotter mcp` to your coding IDE? See the **[5-Minute Quickstart](docs/quickstart.md)** for step-by-step recipes and MCP wiring examples.

## Interface Surface

| Command | Purpose |
| :--- | :--- |
| `wotter discover` | Match a problem statement to free Cmoniq packs and published CLIs read-only |
| `wotter plan` | Preflight Node/npm + editor SHA-256 baseline and save a 15-minute TTL plan with `planId` and `planHash`; the plan names the versions of the tested set (`--newest` names the newest published versions) |
| `wotter apply` | Verify `planId` + `--hash`, run only the allowlisted steps recorded in the plan, and print what is left to do |
| `wotter install` | Shorthand for `wotter plan install` (pass `--yes` to apply immediately) |
| `wotter projects` | List the projects in which your agent sessions ran in the last 90 days, so that you can choose the ones to onboard |
| `wotter toggle` | Atomically enable or disable Cmoniq tools globally or per IDE in `cmoniq-tools.json` |
| `wotter mcp` | Run the 5-tool newline-delimited JSON-RPC 2.0 stdio MCP server (`io.github.cmoniq/wotter`) |
| `wotter status` | Inspect desired vs observed versions and health across all managed targets read-only |
| `wotter update` | Acquire the single-flight lock and update outdated packages, slots, skills, and services in order |
| `wotter serve` | Poll updates periodically and serve the loopback Service Cockpit Web UI |
| `wotter init` / `doctor` / `check` / `uninstall` | Standard Cmoniq lifecycle commands (preview init, verify health, validate config, clean removal) |

<!-- generated: public-kit.readme-footer -->
## Documentation

| Document | What's Inside |
| :--- | :--- |
| **[Quickstart Guide](docs/quickstart.md)** | 5-minute install, zero-config User Mode, pack discovery, explicit plan/apply workflow, MCP setup, and clean uninstall |
| **[Technical Reference](docs/reference.md)** | Complete CLI commands and flags, exit codes, User Mode and Workstation Mode config, tested-set pack pinning, 5-tool stdio MCP server, Service Cockpit UI with live interface map, and TypeScript API |
| **[`llms.txt`](llms.txt)** | Compact machine-friendly entry point for coding agents |

## License

> [!NOTE]
> Licensed under **Apache License 2.0 (`Apache-2.0`)** — free, local, open source software running on your machine.

---

<p align="center">
  <img src="./assets/cmoniq-wordmark.svg" alt="Cmoniq" height="24" />
  <br />
  <sub>Part of the <strong>Cmoniq</strong> modular AI-engineering toolset &middot; <code>@cmoniq/cmoniq-wotter</code></sub>
</p>
<!-- /generated -->
