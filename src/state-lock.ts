import { spawnSync } from "node:child_process"
import { closeSync, linkSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs"
import { dirname, join } from "node:path"
import type { DeferredServiceInfo, WotterState } from "./types.js"

/** File name for the single-flight update lock inside stateDir. */
export const LOCK_FILENAME = "update.lock"

/** File name for persisted wotter state inside stateDir. */
export const STATE_FILENAME = "state.json"

/** Check whether a PID refers to a live, non-zombie process. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const afterComm = stat.slice(stat.lastIndexOf(")") + 2)
    return afterComm[0] !== "Z"
  } catch {
    return true
  }
}

/** Held single-flight lock handle. */
export interface SingleFlightLock {
  readonly lockPath: string
  release(): void
}

/** Default wait budget (seconds) for `wotter update --wait`. */
export const DEFAULT_LOCK_WAIT_SECONDS = 240

function sleepSync(ms: number): void {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, Math.max(1, ms))
}

/**
 * Cross-platform exclusive-create (`wx`) single-flight lock with stale-PID recovery (SRQ-WOT-007).
 * Used automatically on non-Linux hosts (macOS/Windows) and exported directly for deterministic tests.
 */
export function acquireAtomicFileLock(
  stateDir: string,
  options: { readonly waitSeconds?: number; readonly pollMs?: number } = {},
): SingleFlightLock | null {
  mkdirSync(stateDir, { recursive: true })
  const lockPath = join(stateDir, LOCK_FILENAME)
  const waitMs =
    options.waitSeconds !== undefined && Number.isFinite(options.waitSeconds) && options.waitSeconds > 0
      ? Math.ceil(options.waitSeconds * 1000)
      : 0
  const pollMs = Math.max(10, options.pollMs ?? 50)
  const deadline = Date.now() + waitMs

  while (true) {
    try {
      const fd = openSync(lockPath, "wx")
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }) + "\n")
      } finally {
        closeSync(fd)
      }
      let held = true
      return {
        lockPath,
        release() {
          if (!held) return
          held = false
          rmSync(lockPath, { force: true })
        },
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      let reclaimed = false
      try {
        const owner = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: number }
        if (Number.isSafeInteger(owner?.pid) && owner.pid && owner.pid > 0 && !isProcessAlive(owner.pid)) {
          rmSync(lockPath, { force: true })
          reclaimed = true
        }
      } catch {
        // Incomplete or unreadable lock marker: never steal it.
      }
      if (reclaimed) continue
      if (Date.now() >= deadline) return null
      sleepSync(Math.min(pollMs, Math.max(1, deadline - Date.now())))
    }
  }
}

/** Lock the stable directory inode. The PID file is diagnostic and also fences older clients.
 * On Linux, flock(1) inherits the open file description so the kernel releases it on abrupt exit,
 * falling back cleanly to `acquireAtomicFileLock` if the `flock` binary is absent (ENOENT).
 * On non-Linux hosts, uses `acquireAtomicFileLock` directly.
 */
