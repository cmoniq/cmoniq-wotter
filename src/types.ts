import type { CmoniqServiceOwnerField } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"

/** The seven wotter target kinds wotter manages or observes. */
export const TARGET_KINDS = [
  "package-build",
  "npm-package",
  "ide-plugin-slot",
  "skills-rizzplay",
  "service",
  "mcp-server",
  "health-check",
] as const

export type TargetKind = (typeof TARGET_KINDS)[number]

/** The six reported statuses for a target. */
export const TARGET_STATUSES = [
  "current",
  "outdated",
  "stale",
  "deferred",
  "failed",
  "unknown",
] as const

export type TargetStatus = (typeof TARGET_STATUSES)[number]

/** Shared fields for every target entry. */
interface TargetBase {
  readonly name: string
  readonly kind: TargetKind
  readonly dependsOn: readonly string[]
  /** When set, target is active only on matching hostnames. */
  readonly includedOnHosts?: readonly string[]
  /** When set, target is skipped on matching hostnames. */
  readonly excludedOnHosts?: readonly string[]
}

/** A local npm package compiled in the repository. */
export interface PackageBuildTarget extends TargetBase {
  readonly kind: "package-build"
  /** Path to the package directory, relative to repoRoot (or absolute). */
  readonly packageDir: string
  /** Optional build script command override; defaults to ["npm", "run", "build"]. */
  readonly buildCommand?: readonly string[]
  /** Extra relative paths inside packageDir included in the source identity hash. */
  readonly inputPaths?: readonly string[]
}

/** A globally installed npm-published Cmoniq CLI managed in User Mode (SRQ-WOT-007). */
export interface NpmPackageTarget extends TargetBase {
  readonly kind: "npm-package"
  /** Cmoniq tool key (e.g. "rattorney", "rizzstructions"). */
  readonly tool: string
  /** Published npm package name (e.g. "@cmoniq/cmoniq-rattorney"). */
  readonly packageName: string
  /** Executable binary name checked on PATH (defaults to `tool`). */
  readonly binName?: string
  /** Optional explicit desired semver version; when omitted, checks installed presence (or latest when requested). */
  readonly desiredVersion?: string
}

/** A managed agentic IDE plugin/hook slot installed via ide-adapter. */
export interface IdePluginSlotTarget extends TargetBase {
  readonly kind: "ide-plugin-slot"
  /** The IDE whose managed plugin slot is synced. */
  readonly ide: AgenticIde
  /** Path to the built ide-adapter module, relative to repoRoot (or absolute). */
  readonly modulePath: string
}

/** A skills and rizzplay bundle compiled or synced via rizzler. */
export interface SkillsRizzplayTarget extends TargetBase {
  readonly kind: "skills-rizzplay"
  /** Either a standalone deck directory ("deck") or a registered tool ("tool"). */
  readonly mode: "deck" | "tool"
  /** For mode "deck": path to the folder containing rizzdeck/rizzdeck.json, relative to repoRoot. */
  readonly deckDir?: string
  /** For mode "tool": registered tool name passed to rizzler checkToolSkills / syncToolSkills. */
  readonly tool?: string
  /** Optional explicit rizzdeck folder for mode "tool", relative to repoRoot. */
  readonly deckFolder?: string
}

/** Optional busy check for a service target before restarting. */
export interface ServiceBusyCheck {
  /** Command whose stdout is parsed as JSON to check busy fields. */
  readonly command?: readonly string[]
  /** JSON key expected to be an empty array when idle (e.g. "inFlightProjects" or "data"). */
  readonly jsonEmptyArrayField?: string
  /** JSON key expected to be an empty object when idle (e.g. "data" for `/api/session/active`). */
  readonly jsonEmptyObjectField?: string
  /** For systemd units: defer when the main PID currently has child processes. */
  readonly checkUnitChildren?: boolean
  /** Command that exits non-zero when the service is busy (alternative to JSON check). */
  readonly exitNonZeroWhenBusyCommand?: readonly string[]
}

/** Optional health check executed after a service refresh. */
export interface ServiceHealthCheck {
  /** HTTP URL probed until healthy or timeout. */
  readonly url?: string
  /** Optional JSON service address file `{ url, pid? }` resolved dynamically at probe time. */
  readonly serviceAddressFile?: string
  /** Optional path appended to the URL read from `serviceAddressFile` (e.g. `"/healthz"`). */
  readonly serviceAddressPath?: string
  /** Expected HTTP status code (default 200). */
  readonly expectStatus?: number
  /** Optional JSON key=value assertion on the response body. */
  readonly expectJsonField?: string
  readonly expectJsonValue?: string | number | boolean
  /** Alternative shell-free command that must exit 0 to prove health. */
  readonly command?: readonly string[]
  /** Systemd user unit (e.g. a `.timer` or `.service`) verified read-only via `systemctl --user show`. */
  readonly systemdUnit?: string
  /** Probe timeout in milliseconds (default 5000). */
  readonly timeoutMs?: number
}

