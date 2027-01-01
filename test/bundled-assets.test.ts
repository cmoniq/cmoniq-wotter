import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { CATALOG_TOOLS, isOtherCatalogTool } from "../src/catalog-tools.js"
import { loadBundledCatalog } from "../src/user-catalog.js"

const PKG_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)))
const MONOREPO_ROOT = resolve(PKG_ROOT, "../..")
const BUILD_USER_ASSETS_SCRIPT = join(PKG_ROOT, "scripts", "build_user_assets.mjs")
const HAS_MONOREPO_SOURCES =
  existsSync(join(MONOREPO_ROOT, "05_documentation/00_site/static/design-system/tokens.json")) &&
  existsSync(join(MONOREPO_ROOT, "08_devOps_projects/lib/cmoniq-umbrella.json"))

test(
  "bundled standalone User Mode assets stay identical to monorepo build output",
  { skip: HAS_MONOREPO_SOURCES ? false : "monorepo sources are not present in the public repository" },
  () => {
    for (const file of ["tokens.css", "catalog.json"]) {
      const bundled = join(PKG_ROOT, "bundled", file)
      const built = join(PKG_ROOT, "dist", "assets", file)
      assert.ok(existsSync(bundled), `missing bundled/${file}; run: node scripts/build_user_assets.mjs --update-bundled`)
      assert.ok(existsSync(built), `missing dist/assets/${file}; run: npm run build`)
      assert.equal(
        readFileSync(bundled, "utf8"),
        readFileSync(built, "utf8"),
        `bundled/${file} drifted from monorepo sources. Way out: node 08_devOps_projects/wotter/scripts/build_user_assets.mjs --update-bundled`,
      )
    }
    for (const sheet of ["tokens.css", "core.css", "components.css", "wotter.css"]) {
      const copy = join(PKG_ROOT, "design-system", sheet)
      const built = join(PKG_ROOT, "dist", "assets", `lc-${sheet}`)
      assert.ok(existsSync(copy), `missing design-system/${sheet}; run: node scripts/build_user_assets.mjs --update-bundled`)
      assert.ok(existsSync(built), `missing dist/assets/lc-${sheet}; run: npm run build`)
      assert.equal(
        readFileSync(copy, "utf8"),
        readFileSync(built, "utf8"),
        `design-system/${sheet} drifted from monorepo sources. Way out: node 08_devOps_projects/wotter/scripts/build_user_assets.mjs --update-bundled`,
      )
    }
    const bundledBrandsDir = join(PKG_ROOT, "bundled", "brands")
    const builtBrandsDir = join(PKG_ROOT, "dist", "assets", "brands")
    assert.ok(existsSync(bundledBrandsDir), "missing bundled/brands; run: node scripts/build_user_assets.mjs --update-bundled")
    assert.ok(existsSync(builtBrandsDir), "missing dist/assets/brands; run: npm run build")
    const builtBrands = readdirSync(builtBrandsDir).filter((name) => name.endsWith(".svg")).sort()
    assert.ok(builtBrands.length > 0, "dist/assets/brands must contain bundled brand SVGs")
    for (const brandFile of builtBrands) {
      const bundled = join(bundledBrandsDir, brandFile)
      const built = join(builtBrandsDir, brandFile)
      assert.ok(existsSync(bundled), `missing bundled/brands/${brandFile}; run: node scripts/build_user_assets.mjs --update-bundled`)
      assert.equal(
        readFileSync(bundled, "utf8"),
        readFileSync(built, "utf8"),
        `bundled/brands/${brandFile} drifted from monorepo sources. Way out: node 08_devOps_projects/wotter/scripts/build_user_assets.mjs --update-bundled`,
      )
    }
  },
)

test("the declared tools are the other tools of the bundled catalog", () => {
  const others = loadBundledCatalog().tools.map(({ tool }) => tool).filter((tool) => tool !== "wotter")
  assert.deepEqual([...CATALOG_TOOLS].sort(), others.sort())
  assert.equal(isOtherCatalogTool("rattorney"), true)
  assert.equal(isOtherCatalogTool("wotter"), false)
  assert.equal(isOtherCatalogTool("npm"), false)
  assert.equal(isOtherCatalogTool(undefined), false)
})

