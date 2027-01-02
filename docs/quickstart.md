<!-- generated: public-kit.docs-breadcrumb -->
<p align="left">
  <img src="../assets/icon.svg" alt="wotter" width="28" height="28" align="absmiddle" />
  &nbsp;&nbsp;
  <a href="../README.md">README</a> &nbsp;/&nbsp; <strong>Quickstart</strong> &nbsp;/&nbsp; <a href="reference.md">Technical Reference</a> &nbsp;/&nbsp; <a href="../llms.txt"><code>llms.txt</code></a>
</p>
<!-- /generated -->

# wotter Quickstart

Discover the right Cmoniq pack, preview every change before touching disk, install and verify your local tools, and keep them up to date in under five minutes.

---

## Why wotter

Installing several coding-agent CLIs by hand leaves you tracking separate npm updates, IDE plugin slots, compiled skills, and background daemons.

**wotter** (also callable as `cmoniq`) puts all of that behind one local control plane:

- **Zero-config User Mode** — works out of the box on Linux, macOS, and Windows with no hand-written config file.
- **Auditable plan-and-apply** — `wotter plan` verifies Node.js, npm prefix writability, and pre-existing editor settings SHA-256 hashes before `wotter apply` executes a single allowlisted command.
- **Additive and reversible** — names in the plan every settings file a tool changes by design, checks that all others stay unchanged, and records the undo command of every tool.
- **Optional 5-tool MCP server** — connect `wotter mcp` once in your IDE so your coding agent can discover packs, check status, and plan and apply changes under the [approval you gave when you installed `wotter`](#what-an-install-may-do).

---

## 5-Minute Install

Requires **Node.js >= 22**.

```bash
# 1. Install globally (provides both `wotter` and `cmoniq` commands)
npm install -g @cmoniq/cmoniq-wotter

# 2. Initialize User Mode config, register wotter in cmoniq-tools.json, and install skills
wotter init --yes

# 3. Verify configuration, tools registry, skills, and targets
wotter doctor --json

# 4. Discover packs matching your workflow (strictly read-only)
wotter discover "my agent builds the wrong thing"
```

---

## Install Your First Pack (Plan -> Review -> Apply)

```bash
# 1. Preview installation of the Core pack (rattorney + rizzstructions)
wotter plan install core

# 2. Apply the exact plan using the planId and planHash printed above
wotter apply <planId> --hash <planHash>

# 3. Check installed packages, skills, slots, and daemons (add --check-updates for npm checks)
wotter status --check-updates --json
```

`wotter apply` ends with the steps that are left for you. Two tools of the `capacity` pack have one:

- `quotapus` is installed without its service until you add a provider key to `~/.config/quotapus/config.json`. Check it with `quotapus check`, then run `quotapus serve`.
- `squirrelevant` sends the model traffic of your IDE through its local service. After a restart of the computer, a new Claude Code session starts that service. For any other IDE, run `squirrelevant serve` first. `squirrelevant uninstall` restores the direct connection.

If a step fails, `wotter apply` stops, keeps the earlier steps and prints the commands that undo them. You can run the same install again on a machine that is already set up.

Pass `--wire-mcp` to `wotter plan install` if you also want `wotter` to wire tool MCP entries (such as `rattorney` or `reqcoon`) for your IDE, or run `wotter install core --yes` from a terminal when you want to plan and apply in one step.

The plan names the versions of the tested set of the pack. Pass `--newest` when you want the newest published versions instead.

---

## Onboard Your Projects

`rizzstructions` guides an agent with one handbook per project. `wotter apply` names the command for the project you are in, so your agent can go on in the same session:

```bash
# 1. Get the guide for the project of the current directory (wotter apply prints this command with the path)
rizzstructions onboard '<project directory>'

# 2. Check that the onboarding is complete (exit code 0), or see what is still open
rizzstructions onboard '<project directory>' --check

# 3. See in which other projects your agent sessions ran, and choose the ones to onboard
wotter projects
```

---

## What an Install May Do

You decide once, when you install `wotter`. From then on it installs, updates and starts Cmoniq tools for you, with the rights of your user account. An agent that you connect to `wotter mcp` acts on the same approval: it can plan and apply a change without asking you again, unless your IDE asks before a tool call.

What that approval covers:

- **Packages:** only the published Cmoniq packages in the list that ships with `wotter`, installed with `npm install -g`.
- **Files:** the tools registry `~/.config/cmoniq/cmoniq-tools.json`, one configuration folder per tool, and the skills and plugins of the tools in the IDEs on your computer.
- **Services:** some tools run a background service. It listens on `127.0.0.1` unless you configure another address.
- **Model traffic:** only `squirrelevant` (pack `capacity`) changes where your IDE sends its model requests. They go through its local service, and `squirrelevant uninstall` restores the earlier address.
- **Session stores of your IDEs:** `wotter projects` reads in which directory and at what time each agent session of Claude Code, Codex, OpenCode and Antigravity ran. It takes nothing else from the session stores: no prompt, no answer, no title. It prints the paths of your projects, so an agent that runs the command sees them, and so does its model provider. `wotter apply` reads no session store and names only the project you are in.
- **MCP servers and IDE permissions:** changed only by a plan with `--wire-mcp` or `--approve-settings`.
- **Usage data:** none is sent until you turn it on.

`wotter plan` shows the steps before anything changes. If you want to decide on every change yourself, leave `wotter mcp` out of your IDE and run `wotter plan` and `wotter apply` in a terminal.

---

## Connect `wotter mcp` to Your IDE

Add one stdio MCP entry so your agent can call `wotter_discover`, `wotter_status`, `wotter_plan`, `wotter_apply`, and `wotter_toggle`:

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

Or run without a global install via `npx -y @cmoniq/cmoniq-wotter mcp`. Every mutating MCP call requires a fresh `planId` and matching `planHash` from `wotter_plan`.

---

## Keep Tools Updated & Toggle Per IDE

```bash
# Check for newer npm releases across installed Cmoniq tools
wotter status --check-updates

# Plan and apply updates across all installed Cmoniq tools
wotter plan update
wotter apply <planId> --hash <planHash>

# Disable or re-enable a tool for one IDE without editing IDE settings files
wotter toggle disable --ide codex rattorney
wotter toggle enable --ide codex rattorney

# Run the read-only loopback Service Cockpit Web UI and built-in *.localhost pretty-URL router
# Serves http://wotter.localhost/ (plus http://<tool>.localhost/) on port 80 when permitted,
# or http://<tool>.localhost:4176/ with zero sudo or /etc/hosts edits
wotter serve
```

An update plan installs the packages, runs `<tool> update` and then `<tool> doctor` where the tool has them, and reports failure when a doctor of a planned tool fails. `wotter` itself gets no update step: a nested `wotter update` would meet the single-flight lock that `wotter apply` holds.

An update restarts a service only when that cuts off no session. When a service keeps its old version, `wotter apply` says so and names the command to restart it.

> **Tip (Linux zero-port `http://<tool>.localhost/`):** `wotter` routes `*.localhost` on port `4176` out of the box with no admin privileges. To unlock port-free `http://wotter.localhost/`, `http://reqcoon.localhost/`, and `http://rattorney.localhost/` permanently across Node upgrades, allow unprivileged processes to bind port 80 once:
> ```bash
> echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/99-cmoniq-localhost-port80.conf && sudo sysctl --system
> ```

---

## Clean Uninstall

```bash
# 1. Uninstall a managed Cmoniq pack (preview first without --yes); a service that still runs is named, not stopped,
#    and tools of the pack that are not installed are left out and named
wotter uninstall core --yes

# 2. Remove wotter's bundled skills and tools-registry entry (preserves ~/.config/wotter/config.json; add --purge to delete it too)
wotter uninstall

# 3. Remove the global npm package
npm uninstall -g @cmoniq/cmoniq-wotter
```

<!-- generated: public-kit.docs-footer -->
---

<p align="center">
  <a href="reference.md"><strong>Next: Technical Reference &rarr;</strong></a>
  <br /><br />
  <img src="../assets/cmoniq-wordmark.svg" alt="Cmoniq" height="20" />
</p>
<!-- /generated -->