/** A running service refreshed via systemd or a reload/restart command. */
export interface ServiceTarget extends TargetBase {
  readonly kind: "service"
  /** Systemd user unit name (mutually exclusive with refreshCommand). */
  readonly unit?: string
  /** Cmoniq tool whose recorded unit in the tools registry takes precedence over `unit`. */
  readonly tool?: string
  /** Field of the tool entry that names the owner (default `serviceOwner`). */
  readonly ownerField?: CmoniqServiceOwnerField
  /** Reload or restart command for non-systemd services (mutually exclusive with unit). */
  readonly refreshCommand?: readonly string[]
  /** When true, spawn `refreshCommand` detached in the background (for User Mode daemons). */
  readonly detached?: boolean
  /** Command that asks the supervisor of a detached service to restart it; without one, wotter stops and starts the process. */
  readonly restartCommand?: readonly string[]
  /** Optional one-shot restart command run when post-refresh healthCheck fails while idle. */
  readonly fallbackRestartCommand?: readonly string[]
  /** Optional pre-check command validated before restart/reload. */
  readonly preCheckCommand?: readonly string[]
  /** Optional package directory whose sourceIdentity is verified against the loaded PID build. */
  readonly packageDir?: string
  /** Optional JSON file containing `{ pid: number }` for loaded build verification of non-systemd services. */
  readonly pidAddressFile?: string
  /** Optional repo-relative paths whose content hash determines desired identity for config-driven services. */
  readonly watchPaths?: readonly string[]
  /** Optional busy deferral checks. */
  readonly busyCheck?: ServiceBusyCheck
  /** Optional post-refresh health check. */
  readonly healthCheck?: ServiceHealthCheck
  /** Binary checked via `<bin> check` before a User Mode daemon is expected to run (e.g. `quotapus`). */
  readonly requiresConfigBin?: string
  /** When true, wotter reports stopped units as outdated, starts them, and recovers failed health checks. */
  readonly required?: boolean
  /** Optional delay in ms before checking systemd status after restart (default 500). */
  readonly postRestartDelayMs?: number
  /** Optional HTTP(S) Web UI URL displayed in wotter's read-only Service Cockpit. */
  readonly uiUrl?: string
  /** Optional human-readable label paired with `uiUrl` in wotter's Service Cockpit. */
  readonly uiLabel?: string
}

/** A read-only monitor for long-lived stdio MCP server processes spawned by agentic IDEs (never stopped or restarted). */
export interface McpServerTarget extends TargetBase {
  readonly kind: "mcp-server"
  /** Tool name reported in status output and rizzstructions warnings (e.g. "rattorney", "reqcoon"). */
  readonly tool: string
  /** Package directory whose built dist identity defines the current build (optional in User Mode when unresolved). */
  readonly packageDir?: string
  /** Subcommand arguments required in the process cmdline after the entry script (e.g. ["mcp"]). */
  readonly commandMatch: readonly string[]
}

/** Observed state of one running stdio MCP server process. */
export interface McpServerProcessSnapshot {
  readonly pid: number
  readonly parentPid: number
  readonly idePid: number | null
  readonly ideName: string | null
  readonly status: "current" | "stale"
  readonly loadedIdentity: string | null
  readonly reason: string
}

/** A read-only external or remote health probe wotter target (never mutated by wotter). */
export interface HealthCheckTarget extends TargetBase {
  readonly kind: "health-check"
  readonly healthCheck: ServiceHealthCheck
  /** Cmoniq tool key from the tools registry when derived in User Mode (SRQ-WOT-021). */
  readonly tool?: string
  /** When true, an unanswered probe reports `unknown` ("web interface does not run") without failing wotter. */
  readonly optionalWebUi?: boolean
  /** Optional HTTP(S) Web UI URL displayed in wotter's read-only Service Cockpit. */
  readonly uiUrl?: string
  /** Optional human-readable label paired with `uiUrl` in wotter's Service Cockpit. */
  readonly uiLabel?: string
}

export type WotterTarget =
  | PackageBuildTarget
  | NpmPackageTarget
  | IdePluginSlotTarget
  | SkillsRizzplayTarget
  | ServiceTarget
  | McpServerTarget
  | HealthCheckTarget

/** Operating mode of a loaded wotter configuration. */
export type WotterMode = "workstation" | "user"

/** How wotter handles workspace dependency refreshes before compiling package-build targets. */
export const WORKSPACE_DEPS_MODES = ["offline-install", "external"] as const

