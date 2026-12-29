import type { HealthCheckCache } from "./health-cache.js"
import type { TargetSnapshot } from "./types.js"

/** Cached status payload entry served by `GET /api/status`. */
export interface StatusSnapshotEntry {
  readonly targets: readonly TargetSnapshot[]
  readonly checkedAt: string
  readonly atMs: number
  readonly healthVersion: number
}

/** Options controlling the read-only UI status snapshot cache. */
export interface UiSnapshotCacheOptions {
  readonly cacheTtlMs: number
  readonly healthCache?: HealthCheckCache
  readonly nowMs?: () => number
  readonly fetchSnapshots: (forceRefresh: boolean) => Promise<readonly TargetSnapshot[]>
}

/** Status snapshot cache coordinating TTL reuse, shared health-cache revisions, and forced refreshes. */
export interface UiSnapshotCache {
  get(forceRefresh: boolean): Promise<StatusSnapshotEntry>
}

/** Create the snapshot cache for `wotter`'s loopback status UI server. */
export function createUiSnapshotCache(options: UiSnapshotCacheOptions): UiSnapshotCache {
  const cacheTtlMs = Math.max(0, options.cacheTtlMs)
  const nowMs = options.nowMs ?? Date.now
  const healthCache = options.healthCache
  let cached: StatusSnapshotEntry | null = null
  let inFlight: Promise<StatusSnapshotEntry> | null = null
  let nextSeq = 0
  let latestWrittenSeq = 0

  const refresh = (forceRefresh: boolean): Promise<StatusSnapshotEntry> => {
    const seq = ++nextSeq
    const task = options
      .fetchSnapshots(forceRefresh)
      .then((targets) => {
        const atMs = nowMs()
        const entry: StatusSnapshotEntry = {
          targets,
          checkedAt: new Date(atMs).toISOString(),
          atMs,
          healthVersion: healthCache?.version ?? 0,
        }
        if (seq >= latestWrittenSeq) {
          latestWrittenSeq = seq
          cached = entry
        }
        return entry
      })
      .finally(() => {
        if (inFlight === task) inFlight = null
      })
    inFlight = task
    return task
  }

  // Standalone UI servers warm their cache on startup; under `wotter serve` the first update cycle
  // runs immediately and populates the shared `healthCache`, avoiding a duplicate startup probe.
  if (cacheTtlMs > 0 && !healthCache) {
    void refresh(false).catch(() => {})
  }

  return {
    async get(forceRefresh: boolean): Promise<StatusSnapshotEntry> {
      if (forceRefresh) return refresh(true)
      const currentHealthVersion = healthCache?.version ?? 0
      if (cacheTtlMs > 0 && cached) {
        if (cached.healthVersion !== currentHealthVersion) {
          return inFlight ?? refresh(false)
        }
        if (nowMs() - cached.atMs >= cacheTtlMs && !inFlight) {
          void refresh(false).catch(() => {})
        }
        return cached
      }
      if (inFlight) return inFlight
      return refresh(false)
    },
  }
}
