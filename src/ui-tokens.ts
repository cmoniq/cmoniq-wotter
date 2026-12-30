import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { loadCmoniqMapCss } from "./ui-map.js"
import { resolveBundledAssetPath } from "./user-catalog.js"

/** Canonical repository-relative path to Simon's shared W3C DTCG design tokens (SRQ-HRN-109). */
export const DESIGN_TOKENS_REL_PATH = "05_documentation/00_site/static/design-system/tokens.json"
const DESIGN_SYSTEM_DIR = "05_documentation/00_site/static/design-system"
const DESIGN_SYSTEM_FILES: readonly (readonly [string, string])[] = [
  ["tokens.css", "tokens.css"],
  ["core.css", "core.css"],
  ["components.css", "components.css"],
  ["projects/wotter.css", "wotter.css"],
]

type TokenLeaf = { readonly $value?: unknown }
type TokenTree = { readonly [key: string]: TokenLeaf | TokenTree | unknown }

function readTokenValue(root: TokenTree, dotPath: string): string {
  let cursor: unknown = root
  for (const segment of dotPath.split(".")) {
    if (!cursor || typeof cursor !== "object") {
      throw new Error(`Missing design token "${dotPath}"`)
    }
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  const value = (cursor as TokenLeaf | undefined)?.$value
  if (Array.isArray(value)) {
    return value.map((item) => (String(item).includes(" ") ? `"${String(item)}"` : String(item))).join(", ")
  }
  if (typeof value === "string" || typeof value === "number") return String(value)
  throw new Error(`Design token "${dotPath}" has no usable $value`)
}

const THEME_TOKEN_MAP: readonly (readonly [string, string])[] = [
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

const SHARED_TOKEN_MAP: readonly (readonly [string, string])[] = [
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

const SHADOW_TOKEN_MAP: readonly (readonly [string, string])[] = [
  ["--wot-shadow-topbar", "shadow.topbarOffset"],
  ["--wot-shadow-panel", "shadow.panelOffset"],
  ["--wot-shadow-tight", "shadow.tight"],
  ["--wot-shadow-control", "shadow.control"],
  ["--wot-shadow-control-hover", "shadow.controlHover"],
]

function remapShadowRefs(value: string): string {
  return value.replaceAll("var(--ink-shadow)", "var(--wot-ink-shadow)").replaceAll("var(--btn-skirt)", "var(--wot-ink-shadow)")
}

/**
 * Load design tokens from `repoRoot`'s `tokens.json` when present, or fall back to the
 * build-time compiled `dist/assets/tokens.css` (zero runtime `repoRoot` dependency in User Mode).
 */
export function buildDesignTokenCss(repoRoot?: string | null): string {
  if (repoRoot) {
    const tokenPath = resolve(repoRoot, DESIGN_TOKENS_REL_PATH)
    if (existsSync(tokenPath)) {
      const parsed = JSON.parse(readFileSync(tokenPath, "utf8")) as TokenTree
      const shared = [
        ...SHARED_TOKEN_MAP.map(([cssVar, path]) => `  ${cssVar}: ${readTokenValue(parsed, path)};`),
        ...SHADOW_TOKEN_MAP.map(([cssVar, path]) => `  ${cssVar}: ${remapShadowRefs(readTokenValue(parsed, path))};`),
      ]
      const dark = THEME_TOKEN_MAP.map(([cssVar, path]) => `  ${cssVar}: ${readTokenValue(parsed, `theme.dark.${path}`)};`)
      const light = THEME_TOKEN_MAP.map(([cssVar, path]) => `  ${cssVar}: ${readTokenValue(parsed, `theme.light.${path}`)};`)
      return `:root {\n${[...shared, ...dark].join("\n")}\n}\n:root[data-theme="light"] {\n${light.join("\n")}\n}`
    }
  }
  const bundled = resolveBundledAssetPath("tokens.css")
  if (bundled && existsSync(bundled)) {
    return readFileSync(bundled, "utf8")
  }
  throw new Error(
    `Design tokens unavailable: neither ${repoRoot ? resolve(repoRoot, DESIGN_TOKENS_REL_PATH) : DESIGN_TOKENS_REL_PATH} nor bundled dist/assets/tokens.css exists.`,
  )
}

/** Load canonical Ligne Claire stylesheets (tokens.css, core.css, components.css, projects/wotter.css, projects/cmoniq-map.css) plus --wot-* aliases. */
export function buildDesignSystemBundle(repoRoot?: string | null): string {
  const tokenCss = buildDesignTokenCss(repoRoot)
  const sheets = DESIGN_SYSTEM_FILES.map(([repoRel, bundledName]) => {
    if (repoRoot) {
      const repoFile = resolve(repoRoot, DESIGN_SYSTEM_DIR, repoRel)
      if (existsSync(repoFile)) return readFileSync(repoFile, "utf8")
    }
    const bundled = resolveBundledAssetPath(`lc-${bundledName}`)
    if (bundled && existsSync(bundled)) return readFileSync(bundled, "utf8")
    return ""
  }).filter((css) => css.length > 0)
  return [...sheets, loadCmoniqMapCss(repoRoot), tokenCss].join("\n")
}
