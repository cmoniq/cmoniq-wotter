/**
 * The project that a directory belongs to (SRQ-WOT-015, SRQ-WOT-016).
 *
 * Only the files on the disk decide, so the answer does not depend on an installed git.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { homeDir } from "@cmoniq/cmoniq-config"

/** How many levels below a folder a repository may lie for the folder to count as one that holds projects. */
const HELD_PROJECT_DEPTH = 2

/** The real path of what exists, so that one place has one name. */
function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : path
}

/** Whether a directory is the other one or lies below it. */
function contains(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : `${outer}${sep}`)
}

/** The directory itself, or the nearest one above it that exists: a removed worktree leaves its repository behind. */
function nearestExisting(directory: string): string {
  let cursor = directory
  while (!existsSync(cursor) && dirname(cursor) !== cursor) cursor = dirname(cursor)
  return realPath(cursor)
}

/** The main checkout behind a `.git` file. A submodule has one too, but shares no folder of git: it is a repository of its own. */
function findMainCheckout(checkout: string, gitFile: string): string {
  const gitDir = resolve(checkout, readFileSync(gitFile, "utf8").replace(/^gitdir:/, "").trim())
  const sharedFolderFile = join(gitDir, "commondir")
  if (!existsSync(sharedFolderFile)) return checkout
  const sharedFolder = resolve(gitDir, readFileSync(sharedFolderFile, "utf8").trim())
  // A bare main repository has no checkout, so its worktree stands for it.
  return basename(sharedFolder) === ".git" ? realPath(dirname(sharedFolder)) : checkout
}

/** The root of the repository around a directory. The search ends below the home directory, which can be a repository of dotfiles. */
function findRepositoryRoot(directory: string, home: string): string | undefined {
  for (let cursor = directory; !contains(cursor, home); cursor = dirname(cursor)) {
    const entry = join(cursor, ".git")
    if (existsSync(entry)) return statSync(entry).isDirectory() ? cursor : findMainCheckout(cursor, entry)
    if (dirname(cursor) === cursor) return undefined
  }
  return undefined
}

/** Whether the system empties the directory by itself. A home directory inside a temporary one keeps its projects. */
function isTemporary(directory: string, home: string): boolean {
  return [tmpdir(), "/tmp", "/var/tmp"]
    .map(realPath)
    .some((root) => contains(root, directory) && (contains(home, root) || !contains(home, directory)))
}

/** The entries that are not hidden; none when the directory cannot be read. */
function listVisibleEntries(directory: string): Dirent[] {
  try {
    return readdirSync(directory, { withFileTypes: true }).filter((entry) => !entry.name.startsWith("."))
  } catch {
    return []
  }
}

function holdsRepository(directory: string, levels: number): boolean {
  if (levels === 0) return false
  return listVisibleEntries(directory).some((entry) => {
    const below = join(directory, entry.name)
    return entry.isDirectory() && (existsSync(join(below, ".git")) || holdsRepository(below, levels - 1))
  })
}

/** Whether a directory without a repository has no file of its own and only holds projects, as `~/projects` does. */
function onlyHoldsProjects(directory: string): boolean {
  return listVisibleEntries(directory).every((entry) => !entry.isFile()) && holdsRepository(directory, HELD_PROJECT_DEPTH)
}

/** The root of the project that contains a directory; `undefined` when the directory belongs to no project. */
export function findProject(directory: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!isAbsolute(directory)) return undefined
  const home = realPath(homeDir(env))
  const start = nearestExisting(directory)
  const repository = findRepositoryRoot(start, home)
  const root = repository ?? (existsSync(directory) ? start : undefined)
  if (root === undefined || contains(root, home) || isTemporary(root, home)) return undefined
  return repository === undefined && onlyHoldsProjects(root) ? undefined : root
}
