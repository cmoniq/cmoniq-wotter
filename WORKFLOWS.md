# wotter — Workflows

How people and agents use `wotter` to keep the Cmoniq tools of a machine current. [DESIGN.md](./DESIGN.md) describes the screens, and
`05_documentation/06_design/user-workflows.md` describes the form of this file.

---

## `WF-WOT-01` — Find what is not current and act on it

- **Kind:** `ui`
- **Traces to:** `SRQ-WOT-001`, `SRQ-WOT-006`
- **Actor & surfaces:** Operator or developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`)
- **Trigger:** The operator wants to know whether the tools of this machine are current, or follows a link to one target
- **Interaction budget:** `0` clicks to see what needs attention, and `1` to create a task or to open a target
- **Success criterion:** Every target that is not current has a task, or the operator knows the command that repairs it
- **Proof:** `test/ui-workflows-browser.test.ts` (`WF-WOT-01`), `test/status-ui.test.ts` (`WF-WOT-01`), `test/status-ui-loading.test.ts` (`WF-WOT-01`), `test/ui-create-task.test.ts` (`WF-WOT-01`), `test/ui-polish.test.ts` (`WF-WOT-01`), `test/ui-embed-and-uilink.test.ts` (`WF-WOT-01`)
- **Connections:** `user -> wotter (http)`, `registry -> wotter (file)`, `wotter -> rattorney (cli)`
- **Map view:** `checks`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1 | `/` | Open the page; `r` or `Refresh` probes everything again | The counts and the state of batch work appear and stay fresh | — | `/` Overview |
| 2 | `/` Overview | Read the counts, and click one to jump to its group | The group opens; the worst targets stand first | 1. Scan / Triage (issues present) | `/` Needs attention |
| 3a | `/` Needs attention | Read the cause and what it blocks, then click `Create task` | The button turns into the number of the task; the target is unchanged | 1. Scan / Triage (issues present) | `/` Needs attention |
| 3b | `/` Needs attention or inventory | Click `Details`, or the row of a target | The drawer opens and names the wanted and the running build | 3. Inspect / Target Drawer | `/` Target drawer |
| 4 | `/` Target drawer | Read `What to do`, and copy the command | The button shows `Copied!` | 3. Inspect / Target Drawer | `/` Target drawer |
| 5 | `/` Target drawer | Press `Escape` or click `Close` | The focus returns to the target in the list | 1. Scan / Triage (issues present) | `/` Overview |

**Variants**

| Target | What `What to do` offers |
|---|---|
| Service, package build, plugin slot, skill deck | `wotter update <name>` |
| MCP server of an IDE | Reconnect it in the IDE; `wotter` never restarts a session |
| Health check | The command of the check, or `wotter status <name>` |
| Batch work of `taskybara` | Reason, time and person of a pause; read only |

- **Recovery & edge branches:**
  - **The page cannot reach `wotter`:** A red message names the failure, and the last known launchers stay → click `Retry` and rejoin Step 1.
  - **The task cannot be created:** A message says why, for example that `rattorney` is missing or the target is current again → rejoin Step 3a.
  - **Nothing needs attention:** The launchers of `WF-WOT-02` stand on top → ends here.
  - **The browser refuses the clipboard:** The button shows `Copy failed` → select the command by hand.

---

## `WF-WOT-02` — Open another cockpit

- **Kind:** `ui`
- **Traces to:** `SRQ-WOT-006`
- **Actor & surfaces:** Operator or developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`)
- **Trigger:** The developer wants to go to the page of another tool
- **Interaction budget:** `1` click on a tile, or `2` interactions with the switcher or the palette
- **Success criterion:** The page of the chosen tool is open, in the same theme
- **Proof:** `test/ui-workflows-browser.test.ts` (`WF-WOT-02`), `test/status-ui.test.ts` (`WF-WOT-02`), `test/ui-embed-and-uilink.test.ts` (`WF-WOT-02`), `test/ui-proxy.test.ts` (`WF-WOT-02`)
- **Connections:** `user -> wotter (http)`, `registry -> wotter (file)`, `wotter -> reqcoon (http)`, `wotter -> rattorney (http)`, `wotter -> rizzstructions (http)`
- **Map view:** `checks`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1a | `/` Launchers | Click the tile of a tool; online apps are under `Remote & online services` | The tool opens in a new tab, or in place in the side pane | 2. Scan / All Clear (`0` issues) | Page of the tool |
| 1b | `/` Name of the tool in the top bar | Click it and choose a tool from the list | The list holds the tools that answer now; the choice opens in place | 2. Scan / All Clear (`0` issues) | Page of the tool |
| 1c | `/` Palette | Press `Ctrl+K` or `/`, type a name, and press `Enter`; `Escape` cancels | The list follows the typing and also offers actions of this page | 2. Scan / All Clear (`0` issues) | Page of the tool |
| 1d | Address bar | Open `http://<tool>.localhost/` | The same page appears under its short address | — | Page of the tool |

