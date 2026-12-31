# Stale MCP Server Diagnosis and Guidance

wotter owns the decision about the IDE-owned stdio MCP servers that serve an outdated build: it
finds them, it revalidates every reported entry against the live process, and it renders the
guidance that the sessions of the owning IDE receive. This page records that decision: the need
behind it, the evidence it rests on, the intervention, the expected behaviour and the cases in
which wotter stays silent.

Part 1 (`t-e0c1ae`), part 2 (`t-792434`), and part 3 (`t-2eed15`) of `t-2008e9` are complete:
`wotter` is the sole owner of stale MCP server diagnosis, live-process revalidation, inter-poll
recovery clearing, and per-IDE guidance wording. `rizzstructions` holds only generic host identity
(`ide.pid`) and owner-routed guidance delivery/invalidation (`src/service/host-identity-state.ts`,
`src/conditional-instructions/host-routed-guidance.ts`), with zero Wotter-specific process
inspection, stale-server diagnosis, or wording.

## The need

An agent that talks to an MCP server of an outdated build gets answers of the old code. The
session that owns the server should learn this once, use the CLI of the tool instead, and ask the
user for a `/mcp` reconnect. Two properties of that warning matter:

- It must reach **the session whose IDE process owns the server** and no other session.
- It must **stop** as soon as the server is current again - a reconnect or a self-reload ends the
  warning.

The diagnosis of both properties needs facts about a live process (is it alive, which build does it
serve). The tool that owns those facts is wotter: it already inspects the MCP server processes of
every IDE, compares the build they serve with the build on disk, and knows the IDE process that
owns each of them. The runtime held the same facts in a second place, which made two tools decide
the same question and kept a Wotter-specific process inspection inside the generic runtime.

## The available evidence

- The build a running MCP server serves: `CMONIQ_MCP_BUILD_IDENTITY` in `/proc/<pid>/environ`,
  stamped into the environment by the MCP server before it starts or reloads itself.
- The build that is current on disk: `build-identity.json` of the package, or the identity of the
  package sources.
- The liveness of the server process: `process.kill(pid, 0)` plus the process state in
  `/proc/<pid>/stat`.
- The owner of a server process: the IDE process the server was spawned by, resolved by walking
  the parent chain of `/proc/<pid>/stat`.
- The session that a warning belongs to: the IDE process of the session, published by the IDE as
  the session state `ide` (`{ "pid": <ide pid> }`).

## The intervention

`src/stale-mcp-guidance.ts` holds the decision, `src/publish-mcp-servers.ts` publishes it, and
`src/stale-mcp-recovery-watcher.ts` clears it between `wotter serve` poll cycles:

- `revalidateStaleMcpServer` re-checks one reported entry against the live process.
- `renderStaleMcpGuidance` renders the wording for the tools that run an outdated build.
- `diagnoseStaleMcpServers` revalidates every reported entry, keeps the ones that are still
  stale, groups them by their IDE owner and renders one guidance per owner.
- `publishStaleMcpDiagnosis` / `publishStaleMcpServers` publishes the snapshot under the machine
  namespace `mcp-servers`:

```json
{
  "stale": [{ "tool": "rattorney", "pid": 4711, "idePid": 1234, "desiredIdentity": "build-on-disk" }],
  "guidance": [{ "idePid": 1234, "tools": ["rattorney"], "full": "…", "brief": "…", "nudge": "…" }]
}
```

- `startStaleMcpRecoveryWatcher` runs during `wotter serve`'s inter-poll sleep (default every
  `1_000 ms`, configurable via `ServeOptions.staleMcpRecheckIntervalMs`) only while at least one
  stale MCP server PID remains active. As soon as a tracked process exits (`/mcp` reconnect) or
  reloads itself onto `desiredIdentity` (`execve`), `wotter` immediately publishes the cleared or
  narrowed `{ stale, guidance }` snapshot **before the next poll cycle** and stops watching once
  `stale` is empty.

The envelope (`POST /state`, `scope: "machine"`, namespace `mcp-servers`) and the `stale` entries
preserve the machine snapshot contract. The `guidance` array carries the wording that `wotter`
owns, one record per IDE owner, so `rizzstructions` only stores generic host identity (`ide.pid`),
routes matching guidance to sessions of that IDE, and invalidates any queued stale warning whose
digest no longer matches the latest published guidance.

## The expected behaviour

- A session whose IDE process owns an outdated MCP server receives the guidance of that IDE: the
  tool names its CLI and asks the user for a `/mcp` reconnect.
- A session of another IDE receives nothing, and a session whose IDE process is unknown receives
  nothing.
- The guidance stops as soon as the server serves the current build, and the publication after the
  recovery carries no entry and no guidance for that IDE (the clearing publication).
- wotter never stops or restarts an MCP server, and it never changes the permissions of a
  process: the inspection stays read-only.

## When wotter stays silent

- No stale MCP server: the snapshot carries no entry and no guidance.
- A stale server whose IDE owner is unknown (`idePid` is null): the entry stays in the snapshot,
  but no guidance is rendered - a warning that cannot be targeted would reach every session of the
  machine.
- A reported entry whose process is gone: the entry is dropped, the guidance with it.
- A reported entry whose process now serves the desired build: the entry is dropped, the guidance
  with it.
- An unreachable rizzstructions service: the publication fails open and wotter continues its own
  work.

## The build and process facts that clear the guidance before the next poll

During `wotter serve`'s inter-poll sleep (normally `60 s`), `src/stale-mcp-recovery-watcher.ts`
revalidates tracked stale PIDs read-only every `1_000 ms` using only the facts below — no target
rebuilds, no lock contention, no server restarts, and no permission changes. On the receiving side,
`rizzstructions`'s `HostIdentityState` invalidates any queued stale warning via its immutable
`host-routed-guidance` content digest as soon as the clearing or updated publication arrives.

| Fact | Where it comes from | What it clears |
| :--- | :--- | :--- |
| The process is gone | `process.kill(pid, 0)` and the process state in `/proc/<pid>/stat` | The warning of a server the IDE replaced on a `/mcp` reconnect — cleared immediately between poll cycles |
| The process serves the desired build | Allowlisted `CMONIQ_MCP_BUILD_IDENTITY` in `/proc/<pid>/environ`, compared with `desiredIdentity` (from `build-identity.json` or package inputs) | The warning of a server that reloaded itself via `execve` onto the current build — cleared immediately between poll cycles |
| The entry is not in the snapshot any more | The next full inspection of the MCP server processes | The warning of a server that the IDE replaced — the new process carries the current build and is not stale |
| Queued delivery digest no longer matches live guidance | `HostIdentityState.isQueuedEffectStillValid` in `rizzstructions` comparing the queued `host-routed-guidance` digest against the latest `guidance` for that `idePid` | Any previously deferred stale warning waiting in the session pending queue before emission |

No value of the process environment ever leaves `wotter` as a value: the build identity is read
from one allowlisted variable, compared, and dropped. The guidance text, the published snapshot
and the log records carry the tool names, the PIDs and the reasons - never an environment value.

## Findings for review (not changed here)

- `wotter status --json` reports the per-process reason of a stale MCP server, and that reason
  names the build the process serves. The build identity is a content hash of the package and not
  a secret, but it is a value read from the environment of a process; whether it belongs in the
  status output is a separate decision flagged for review rather than changed here.
