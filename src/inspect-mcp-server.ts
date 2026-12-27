import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import {
  computePackageSourceIdentity,
  loadedBuildOf,
  readPackageBuildIdentity,
  resolveScriptToken,
  type LoadedBuild,
} from "./build-identity.js"
import type { McpServerProcessSnapshot, McpServerTarget, TargetSnapshot } from "./types.js"

/** Shell/wrapper binaries skipped when walking from an MCP server to its owning IDE host process. */
const WRAPPER_NAMES = new Set(["sh", "bash", "dash", "zsh", "env"])

/** Maximum parent hops inspected when locating the owning IDE process of an MCP server. */
const MAX_IDE_WALK_HOPS = 8

/** Minimal process view used to match and inspect running stdio MCP server processes. */
export interface RunningProcessCandidate {
  readonly pid: number
  readonly parentPid: number
  readonly cmdline: readonly string[]
  readonly entryScript: string | null
  readonly loaded: LoadedBuild | null
  readonly idePid: number | null
  readonly ideName: string | null
}

/** Injectable runtime probes for deterministic MCP server inspection and testing. */
export interface McpServerInspectDeps {
  readonly listProcesses?: () => readonly RunningProcessCandidate[]
}

/** Parse `(comm)` and `ppid` from Linux `/proc/<pid>/stat`, returning null when unreadable. */
function readProcStat(pid: number): { readonly comm: string; readonly ppid: number } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const open = stat.indexOf("(")
    const close = stat.lastIndexOf(")")
    if (open < 0 || close <= open) return null
    const comm = stat.slice(open + 1, close)
    const fields = stat.slice(close + 2).split(" ")
    const ppid = Number(fields[1])
    if (!Number.isInteger(ppid) || ppid < 0) return null
    return { comm, ppid }
  } catch {
    return null
  }
}

/** Read argv[0] basename (falling back to /proc/<pid>/stat comm) for a process. */
function processNameOf(pid: number, comm: string): string {
  try {
    const first = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0]
    if (first) return basename(first)
  } catch {
    // Fall back to stat comm.
  }
  return comm
}

/** Resolve the owning IDE host PID and name for an MCP server from its direct parent PID. */
function resolveOwningIde(parentPid: number): { readonly idePid: number | null; readonly ideName: string | null } {
  if (!Number.isInteger(parentPid) || parentPid <= 1) return { idePid: null, ideName: null }
  const visited = new Set<number>()
  let cursor = parentPid
  for (let hop = 0; hop < MAX_IDE_WALK_HOPS; hop += 1) {
    if (!Number.isInteger(cursor) || cursor <= 1 || visited.has(cursor)) break
    visited.add(cursor)
    const stat = readProcStat(cursor)
    if (!stat) return { idePid: cursor, ideName: null }
    const name = processNameOf(cursor, stat.comm)
    if (!WRAPPER_NAMES.has(name.toLowerCase())) {
      return { idePid: cursor, ideName: name }
    }
    cursor = stat.ppid
  }
  return { idePid: parentPid, ideName: null }
}

/** List all readable Node/JS processes on Linux via `/proc` without mutating any process. */
export function listLinuxJsProcesses(): RunningProcessCandidate[] {
  if (process.platform !== "linux") return []
  let entries: string[]
  try {
    entries = readdirSync("/proc")
  } catch {
    return []
  }

  const results: RunningProcessCandidate[] = []
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    if (pid === process.pid) continue

    let cmdline: string[]
    try {
      cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean)
    } catch {
      continue
    }
    if (cmdline.length === 0) continue

    let entryScript: string | null = null
    for (const token of cmdline.slice(1)) {
      const resolved = resolveScriptToken(token)
      if (resolved) {
        entryScript = resolved
        break
      }
    }
    if (!entryScript) entryScript = resolveScriptToken(cmdline[0]!)
    if (!entryScript) continue

    const stat = readProcStat(pid)
    const parentPid = stat?.ppid ?? 0
    const { idePid, ideName } = resolveOwningIde(parentPid)
    results.push({
      pid,
      parentPid,
      cmdline,
      entryScript,
      loaded: loadedBuildOf(pid),
      idePid,
      ideName,
    })
  }
  return results
}

