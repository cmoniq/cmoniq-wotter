/** The unit of a service target, as the tools registry records it (SRQ-RZL-015). */
import { cmoniqToolsPath, readCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import type { ServiceTarget } from "./types.js"

/** The target with the unit that runs its service, or the reason why no unit may be asked. */
export interface RecordedUnitResult {
  readonly target: ServiceTarget
  readonly refusal?: string
}

/**
 * Replace the unit of the configuration by the unit that the tools registry names as the owner.
 *
 * The unit of the configuration applies while the registry records no owner: a unit that is older
 * than the record keeps working. A registry that names the tool itself contradicts the target, and
 * wotter refuses instead of starting a second process.
 */
export function resolveRecordedUnit(target: ServiceTarget, env: NodeJS.ProcessEnv): RecordedUnitResult {
  if (!target.tool || !target.unit) return { target }
  const field = target.ownerField ?? "serviceOwner"
  const registryPath = cmoniqToolsPath(env)
  try {
    const owner = readCmoniqToolEntry(registryPath, target.tool)?.[field]
    if (!owner) return { target }
    if (owner.kind === "systemd-user") return { target: { ...target, unit: owner.unit.replace(/\.service$/, "") } }
    return {
      target,
      refusal:
        `the tools registry names ${target.tool} itself as "${field}", but the target "${target.name}" names the unit "${target.unit}"; ` +
        `set "tools.${target.tool}.${field}" in ${registryPath} to the unit, or remove the target`,
    }
  } catch (error) {
    return { target, refusal: error instanceof Error ? error.message : String(error) }
  }
}
