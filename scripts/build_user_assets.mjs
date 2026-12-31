#!/usr/bin/env node
/**
 * build_user_assets.mjs - generate build-time self-contained assets under `dist/assets/`:
 *   - `dist/assets/tokens.css`: compiled CSS custom properties from `05_documentation/00_site/static/design-system/tokens.json`
 *   - `dist/assets/catalog.json`: single-source Cmoniq pack/tool/route catalog for User Mode & `wotter mcp`
 *
 * When invoked outside the monorepo (e.g. from a packaged tarball), preserves existing `dist/assets/`.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(SCRIPT_DIR, "..")
const REPO_ROOT = resolve(PKG_ROOT, "../..")
const OUT_DIR = join(PKG_ROOT, "dist", "assets")
const BUNDLED_DIR = join(PKG_ROOT, "bundled")
const BUNDLED_BRANDS_DIR = join(BUNDLED_DIR, "brands")
const BUNDLED_DESIGN_SYSTEM_DIR = join(PKG_ROOT, "design-system")

const TOKENS_JSON = join(REPO_ROOT, "05_documentation/00_site/static/design-system/tokens.json")
const UMBRELLA_JSON = join(REPO_ROOT, "08_devOps_projects/lib/cmoniq-umbrella.json")
const BRANDS_DIR = join(REPO_ROOT, "08_devOps_projects/lib/cmoniq-brands")
const BUNDLES_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/bundles.json")
const RELEASES_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/releases.json")
const PROMPTS_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/prompts.json")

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

function buildTokensCss(parsed) {
  const remap = (v) => v.replaceAll("var(--ink-shadow)", "var(--wot-ink-shadow)").replaceAll("var(--btn-skirt)", "var(--wot-ink-shadow)")
  const shared = [
    ...SHARED_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, p)};`),
    ...SHADOW_TOKEN_MAP.map(([k, p]) => `  ${k}: ${remap(readTokenValue(parsed, p))};`),
  ]
  const dark = THEME_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, `theme.dark.${p}`)};`)
  const light = THEME_TOKEN_MAP.map(([k, p]) => `  ${k}: ${readTokenValue(parsed, `theme.light.${p}`)};`)
  return `:root {\n${[...shared, ...dark].join("\n")}\n}\n:root[data-theme="light"] {\n${light.join("\n")}\n}\n`
}

/**
 * The version of a tool that Cmoniq tested together with the rest of the pack.
 *
 * The version of the tool's own package is the one the monorepo builds, tests, and releases;
 * the install prompts record the same versions as the tested set of every pack.
 */
function readTestedVersion(tool) {
  const pkgPath = join(REPO_ROOT, "08_devOps_projects", tool, "package.json")
  if (!existsSync(pkgPath)) throw new Error(`Missing package.json of tool "${tool}" (${pkgPath})`)
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error(`The package.json of tool "${tool}" holds no version.`)
  }
  return pkg.version
}

