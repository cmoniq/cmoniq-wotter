/**
 * Build wotter's live `"Health"` layer snapshot for `@cmoniq/cmoniq-map` from `wotter status`
 * target snapshots.
 *
 * Parts with no matching target emit no entry so they show no status sign on the map.
 */
import {
  DEFAULT_LAYER_TIMEOUT_MS,
  findWorstLayerState,
  type ConnectionLayerEntry,
  type LayerDetail,
  type LayerEntry,
  type LayerSnapshot,
  type LayerState,
  type MapDocument,
} from "@cmoniq/cmoniq-map"
import type { TargetSnapshot, TargetStatus, WotterConfig, WotterTarget } from "./types.js"

/** Layer identifier for wotter's health layer inside `@cmoniq/cmoniq-map`. */
export const HEALTH_LAYER_ID = "wotter"

/** Human-readable name shown on the layer toggle and inspector panel. */
export const HEALTH_LAYER_NAME = "Health"

/** Relative loopback HTTP endpoint serving wotter's live health layer snapshot. */
export const HEALTH_LAYER_ENDPOINT = "/api/map/layers/health"

/** Pro packages and shared libraries collapse onto their canonical map part. */
const TOOL_TO_MAP_PART: Readonly<Record<string, string>> = {
  "quotapus-pro": "quotapus",
  "tracehound-pro": "tracehound",
  "cmoniq-config": "registry",
  "cmon-logging": "logs",
  redactor: "logs",
}

const TARGET_STATUS_SEVERITY: Readonly<Record<TargetStatus, number>> = {
  failed: 0,
  outdated: 1,
  stale: 2,
  deferred: 3,
  unknown: 4,
  current: 5,
}

/** Map a Cmoniq tool or Pro package slug to its canonical map part ID. */
export function normalizeToolToMapPart(rawName: string): string {
  return TOOL_TO_MAP_PART[rawName] ?? rawName
}

/** Convert a `wotter` target status to `@cmoniq/cmoniq-map`'s three-level layer state. */
export function targetStatusToLayerState(status: TargetStatus): LayerState {
  if (status === "current") return "ok"
  if (status === "failed") return "failed"
  return "attention"
}

function inferPartIdForSnapshot(
  snapshot: TargetSnapshot,
  targetConfig: WotterTarget | undefined,
  validPartIds: ReadonlySet<string>,
): string | null {
  const pick = (raw: string | undefined): string | null => {
    if (!raw) return null
    const normalized = normalizeToolToMapPart(raw)
    return validPartIds.has(normalized) ? normalized : null
  }

  switch (snapshot.kind) {
    case "npm-package":
      return pick(targetConfig?.kind === "npm-package" ? targetConfig.tool : snapshot.name.replace(/^npm-/, ""))
    case "mcp-server":
      return pick(
        snapshot.tool ??
          (targetConfig?.kind === "mcp-server" ? targetConfig.tool : snapshot.name.replace(/^mcp-/, "")),
      )
    case "skills-rizzplay":
      if (targetConfig?.kind === "skills-rizzplay") {
        if (targetConfig.mode === "tool") return pick(targetConfig.tool)
        return snapshot.name.startsWith("deck-") ? pick(snapshot.name.slice("deck-".length)) : null
      }
      if (snapshot.name.startsWith("skills-")) return pick(snapshot.name.slice("skills-".length))
      if (snapshot.name.startsWith("deck-")) return pick(snapshot.name.slice("deck-".length))
      return null
    case "service": {
      if (targetConfig?.kind === "service" && targetConfig.tool) return pick(targetConfig.tool)
      if (snapshot.name === "opencode") return pick("agents")
      return (
        pick(snapshot.name) ??
        pick(snapshot.name.replace(/^svc-/, "")) ??
        pick(snapshot.name.replace(/-(?:ui|tunnel)$/, ""))
      )
    }
    case "package-build":
      return pick(snapshot.name.startsWith("pkg-") ? snapshot.name.slice("pkg-".length) : snapshot.name)
    case "ide-plugin-slot":
      return pick("ide-adapter")
    case "health-check":
      return (
        pick(targetConfig?.kind === "health-check" ? targetConfig.tool : undefined) ??
        pick(snapshot.name) ??
        pick(snapshot.name.replace(/^health-/, ""))
      )
  }
}

