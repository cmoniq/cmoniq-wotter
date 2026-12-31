/**
 * Shared cyclic map-connection check store for `wotter serve` and the wotter web UI (SRQ-WOT-020).
 *
 * Converts every `wrong`, `not-installed`, and `not-checkable` check result into a
 * `ConnectionLayerEntry` rendered on the wotter web UI map, including connections whose
 * `from` or `to` tool is not installed.
 */
import { readConnectionData, type ConnectionData, type MapExtensionInvalidReason } from "@cmoniq/cmoniq-config"
import {
  checkConnections,
  type CheckedConnection,
  type ConnectionLayerEntry,
  type ConnectionResult,
} from "@cmoniq/cmoniq-map"

const MARKED_RESULTS: ReadonlySet<ConnectionResult> = new Set(["wrong", "not-installed", "not-checkable"])

/** Cached outcome of one connection-map check cycle. */
export interface MapConnectionCheckSnapshot {
  readonly checkedAt: string
  readonly extensionState: "loaded" | "absent" | "invalid"
  readonly extensionReason?: MapExtensionInvalidReason
  readonly results: readonly CheckedConnection[]
  readonly marked: readonly ConnectionLayerEntry[]
}

/** Store updated in every `wotter serve` cycle and read by `/api/map` and `/api/map/layers/health`. */
export interface MapConnectionCheckStore {
  refresh(): MapConnectionCheckSnapshot
  get(forceRefresh?: boolean): MapConnectionCheckSnapshot
}

/** Options for creating a `MapConnectionCheckStore`. */
export interface MapConnectionCheckStoreOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly nowMs?: () => number
  readonly readData?: () => ConnectionData
}

/** Convert check results into layer marks for `wrong`, `not-installed`, and `not-checkable`. */
export function toMarkedConnectionEntries(
  results: readonly CheckedConnection[],
): readonly ConnectionLayerEntry[] {
  const entries: ConnectionLayerEntry[] = []
  for (const item of results) {
    if (!MARKED_RESULTS.has(item.result)) continue
    const state = item.result === "wrong" ? "failed" : "attention"
    const text = item.reason ? `${item.result}: ${item.reason}` : item.result
    entries.push({
      from: item.from,
      to: item.to,
      type: item.type,
      state,
      text,
    })
  }
  return entries
}

/** Create a cyclic connection-map check store shared by `wotter serve` and the UI server. */
export function createMapConnectionCheckStore(
  options: MapConnectionCheckStoreOptions = {},
): MapConnectionCheckStore {
  const env = options.env ?? process.env
  const nowMs = options.nowMs ?? Date.now
  const readData = options.readData ?? (() => readConnectionData(env))
  let latest: MapConnectionCheckSnapshot | null = null

  const refresh = (): MapConnectionCheckSnapshot => {
    const checkedAt = new Date(nowMs()).toISOString()
    try {
      const data = readData()
      const results = checkConnections(data)
      latest = {
        checkedAt,
        extensionState: data.extension.state,
        ...(data.extension.state === "invalid" ? { extensionReason: data.extension.reason } : {}),
        results,
        marked: toMarkedConnectionEntries(results),
      }
    } catch {
      latest = {
        checkedAt,
        extensionState: "invalid",
        extensionReason: "read_error",
        results: [],
        marked: [],
      }
    }
    return latest
  }

  return {
    refresh,
    get(forceRefresh = false): MapConnectionCheckSnapshot {
      if (forceRefresh || latest === null) return refresh()
      return latest
    },
  }
}
