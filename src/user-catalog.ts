/**
 * Bundled single-source Cmoniq catalog loader, read-only pack discovery, and allowlist resolver.
 *
 * Reads `dist/assets/catalog.json` emitted at build time from `cmoniq-umbrella.json`,
 * `bundles.json`, `releases.json`, and `prompts.json` so User Mode and `wotter mcp` work
 * identically anywhere on disk without requiring a monorepo checkout.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { formatRefusal } from "./refusal.js"

/** One published free Cmoniq CLI in the bundled allowlist catalog. */
export interface CatalogTool {
  readonly tool: string
  readonly packageName: string
  readonly binName: string
  readonly tagline: string
  readonly layer: string
  readonly tier: string
  readonly installCommand: string | null
  /** The version of the tested set of the pack this tool belongs to. */
  readonly testedVersion: string
  readonly hasInit: boolean
  readonly hasDaemon: boolean
  readonly daemonCommand: string | null
  readonly requiresConfigBeforeCheck: boolean
  readonly hasRizzdeck: boolean
  readonly hasMcp: boolean
  readonly hasIdeCli: boolean
  readonly modifiesHomeProxySettings: boolean
  readonly verifyCommands: readonly string[]
  /** The command that refreshes this tool's own installation; `null` when the tool has none. */
  readonly updateCommand: string | null
  /** The command that checks this tool's installation; `null` when the tool has none. */
  readonly doctorCommand: string | null
  readonly undoCommand: string
  readonly cooperatesWith: readonly string[]
}

/** One preview-only (unreleased) Cmoniq tool that must never be installed. */
export interface CatalogPreviewTool {
  readonly tool: string
  readonly tier: string
  readonly layer: string
  readonly tagline: string
}

/** One canonical Free Cmoniq pack matching `cmoniq.eu/#setup`. */
export interface CatalogPack {
  readonly id: string
  readonly slug: string
  readonly pluginId: string
  readonly aliases: readonly string[]
  readonly shortLabel: string
  readonly title: string
  readonly recommended: boolean
  readonly tools: readonly string[]
  readonly gain: string
  readonly promptSlug: string
}

/** One problem-to-tools routing entry. */
export interface CatalogRoute {
  readonly question: string
  readonly tools: readonly string[]
}

/** Bundled catalog schema emitted by `scripts/build_user_assets.mjs`. */
export interface BundledCatalog {
  readonly schemaVersion: number
  readonly siteUrl: string
  readonly license: string
  readonly supportedIdes: readonly string[]
  readonly tools: readonly CatalogTool[]
  readonly previewTools: readonly CatalogPreviewTool[]
  readonly packs: readonly CatalogPack[]
  readonly routes: readonly CatalogRoute[]
}

/** Result of `discoverCmoniq` read-only matching. */
export interface DiscoverResult {
  readonly command: "discover"
  readonly problem: string | null
  readonly recommendedPack: CatalogPack
  readonly matchedRoutes: readonly CatalogRoute[]
  readonly packs: readonly CatalogPack[]
  readonly tools: readonly CatalogTool[]
  readonly previewTools: readonly CatalogPreviewTool[]
  readonly nextStep: string
}

const ASSET_SEARCH_DEPTH = 4

