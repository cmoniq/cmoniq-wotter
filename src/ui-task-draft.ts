import { existsSync, readdirSync, readFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import type { TargetSnapshot, WotterTarget } from "./types.js"

/** Universal fallback project ID when no `.reqcoon/projects/` manifest matches. */
export const DEFAULT_TASK_PROJECT = "wotter"
/** Default initial task status when filing a Needs Attention task. */
export const DEFAULT_TASK_STATUS = "open"

const REQCOON_PROJECTS_REL_DIR = join(".reqcoon", "projects")

/** Draft payload passed to `rattorney task create` for a non-current wotter target. */
export interface AttentionTaskDraft {
  readonly project: string
  readonly status: string
  readonly title: string
  readonly tags: readonly string[]
  readonly verify: readonly string[]
  readonly body: string
}

interface WorkspaceProjectManifest {
  readonly id: string
  readonly rootDir?: string
}

function isInsideDir(parentDir: string, childDir: string): boolean {
  const rel = relative(parentDir, childDir)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function readWorkspaceProjectManifests(repoRoot: string): readonly WorkspaceProjectManifest[] {
  const absRepoRoot = resolve(repoRoot)
  const projectsDir = join(absRepoRoot, REQCOON_PROJECTS_REL_DIR)
  if (!existsSync(projectsDir)) return []

  const manifests: WorkspaceProjectManifest[] = []
  let entries: string[]
  try {
    entries = readdirSync(projectsDir).sort()
  } catch {
    return []
  }

  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue
    const fallbackId = entry.slice(0, -".json".length)
    try {
      const parsed = JSON.parse(readFileSync(join(projectsDir, entry), "utf8")) as {
        system?: { id?: unknown; root?: unknown }
      }
      const sys = parsed?.system
      const id = typeof sys?.id === "string" && sys.id.trim().length > 0 ? sys.id.trim() : fallbackId
      if (id.length === 0) continue
      let rootDir: string | undefined
      if (typeof sys?.root === "string" && sys.root.trim().length > 0) {
        const candidateRoot = resolve(projectsDir, sys.root.trim())
        if (isInsideDir(absRepoRoot, candidateRoot)) rootDir = candidateRoot
      }
      manifests.push({ id, ...(rootDir ? { rootDir } : {}) })
    } catch {
      // skip unreadable or malformed project manifests
    }
  }
  return manifests
}

function targetDirectoryOf(targetConfig?: WotterTarget): string | undefined {
  if (!targetConfig) return undefined
  if ("packageDir" in targetConfig && typeof targetConfig.packageDir === "string" && targetConfig.packageDir.length > 0) {
    return targetConfig.packageDir
  }
  if (targetConfig.kind === "skills-rizzplay" && typeof targetConfig.deckDir === "string" && targetConfig.deckDir.length > 0) {
    return targetConfig.deckDir
  }
  return undefined
}

function targetToolOf(targetConfig?: WotterTarget): string | undefined {
  if (!targetConfig) return undefined
  if ("tool" in targetConfig && typeof targetConfig.tool === "string" && targetConfig.tool.length > 0) {
    return targetConfig.tool
  }
  return undefined
}

/**
 * Resolve the owning project for a wotter target universally across all installations:
 * 1. When `repoRoot` declares `.reqcoon/projects/*.json` manifests, match by target directory
 *    (`packageDir`/`deckDir` inside `system.root`), then by manifest `system.id` against target
 *    tool/name, then by workspace-root manifest (`system.root === repoRoot`).
 * 2. Otherwise (User Mode or repositories without `.reqcoon/projects/`), use `"wotter"`.
 */
export function resolveTaskProjectForTarget(
  targetName: string,
  repoRoot?: string | null,
  targetConfig?: WotterTarget,
): string {
  if (!repoRoot) return DEFAULT_TASK_PROJECT
  const manifests = readWorkspaceProjectManifests(repoRoot)
  if (manifests.length === 0) return DEFAULT_TASK_PROJECT

  const absRepoRoot = resolve(repoRoot)
  const targetDir = targetDirectoryOf(targetConfig)
  if (targetDir) {
    const absTargetDir = resolve(absRepoRoot, targetDir)
    let bestMatch: WorkspaceProjectManifest | undefined
    for (const m of manifests) {
      if (!m.rootDir || !isInsideDir(m.rootDir, absTargetDir)) continue
      if (!bestMatch || (bestMatch.rootDir && m.rootDir.length > bestMatch.rootDir.length)) {
        bestMatch = m
      }
    }
    if (bestMatch) return bestMatch.id
  }

  const byLongestId = [...manifests].sort((a, b) => b.id.length - a.id.length)
  const targetTool = targetToolOf(targetConfig)
  if (targetTool) {
    const toolMatch = byLongestId.find((m) => m.id === targetTool)
    if (toolMatch) return toolMatch.id
  }
  for (const m of byLongestId) {
    if (targetName === m.id || targetName.startsWith(`${m.id}-`) || targetName.endsWith(`-${m.id}`)) {
      return m.id
    }
  }

  const rootManifest = manifests.find((m) => m.rootDir === absRepoRoot)
  if (rootManifest) return rootManifest.id

  return DEFAULT_TASK_PROJECT
}

/** Build the structured rattorney task draft to investigate, fix, and assess a double-loop fix. */
export function buildAttentionTaskDraft(
  target: TargetSnapshot,
  blocks: readonly string[] = [],
  repoRoot?: string | null,
  targetConfig?: WotterTarget,
): AttentionTaskDraft {
  const project = resolveTaskProjectForTarget(target.name, repoRoot, targetConfig)
  const factLines = [
    `- **Target:** \`${target.name}\` (\`${target.kind}\`)`,
    `- **Status:** \`${target.status}\``,
    ...(target.reason ? [`- **Observed:** ${target.reason}`] : []),
    ...(target.desiredIdentity ? [`- **Desired identity:** \`${target.desiredIdentity}\``] : []),
    ...(target.observedIdentity ? [`- **Observed identity:** \`${target.observedIdentity}\``] : []),
    ...(target.dependsOn.length > 0 ? [`- **Depends on:** ${target.dependsOn.map((d) => `\`${d}\``).join(", ")}`] : []),
    ...(blocks.length > 0 ? [`- **Blocks:** ${blocks.map((b) => `\`${b}\``).join(", ")}`] : []),
    ...(target.uiUrl ? [`- **UI URL:** ${target.uiUrl}`] : []),
  ]
  const body = [
    "## Observed issue",
    "",
    ...factLines,
    "",
    "## Goal",
    "",
    `1. Investigate why \`${target.name}\` is \`${target.status}\` and identify the root cause.`,
    `2. Fix the issue and verify that \`wotter status ${target.name}\` reports \`current\`.`,
    "3. Check whether a **double-loop fix** is recommended (a mechanism, gate, test, configuration change, or targeted rule that prevents this class of issue from recurring) and either implement it or propose it clearly.",
  ].join("\n")

  return {
    project,
    status: DEFAULT_TASK_STATUS,
    title: `Investigate and fix ${target.name} (${target.status})`,
    tags: ["wotter", "needs-attention", target.kind],
    verify: [`wotter status ${target.name} reports current`],
    body,
  }
}