function buildPartSummaryText(sortedSnapshots: readonly TargetSnapshot[]): string {
  if (sortedSnapshots.length === 1) {
    const only = sortedSnapshots[0]!
    return only.reason ? `${only.name}: ${only.status} — ${only.reason}` : `${only.name}: ${only.status}`
  }

  const nonCurrent = sortedSnapshots.filter((item) => item.status !== "current")
  const currentCount = sortedSnapshots.length - nonCurrent.length
  if (nonCurrent.length === 0) return `${currentCount} targets current`

  const statusOrder: readonly TargetStatus[] = ["failed", "outdated", "stale", "deferred", "unknown"]
  const parts: string[] = []
  for (const status of statusOrder) {
    const matching = nonCurrent.filter((item) => item.status === status)
    if (matching.length === 0) continue
    const names = matching.map((item) => item.name).slice(0, 2).join(", ")
    const extra = matching.length > 2 ? ` +${matching.length - 2}` : ""
    parts.push(`${matching.length} ${status} (${names}${extra})`)
  }
  if (currentCount > 0) parts.push(`${currentCount} current`)
  return parts.join(", ")
}

function targetDetailLink(targetName: string): string {
  return `#target=${encodeURIComponent(targetName)}`
}

/**
 * Build wotter's `"Health"` `LayerSnapshot` for `map` from live `wotter status` target snapshots.
 *
 * Parts without any matching target receive no entry so they show no status sign on the map.
 */
export function buildHealthLayerSnapshot(
  map: MapDocument,
  config: WotterConfig,
  snapshots: readonly TargetSnapshot[],
  checkedAt: string,
  connections?: readonly ConnectionLayerEntry[],
): LayerSnapshot {
  const validPartIds = new Set<string>([
    ...map.tools.components.map((part) => part.id),
    ...(map.topology?.nodes ?? []).map((node) => node.id),
  ])

  const explicitTargetToParts = new Map<string, Set<string>>()
  const registerHealthTargets = (partId: string, healthTargets: readonly string[] | undefined): void => {
    if (!healthTargets) return
    for (const targetName of healthTargets) {
      let partIds = explicitTargetToParts.get(targetName)
      if (!partIds) {
        partIds = new Set<string>()
        explicitTargetToParts.set(targetName, partIds)
      }
      partIds.add(partId)
    }
  }
  for (const part of map.tools.components) registerHealthTargets(part.id, part.health)
  for (const node of map.topology?.nodes ?? []) registerHealthTargets(node.id, node.health)

  const targetConfigByName = new Map<string, WotterTarget>(config.targets.map((target) => [target.name, target]))
  const snapshotsByPart = new Map<string, TargetSnapshot[]>()
  const attachSnapshot = (partId: string, snapshot: TargetSnapshot): void => {
    let list = snapshotsByPart.get(partId)
    if (!list) {
      list = []
      snapshotsByPart.set(partId, list)
    }
    if (!list.some((existing) => existing.name === snapshot.name)) list.push(snapshot)
  }

  for (const snapshot of snapshots) {
    const explicitParts = explicitTargetToParts.get(snapshot.name)
    if (explicitParts && explicitParts.size > 0) {
      for (const partId of explicitParts) attachSnapshot(partId, snapshot)
      continue
    }
    const inferredPart = inferPartIdForSnapshot(snapshot, targetConfigByName.get(snapshot.name), validPartIds)
    if (inferredPart) attachSnapshot(inferredPart, snapshot)
  }

  const entries: LayerEntry[] = []
  for (const [partId, partSnapshots] of [...snapshotsByPart.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...partSnapshots].sort(
      (a, b) =>
        (TARGET_STATUS_SEVERITY[a.status] ?? 4) - (TARGET_STATUS_SEVERITY[b.status] ?? 4) ||
        a.name.localeCompare(b.name),
    )
    const worstState = findWorstLayerState(sorted.map((item) => targetStatusToLayerState(item.status)))
    if (worstState === null) continue

    const primary = sorted[0]!
    const details: readonly LayerDetail[] | undefined =
      sorted.length > 1
        ? sorted.map((item) => ({
            label: item.name,
            text: item.reason ? `${item.status} — ${item.reason}` : item.status,
            state: targetStatusToLayerState(item.status),
            link: targetDetailLink(item.name),
          }))
        : undefined

    entries.push({
      part: partId,
      state: worstState,
      text: buildPartSummaryText(sorted),
      link: targetDetailLink(primary.name),
      ...(details ? { details } : {}),
    })
  }

  return {
    id: HEALTH_LAYER_ID,
    name: HEALTH_LAYER_NAME,
    status: "ready",
    checkedAt,
    timeoutMs: DEFAULT_LAYER_TIMEOUT_MS,
    entries,
    ...(connections && connections.length > 0 ? { connections: [...connections] } : {}),
  }
}

/** Build an explicit unavailable snapshot for the health layer (always empties entries). */
export function buildUnavailableHealthLayer(reason: string): LayerSnapshot {
  return {
    id: HEALTH_LAYER_ID,
    name: HEALTH_LAYER_NAME,
    status: "unavailable",
    reason,
    timeoutMs: DEFAULT_LAYER_TIMEOUT_MS,
    entries: [],
  }
}
