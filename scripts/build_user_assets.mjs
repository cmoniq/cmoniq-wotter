#!/usr/bin/env node
/**
 * build_user_assets.mjs - generate or verify build-time self-contained assets under `dist/assets/`
 * and committed standalone fallbacks under `bundled/` and `design-system/`:
 *   - `dist/assets/tokens.css` / `bundled/tokens.css`: compiled CSS custom properties from tokens.json
 *   - `dist/assets/catalog.json` / `bundled/catalog.json`: single-source Cmoniq pack/tool/route catalog
 *   - `dist/assets/lc-*.css` / `design-system/*.css` and `lockup-{dark,light}.svg`
 *   - `dist/assets/brands/*.svg` / `bundled/brands/*.svg`
 *
 * Modes:
 *   (default)          build `dist/assets/` (from monorepo sources when present, else bundled fallbacks)
 *   --update-bundled   build `dist/assets/` AND refresh committed `bundled/` + `design-system/` snapshots
 *   --check            read-only drift check comparing monorepo sources against committed `bundled/` + `design-system/`
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildCatalog, buildTokensCss } from "./compile_user_catalog.mjs"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(SCRIPT_DIR, "..")
const REPO_ROOT = resolve(PKG_ROOT, "../..")
const OUT_DIR = join(PKG_ROOT, "dist", "assets")
const BUNDLED_DIR = join(PKG_ROOT, "bundled")
const BUNDLED_BRANDS_DIR = join(BUNDLED_DIR, "brands")
const BUNDLED_DESIGN_SYSTEM_DIR = join(PKG_ROOT, "design-system")

const TOKENS_JSON = join(REPO_ROOT, "05_documentation/00_site/static/design-system/tokens.json")
const DESIGN_SYSTEM_DIR = join(REPO_ROOT, "05_documentation/00_site/static/design-system")
const UMBRELLA_JSON = join(REPO_ROOT, "08_devOps_projects/lib/cmoniq-umbrella.json")
const BRANDS_DIR = join(REPO_ROOT, "08_devOps_projects/lib/cmoniq-brands")
const BUNDLES_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/bundles.json")
const RELEASES_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/releases.json")
const PROMPTS_JSON = join(REPO_ROOT, "08_devOps_projects/lib/install-prompts/prompts.json")
const BRANDS_OUT_DIR = join(OUT_DIR, "brands")

const DESIGN_SYSTEM_SHEETS = [
  ["tokens.css", "tokens.css"],
  ["core.css", "core.css"],
  ["components.css", "components.css"],
  ["projects/wotter.css", "wotter.css"],
]
const LOCKUP_THEMES = ["dark", "light"]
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

function parseCliMode(argv) {
  let updateBundled = false
  let checkOnly = false
  for (const arg of argv) {
    if (arg === "--update-bundled") {
      updateBundled = true
    } else if (arg === "--check") {
      checkOnly = true
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/build_user_assets.mjs [--update-bundled | --check]\n" +
          "  (default)          build dist/assets/ from monorepo sources or bundled fallbacks\n" +
          "  --update-bundled   build dist/assets/ and refresh bundled/ + design-system/ snapshots\n" +
          "  --check            verify bundled/ + design-system/ match monorepo sources (read-only)\n",
      )
      process.exit(0)
    } else {
      process.stderr.write(
        `REFUSED: unknown argument "${arg}".\nAllowed options: --update-bundled, --check, --help\n`,
      )
      process.exit(2)
    }
  }
  if (updateBundled && checkOnly) {
    process.stderr.write("REFUSED: --check and --update-bundled cannot be combined.\n")
    process.exit(2)
  }
  if (checkOnly) return "check"
  if (updateBundled) return "update-bundled"
  return "build"
}

function collectAssetEntries() {
  const entries = []
  const missingSources = []
  const expectedBrandFiles = new Set(["cmoniq-wordmark.svg"])

  const addFileCopy = (srcPath, bundledPath, outPath) => {
    if (existsSync(srcPath)) {
      entries.push({ bundledPath, outPath, content: readFileSync(srcPath, "utf8") })
    } else {
      missingSources.push(srcPath)
      entries.push({ bundledPath, outPath, content: null })
    }
  }

  if (existsSync(TOKENS_JSON)) {
    const parsed = JSON.parse(readFileSync(TOKENS_JSON, "utf8"))
    entries.push({
      bundledPath: join(BUNDLED_DIR, "tokens.css"),
      outPath: join(OUT_DIR, "tokens.css"),
      content: buildTokensCss(parsed),
    })
  } else {
    missingSources.push(TOKENS_JSON)
    entries.push({
      bundledPath: join(BUNDLED_DIR, "tokens.css"),
      outPath: join(OUT_DIR, "tokens.css"),
      content: null,
    })
  }

  for (const [relSrc, localName] of DESIGN_SYSTEM_SHEETS) {
    addFileCopy(
      join(DESIGN_SYSTEM_DIR, relSrc),
      join(BUNDLED_DESIGN_SYSTEM_DIR, localName),
      join(OUT_DIR, `lc-${localName}`),
    )
  }

  for (const theme of LOCKUP_THEMES) {
    addFileCopy(
      join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/lockups", theme, "wotter.svg"),
      join(BUNDLED_DESIGN_SYSTEM_DIR, `lockup-${theme}.svg`),
      join(OUT_DIR, `lockup-${theme}.svg`),
    )
  }

  addFileCopy(
    join(REPO_ROOT, "05_documentation/00_site/static/system-map/assets/cmoniq-wordmark.svg"),
    join(BUNDLED_BRANDS_DIR, "cmoniq-wordmark.svg"),
    join(BRANDS_OUT_DIR, "cmoniq-wordmark.svg"),
  )

  for (const slug of BRAND_SLUGS) {
    for (const theme of LOCKUP_THEMES) {
      const fileName = `lockup-${slug}-${theme}.svg`
      expectedBrandFiles.add(fileName)
      addFileCopy(
        join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/lockups", theme, `${slug}.svg`),
        join(BUNDLED_BRANDS_DIR, fileName),
        join(BRANDS_OUT_DIR, fileName),
      )
    }
    const markFileName = `mark-${slug}.svg`
    expectedBrandFiles.add(markFileName)
    addFileCopy(
      join(REPO_ROOT, "05_documentation/00_site/static/img/brand-marks/boxed", `${slug}.svg`),
      join(BUNDLED_BRANDS_DIR, markFileName),
      join(BRANDS_OUT_DIR, markFileName),
    )
  }

  const catalogSources = [UMBRELLA_JSON, BUNDLES_JSON, RELEASES_JSON, PROMPTS_JSON]
  const missingCatalogSources = catalogSources.filter((src) => !existsSync(src))
  if (missingCatalogSources.length === 0) {
    const catalog = buildCatalog({
      repoRoot: REPO_ROOT,
      umbrellaJson: UMBRELLA_JSON,
      brandsDir: BRANDS_DIR,
      bundlesJson: BUNDLES_JSON,
      releasesJson: RELEASES_JSON,
      promptsJson: PROMPTS_JSON,
    })
    entries.push({
      bundledPath: join(BUNDLED_DIR, "catalog.json"),
      outPath: join(OUT_DIR, "catalog.json"),
      content: `${JSON.stringify(catalog, null, 2)}\n`,
    })
  } else {
    missingSources.push(...missingCatalogSources)
    entries.push({
      bundledPath: join(BUNDLED_DIR, "catalog.json"),
      outPath: join(OUT_DIR, "catalog.json"),
      content: null,
    })
  }

  return { entries, expectedBrandFiles, missingSources }
}

function runCheck() {
  const { entries, expectedBrandFiles, missingSources } = collectAssetEntries()
  if (missingSources.length > 0) {
    process.stderr.write(
      `REFUSED: --check requires monorepo sources; missing ${missingSources.length} source file(s):\n` +
        `${missingSources.map((src) => `  - ${relative(REPO_ROOT, src)}`).join("\n")}\n`,
    )
    process.exit(2)
  }

  const findings = []
  for (const entry of entries) {
    const relPath = relative(PKG_ROOT, entry.bundledPath)
    if (!existsSync(entry.bundledPath)) {
      findings.push(`missing: ${relPath}`)
    } else if (readFileSync(entry.bundledPath, "utf8") !== entry.content) {
      findings.push(`drifted: ${relPath}`)
    }
  }
  if (existsSync(BUNDLED_BRANDS_DIR)) {
    for (const entry of readdirSync(BUNDLED_BRANDS_DIR).sort()) {
      if (entry.endsWith(".svg") && !expectedBrandFiles.has(entry)) {
        findings.push(`extra: ${relative(PKG_ROOT, join(BUNDLED_BRANDS_DIR, entry))}`)
      }
    }
  }

  if (findings.length > 0) {
    process.stderr.write(
      `wotter bundled assets drifted from monorepo sources (${findings.length} finding(s)):\n` +
        `${findings.map((finding) => `  - ${finding}`).join("\n")}\n` +
        `Way out:\n` +
        `  node scripts/build_user_assets.mjs --update-bundled\n`,
    )
    process.exit(1)
  }
  process.stdout.write(`wotter bundled assets current (${entries.length} files checked).\n`)
}

function runWrite(updateBundled) {
  const { entries, expectedBrandFiles } = collectAssetEntries()
  mkdirSync(OUT_DIR, { recursive: true })
  mkdirSync(BRANDS_OUT_DIR, { recursive: true })
  if (updateBundled) {
    mkdirSync(BUNDLED_DIR, { recursive: true })
    mkdirSync(BUNDLED_BRANDS_DIR, { recursive: true })
    mkdirSync(BUNDLED_DESIGN_SYSTEM_DIR, { recursive: true })
  }

  for (const entry of entries) {
    if (entry.content !== null) {
      writeFileSync(entry.outPath, entry.content, "utf8")
      if (updateBundled) writeFileSync(entry.bundledPath, entry.content, "utf8")
    } else if (existsSync(entry.bundledPath)) {
      writeFileSync(entry.outPath, readFileSync(entry.bundledPath, "utf8"), "utf8")
    }
  }

  for (const entry of readdirSync(BRANDS_OUT_DIR)) {
    if (entry.endsWith(".svg") && !expectedBrandFiles.has(entry)) {
      rmSync(join(BRANDS_OUT_DIR, entry), { force: true })
    }
  }
  if (updateBundled && existsSync(BUNDLED_BRANDS_DIR)) {
    for (const entry of readdirSync(BUNDLED_BRANDS_DIR)) {
      if (entry.endsWith(".svg") && !expectedBrandFiles.has(entry)) {
        rmSync(join(BUNDLED_BRANDS_DIR, entry), { force: true })
      }
    }
  }
}

const MODE = parseCliMode(process.argv.slice(2))
if (MODE === "check") {
  runCheck()
} else {
  runWrite(MODE === "update-bundled")
}