/** Check whether `cmdline` carries all required `commandMatch` tokens in order after the script token. */
function matchesCommandTokens(cmdline: readonly string[], commandMatch: readonly string[]): boolean {
  let scriptIndex = -1
  for (let i = 1; i < cmdline.length; i += 1) {
    if (resolveScriptToken(cmdline[i]!) !== null) {
      scriptIndex = i
      break
    }
  }
  const args = scriptIndex >= 0 ? cmdline.slice(scriptIndex + 1) : cmdline.slice(1)
  let searchFrom = 0
  for (const required of commandMatch) {
    const idx = args.indexOf(required, searchFrom)
    if (idx < 0) return false
    searchFrom = idx + 1
  }
  return true
}

/** Resolve the canonical dist directory of a package (following symlinks when present). */
function canonicalDistDir(absPkg: string): string {
  const distDir = join(absPkg, "dist")
  try {
    return realpathSync(distDir)
  } catch {
    return distDir
  }
}

/** Judge whether one matching MCP server process is running the current build or is stale. */
function evaluateProcess(
  candidate: RunningProcessCandidate,
  desiredBuild: string | null,
): McpServerProcessSnapshot {
  const loaded = candidate.loaded
  if (!loaded) {
    return {
      pid: candidate.pid,
      parentPid: candidate.parentPid,
      idePid: candidate.idePid,
      ideName: candidate.ideName,
      status: "stale",
      loadedIdentity: null,
      reason: `PID ${candidate.pid} carries no readable build metadata`,
    }
  }

  // Case 1: process already self-reloaded via execve and stamped its loaded identity into /proc/<pid>/environ.
  if (loaded.envIdentity) {
    if (desiredBuild && loaded.envIdentity === desiredBuild) {
      return {
        pid: candidate.pid,
        parentPid: candidate.parentPid,
        idePid: candidate.idePid,
        ideName: candidate.ideName,
        status: "current",
        loadedIdentity: loaded.envIdentity,
        reason: `PID ${candidate.pid} serves build ${loaded.envIdentity}`,
      }
    }
    return {
      pid: candidate.pid,
      parentPid: candidate.parentPid,
      idePid: candidate.idePid,
      ideName: candidate.ideName,
      status: "stale",
      loadedIdentity: loaded.envIdentity,
      reason: `PID ${candidate.pid} serves ${loaded.envIdentity}, expected ${desiredBuild ?? "unknown"}`,
    }
  }

  // Case 2: initial process (before any self-execve or pre-rollout build).
  if (!desiredBuild || !loaded.identity) {
    return {
      pid: candidate.pid,
      parentPid: candidate.parentPid,
      idePid: candidate.idePid,
      ideName: candidate.ideName,
      status: "stale",
      loadedIdentity: loaded.identity,
      reason: `PID ${candidate.pid} carries no build identity stamp`,
    }
  }
  if (loaded.identity !== desiredBuild) {
    return {
      pid: candidate.pid,
      parentPid: candidate.parentPid,
      idePid: candidate.idePid,
      ideName: candidate.ideName,
      status: "stale",
      loadedIdentity: loaded.identity,
      reason: `PID ${candidate.pid} serves ${loaded.identity}, expected ${desiredBuild}`,
    }
  }

  // Prefer `identitySinceMs` (preserved across same-content rebuilds) over raw mtime.
  const identityChangedAfterStart =
    loaded.startedAt !== null &&
    loaded.identitySinceMs !== undefined &&
    loaded.identitySinceMs !== null &&
    loaded.identitySinceMs > loaded.startedAt
  const legacyReplacedAfterStart =
    (loaded.identitySinceMs === undefined || loaded.identitySinceMs === null) && loaded.replacedAfterStart

  if (identityChangedAfterStart || legacyReplacedAfterStart) {
    return {
      pid: candidate.pid,
      parentPid: candidate.parentPid,
      idePid: candidate.idePid,
      ideName: candidate.ideName,
      status: "stale",
      loadedIdentity: `${loaded.identity} (stale-in-memory)`,
      reason: `dist build ${desiredBuild} replaced after PID ${candidate.pid} started`,
    }
  }

  return {
    pid: candidate.pid,
    parentPid: candidate.parentPid,
    idePid: candidate.idePid,
    ideName: candidate.ideName,
    status: "current",
    loadedIdentity: loaded.identity,
    reason: `PID ${candidate.pid} serves build ${loaded.identity}`,
  }
}

