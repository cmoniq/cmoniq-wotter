/** Which tools of an uninstall plan are on the machine, so that no step runs the command of a missing tool (SRQ-WOT-008). */
import { existsSync } from "node:fs"
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import type { PlanDeps } from "./control-plane-types.js"
import { defaultReadInstalledVersion } from "./inspect-npm.js"
import { formatRefusal } from "./refusal.js"
import type { CatalogTool } from "./user-catalog.js"

export type InstalledToolsResult =
  | { readonly ok: true; readonly installed: readonly CatalogTool[]; readonly missing: readonly CatalogTool[] }
  | { readonly ok: false; readonly reason: string }

/**
 * Split the tools of an uninstall into the installed and the missing ones.
 * A tool that is registered but does not answer refuses the plan: only its own `uninstall` can take
 * its settings back, so leaving it out would report a removal that did not happen.
 */
export function selectInstalledTools(tools: readonly CatalogTool[], deps: PlanDeps, env: NodeJS.ProcessEnv): InstalledToolsResult {
  const readInstalled = deps.readInstalledVersion ?? defaultReadInstalledVersion
  const installed = tools.filter((t) => readInstalled(t.binName, t.packageName, env) !== null)
  const missing = tools.filter((t) => !installed.includes(t))

  const registryPath = cmoniqToolsPath(env)
  const registered = existsSync(registryPath) ? (readCmoniqToolsRegistry(registryPath).tools ?? {}) : {}
  const broken = missing.filter((t) => registered[t.tool] !== undefined)
  if (broken.length > 0) {
    const names = broken.map((t) => t.tool)
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: these tools are registered on this machine, but their command does not answer, so their settings cannot be taken back: ${names.join(", ")}.`,
        received: names,
        wayOut: `Repair them with "npm install -g ${broken.map((t) => t.packageName).join(" ")}", then plan the uninstall again.`,
      }),
    }
  }
  if (installed.length === 0) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: "REFUSED: none of the named tools is installed, so there is nothing to uninstall.",
        received: tools.map((t) => t.tool),
        wayOut: 'Run "wotter status" to see the installed tools.',
      }),
    }
  }
  return { ok: true, installed, missing }
}
