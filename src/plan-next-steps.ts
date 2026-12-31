/** The lines of a plan that tell the operator what is left after `wotter apply` (SRQ-WOT-008). */
import { isDirOnPath, userNpmGlobalBinDir } from "./control-plane-types.js"
import { readSupervisorCommand } from "./read-machine-state.js"
import type { CatalogTool } from "./user-catalog.js"

/** What the operator still has to do or know after the plan, in the order of the tools. */
export function buildNextSteps(
  tools: readonly CatalogTool[],
  unconfigured: ReadonlySet<string>,
  env: NodeJS.ProcessEnv,
  options: { readonly userNpmPrefix?: string } = {},
): readonly string[] {
  const pathHint: string[] = []
  if (options.userNpmPrefix) {
    const binDir = userNpmGlobalBinDir(options.userNpmPrefix)
    if (!isDirOnPath(binDir, env)) {
      const isWin = binDir.includes("\\") || /^[a-zA-Z]:/.test(binDir)
      pathHint.push(
        isWin
          ? `Add "${binDir}" to your user PATH environment variable and open a new terminal so global Cmoniq CLIs are on PATH.`
          : `Add "${binDir}" to your shell PATH (e.g. export PATH="${binDir}:$PATH" in ~/.bashrc or ~/.zshrc) and open a new shell so global Cmoniq CLIs are on PATH.`,
      )
    }
  }
  const toolSteps = tools.flatMap((t) => {
    if (unconfigured.has(t.tool)) {
      return [
        `${t.tool} is installed but needs its configuration before it can run: complete ~/.config/${t.tool}/config.json, check it with "${t.binName} check", then start "${t.daemonCommand ?? t.binName}".`,
      ]
    }
    if (t.modifiesHomeProxySettings && t.daemonCommand) {
      if (readSupervisorCommand(t.tool, "start", env)) {
        return [
          `${t.tool} sends the model traffic of your IDE through its local service, which its supervisor keeps running; "${t.undoCommand}" restores the direct connection.`,
        ]
      }
      return [
        `${t.tool} sends the model traffic of your IDE through its local service. After a restart of the computer, a new Claude Code session starts that service; for any other IDE, run "${t.daemonCommand}" first. "${t.undoCommand}" restores the direct connection.`,
      ]
    }
    return []
  })
  return [...pathHint, ...toolSteps]
}

/**
 * `wotter` stops no service, because a running session may still use it; the operator has to know that,
 * and which of the named tools were not there to remove.
 */
export function buildRemovalNextSteps(tools: readonly CatalogTool[], missing: readonly CatalogTool[], env: NodeJS.ProcessEnv): readonly string[] {
  const leftOut = missing.length > 0 ? [`Left out, because not installed: ${missing.map((t) => t.tool).join(", ")}.`] : []
  const services = tools.flatMap((t) => {
    const stop = readSupervisorCommand(t.tool, "stop", env)
    if (stop) {
      return [`The supervisor of ${t.tool} keeps its service running. Close the IDE sessions that use it, stop it with "${stop.join(" ")}", and remove its unit.`]
    }
    return t.daemonCommand
      ? [`If "${t.daemonCommand}" still runs, it keeps running until you stop it or restart the computer. Close the IDE sessions that use it first.`]
      : []
  })
  return [...leftOut, ...services]
}
