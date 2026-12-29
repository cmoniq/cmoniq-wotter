/** What the operator does so that running sessions use what `wotter apply` changed (SRQ-WOT-008). */
import { detectInstalledIdes, IDE_PLUGIN_DESCRIPTIONS } from "@cmoniq/cmoniq-ide-adapter"
import type { ControlPlanePlan } from "./control-plane-types.js"

/** One line per agentic IDE that the plan reached; none when the plan changed nothing that a session loads. */
export function nameReloadSteps(plan: ControlPlanePlan, env: NodeJS.ProcessEnv): readonly string[] {
  if (!plan.requiresReload) return []
  if (plan.action === "uninstall") return ["Start a new session in every agentic IDE: a running session keeps the removed hooks."]
  const ides = plan.ide ? [plan.ide] : detectInstalledIdes(env)
  return [
    ...ides.map((ide) => `${ide}: ${IDE_PLUGIN_DESCRIPTIONS[ide].activationStep}`),
    ...(plan.wireMcp ? ["The MCP servers that the plan wired load in a new session."] : []),
  ]
}