/**
 * Inspect all running MCP server processes matching `target` without stopping or restarting any process.
 */
export function inspectMcpServerTarget(
  target: McpServerTarget,
  repoRoot: string,
  upstreamDesired: ReadonlyMap<string, string | null>,
  deps: McpServerInspectDeps = {},
  packageTarget?: string,
): TargetSnapshot {
  if (!target.packageDir) {
    return {
      name: target.name,
      kind: target.kind,
      tool: target.tool,
      desiredIdentity: null,
      observedIdentity: "0 running",
      status: "current",
      reason: `no installed package directory resolved for ${target.tool} MCP server`,
      dependsOn: target.dependsOn,
      processes: [],
    }
  }
  const absPkg = resolve(repoRoot, target.packageDir)
  if (!existsSync(absPkg)) {
    return {
      name: target.name,
      kind: target.kind,
      tool: target.tool,
      desiredIdentity: null,
      observedIdentity: "0 running",
      status: "current",
      reason: `package directory not found for ${target.tool} MCP server`,
      dependsOn: target.dependsOn,
      processes: [],
    }
  }
  const distPrefix = `${canonicalDistDir(absPkg)}/`
  const onDiskBuild = readPackageBuildIdentity(absPkg)
  const desired =
    onDiskBuild ??
    (packageTarget ? upstreamDesired.get(packageTarget) ?? null : null) ??
    computePackageSourceIdentity(repoRoot, absPkg)

  const candidates = (deps.listProcesses ?? listLinuxJsProcesses)()
  const matching = candidates.filter(
    (proc) =>
      proc.entryScript !== null &&
      proc.entryScript.startsWith(distPrefix) &&
      matchesCommandTokens(proc.cmdline, target.commandMatch),
  )

  const processes = matching.map((proc) => evaluateProcess(proc, desired))
  const stale = processes.filter((proc) => proc.status === "stale")

  if (stale.length > 0) {
    const details = stale.map((proc) => {
      const owner = proc.idePid ?? proc.parentPid
      const label = proc.ideName ? ` (${proc.ideName})` : ""
      return `pid=${proc.pid} idePid=${owner}${label}`
    })
    return {
      name: target.name,
      kind: target.kind,
      tool: target.tool,
      desiredIdentity: desired,
      observedIdentity: `${stale.length}/${processes.length} stale`,
      status: "stale",
      reason: `stale ${target.tool} MCP server(s): ${details.join(", ")}`,
      dependsOn: target.dependsOn,
      processes,
    }
  }

  if (processes.length > 0) {
    return {
      name: target.name,
      kind: target.kind,
      tool: target.tool,
      desiredIdentity: desired,
      observedIdentity: desired,
      status: "current",
      reason: `${processes.length} running ${target.tool} MCP server(s) current`,
      dependsOn: target.dependsOn,
      processes,
    }
  }

  return {
    name: target.name,
    kind: target.kind,
    tool: target.tool,
    desiredIdentity: desired,
    observedIdentity: "0 running",
    status: "current",
    reason: `no running ${target.tool} MCP server processes`,
    dependsOn: target.dependsOn,
    processes: [],
  }
}
