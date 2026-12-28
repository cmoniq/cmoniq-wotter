/** The exact package versions of a plan and the way back from them (SRQ-WOT-008). */
import type { PlanDeps } from "./control-plane-types.js"
import { defaultReadInstalledVersion, defaultReadLatestVersion } from "./inspect-npm.js"
import { formatRefusal } from "./refusal.js"
import type { CatalogTool } from "./user-catalog.js"

/** The exact version a plan installs for one package, and the version found before the plan. */
export interface PlannedPackageVersion {
  readonly packageName: string
  readonly targetVersion: string
  readonly previousVersion: string | null
}

/**
 * Resolve, read-only, the exact version to install for every tool and the version installed now.
 * A plan names what it installs, so a package without a registry answer refuses the whole plan.
 */
export function resolvePackageVersions(
  tools: readonly CatalogTool[],
  deps: PlanDeps,
  env: NodeJS.ProcessEnv,
): { readonly ok: true; readonly versions: readonly PlannedPackageVersion[] } | { readonly ok: false; readonly reason: string } {
  const readLatest = deps.readLatestVersion ?? defaultReadLatestVersion
  const readInstalled = deps.readInstalledVersion ?? defaultReadInstalledVersion
  const versions: PlannedPackageVersion[] = []
  for (const t of tools) {
    const targetVersion = readLatest(t.packageName, env)
    if (targetVersion === null) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: the npm registry gave no version for ${t.packageName}, so the plan cannot name what it would install.`,
          received: t.packageName,
          wayOut: `Check the network and the npm registry setting ("npm view ${t.packageName} version"), then plan again.`,
        }),
      }
    }
    versions.push({
      packageName: t.packageName,
      targetVersion,
      previousVersion: readInstalled(t.binName, t.packageName, env),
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
