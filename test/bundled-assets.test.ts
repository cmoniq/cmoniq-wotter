import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const PKG_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)))
const MONOREPO_ROOT = resolve(PKG_ROOT, "../..")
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
    for (const sheet of ["tokens.css", "core.css", "components.css"]) {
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
  },
)
