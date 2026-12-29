/**
 * Inspection freshness and update helpers for `skills-rizzplay` targets (SRQ-WOT-001, SRQ-WOT-002).
 *
 * External readers such as wotter and rizzstructions do not know a tool's private config
 * projection (e.g. rattorney's charter/store filter). When a tool writes its rizzplays via a
 * registered `pushFunction`, outer `inputHash` comparison determines freshness and updates
 * invoke the tool's own `pushFunction` before `syncToolSkills`.
 */
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { detectInstalledIdes } from "@cmoniq/cmoniq-ide-adapter"
import {
  callPushFunction,
  configFilesOf,
  deckOf,
  loadRizzdeck,
  pushFunctionOf,
  readStoredRizzplay,
  rizzdeckUsesTargetSurface,
  rizzplayInputHashOf,
  rizzplayPath,
  rizzstructionsDelivers,
  syncToolSkills,
  type RizzplayDrift,
  type RizzplaySurface,
} from "@cmoniq/cmoniq-rizzler"
import { runFreshRizzler } from "./run-rizzler-cli.js"
import type { SkillsRizzplayTarget, WotterTarget } from "./types.js"

/**
 * Drop false-positive `"outdated"` rizzplay drifts for tools with a registered `pushFunction`
 * when the stored file's outer `inputHash` still matches the deck, config files, and tools registry.
 */
export function filterFreshPushedRizzplays(
  tool: string,
  explicitDeckFolder: string | undefined,
  drifts: readonly RizzplayDrift[],
  env: NodeJS.ProcessEnv,
): readonly RizzplayDrift[] {
  if (drifts.length === 0) return drifts
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return drifts
  const registry = readCmoniqToolsRegistry(registryPath)
  const entry = registry.tools[tool]
  if (pushFunctionOf(entry) === undefined) return drifts
  const resolvedDeckFolder = explicitDeckFolder ?? deckOf(entry)
  if (resolvedDeckFolder === undefined) return drifts
  const presentConfigFiles = configFilesOf(entry).filter((file) => existsSync(file))
  const expectedHash = rizzplayInputHashOf(resolvedDeckFolder, presentConfigFiles, registry)
  return drifts.filter((drift) => {
    if (drift.state !== "outdated") return true
    const stored = readStoredRizzplay(drift.path)
    return stored === undefined || stored.inputHash !== expectedHash
  })
}

async function pushGovernedToolRizzplays(
  tool: string,
  explicitDeckFolder: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const registryPath = cmoniqToolsPath(env)
  if (!existsSync(registryPath)) return 0
  const registry = readCmoniqToolsRegistry(registryPath)
  const entry = registry.tools[tool]
  const push = pushFunctionOf(entry)
  if (push === undefined) return 0
  const resolvedDeckFolder = explicitDeckFolder ?? deckOf(entry)
  if (resolvedDeckFolder === undefined) return 0
  const delivered = detectInstalledIdes(env).some((ide) => rizzstructionsDelivers(entry, registry, ide, env))
  if (!delivered) return 0
  const deck = loadRizzdeck(resolvedDeckFolder)
  const presentConfigFiles = configFilesOf(entry).filter((file) => existsSync(file))
  const expectedHash = rizzplayInputHashOf(resolvedDeckFolder, presentConfigFiles, registry)
  const surfaces: readonly RizzplaySurface[] = rizzdeckUsesTargetSurface(deck) ? ["tools+cli", "cli"] : ["any"]
  const needsPush = surfaces.some((surface) => {
    const stored = readStoredRizzplay(rizzplayPath(env, tool, surface))
    return stored === undefined || stored.inputHash !== expectedHash
  })
  if (!needsPush) return 0
  const report = await callPushFunction(push, { env })
  return report.written.length
}

/** Compile a deck target or refresh a registered tool's skills and governed rizzplays. */
export async function updateSkillsRizzplay(
  target: SkillsRizzplayTarget,
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  targets?: readonly WotterTarget[],
): Promise<{ readonly ok: boolean; readonly reason: string }> {
  try {
    if (target.mode === "deck") {
      const absDeckParent = resolve(repoRoot, target.deckDir!)
      const deckPath = resolve(absDeckParent, "rizzdeck")
      const deckManifest = JSON.parse(readFileSync(resolve(deckPath, "rizzdeck.json"), "utf8")) as { tool?: string }
      const rizzlerArgs = [
        "compile",
        deckPath,
        "--skills",
        resolve(absDeckParent, "skills"),
        ...(deckManifest.tool ? ["--rizzplay", resolve(absDeckParent, "rizzplay", `${deckManifest.tool}.json`)] : []),
      ]
      const result = runFreshRizzler(rizzlerArgs, {
        repoRoot,
        env,
        targets,
        preferSubprocess: true,
      })
      if (result.exitCode !== 0) {
        return { ok: false, reason: result.stderr.trim() || `rizzler compile exited ${result.exitCode}` }
      }
      return { ok: true, reason: `compiled deck ${target.deckDir}` }
    }
    const deckFolder = target.deckFolder ? resolve(repoRoot, target.deckFolder) : undefined
    const pushedRizzplays = await pushGovernedToolRizzplays(target.tool!, deckFolder, env)
    const report = syncToolSkills({ tool: target.tool!, deckFolder, env })
    const rizzplaysWritten = pushedRizzplays + report.rizzplaysWritten.length
    return {
      ok: true,
      reason: `synced ${target.tool}: ${report.written.length} skill(s) written, ${rizzplaysWritten} rizzplay(s) written`,
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
