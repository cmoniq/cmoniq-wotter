/**
 * The registration of the plugin in an IDE that runs a copy of the slot, and the approval of the user.
 *
 * What an IDE needs is in its description in ide-adapter; this module knows no IDE by name.
 *
 * NOTE: the field `staleCodexTrustHashes` of the state names an IDE. It is stored on disk, so it
 * keeps its name; an IDE without a record of approvals never gets an entry in it.
 */
import { existsSync, readFileSync } from "node:fs"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { IDE_PLUGIN_DESCRIPTIONS, type AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import type { CommandRunner } from "./exec.js"
import type { WotterState } from "./types.js"

/** What the user approved in an IDE; `null` when the IDE keeps no record. */
function readApprovals(ide: AgenticIde, env: NodeJS.ProcessEnv): readonly string[] | null {
  const records = IDE_PLUGIN_DESCRIPTIONS[ide].userSteps.map((step) => step.readApprovals(env)).filter((record) => record !== null)
  return records.length === 0 ? null : records.flat()
}

/** What the user is told when the plugin changed after the approval. */
function expiredApprovalText(ide: AgenticIde): string {
  return IDE_PLUGIN_DESCRIPTIONS[ide].userSteps.map((step) => step.expiredText).join("; ")
}

/** Whether the approvals are still the ones recorded when wotter refreshed the copy of the IDE. */
function isApprovalStale(staleApprovals: readonly string[] | undefined, current: readonly string[] | null): boolean {
  if (staleApprovals === undefined || current === null) return false
  if (staleApprovals.length === 0) return current.length === 0
  return current.some((approval) => staleApprovals.includes(approval))
}

/** The warning for the status when the user has to approve the plugin again; else undefined. */
export function staleApprovalWarning(
  state: WotterState,
  targetName: string,
  ide: AgenticIde,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const isStale = isApprovalStale(state.staleCodexTrustHashes?.[targetName], readApprovals(ide, env))
  return isStale ? `WARNING: ${expiredApprovalText(ide)}` : undefined
}

/** Forget the recorded approvals once the IDE carries a new one. */
export function clearRenewedApprovals(
  state: WotterState,
  targetName: string,
  ide: AgenticIde,
  env: NodeJS.ProcessEnv,
): void {
  const stale = state.staleCodexTrustHashes?.[targetName]
  if (stale === undefined) return
  if (!isApprovalStale(stale, readApprovals(ide, env))) delete state.staleCodexTrustHashes![targetName]
}

/** Whether the copy that the IDE runs is the slot. */
export function registeredCopyMatchesSlot(ide: AgenticIde, modulePath: string, env: NodeJS.ProcessEnv): boolean {
  return IDE_PLUGIN_DESCRIPTIONS[ide].registration
    .listCopies(modulePath, env)
    .every((file) => existsSync(file.path) && readFileSync(file.path, "utf8") === file.content)
}

/** Let the IDE register the plugin, so that it copies the slot, and record approvals that expired. */
export async function registerPluginInIde(
  target: { readonly name: string; readonly ide: AgenticIde },
  repoRoot: string,
  writtenCount: number,
  copyMatchedBefore: boolean,
  state: WotterState,
  runner: CommandRunner,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly ok: boolean; readonly reason: string }> {
  const synced = `synced ${writtenCount} managed file(s) for ${target.ide}`
  const commands = IDE_PLUGIN_DESCRIPTIONS[target.ide].registration.listCommands(env)
  if (commands.length === 0) return { ok: true, reason: synced }

  const approvalsBefore = readApprovals(target.ide, env)
  for (const command of commands) {
    connectTo("agents", "cli")
    const run = await runner.run([...command], { cwd: repoRoot, env })
    if (run.exitCode === 0) continue
    const detail = (run.stderr || run.stdout).trim().slice(0, 400)
    return { ok: false, reason: `${synced}, but ${command.join(" ")} failed (exit ${run.exitCode}): ${detail}` }
  }
  if (!copyMatchedBefore && approvalsBefore !== null) {
    ;(state.staleCodexTrustHashes ??= {})[target.name] = [...approvalsBefore]
    return { ok: true, reason: `${synced} and refreshed its cache (${expiredApprovalText(target.ide)})` }
  }
  clearRenewedApprovals(state, target.name, target.ide, env)
  return { ok: true, reason: `${synced} and refreshed its cache` }
}