/** Locate the build-time generated `dist/assets/<filename>` file from `dist/src` or package root. */
export function resolveBundledAssetPath(
  filename: string,
  start: string = dirname(fileURLToPath(import.meta.url)),
): string | null {
  let cursor = start
  for (let depth = 0; depth <= ASSET_SEARCH_DEPTH; depth += 1) {
    for (const candidate of [join(cursor, "assets", filename), join(cursor, "dist", "assets", filename)]) {
      if (existsSync(candidate)) return candidate
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return null
}

/** Load the bundled Cmoniq pack/tool catalog. */
export function loadBundledCatalog(customPath?: string): BundledCatalog {
  const path = customPath ?? resolveBundledAssetPath("catalog.json")
  if (!path || !existsSync(path)) {
    throw new Error(
      "Bundled Cmoniq catalog (dist/assets/catalog.json) not found. Run `npm run build` in 08_devOps_projects/wotter.",
    )
  }
  return JSON.parse(readFileSync(path, "utf8")) as BundledCatalog
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((token) => token.length >= 3)
}

/** Read-only pack and CLI discovery matching an optional problem statement. */
export function discoverCmoniq(catalog: BundledCatalog, problem?: string): DiscoverResult {
  const trimmed = problem?.trim() || null
  const defaultPack = catalog.packs.find((p) => p.recommended) ?? catalog.packs[0]!

  if (!trimmed) {
    return {
      command: "discover",
      problem: null,
      recommendedPack: defaultPack,
      matchedRoutes: catalog.routes,
      packs: catalog.packs,
      tools: catalog.tools,
      previewTools: catalog.previewTools,
      nextStep: `Preview installation with: wotter plan install ${defaultPack.slug}`,
    }
  }

  const queryTokens = tokenize(trimmed)
  const matchedRoutes = catalog.routes
    .map((route) => {
      const hay = `${route.question} ${route.tools.join(" ")}`.toLowerCase()
      const score = queryTokens.reduce((acc, tok) => acc + (hay.includes(tok) ? 1 : 0), 0)
      return { route, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.route)

  const routeTools = new Set(matchedRoutes[0]?.tools ?? [])
  const wantsFull = queryTokens.some((tok) => tok === "full" || tok === "all" || tok === "everything" || tok === "complete" || tok === "suite")

  const scoredPacks = catalog.packs
    .filter((pack) => pack.slug !== "full" || wantsFull)
    .map((pack) => {
      const hay = `${pack.slug} ${pack.shortLabel} ${pack.title} ${pack.gain} ${pack.tools.join(" ")}`.toLowerCase()
      let score = queryTokens.reduce((acc, tok) => acc + (hay.includes(tok) ? 2 : 0), 0)
      let routeHits = 0
      for (const t of pack.tools) {
        if (routeTools.has(t)) routeHits += 1
      }
      score += routeHits * 3 - (pack.tools.length - routeHits) * 0.5
      if (wantsFull && pack.slug === "full") score += 10
      return { pack, score }
    })
    .sort((a, b) => b.score - a.score || (b.pack.recommended ? 1 : 0) - (a.pack.recommended ? 1 : 0) || a.pack.tools.length - b.pack.tools.length)

  const recommendedPack = scoredPacks[0] && scoredPacks[0].score > 0 ? scoredPacks[0].pack : defaultPack
  return {
    command: "discover",
    problem: trimmed,
    recommendedPack,
    matchedRoutes: matchedRoutes.length > 0 ? matchedRoutes : catalog.routes,
    packs: catalog.packs,
    tools: catalog.tools,
    previewTools: catalog.previewTools,
    nextStep: `Preview installation with: wotter plan install ${recommendedPack.slug}`,
  }
}

/**
 * Strictly resolve pack aliases or published tool names against the allowlisted bundled catalog.
 * Refuses preview-only tools and any package outside the signed `@cmoniq/cmoniq-*` catalog.
 */
export function resolveCatalogTargets(
  catalog: BundledCatalog,
  rawTargets: readonly string[],
):
  | { readonly ok: true; readonly tools: readonly CatalogTool[]; readonly pack: CatalogPack | null }
  | { readonly ok: false; readonly reason: string } {
  const validTargets = [
    ...catalog.packs.map((p) => p.slug),
    ...catalog.tools.map((t) => t.tool),
  ]
  if (rawTargets.length === 0) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: "REFUSED: at least one Cmoniq pack or tool name is required.",
        received: rawTargets,
        validOptions: validTargets,
        wayOut: `Pass a pack (${catalog.packs.map((p) => p.slug).join(", ")}) or tool name.`,
      }),
    }
  }

  const toolByName = new Map(catalog.tools.map((t) => [t.tool, t]))
  const previewByName = new Map(catalog.previewTools.map((p) => [p.tool, p]))
  const packByAlias = new Map<string, CatalogPack>()
  for (const pack of catalog.packs) {
    for (const alias of pack.aliases) packByAlias.set(alias.toLowerCase(), pack)
  }

  const ordered: CatalogTool[] = []
  const seen = new Set<string>()
  let matchedPack: CatalogPack | null = null

  for (const raw of rawTargets) {
    const key = raw.trim().toLowerCase()
    const pack = packByAlias.get(key)
    if (pack) {
      if (rawTargets.length === 1) matchedPack = pack
      for (const toolName of pack.tools) {
        const entry = toolByName.get(toolName)
        if (entry && !seen.has(entry.tool)) {
          seen.add(entry.tool)
          ordered.push(entry)
        }
      }
      continue
    }
    const tool = toolByName.get(key)
    if (tool) {
      if (!seen.has(tool.tool)) {
        seen.add(tool.tool)
        ordered.push(tool)
      }
      continue
    }
    const preview = previewByName.get(key)
    if (preview) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "${preview.tool}" is a preview-only Cmoniq tool and is not published on npm yet.`,
          received: raw,
          validOptions: validTargets,
          wayOut: `Choose a published free pack (${catalog.packs.map((p) => p.slug).join(", ")}) or published CLI.`,
        }),
      }
    }
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "${raw}" is not in the allowlisted Cmoniq catalog.`,
        received: raw,
        validOptions: validTargets,
        wayOut: `Only allowlisted Cmoniq packs and published CLIs can be planned or applied. Run "wotter discover" to list valid targets.`,
      }),
    }
  }

  return { ok: true, tools: ordered, pack: matchedPack }
}
