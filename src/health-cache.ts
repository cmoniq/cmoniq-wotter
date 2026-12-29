/** Outcome of probing one health check (matches `runHealthCheck`). */
export interface HealthCheckResult {
  readonly ok: boolean
  readonly reason: string
}

/**
 * Multiplier on `pollIntervalSeconds` before a cached health result expires for passive readers.
 *
 * A `wotter serve` update cycle executes its probes and then sleeps for `pollIntervalSeconds`, so
 * consecutive cycles are slightly longer than `1 * pollIntervalSeconds`. Allowing `2` intervals
 * lets the dashboard reuse the latest update-cycle result without racing the next cycle, while
 * still falling back to a live probe if updates stay locked out for two full intervals.
 */
export const HEALTH_CACHE_MAX_AGE_MULTIPLIER = 2

/** How a caller requests a target's health-check result from the shared cache. */
export type HealthCacheMode = "reuse" | "refresh" | "force"

interface CachedHealthEntry {
  readonly result: HealthCheckResult
  readonly checkedAtMs: number
  readonly seq: number
}

/** Shared single-flight health-check cache used by `wotter serve` update cycles and its status UI. */
export interface HealthCheckCache {
  /** Monotonically increasing revision bumped whenever any probe result is recorded. */
  readonly version: number
  /** Return a cached or in-flight probe result, or execute `probe`, according to `mode`. */
  resolve(
    targetName: string,
    probe: () => Promise<HealthCheckResult>,
    mode: HealthCacheMode,
  ): Promise<HealthCheckResult>
  /** Record a freshly verified health-check result (e.g. after a required service restart succeeds). */
  record(targetName: string, result: HealthCheckResult): void
}

/** Create an in-memory shared health-check cache with single-flight coalescing and bounded passive TTL. */
export function createHealthCheckCache(options: {
  readonly maxAgeMs: number
  readonly nowMs?: () => number
}): HealthCheckCache {
  const maxAgeMs = Math.max(0, options.maxAgeMs)
  const nowMs = options.nowMs ?? Date.now
  const entries = new Map<string, CachedHealthEntry>()
  const inFlight = new Map<string, Promise<HealthCheckResult>>()
  let revision = 0
  let nextSeq = 0

  const startProbe = (targetName: string, probe: () => Promise<HealthCheckResult>): Promise<HealthCheckResult> => {
    const seq = ++nextSeq
    const task = probe()
      .then((result) => {
        const existing = entries.get(targetName)
        if (!existing || seq >= existing.seq) {
          entries.set(targetName, { result, checkedAtMs: nowMs(), seq })
          revision += 1
        }
        return result
      })
      .finally(() => {
        if (inFlight.get(targetName) === task) inFlight.delete(targetName)
      })
    inFlight.set(targetName, task)
    return task
  }

  return {
    get version(): number {
      return revision
    },

    resolve(targetName, probe, mode) {
      if (mode === "force") {
        return startProbe(targetName, probe)
      }
      const running = inFlight.get(targetName)
      if (running) return running
      if (mode === "reuse") {
        const cached = entries.get(targetName)
        if (cached && nowMs() - cached.checkedAtMs < maxAgeMs) {
          return Promise.resolve(cached.result)
        }
      }
      return startProbe(targetName, probe)
    },

    record(targetName, result) {
      const seq = ++nextSeq
      entries.set(targetName, { result, checkedAtMs: nowMs(), seq })
      revision += 1
    },
  }
}