export function acquireSingleFlightLock(
  stateDir: string,
  options: { readonly waitSeconds?: number; readonly flockBinary?: string } = {},
): SingleFlightLock | null {
  if (process.platform !== "linux") {
    return acquireAtomicFileLock(stateDir, options)
  }
  mkdirSync(stateDir, { recursive: true })
  const lockPath = join(stateDir, LOCK_FILENAME)
  const fd = openSync(stateDir, "r")
  let held = false
  let fallbackAtomic = false
  try {
    const waitSeconds = options.waitSeconds
    const flockArgs =
      waitSeconds !== undefined && Number.isFinite(waitSeconds) && waitSeconds > 0
        ? ["-w", String(Math.ceil(waitSeconds)), "3"]
        : ["-n", "3"]
    // connection: outside — flock
    const lock = spawnSync(options.flockBinary ?? "flock", flockArgs, { stdio: ["ignore", "ignore", "pipe", fd] })
    if (lock.error) {
      if ((lock.error as NodeJS.ErrnoException).code === "ENOENT") {
        fallbackAtomic = true
      } else {
        throw lock.error
      }
    }
    if (!fallbackAtomic) {
      if (lock.status === 1) return null
      if (lock.status !== 0) throw new Error(`Cannot lock ${stateDir}: ${lock.stderr}`)

      if (existsSync(lockPath)) {
        // An older updater may still be writing its PID. Never reclaim an incomplete owner.
        let owner: { pid?: number }
        try {
          owner = JSON.parse(readFileSync(lockPath, "utf8"))
        } catch {
          return null
        }
        if (!Number.isSafeInteger(owner?.pid) || !owner.pid || owner.pid < 1 || isProcessAlive(owner.pid)) return null
        rmSync(lockPath, { force: true })
      }
      const tmp = `${lockPath}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }) + "\n")
      try {
        linkSync(tmp, lockPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return null
        throw error
      } finally {
        rmSync(tmp, { force: true })
      }
      held = true
      return {
        lockPath,
        release() {
          if (!held) return
          held = false
          try {
            rmSync(lockPath, { force: true })
          } finally {
            closeSync(fd)
          }
        },
      }
    }
  } finally {
    if (!held) closeSync(fd)
  }
  return acquireAtomicFileLock(stateDir, options)
}

/** Read wotter's persisted state file, returning an empty state when absent. */
export function readWotterState(stateDir: string): WotterState {
  const statePath = join(stateDir, STATE_FILENAME)
  if (!existsSync(statePath)) {
    return { appliedIdentity: {}, failures: {}, lastLogged: {} }
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as Partial<WotterState>
    return {
      workspaceDepsHash: typeof parsed.workspaceDepsHash === "string" ? parsed.workspaceDepsHash : undefined,
      ...(parsed.standaloneDepsHashes && typeof parsed.standaloneDepsHashes === "object"
        ? { standaloneDepsHashes: { ...parsed.standaloneDepsHashes } }
        : {}),
      appliedIdentity: parsed.appliedIdentity && typeof parsed.appliedIdentity === "object" ? { ...parsed.appliedIdentity } : {},
      failures: parsed.failures && typeof parsed.failures === "object" ? { ...parsed.failures } : {},
      lastLogged: parsed.lastLogged && typeof parsed.lastLogged === "object" ? { ...parsed.lastLogged } : {},
      ...(parsed.staleCodexTrustHashes && typeof parsed.staleCodexTrustHashes === "object"
        ? { staleCodexTrustHashes: { ...parsed.staleCodexTrustHashes } }
        : {}),
      ...(parsed.fallbackRestartedIdentity && typeof parsed.fallbackRestartedIdentity === "object"
        ? { fallbackRestartedIdentity: { ...parsed.fallbackRestartedIdentity } }
        : {}),
    }
  } catch {
    return { appliedIdentity: {}, failures: {}, lastLogged: {} }
  }
}

/** Persist wotter's state atomically via temp file + rename. */
export function writeWotterState(stateDir: string, state: WotterState): void {
  mkdirSync(stateDir, { recursive: true })
  const statePath = join(stateDir, STATE_FILENAME)
  const tmpPath = `${statePath}.${process.pid}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8")
  renameSync(tmpPath, statePath)
}

interface PendingRefreshDocument {
  readonly services?: unknown
  readonly details?: unknown
  readonly updatedAt?: unknown
}

function readPendingRefreshDoc(filePath: string): {
  readonly services: string[]
  readonly details: Record<string, DeferredServiceInfo>
} {
  if (!existsSync(filePath)) return { services: [], details: {} }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as PendingRefreshDocument
    const services = Array.isArray(parsed?.services)
      ? [...new Set(parsed.services.filter((s): s is string => typeof s === "string" && s.length > 0))].sort()
      : []
    const fallbackSince = typeof parsed?.updatedAt === "string" ? parsed.updatedAt : ""
    const rawDetails =
      parsed?.details && typeof parsed.details === "object" && !Array.isArray(parsed.details)
        ? (parsed.details as Record<string, unknown>)
        : {}
    const details: Record<string, DeferredServiceInfo> = {}
    for (const name of services) {
      const entry = rawDetails[name] as Partial<DeferredServiceInfo> | undefined
      const since = typeof entry?.since === "string" && entry.since.length > 0 ? entry.since : fallbackSince
      const blockers = Array.isArray(entry?.blockers)
        ? entry.blockers.filter((b): b is string => typeof b === "string" && b.length > 0)
        : []
      const reason = typeof entry?.reason === "string" ? entry.reason : ""
      if (since || blockers.length > 0 || reason) {
        details[name] = { since, blockers, reason }
      }
    }
    return { services, details }
  } catch {
    return { services: [], details: {} }
  }
}

/** Read the list of deferred service names from the pending-refresh marker file. */
export function readPendingRefresh(filePath: string): string[] {
  return readPendingRefreshDoc(filePath).services
}

/** Read persisted busy deferral wait metadata keyed by service name. */
export function readPendingRefreshDetails(filePath: string): Record<string, DeferredServiceInfo> {
  return readPendingRefreshDoc(filePath).details
}

/** Add or update a service deferral entry atomically, preserving the original `since` timestamp. */
export function recordDeferredService(
  filePath: string,
  serviceName: string,
  detail: { readonly blockers?: readonly string[]; readonly reason?: string; readonly nowIso?: string } = {},
): string[] {
  const existing = readPendingRefreshDoc(filePath)
  const merged = [...new Set([...existing.services, serviceName])].sort()
  const nowIso = detail.nowIso ?? new Date().toISOString()
  const prior = existing.details[serviceName]
  const details: Record<string, DeferredServiceInfo> = {
    ...existing.details,
    [serviceName]: {
      since: prior?.since && prior.since.length > 0 ? prior.since : nowIso,
      blockers: [...(detail.blockers ?? prior?.blockers ?? [])],
      reason: detail.reason ?? prior?.reason ?? "",
    },
  }
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify({ services: merged, details, updatedAt: nowIso }, null, 2)}\n`, "utf8")
  renameSync(tmpPath, filePath)
  return merged
}

/** Remove a service name from the pending-refresh marker file (deleting file when empty). */
export function clearDeferredService(filePath: string, serviceName: string): void {
  const existing = readPendingRefreshDoc(filePath)
  const remaining = existing.services.filter((name) => name !== serviceName)
  if (remaining.length === 0) {
    rmSync(filePath, { force: true })
    return
  }
  const details: Record<string, DeferredServiceInfo> = {}
  for (const name of remaining) {
    if (existing.details[name]) details[name] = existing.details[name]
  }
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  writeFileSync(
    tmpPath,
    `${JSON.stringify({ services: remaining, details, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  )
  renameSync(tmpPath, filePath)
}
