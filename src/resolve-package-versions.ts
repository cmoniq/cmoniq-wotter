/** The exact package versions of a plan and the way back from them (SRQ-WOT-008, SRQ-WOT-012). */
import type { PlanDeps } from "./control-plane-types.js"
import { compareSemverVersions } from "./compare-semver-versions.js"
import { defaultReadInstalledVersion, defaultReadPublishedVersions } from "./inspect-npm.js"
import { formatRefusal } from "./refusal.js"
import type { CatalogTool } from "./user-catalog.js"

/** The exact version a plan installs for one package, and the version found before the plan. */
export interface PlannedPackageVersion {
  readonly packageName: string
  readonly targetVersion: string
  readonly previousVersion: string | null
  /** `tested-set`: the version of the tested set; `newest-published`: the newest version on npm. */
  readonly source: "tested-set" | "newest-published"
}

/**
 * Resolve, read-only, the exact version to install for every tool and the version installed now.
 *
 * A plan names the versions of the tested set; only `--newest` names the newest published
 * versions. A package without a registry answer refuses the whole plan.
 */
export function resolvePackageVersions(
  tools: readonly CatalogTool[],
  deps: PlanDeps,
  env: NodeJS.ProcessEnv,
  options: { readonly newest: boolean },
): { readonly ok: true; readonly versions: readonly PlannedPackageVersion[] } | { readonly ok: false; readonly reason: string } {
  const readPublished = deps.readPublishedVersions ?? defaultReadPublishedVersions
  const readInstalled = deps.readInstalledVersion ?? defaultReadInstalledVersion
  const versions: PlannedPackageVersion[] = []
  for (const t of tools) {
    const published = readPublished(t.packageName, env)
    if (published === null || published.length === 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: the npm registry gave no version for ${t.packageName}, so the plan cannot name what it would install.`,
          received: t.packageName,
          wayOut: `Check the network and the npm registry setting ("npm view ${t.packageName} versions"), then plan again.`,
        }),
      }
    }
    const sorted = [...published].sort(compareSemverVersions)
    const newestPublished = sorted[sorted.length - 1]!
    // The tested set is the version Cmoniq tested; the registry decides whether it can still be installed.
    const namesTestedSet = !options.newest && sorted.includes(t.testedVersion)
    versions.push({
      packageName: t.packageName,
      targetVersion: namesTestedSet ? t.testedVersion : newestPublished,
      previousVersion: readInstalled(t.binName, t.packageName, env),
      source: namesTestedSet ? "tested-set" : "newest-published",
    })
  }
  return { ok: true, versions }
}

/** Undo one tool: back to the version that was installed before the plan, or its removal when there was none. */
export function rollbackCommandFor(tool: CatalogTool, version: PlannedPackageVersion): string {
  return version.previousVersion === null
    ? tool.undoCommand
    : `npm install -g ${tool.packageName}@${version.previousVersion}`
}