function buildCatalog() {
  const umbrella = JSON.parse(readFileSync(UMBRELLA_JSON, "utf8"))
  const bundlesData = JSON.parse(readFileSync(BUNDLES_JSON, "utf8"))
  const releasesData = JSON.parse(readFileSync(RELEASES_JSON, "utf8"))
  const promptsData = JSON.parse(readFileSync(PROMPTS_JSON, "utf8"))

  const tools = umbrella.tools
    .filter((entry) => entry.kind === "tool" && entry.status === "published")
    .map((entry) => {
      const brand = JSON.parse(readFileSync(join(BRANDS_DIR, `${entry.tool}.json`), "utf8"))
      const rel = releasesData.tools?.[entry.tool] ?? {}
      return {
        tool: entry.tool,
        packageName: brand.packageName,
        binName: entry.tool,
        tagline: brand.tagline ?? "",
        layer: entry.layer,
        tier: entry.tier,
        installCommand: entry.installCommand ?? null,
        testedVersion: readTestedVersion(entry.tool),
        hasInit: Boolean(rel.hasInit),
        hasDaemon: Boolean(rel.hasDaemon),
        daemonCommand: typeof rel.daemonCommand === "string" ? rel.daemonCommand : null,
        requiresConfigBeforeCheck: Boolean(rel.requiresConfigBeforeCheck),
        hasRizzdeck: Boolean(rel.hasRizzdeck),
        hasMcp: Boolean(rel.hasMcp),
        hasIdeCli: Boolean(rel.hasIdeCli),
        modifiesHomeProxySettings: Boolean(rel.modifiesHomeProxySettings),
        verifyCommands: Array.isArray(rel.nonBlockingVerify) ? rel.nonBlockingVerify : (Array.isArray(rel.verify) ? rel.verify : [`${entry.tool} --version`]),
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

  const PACK_SLUGS = {
    "bundle-core": { slug: "core", pluginId: "cmoniq-core", aliases: ["core", "cmoniq-core", "bundle-core"] },
    "bundle-alignment": { slug: "alignment", pluginId: "cmoniq-alignment", aliases: ["alignment", "align", "cmoniq-alignment", "bundle-alignment"] },
    "bundle-capacity": { slug: "capacity", pluginId: "cmoniq-capacity", aliases: ["capacity", "quota", "cmoniq-capacity", "bundle-capacity"] },
    "bundle-diagnosis": { slug: "diagnosis", pluginId: "cmoniq-diagnosis", aliases: ["diagnosis", "traces", "cmoniq-diagnosis", "bundle-diagnosis"] },
    "bundle-full-suite": { slug: "full", pluginId: "cmoniq-full", aliases: ["full", "full-suite", "all", "cmoniq-full", "bundle-full-suite"] },
  }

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

const DESIGN_SYSTEM_DIR = join(REPO_ROOT, "05_documentation/00_site/static/design-system")
const UPDATE_BUNDLED = process.argv.includes("--update-bundled")
mkdirSync(OUT_DIR, { recursive: true })
if (UPDATE_BUNDLED) {
  mkdirSync(BUNDLED_DIR, { recursive: true })
  mkdirSync(BUNDLED_BRANDS_DIR, { recursive: true })
  mkdirSync(BUNDLED_DESIGN_SYSTEM_DIR, { recursive: true })
}

function copyWithBundledFallback(srcPath, fallbackPath, outPath) {
  if (existsSync(srcPath)) {
    const content = readFileSync(srcPath, "utf8")
    writeFileSync(outPath, content, "utf8")
    if (UPDATE_BUNDLED) writeFileSync(fallbackPath, content, "utf8")
  } else if (existsSync(fallbackPath)) {
    writeFileSync(outPath, readFileSync(fallbackPath, "utf8"), "utf8")
  }
}

if (existsSync(TOKENS_JSON)) {
  const parsed = JSON.parse(readFileSync(TOKENS_JSON, "utf8"))
  const tokensCss = buildTokensCss(parsed)
  writeFileSync(join(OUT_DIR, "tokens.css"), tokensCss, "utf8")
  if (UPDATE_BUNDLED) writeFileSync(join(BUNDLED_DIR, "tokens.css"), tokensCss, "utf8")
} else if (existsSync(join(BUNDLED_DIR, "tokens.css"))) {
  writeFileSync(join(OUT_DIR, "tokens.css"), readFileSync(join(BUNDLED_DIR, "tokens.css"), "utf8"), "utf8")
}

for (const [relSrc, localName] of [
  ["tokens.css", "tokens.css"],
  ["core.css", "core.css"],
  ["components.css", "components.css"],
  ["projects/wotter.css", "wotter.css"],
]) {
  const srcPath = join(DESIGN_SYSTEM_DIR, relSrc)
  const fallbackPath = join(BUNDLED_DESIGN_SYSTEM_DIR, localName)
  const outName = `lc-${localName}`
  if (existsSync(srcPath)) {
    const content = readFileSync(srcPath, "utf8")
    writeFileSync(join(OUT_DIR, outName), content, "utf8")
    if (UPDATE_BUNDLED) writeFileSync(fallbackPath, content, "utf8")
  } else if (existsSync(fallbackPath)) {
    writeFileSync(join(OUT_DIR, outName), readFileSync(fallbackPath, "utf8"), "utf8")
  }
}

for (const theme of ["dark", "light"]) {
  const srcPath = join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/lockups", theme, "wotter.svg")
  const fallbackPath = join(BUNDLED_DESIGN_SYSTEM_DIR, `lockup-${theme}.svg`)
  const outName = `lockup-${theme}.svg`
  if (existsSync(srcPath)) {
    const content = readFileSync(srcPath, "utf8")
    writeFileSync(join(OUT_DIR, outName), content, "utf8")
    if (UPDATE_BUNDLED) writeFileSync(fallbackPath, content, "utf8")
  } else if (existsSync(fallbackPath)) {
    writeFileSync(join(OUT_DIR, outName), readFileSync(fallbackPath, "utf8"), "utf8")
  }
}

const BRAND_SLUGS = [
  "benchhound",
  "board",
  "cmon-logging",
  "converseal",
  "ide-adapter",
  "lockodile",
  "quotapus",
  "quotapus-pro",
  "rattorney",
  "readmeerkat",
  "redactor",
  "reqcoon",
  "reqflect",
  "reqoncile",
  "rizzler",
  "rizzstructions",
  "squirrelevant",
  "taskybara",
  "tracehound",
  "tracehound-pro",
  "wotter",
]
const BRANDS_OUT_DIR = join(OUT_DIR, "brands")
mkdirSync(BRANDS_OUT_DIR, { recursive: true })
const expectedBrandFiles = new Set(["cmoniq-wordmark.svg"])
const cmoniqWordmarkSrc = join(REPO_ROOT, "05_documentation/00_site/static/system-map/assets/cmoniq-wordmark.svg")
copyWithBundledFallback(
  cmoniqWordmarkSrc,
  join(BUNDLED_BRANDS_DIR, "cmoniq-wordmark.svg"),
  join(BRANDS_OUT_DIR, "cmoniq-wordmark.svg"),
)
for (const slug of BRAND_SLUGS) {
  for (const theme of ["dark", "light"]) {
    const src = join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/lockups", theme, `${slug}.svg`)
    const fileName = `lockup-${slug}-${theme}.svg`
    expectedBrandFiles.add(fileName)
    copyWithBundledFallback(src, join(BUNDLED_BRANDS_DIR, fileName), join(BRANDS_OUT_DIR, fileName))
  }
  const boxedSrc = join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/boxed", `${slug}.svg`)
  const markFileName = `mark-${slug}.svg`
  expectedBrandFiles.add(markFileName)
  copyWithBundledFallback(boxedSrc, join(BUNDLED_BRANDS_DIR, markFileName), join(BRANDS_OUT_DIR, markFileName))
}
for (const entry of readdirSync(BRANDS_OUT_DIR)) {
  if (entry.endsWith(".svg") && !expectedBrandFiles.has(entry)) rmSync(join(BRANDS_OUT_DIR, entry), { force: true })
}
if (UPDATE_BUNDLED && existsSync(BUNDLED_BRANDS_DIR)) {
  for (const entry of readdirSync(BUNDLED_BRANDS_DIR)) {
    if (entry.endsWith(".svg") && !expectedBrandFiles.has(entry)) rmSync(join(BUNDLED_BRANDS_DIR, entry), { force: true })
  }
}

if (existsSync(UMBRELLA_JSON) && existsSync(BUNDLES_JSON) && existsSync(RELEASES_JSON) && existsSync(PROMPTS_JSON)) {
  const catalogJson = `${JSON.stringify(buildCatalog(), null, 2)}\n`
  writeFileSync(join(OUT_DIR, "catalog.json"), catalogJson, "utf8")
  if (UPDATE_BUNDLED) writeFileSync(join(BUNDLED_DIR, "catalog.json"), catalogJson, "utf8")
} else if (existsSync(join(BUNDLED_DIR, "catalog.json"))) {
  writeFileSync(join(OUT_DIR, "catalog.json"), readFileSync(join(BUNDLED_DIR, "catalog.json"), "utf8"), "utf8")
}
