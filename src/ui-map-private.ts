/**
 * Privacy-preserving reader for the optional local private map overlay under `~/.config/cmoniq/`.
 *
 * Reads `~/.config/cmoniq/map.json` (honouring `XDG_CONFIG_HOME` and optional `CMONIQ_MAP_FILE`)
 * strictly in memory and never logs any name, address, path, or JSON parse snippet from the file.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isPlainObject, xdgConfigHome } from "@cmoniq/cmoniq-config"
import { PUBLIC_PART_IDS, type MapOverlay, type MapPart, type MapScope } from "@cmoniq/cmoniq-map"

/** Optional environment variable overriding the private map overlay file path. */
export const CMONIQ_MAP_ENV = "CMONIQ_MAP_FILE"

const CMONIQ_CONFIG_FOLDER = "cmoniq"
const PRIVATE_MAP_FILENAME = "map.json"
const PUBLIC_PART_ID_SET = new Set<string>(PUBLIC_PART_IDS)
const VALID_SCOPES = new Set<MapScope>(["cmoniq", "personal", "outside"])

/** Sanitized failure codes that never leak file contents or parser snippets. */
export type PrivateMapInvalidReason = "read_error" | "invalid_json" | "invalid_shape"

/** Outcome of checking for and reading the optional private map overlay. */
export type PrivateMapLoadResult =
  | { readonly status: "absent"; readonly overlay: null }
  | { readonly status: "loaded"; readonly overlay: MapOverlay }
  | { readonly status: "invalid"; readonly overlay: null; readonly reason: PrivateMapInvalidReason }

/** Resolve the path to the optional local private map file under `~/.config/cmoniq/`. */
export function cmoniqMapPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[CMONIQ_MAP_ENV]?.trim()
  if (explicit !== undefined && explicit.length > 0) return explicit
  return join(xdgConfigHome(env), CMONIQ_CONFIG_FOLDER, PRIVATE_MAP_FILENAME)
}

function isValidOptionalArray(value: unknown): boolean {
  return value === undefined || Array.isArray(value)
}

function isValidToolsSection(raw: unknown): boolean {
  if (raw === undefined) return true
  if (!isPlainObject(raw)) return false
  if (
    !isValidOptionalArray(raw["zones"]) ||
    !isValidOptionalArray(raw["groups"]) ||
    !isValidOptionalArray(raw["views"]) ||
    !isValidOptionalArray(raw["components"]) ||
    !isValidOptionalArray(raw["interfaces"])
  ) {
    return false
  }
  if (raw["types"] !== undefined && !isPlainObject(raw["types"])) return false
  if (raw["partOverrides"] !== undefined && !isPlainObject(raw["partOverrides"])) return false
  if (raw["libraries"] !== undefined && !isPlainObject(raw["libraries"])) return false
  if (raw["components"] !== undefined) {
    for (const item of raw["components"] as unknown[]) {
      if (!isPlainObject(item) || typeof item["id"] !== "string" || item["id"].trim().length === 0) return false
      if (item["name"] !== undefined && typeof item["name"] !== "string") return false
      if (item["scope"] !== undefined && !VALID_SCOPES.has(item["scope"] as MapScope)) return false
    }
  }
  if (raw["interfaces"] !== undefined) {
    for (const edge of raw["interfaces"] as unknown[]) {
      if (
        !isPlainObject(edge) ||
        typeof edge["from"] !== "string" ||
        typeof edge["to"] !== "string" ||
        typeof edge["type"] !== "string"
      ) {
        return false
      }
    }
  }
  return true
}

function isValidTopologySection(raw: unknown): boolean {
  if (raw === undefined) return true
  if (!isPlainObject(raw)) return false
  return (
    Array.isArray(raw["columns"]) &&
    Array.isArray(raw["zones"]) &&
    isPlainObject(raw["types"]) &&
    Array.isArray(raw["nodes"]) &&
    Array.isArray(raw["links"])
  )
}

function normalizeOverlayComponents(components: readonly Record<string, unknown>[]): readonly MapPart[] {
  return components.map((raw) => {
    const id = String(raw["id"])
    const isPublic = PUBLIC_PART_ID_SET.has(id)
    const hasScope = typeof raw["scope"] === "string" && VALID_SCOPES.has(raw["scope"] as MapScope)
    const hasName = typeof raw["name"] === "string" && raw["name"].length > 0
    return {
      ...(raw as unknown as MapPart),
      id,
      ...(hasName ? {} : isPublic ? {} : { name: id }),
      ...(hasScope ? {} : isPublic ? {} : { scope: "personal" as const }),
    }
  })
}

/**
 * Load the optional private map overlay from `~/.config/cmoniq/map.json` (or `CMONIQ_MAP_FILE`).
 *
 * Returns `status: "absent"` when the file does not exist and never throws or emits private names,
 * addresses, or raw JSON parser snippets in error codes.
 */
export function loadPrivateMapOverlay(env: NodeJS.ProcessEnv = process.env): PrivateMapLoadResult {
  const path = cmoniqMapPath(env)
  if (!existsSync(path)) return { status: "absent", overlay: null }

  let rawText: string
  try {
    rawText = readFileSync(path, "utf8")
  } catch {
    return { status: "invalid", overlay: null, reason: "read_error" }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { status: "invalid", overlay: null, reason: "invalid_json" }
  }

  if (!isPlainObject(parsed)) return { status: "invalid", overlay: null, reason: "invalid_shape" }
  if (!isValidToolsSection(parsed["tools"]) || !isValidTopologySection(parsed["topology"])) {
    return { status: "invalid", overlay: null, reason: "invalid_shape" }
  }

  const rawTools = parsed["tools"] as Record<string, unknown> | undefined
  const normalizedTools =
    rawTools !== undefined
      ? {
          ...(rawTools as NonNullable<MapOverlay["tools"]>),
          ...(Array.isArray(rawTools["components"])
            ? { components: normalizeOverlayComponents(rawTools["components"] as readonly Record<string, unknown>[]) }
            : {}),
        }
      : undefined

  const overlay: MapOverlay = {
    ...(typeof parsed["readOn"] === "string" ? { readOn: parsed["readOn"] } : {}),
    ...(typeof parsed["docsBase"] === "string" ? { docsBase: parsed["docsBase"] } : {}),
    ...(normalizedTools ? { tools: normalizedTools } : {}),
    ...(parsed["topology"] !== undefined ? { topology: parsed["topology"] as NonNullable<MapOverlay["topology"]> } : {}),
  }

  return { status: "loaded", overlay }
}