export type WorkspaceDepsMode = (typeof WORKSPACE_DEPS_MODES)[number]

/** Top-level validated configuration for wotter. */
export interface WotterConfig {
  readonly mode?: WotterMode
  /** How workspace dependencies are refreshed for package-build targets (default "offline-install"). */
  readonly workspaceDepsMode?: WorkspaceDepsMode
  readonly repoRoot: string
  readonly pollIntervalSeconds: number
  /** Loopback HTTP port for the read-only status Web UI served by wotter serve (0 disables). */
  readonly uiPort: number
  /** Optional bind host for the status Web UI; defaults to 127.0.0.1 when omitted (SRQ-WOT-006). */
  readonly uiHost?: string
  /** Optional loopback HTTP port for the built-in `*.localhost` pretty-URL proxy (default 80 in serve; 0 disables). */
  readonly proxyPort?: number
  readonly stateDir: string
  readonly pendingRefreshFile: string
  readonly targets: readonly WotterTarget[]
}

/** Read-only inspection result for one target. */
export interface TargetSnapshot {
  readonly systemVersion?: import("./versions.js").SystemVersion | null
  readonly name: string
  readonly kind: TargetKind
  readonly desiredIdentity: string | null
  readonly observedIdentity: string | null
  /** Package stamp expected at the PID, independent of the full deployment identity. */
  readonly expectedBuildIdentity?: string | null
  /** Tool name for `mcp-server` targets. */
  readonly tool?: string
  /** Matching running processes observed for `mcp-server` targets. */
  readonly processes?: readonly McpServerProcessSnapshot[]
  /** Optional HTTP(S) Web UI URL for targets surfaced in wotter's Service Cockpit. */
  readonly uiUrl?: string
  /** Underlying direct loopback URL preserved when `uiUrl` is rewritten to a pretty `*.localhost` address. */
  readonly upstreamUrl?: string
  /** Optional human-readable label paired with `uiUrl`. */
  readonly uiLabel?: string
  readonly status: TargetStatus
  readonly reason: string
  /** ISO-8601 timestamp when an uninterrupted busy deferral wait started (present when status is "deferred"). */
  readonly deferredSince?: string
  /** Active session or work item identifier(s) holding up a deferred refresh (present when status is "deferred"). */
  readonly deferredBy?: readonly string[]
  readonly dependsOn: readonly string[]
}

/** Persisted busy deferral wait metadata for one deferred service target. */
export interface DeferredServiceInfo {
  /** ISO-8601 timestamp when the uninterrupted wait began (preserved across consecutive deferrals). */
  readonly since: string
  /** Active session or work item identifier(s) reported by busyCheck. */
  readonly blockers: readonly string[]
  /** Latest human-readable busy reason. */
  readonly reason: string
}

/** Outcome of updating one target. */
export interface TargetUpdateResult {
  readonly name: string
  readonly kind: TargetKind
  readonly action: "unchanged" | "updated" | "deferred" | "failed" | "skipped-upstream-failed" | "skipped-unchanged-failure"
  readonly desiredIdentity: string | null
  readonly observedIdentity: string | null
  readonly status: TargetStatus
  readonly reason: string
}

/** Persisted failure record for unchanged-failure suppression and required-service retry backoff. */
export interface TargetFailureRecord {
  readonly desiredIdentity: string | null
  readonly reason: string
  readonly failedAt: string
  readonly workspaceDepsHash?: string | null
  /** Consecutive failed attempts for this unchanged desired identity (required services only). */
  readonly consecutiveFailures?: number
  /** ISO-8601 timestamp before which `wotter serve` suppresses retries for an unchanged required service. */
  readonly nextRetryAt?: string
}

/** Last logged state per target for deduplicating repeated logs and tracking health transitions. */
export interface TargetLogState {
  readonly status: TargetStatus
  readonly desiredIdentity: string | null
  /** Consecutive failed probe observations while tracking health-check degradation hysteresis. */
  readonly consecutiveFailures?: number
}

/** Persistent state file written by wotter in stateDir. */
export interface WotterState {
  workspaceDepsHash?: string
  /** Last refreshed dependency hash per standalone packageDir that owns its own package-lock.json. */
  standaloneDepsHashes?: Record<string, string>
  appliedIdentity: Record<string, string>
  failures: Record<string, TargetFailureRecord>
  lastLogged?: Record<string, TargetLogState>
  /** Codex `trusted_content_hash` values observed before a cache refresh; cleared once re-trusted. */
  staleCodexTrustHashes?: Record<string, string[]>
  /** Desired identity for which a service target already attempted its one-shot fallback restart. */
  fallbackRestartedIdentity?: Record<string, string>
}
