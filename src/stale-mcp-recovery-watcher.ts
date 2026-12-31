import {
  diagnoseStaleMcpServers,
  type PublishedStaleMcpServer,
  type StaleMcpDiagnosis,
} from "./stale-mcp-guidance.js"
import { publishStaleMcpDiagnosis, type PublishMcpServersOptions } from "./publish-mcp-servers.js"

/** Default interval in milliseconds between inter-poll stale MCP recovery checks. */
export const DEFAULT_STALE_MCP_RECHECK_MS = 1_000

/** Options controlling the inter-poll stale MCP recovery watcher. */
export interface StaleMcpRecoveryWatcherOptions extends PublishMcpServersOptions {
  /** Recheck interval in milliseconds while at least one stale MCP server is tracked. */
  readonly recheckIntervalMs?: number
  /** Abort signal that stops the watcher when the enclosing serve loop stops. */
  readonly signal?: AbortSignal
  /** Injectable diagnosis function (defaults to `diagnoseStaleMcpServers`). */
  readonly diagnose?: (entries: readonly PublishedStaleMcpServer[]) => StaleMcpDiagnosis
  /** Injectable publication function (defaults to `publishStaleMcpDiagnosis`). */
  readonly publish?: (diagnosis: StaleMcpDiagnosis, options: PublishMcpServersOptions) => Promise<boolean>
  /** Optional callback notified whenever one or more stale servers clear and publish. */
  readonly onCleared?: (diagnosis: StaleMcpDiagnosis) => void
}

/** Running inter-poll recovery watcher handle. */
export interface StaleMcpRecoveryWatcher {
  /** True while the watcher is still actively tracking at least one stale MCP server. */
  readonly active: boolean
  /** Run one revalidation pass immediately (coalesced with any in-flight pass). */
  recheckNow(): Promise<StaleMcpDiagnosis>
  /** Stop scheduling further checks and wait for any in-flight publication to finish. */
  stop(): Promise<void>
}

const EMPTY_DIAGNOSIS: StaleMcpDiagnosis = { stale: [], guidance: [], cleared: [] }

/**
 * Watch a set of reported stale MCP server processes between `wotter serve` poll cycles (`t-792434`).
 *
 * Read-only: never restarts servers, never modifies permissions, and never logs process environment
 * values. Whenever a tracked PID exits (`/mcp` reconnect) or reloads itself onto `desiredIdentity`,
 * publishes the cleared or narrowed guidance snapshot immediately before the next poll cycle.
 */
export function startStaleMcpRecoveryWatcher(
  initialStale: readonly PublishedStaleMcpServer[],
  options: StaleMcpRecoveryWatcherOptions = {},
): StaleMcpRecoveryWatcher {
  if (initialStale.length === 0 || options.signal?.aborted) {
    return {
      get active() {
        return false
      },
      recheckNow: async () => EMPTY_DIAGNOSIS,
      stop: async () => {},
    }
  }

  const recheckIntervalMs = Math.max(10, Math.floor(options.recheckIntervalMs ?? DEFAULT_STALE_MCP_RECHECK_MS))
  const diagnose = options.diagnose ?? diagnoseStaleMcpServers
  const publish = options.publish ?? publishStaleMcpDiagnosis
  const publishOptions: PublishMcpServersOptions = {
    env: options.env,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    logger: options.logger,
  }

  let tracked: readonly PublishedStaleMcpServer[] = [...initialStale]
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let inflight: Promise<StaleMcpDiagnosis> | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const scheduleNext = () => {
    if (stopped || tracked.length === 0 || options.signal?.aborted) return
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void runPass().finally(() => scheduleNext())
    }, recheckIntervalMs)
    timer.unref?.()
  }

  const runPass = (): Promise<StaleMcpDiagnosis> => {
    if (inflight) return inflight
    const promise = (async (): Promise<StaleMcpDiagnosis> => {
      if (stopped || tracked.length === 0) return EMPTY_DIAGNOSIS
      const diagnosis = diagnose(tracked)
      if (diagnosis.cleared.length === 0) return diagnosis

      const published = await publish(diagnosis, publishOptions)
      if (published) {
        tracked = diagnosis.stale
        options.onCleared?.(diagnosis)
        if (tracked.length === 0) {
          stopped = true
          clearTimer()
        }
      }
      return diagnosis
    })().finally(() => {
      inflight = null
    })
    inflight = promise
    return promise
  }

  const onAbort = () => {
    stopped = true
    clearTimer()
  }
  options.signal?.addEventListener("abort", onAbort, { once: true })
  scheduleNext()

  return {
    get active() {
      return !stopped && tracked.length > 0
    },
    recheckNow: runPass,
    stop: async () => {
      stopped = true
      clearTimer()
      options.signal?.removeEventListener("abort", onAbort)
      if (inflight) {
        await inflight.catch(() => {})
      }
    },
  }
}