test("build_user_assets.mjs --check validates flags and detects drifted, missing, and extra bundled files without mutating", {
  skip: HAS_MONOREPO_SOURCES ? false : "monorepo sources are not present in the public repository",
}, () => {
  // 1. Clean repo passes --check
  const cleanRes = spawnSync(process.execPath, [BUILD_USER_ASSETS_SCRIPT, "--check"], { encoding: "utf8" })
  assert.equal(cleanRes.status, 0, `expected --check to pass cleanly, stderr: ${cleanRes.stderr}`)
  assert.match(cleanRes.stdout, /wotter bundled assets current/)

  // 2. Unknown or conflicting flags fail loudly with exit 2
  const badArg = spawnSync(process.execPath, [BUILD_USER_ASSETS_SCRIPT, "--bogus"], { encoding: "utf8" })
  assert.equal(badArg.status, 2)
  assert.match(badArg.stderr, /REFUSED: unknown argument "--bogus"/)

  const conflict = spawnSync(process.execPath, [BUILD_USER_ASSETS_SCRIPT, "--check", "--update-bundled"], {
    encoding: "utf8",
  })
  assert.equal(conflict.status, 2)
  assert.match(conflict.stderr, /cannot be combined/)

  // 3. Isolated monorepo copy catches drifted catalog, missing file, and extra brand SVG without writing dist/
  const tmpRepo = mkdtempSync(join(tmpdir(), "wotter-bundled-check-"))
  try {
    const tmpWotter = join(tmpRepo, "08_devOps_projects", "wotter")
    mkdirSync(join(tmpWotter, "scripts"), { recursive: true })
    cpSync(BUILD_USER_ASSETS_SCRIPT, join(tmpWotter, "scripts", "build_user_assets.mjs"))
    cpSync(join(PKG_ROOT, "scripts", "compile_user_catalog.mjs"), join(tmpWotter, "scripts", "compile_user_catalog.mjs"))
    cpSync(join(PKG_ROOT, "bundled"), join(tmpWotter, "bundled"), { recursive: true })
    cpSync(join(PKG_ROOT, "design-system"), join(tmpWotter, "design-system"), { recursive: true })
    cpSync(join(MONOREPO_ROOT, "05_documentation", "00_site", "static"), join(tmpRepo, "05_documentation", "00_site", "static"), {
      recursive: true,
    })
    cpSync(join(MONOREPO_ROOT, "08_devOps_projects", "lib", "cmoniq-umbrella.json"), join(tmpRepo, "08_devOps_projects", "lib", "cmoniq-umbrella.json"))
    cpSync(join(MONOREPO_ROOT, "08_devOps_projects", "lib", "cmoniq-brands"), join(tmpRepo, "08_devOps_projects", "lib", "cmoniq-brands"), {
      recursive: true,
    })
    cpSync(join(MONOREPO_ROOT, "08_devOps_projects", "lib", "install-prompts"), join(tmpRepo, "08_devOps_projects", "lib", "install-prompts"), {
      recursive: true,
    })
    const umbrella = JSON.parse(readFileSync(join(MONOREPO_ROOT, "08_devOps_projects", "lib", "cmoniq-umbrella.json"), "utf8")) as {
      tools: Array<{ kind: string; status: string; tool: string }>
    }
    for (const entry of umbrella.tools) {
      if (entry.kind !== "tool" || entry.status !== "published") continue
      const pkgDir = join(tmpRepo, "08_devOps_projects", entry.tool)
      mkdirSync(pkgDir, { recursive: true })
      cpSync(join(MONOREPO_ROOT, "08_devOps_projects", entry.tool, "package.json"), join(pkgDir, "package.json"))
    }

    const tmpScript = join(tmpWotter, "scripts", "build_user_assets.mjs")
    const tmpClean = spawnSync(process.execPath, [tmpScript, "--check"], { encoding: "utf8" })
    assert.equal(tmpClean.status, 0, tmpClean.stderr)
    assert.equal(existsSync(join(tmpWotter, "dist")), false, "--check must stay read-only and never create dist/")

    // Simulate a package version bump, a missing design-system file, and an extra stale brand SVG
    const ratPkgPath = join(tmpRepo, "08_devOps_projects", "rattorney", "package.json")
    const ratPkg = JSON.parse(readFileSync(ratPkgPath, "utf8")) as { version: string }
    ratPkg.version = "9.9.9"
    writeFileSync(ratPkgPath, `${JSON.stringify(ratPkg, null, 2)}\n`)
    rmSync(join(tmpWotter, "design-system", "wotter.css"))
    writeFileSync(join(tmpWotter, "bundled", "brands", "stale-extra.svg"), "<svg/>")

    const drifted = spawnSync(process.execPath, [tmpScript, "--check"], { encoding: "utf8" })
    assert.equal(drifted.status, 1)
    assert.match(drifted.stderr, /drifted: bundled\/catalog\.json/)
    assert.match(drifted.stderr, /missing: design-system\/wotter\.css/)
    assert.match(drifted.stderr, /extra: bundled\/brands\/stale-extra\.svg/)
    assert.match(drifted.stderr, /--update-bundled/)
    assert.equal(existsSync(join(tmpWotter, "dist")), false, "failing --check must remain read-only")

    // Running --update-bundled repairs all three findings and makes --check pass again
    const repaired = spawnSync(process.execPath, [tmpScript, "--update-bundled"], { encoding: "utf8" })
    assert.equal(repaired.status, 0, repaired.stderr)
    const afterRepair = spawnSync(process.execPath, [tmpScript, "--check"], { encoding: "utf8" })
    assert.equal(afterRepair.status, 0, afterRepair.stderr)
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})
