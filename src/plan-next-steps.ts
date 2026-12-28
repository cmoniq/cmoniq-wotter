/** The lines of a plan that tell the operator what is left after `wotter apply` (SRQ-WOT-008). */
import type { CatalogTool } from "./user-catalog.js"

/** What the operator still has to do or know after the plan, in the order of the tools. */
export function buildNextSteps(tools: readonly CatalogTool[], unconfigured: ReadonlySet<string>): readonly string[] {
  return tools.flatMap((t) => {
    if (unconfigured.has(t.tool)) {
      return [
        `${t.tool} is installed but needs its configuration before it can run: complete ~/.config/${t.tool}/config.json, check it with "${t.binName} check", then start "${t.daemonCommand ?? t.binName}".`,
      ]
    }
    if (t.modifiesHomeProxySettings && t.daemonCommand) {
      return [
        `${t.tool} sends the model traffic of your IDE through its local service. After a restart of the computer, run "${t.daemonCommand}" before you open the IDE; "${t.undoCommand}" restores the direct connection.`,
      ]
    }
    return []
  })
}

/** `wotter` stops no service, because a running session may still use it; the operator has to know that. */
export function buildRemovalNextSteps(tools: readonly CatalogTool[]): readonly string[] {
  return tools.flatMap((t) =>
    t.daemonCommand
      ? [`If "${t.daemonCommand}" still runs, it keeps running until you stop it or restart the computer. Close the IDE sessions that use it first.`]
      : [],
  )
}
