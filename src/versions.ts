import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { prepareCommandInvocation } from "./spawn-command.js"
import type { TargetSnapshot, WotterConfig } from "./types.js"

export interface SystemVersion {
  system: string
  id: string
  name?: string
  matchesCheckout: boolean | null
}

async function report(root: string, env: NodeJS.ProcessEnv): Promise<string> {
  const prepared = prepareCommandInvocation("reqcoon", ["report", "--root", root, "--json"], { env, cwd: root })
  connectTo("reqcoon", "cli")
  const result = await promisify(execFile)(prepared.command, prepared.args, {
    cwd: root,
    env,
    timeout: 8000,
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
    windowsVerbatimArguments: prepared.windowsVerbatimArguments,
    windowsHide: prepared.windowsHide,
  })
  return result.stdout
}

/** Use exact project roots. A target name or shared parent directory is not proof of ownership. */
export async function withVersions(config: WotterConfig, snapshots: TargetSnapshot[],
  env: NodeJS.ProcessEnv, read = report): Promise<TargetSnapshot[]> {
  const versions = new Map<string, SystemVersion>()
  try {
    const data = JSON.parse(await read(config.repoRoot, env))
    for (const system of data.systems) {
      const version = system?.systemVersion
      if (typeof system?.rootDir !== "string" || typeof system.id !== "string" ||
          typeof version?.id !== "string" || !version.id) continue
      versions.set(resolve(config.repoRoot, system.rootDir), {
        system: system.id, id: version.id,
        ...(typeof version.name === "string" && { name: version.name }),
        matchesCheckout: typeof version.matchesCheckout === "boolean" ? version.matchesCheckout : null,
      })
    }
  } catch {
    // Records are optional. A failed lookup cannot change local readiness or reuse old results.
    versions.clear()
  }
  return snapshots.map(snapshot => {
    const target = config.targets.find(t => t.name === snapshot.name)
    const dir = target && ("packageDir" in target ? target.packageDir :
      target.kind === "skills-rizzplay" ? target.deckDir : undefined)
    return { ...snapshot, systemVersion: dir ? versions.get(resolve(config.repoRoot, dir)) ?? null : null }
  })
}

export function versionText(version: SystemVersion | null | undefined): string {
  if (version === undefined) return ""
  if (!version) return " reqcoon=unavailable"
  const match = version.matchesCheckout === null ? "unknown" : version.matchesCheckout ? "match" : "different"
  const trimmedName = typeof version.name === "string" ? version.name.trim() : ""
  const namePart = trimmedName ? ` name=${trimmedName}` : ""
  return ` reqcoon=${version.system}@${version.id}${namePart} checkout=${match}`
}