- **Recovery & edge branches:**
  - **No other tool answers:** The name in the top bar is not clickable → start a tool, or use Step 1c for the actions of this page.
  - **Nothing matches in the palette:** It says so → change the text, or press `Escape`.
  - **The short address is unknown:** A page lists the known tools → choose one.
  - **The tool has stopped:** A page names `wotter update <name>` → run it and rejoin Step 1d.
  - **Port `80` is not available:** The short addresses work with `:4176` → rejoin Step 1d.

---

## `WF-WOT-03` — See how the tools connect and what is broken

- **Kind:** `ui`
- **Traces to:** `SRQ-WOT-006`, `SRQ-WOT-020`
- **Actor & surfaces:** Operator or developer · Desktop (`1280px`), IDE side pane (`520px`, `/?embed=pane`), narrow touch (`375px`)
- **Trigger:** The operator wants to know which tools depend on each other, or where a connection fails
- **Interaction budget:** `1` click to see the map with its health, and `1` to add a layer or to open a part
- **Success criterion:** The operator sees each installed tool, its connections, and the ones that are wrong
- **Proof:** `test/shared-map.test.ts` (`WF-WOT-03`), `test/ui-map-reqcoon.test.ts` (`WF-WOT-03`), `test/ui-map-tracehound.test.ts` (`WF-WOT-03`), `test/map-check-and-marks.test.ts` (`WF-WOT-03`)
- **Connections:** `user -> wotter (http)`, `registry -> wotter (file)`, `wotter -> reqcoon (http)`, `wotter -> tracehound (http)`, `wotter -> tracehound (cli)`
- **Map view:** `checks`

| Step | Place | Affordance (Mouse / Keyboard) | UI State & Feedback | Moment | Next Place |
|---|---|---|---|---|---|
| 1 | `/` Top bar | Click `Map`, or `Show on Map` in the drawer of a target | The map opens over the page, and the health signs follow | 2. Scan / All Clear (`0` issues) | `/` Map pop-up |
| 2 *(opt)* | `/` Map pop-up | Switch on `Requirements`, `Workflows` or `Activity` | The signs of that layer appear on the parts | 1. Scan / Triage (issues present) | `/` Map pop-up |
| 3a | `/` Map pop-up | Click a part, and then its link | The map closes for the drawer of the target, or the page of the other tool opens | 3. Inspect / Target Drawer | `/` Target drawer (Step 4 of `WF-WOT-01`) |
| 3b | `/` Map pop-up | Press `Escape`, or click beside the map | The map closes; if a part is selected, the first `Escape` only clears it | 2. Scan / All Clear (`0` issues) | `/` Overview |

- **Recovery & edge branches:**
  - **A layer has no data:** It says "not available" with the reason and shows no old signs → click `Refresh` in the map and rejoin Step 2.
  - **The private map cannot be read:** The public map stays, with the note `private map unreadable` → run `wotter map check`.
  - **The map does not load:** A message replaces it → click `Refresh` in the map and rejoin Step 2.

---

## `WF-WOT-04` — Check a machine and bring it up to date

- **Kind:** `cli`
- **Traces to:** `SRQ-WOT-001`, `SRQ-WOT-002`, `SRQ-WOT-004`, `SRQ-WOT-005`, `SRQ-WOT-007`, `SRQ-WOT-019`, `SRQ-WOT-021`
- **Actor & surfaces:** Developer or operator · Terminal
- **Trigger:** Something behaves like an old version, or the code of a tool has changed
- **Interaction budget:** `1` `wotter status` and `1` `wotter update`
- **Success criterion:** `wotter status` shows every local target as `current`
- **Proof:** `test/inspect-status.test.ts` (`WF-WOT-04`), `test/update-targets.test.ts` (`WF-WOT-04`), `test/update-regressions.test.ts` (`WF-WOT-04`), `test/config-and-cli.test.ts` (`WF-WOT-04`), `test/opencode-fallback-restart-and-wait.test.ts` (`WF-WOT-04`), `test/stale-mcp-guidance.test.ts` (`WF-WOT-04`), `test/map-check-and-marks.test.ts` (`WF-WOT-04`), `test/user-health-checks.test.ts` (`WF-WOT-04`)
- **Connections:** `registry -> wotter (file)`, `wotter -> ide-adapter (file)`, `wotter -> rizzler (cli)`, `wotter -> rizzstructions (http)`, `wotter -> reqcoon (cli)`, `wotter -> agents (cli)`, `wotter -> logs (file)`
- **Map view:** `ops`

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 *(opt)* | `wotter check` | Run it after a change of the configuration | `OK` with the number of targets, or the wrong key | Step 2 |
| 2 | `wotter status` | Read each target that is not `current`, with its reason | Nothing is changed | Step 3 or 4 |
| 3 *(opt)* | `wotter map check` | Check the connections between the tools | Each connection has a verdict, and a wrong one has a way out | Step 4 |
| 4 | `wotter update` | Run it for all targets, or name some; `--wait` waits for another update | Builds come first, then plugin slots and skills, then services | Step 2 |

