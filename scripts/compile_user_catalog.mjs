/**
 * compile_user_catalog.mjs - compile `tokens.css` and `catalog.json` from monorepo sources
 * for `build_user_assets.mjs` (SRQ-WOT-007).
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const THEME_TOKEN_MAP = [
  ["--wot-bg", "surface.base"],
  ["--wot-sunken", "surface.sunken"],
  ["--wot-panel", "surface.panel"],
  ["--wot-raised", "surface.raised"],
  ["--wot-hover", "surface.hover"],
  ["--wot-ink-contour", "ink.contour"],
  ["--wot-ink-shadow", "ink.shadow"],
  ["--wot-ink-grid", "ink.gridLine"],
  ["--wot-text", "text.primary"],
  ["--wot-text-secondary", "text.secondary"],
  ["--wot-text-muted", "text.muted"],
  ["--wot-text-quiet", "text.quiet"],
  ["--wot-accent", "accent.primary"],
  ["--wot-accent-on", "accent.on"],
  ["--wot-accent-wash", "accent.wash"],
  ["--wot-accent-border", "accent.border"],
  ["--wot-border", "border.subtle"],
  ["--wot-border-strong", "border.strong"],
  ["--wot-border-control", "border.control"],
  ["--wot-ok", "status.aligned"],
  ["--wot-ok-bg", "status.alignedBg"],
  ["--wot-ok-border", "status.alignedBorder"],
  ["--wot-warn", "status.stale"],
  ["--wot-warn-bg", "status.staleBg"],
  ["--wot-warn-border", "status.staleBorder"],
  ["--wot-err", "status.drifted"],
  ["--wot-err-bg", "status.driftedBg"],
  ["--wot-err-border", "status.driftedBorder"],
  ["--wot-defer", "status.unimplemented"],
  ["--wot-defer-bg", "status.unimplementedBg"],
  ["--wot-defer-border", "status.unimplementedBorder"],
  ["--wot-unknown", "status.orphan"],
  ["--wot-unknown-bg", "status.orphanBg"],
  ["--wot-unknown-border", "status.orphanBorder"],
]

const SHARED_TOKEN_MAP = [
  ["--wot-space-1", "space.1"],
  ["--wot-space-2", "space.2"],
  ["--wot-space-3", "space.3"],
  ["--wot-space-4", "space.4"],
  ["--wot-space-5", "space.5"],
  ["--wot-radius-sm", "radius.sm"],
  ["--wot-radius-md", "radius.md"],
  ["--wot-radius-lg", "radius.lg"],
  ["--wot-radius-pill", "radius.pill"],
  ["--wot-contour-hairline", "contour.hairline"],
  ["--wot-contour-subtle", "contour.subtle"],
  ["--wot-contour-default", "contour.default"],
  ["--wot-font-display", "font.family.display"],
  ["--wot-font-sans", "font.family.sans"],
  ["--wot-font-mono", "font.family.mono"],
  ["--wot-size-xs", "font.size.xs"],
  ["--wot-size-sm", "font.size.sm"],
  ["--wot-size-md", "font.size.md"],
  ["--wot-size-lg", "font.size.lg"],
  ["--wot-duration-fast", "duration.fast"],
]

const SHADOW_TOKEN_MAP = [
  ["--wot-shadow-topbar", "shadow.topbarOffset"],
  ["--wot-shadow-panel", "shadow.panelOffset"],
  ["--wot-shadow-tight", "shadow.tight"],
  ["--wot-shadow-control", "shadow.control"],
  ["--wot-shadow-control-hover", "shadow.controlHover"],
]

const PACK_SLUGS = {
  "bundle-core": { slug: "core", pluginId: "cmoniq-core", aliases: ["core", "cmoniq-core", "bundle-core"] },
  "bundle-alignment": {
    slug: "alignment",
    pluginId: "cmoniq-alignment",
    aliases: ["alignment", "align", "cmoniq-alignment", "bundle-alignment"],
  },
  "bundle-capacity": {
    slug: "capacity",
    pluginId: "cmoniq-capacity",
    aliases: ["capacity", "quota", "cmoniq-capacity", "bundle-capacity"],
  },
  "bundle-diagnosis": {
    slug: "diagnosis",
    pluginId: "cmoniq-diagnosis",
    aliases: ["diagnosis", "traces", "cmoniq-diagnosis", "bundle-diagnosis"],
  },
  "bundle-full-suite": {
    slug: "full",
    pluginId: "cmoniq-full",
    aliases: ["full", "full-suite", "all", "cmoniq-full", "bundle-full-suite"],
  },
}

function readTokenValue(root, dotPath) {
  let cursor = root
  for (const segment of dotPath.split(".")) {
    if (!cursor || typeof cursor !== "object") throw new Error(`Missing design token "${dotPath}"`)
    cursor = cursor[segment]
  }
  const value = cursor?.$value
  if (Array.isArray(value)) {
    return value.map((item) => (String(item).includes(" ") ? `"${String(item)}"` : String(item))).join(", ")
  }
  if (typeof value === "string" || typeof value === "number") return String(value)
  throw new Error(`Design token "${dotPath}" has no usable $value`)
}

/** Compile wotter CSS custom properties from the monorepo design-system tokens JSON. */
export function buildTokensCss(parsed) {
  const remap = (v) =>
    v.replaceAll("var(--ink-shadow)", "var(--wot-ink-shadow)").replaceAll("var(--btn-skirt)", "var(--wot-ink-shadow)")
  const shared = [
    ...SHARED_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, p)};`),
    ...SHADOW_TOKEN_MAP.map(([k, p]) => `  ${k}: ${remap(readTokenValue(parsed, p))};`),
  ]
  const dark = THEME_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, `theme.dark.${p}`)};`)
  const light = THEME_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, `theme.light.${p}`)};`)
  return `:root {\n${[...shared, ...dark].join("\n")}\n}\n:root[data-theme="light"] {\n${light.join("\n")}\n}\n`
}

/** Read the tested package version of one published tool from its workspace `package.json`. */
function readTestedVersion(repoRoot, tool) {
  const pkgPath = join(repoRoot, "08_devOps_projects", tool, "package.json")
  if (!existsSync(pkgPath)) throw new Error(`Missing package.json of tool "${tool}" (${pkgPath})`)
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error(`The package.json of tool "${tool}" holds no version.`)
  }
  return pkg.version
}

/** Build the single-source Cmoniq pack/tool/route User Mode catalog from monorepo files. */
export function buildCatalog({ repoRoot, umbrellaJson, brandsDir, bundlesJson, releasesJson, promptsJson }) {
  const umbrella = JSON.parse(readFileSync(umbrellaJson, "utf8"))
  const bundlesData = JSON.parse(readFileSync(bundlesJson, "utf8"))
  const releasesData = JSON.parse(readFileSync(releasesJson, "utf8"))
  const promptsData = JSON.parse(readFileSync(promptsJson, "utf8"))

  const tools = umbrella.tools
    .filter((entry) => entry.kind === "tool" && entry.status === "published")
    .map((entry) => {
      const brand = JSON.parse(readFileSync(join(brandsDir, `${entry.tool}.json`), "utf8"))
      const rel = releasesData.tools?.[entry.tool] ?? {}
      return {
        tool: entry.tool,
        packageName: brand.packageName,
        binName: entry.tool,
        tagline: brand.tagline ?? "",
        layer: entry.layer,
        tier: entry.tier,
        installCommand: entry.installCommand ?? null,
        testedVersion: readTestedVersion(repoRoot, entry.tool),
        hasInit: Boolean(rel.hasInit),
        hasDaemon: Boolean(rel.hasDaemon),
        daemonCommand: typeof rel.daemonCommand === "string" ? rel.daemonCommand : null,
        requiresConfigBeforeCheck: Boolean(rel.requiresConfigBeforeCheck),
        hasRizzdeck: Boolean(rel.hasRizzdeck),
        hasMcp: Boolean(rel.hasMcp),
        hasIdeCli: Boolean(rel.hasIdeCli),
        modifiesHomeProxySettings: Boolean(rel.modifiesHomeProxySettings),
        verifyCommands: Array.isArray(rel.nonBlockingVerify)
          ? rel.nonBlockingVerify
          : Array.isArray(rel.verify)
            ? rel.verify
            : [`${entry.tool} --version`],
        updateCommand: typeof rel.updateCommand === "string" ? rel.updateCommand : null,
        doctorCommand: typeof rel.doctorCommand === "string" ? rel.doctorCommand : null,
        undoCommand: typeof rel.undo === "string" ? rel.undo : `npm uninstall -g ${brand.packageName}`,
        cooperatesWith: Array.isArray(entry.cooperatesWith) ? entry.cooperatesWith : [],
      }
    })

  const previewTools = umbrella.tools
    .filter((entry) => entry.kind === "tool" && entry.comingSoon === true)
    .map((entry) => ({
      tool: entry.tool,
      tier: entry.tier,
      layer: entry.layer,
      tagline: entry.tagline ?? "",
    }))

  const packs = (bundlesData.bundles ?? [])
    .filter((b) => b.tier === "free")
    .map((b) => {
      const meta = PACK_SLUGS[b.id]
      if (!meta) throw new Error(`Missing PACK_SLUGS entry for free bundle "${b.id}"`)
      return {
        id: b.id,
        slug: meta.slug,
        pluginId: meta.pluginId,
        aliases: meta.aliases,
        shortLabel: b.shortLabel,
        title: b.title,
        recommended: Boolean(b.recommended),
        tools: b.freeTools,
        gain: b.gain,
        promptSlug: b.promptSlug,
      }
    })

  const routes = (promptsData.routes ?? []).map((r) => ({
    question: r.question,
    tools: r.tools,
  }))

  return {
    schemaVersion: 1,
    siteUrl: umbrella.siteUrl,
    license: umbrella.license,
    supportedIdes: umbrella.community?.supportedIdes ?? ["Claude Code", "OpenCode", "Antigravity", "Codex"],
    tools,
    previewTools,
    packs,
    routes,
  }
}
