/**
 * User Mode `health-check` target derivation from the Cmoniq tools registry (SRQ-WOT-021).
 *
 * Derives one read-only `health-check` target for every enabled registry entry that records a
 * web address with a health path, does not belong to `wotter`, and has no `service` target.
 */
import {
  validateToolUiHealthPath,
  validateToolUiLabel,
  validateToolUiUrl,
  type CmoniqToolEntry,
  type CmoniqToolsRegistry,
} from "@cmoniq/cmoniq-config"
import type { HealthCheckTarget, WotterTarget } from "./types.js"

/** HTTP probe timeout for derived User Mode web interface health checks. */
export const USER_WEB_UI_HEALTH_TIMEOUT_MS = 3000

const WOTTER_TOOL = "wotter"
const WOTTER_PACKAGE = "@cmoniq/cmoniq-wotter"
const PRO_SUFFIX = "-pro"

function baseToolName(toolName: string): string {
  return toolName.endsWith(PRO_SUFFIX) ? toolName.slice(0, -PRO_SUFFIX.length) : toolName
}

function collectServiceTools(existingTargets: readonly WotterTarget[]): ReadonlySet<string> {
  const serviceTools = new Set<string>()
  for (const target of existingTargets) {
    if (target.kind !== "service") continue
    const raw = target.tool ?? target.name.replace(/^svc-/, "")
    serviceTools.add(raw)
    serviceTools.add(baseToolName(raw))
  }
  return serviceTools
}

/**
 * Derive User Mode `health-check` targets for enabled tools that expose a web interface with a
 * health path and are not already managed as a `service` target.
 */
export function deriveUserModeHealthChecks(
  registry: CmoniqToolsRegistry,
  existingTargets: readonly WotterTarget[],
): readonly HealthCheckTarget[] {
  const serviceTools = collectServiceTools(existingTargets)
  const npmTargetNames = new Set(
    existingTargets.filter((target) => target.kind === "npm-package").map((target) => target.name),
  )
  const derived: HealthCheckTarget[] = []

  const entries = (Object.entries(registry.tools ?? {}) as [string, CmoniqToolEntry][]).sort(([a], [b]) =>
    a.localeCompare(b),
  )
  for (const [toolName, entry] of entries) {
    if (entry.enabled === false) continue
    if (toolName === WOTTER_TOOL || entry.package === WOTTER_PACKAGE) continue
    if (serviceTools.has(toolName) || serviceTools.has(baseToolName(toolName))) continue

    const context = `the tool "${toolName}" of cmoniq-tools.json`
    const uiUrl = validateToolUiUrl(entry.uiUrl, context)
    const uiHealthPath = validateToolUiHealthPath(entry.uiHealthPath, context)
    if (!uiUrl || !uiHealthPath) continue

    const uiLabel = validateToolUiLabel(entry.uiLabel, context)
    const npmDep = `npm-${toolName}`
    derived.push({
      name: `health-${toolName}`,
      kind: "health-check",
      tool: toolName,
      optionalWebUi: true,
      healthCheck: {
        url: `${uiUrl}${uiHealthPath}`,
        expectStatus: 200,
        timeoutMs: USER_WEB_UI_HEALTH_TIMEOUT_MS,
      },
      uiUrl,
      ...(uiLabel ? { uiLabel } : {}),
      dependsOn: npmTargetNames.has(npmDep) ? [npmDep] : [],
    })
  }

  return derived
}