- **Recovery & edge branches:**
  - **Another update is running:** The command ends with `1` → repeat it with `--wait`.
  - **A target is `failed`:** What depends on it is skipped → repair the named cause and rejoin Step 4.
  - **A service is `deferred`:** It is busy and is not restarted → rejoin Step 4 when it is idle.
  - **An MCP server is `stale`:** `wotter` does not restart it → reconnect it in the IDE.
  - **The dependencies of the workspace cannot be refreshed:** `wotter` only uses the local cache of `npm` → run `npm install` in the repository and rejoin Step 4.

---

## `WF-WOT-05` — Keep a machine current in the background

- **Kind:** `ops`
- **Traces to:** `SRQ-WOT-003`, `SRQ-WOT-005`, `SRQ-WOT-020`
- **Actor & surfaces:** Operator · `wotter serve` as a user service of systemd, cockpit of `wotter`
- **Trigger:** The operator wants updates without running `wotter update` by hand
- **Interaction budget:** `1` start of the service, and no interaction while everything is current
- **Success criterion:** Changed tools become current by themselves, and a failure is visible in the cockpit
- **Proof:** `test/serve-and-landing.test.ts` (`WF-WOT-05`), `test/stale-mcp-guidance.test.ts` (`WF-WOT-05`), `test/map-check-and-marks.test.ts` (`WF-WOT-05`), `test/own-service-owner.test.ts` (`WF-WOT-05`)
- **Connections:** `registry -> wotter (file)`, `wotter -> registry (file)`, `wotter -> rizzstructions (http)`, `wotter -> logs (file)`
- **Map view:** `ops`

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | `wotter serve` | Start it, normally as the user service `wotter.service` | It serves the cockpit and updates changed targets at a fixed interval | Step 2 |
| 2 | Cockpit or `wotter status` | Look when something seems old | Targets are `current`, or show what they wait for | Step 3 |
| 3 | Terminal | Repair a `failed` target, then run `wotter update --force <name>` | The target is `current` again | Step 2 |

- **Recovery & edge branches:**
  - **The same build fails again and again:** It is not repeated until its source changes → rejoin Step 3.
  - **A required service fails:** `wotter` tries again by itself, at most every 30 minutes → rejoin Step 3 to be faster.
  - **The port of the cockpit is taken:** Updates go on without the page → free the port and restart the service.
  - **`wotter` itself has changed:** It restarts itself → rejoin Step 2.

---

## `WF-WOT-06` — Install, update or remove Cmoniq packs

- **Kind:** `cli`
- **Traces to:** `SRQ-WOT-007`, `SRQ-WOT-008`, `SRQ-WOT-011`, `SRQ-WOT-012`, `SRQ-WOT-013`, `SRQ-WOT-014`, `SRQ-WOT-015`, `SRQ-WOT-016`, `SRQ-WOT-017`, `SRQ-WOT-018`
- **Actor & surfaces:** Developer · Terminal
- **Trigger:** The developer wants a Cmoniq pack, a newer version of it, or no longer needs it
- **Interaction budget:** `2` commands: `wotter plan` and `wotter apply`
- **Success criterion:** The chosen tools run in the planned version, and the other settings of the editors are unchanged
- **Proof:** `test/control-plane-cli.test.ts` (`WF-WOT-06`), `test/control-plane-existing-machine.test.ts` (`WF-WOT-06`), `test/control-plane-update-plan.test.ts` (`WF-WOT-06`), `test/control-plane-tested-versions.test.ts` (`WF-WOT-06`), `test/control-plane-mcp-wiring.test.ts` (`WF-WOT-06`), `test/control-plane-partial-uninstall.test.ts` (`WF-WOT-06`), `test/apply-next-steps.test.ts` (`WF-WOT-06`), `test/apply-warnings.test.ts` (`WF-WOT-06`), `test/projects-cli.test.ts` (`WF-WOT-06`)
- **Connections:** `registry -> wotter (file)`, `wotter -> registry (file)`, `wotter -> rizzstructions (cli)`, `wotter -> rattorney (cli)`, `wotter -> reqcoon (cli)`, `wotter -> logs (file)`
- **Map view:** `ops`

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 *(opt)* | `wotter discover "<problem>"` | Describe the problem | The answer names the packs that help | Step 2 |
| 2 | `wotter plan install <pack>` | Plan the change; `update` and `uninstall` work the same way | The plan lists the versions, the files it touches and the way back | Step 3 |
| 3 | `wotter apply <planId> --hash <planHash>` | Apply that plan within 15 minutes | Each step has a result, and the output ends with the next steps | Step 4 |
| 4 | Terminal and IDE | Do the next steps, such as restarting the IDE | The tools answer in the IDE | Done |

**Variants**

| Situation | What differs |
|---|---|
| No preview is needed | `wotter install <pack> --yes` replaces Steps 2 and 3 |
| A tool should pause | `wotter toggle disable <tool>`, and later `enable` |
| More projects should use the tools | `wotter projects` lists the projects with recent sessions |

- **Recovery & edge branches:**
  - **The plan is refused:** The message names the valid packs or options → rejoin Step 2.
  - **The plan is too old, used or changed:** Nothing is executed → rejoin Step 2.
  - **A step fails:** The rest is not executed, and nothing is undone → run the printed commands for the way back, or repair it and rejoin Step 2.
  - **A tool needs a key first:** It is installed but not started → set the key and run `wotter update`.

---

## `WF-WOT-07` — Manage Cmoniq packs for the developer

- **Kind:** `agent`
- **Traces to:** `SRQ-WOT-009`, `SRQ-WOT-013`, `SRQ-WOT-014`, `SRQ-WOT-015`, `SRQ-WOT-018`
- **Actor & surfaces:** Coding agent · MCP server `wotter mcp`
- **Trigger:** The developer asks the agent to find, install, update, remove or pause a Cmoniq pack
- **Interaction budget:** `1` call to look, or `2` calls to change something
- **Success criterion:** The planned change is applied, and the developer knows what changed and what is left to do
- **Proof:** `test/control-plane-mcp.test.ts` (`WF-WOT-07`)
- **Connections:** `agents -> wotter (mcp)`, `registry -> wotter (file)`, `wotter -> registry (file)`, `wotter -> logs (file)`
- **Map view:** `ops`

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | `wotter_discover`, `wotter_status` | Find the pack for the problem, or read what is installed | Nothing is changed | Step 2 |
| 2 | `wotter_plan` | Plan the action for the pack | The answer holds `planId`, `planHash`, the steps and the files they touch | Step 3 |
| 3 | `wotter_apply` | Apply the plan with its `planId` and `planHash` | Each step has a result; warnings and next steps follow | Step 4 |
| 4 | Terminal, reply | Run each line marked "run now", then report the changes, the warnings and the other next steps | The developer can finish the setup | Done |

- **Recovery & edge branches:**
  - **The plan is too old, used or does not match:** Nothing is executed → rejoin Step 2.
  - **An argument is refused:** The answer names it; deleting data and forcing are not possible here → correct the call.
  - **A tool should only pause:** Call `wotter_toggle` instead of Steps 2 and 3 → rejoin Step 4.

---

## `WF-WOT-08` — Set up, check or remove `wotter`

- **Kind:** `cli`
- **Traces to:** `SRQ-WOT-004`, `SRQ-WOT-010`
- **Actor & surfaces:** Developer or operator · Terminal
- **Trigger:** `wotter` is new on a machine, behaves strangely, or is no longer needed
- **Interaction budget:** `2` commands to set it up, `1` to check it, and `1` to remove it
- **Success criterion:** `wotter doctor` ends with `0`, or `wotter` is gone from the machine
- **Proof:** `test/lifecycle.test.ts` (`WF-WOT-08`)
- **Connections:** `registry -> wotter (file)`, `wotter -> registry (file)`, `wotter -> rizzler (cli)`, `wotter -> logs (file)`
- **Map view:** `ops`

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | `wotter init` | Read what it would set up | Nothing is changed | Step 2 |
| 2 | `wotter init --yes` | Set it up | The configuration, the registry entry and the skills are in place | Step 3 |
| 3 | `wotter doctor` | Check it | Exit code `0`, or the failing check with its repair command | Done |
| 4 | `wotter uninstall` | Remove it when it is no longer needed; `--purge` removes the configuration too | The output lists what is gone and what stays | Done |

- **Recovery & edge branches:**
  - **The configuration is missing or broken:** The message names the path → correct it and rejoin Step 3.
  - **The skills are outdated:** The doctor names each file → rejoin Step 2.
  - **The options do not fit together:** Nothing is changed → correct the command.
