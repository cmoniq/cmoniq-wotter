import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { systemdUserEnv } from "./config-env.js"

/** Filename written beside compiled build artifacts to record the source identity. */
export const BUILD_IDENTITY_FILE = "build-identity.json"

/** Default package-relative paths whose contents define a package's build identity. */
export const DEFAULT_BUILD_INPUT_PATHS = ["src", "page", "tui", "programs", "skills", "rizzdeck", "package.json", "package-lock.json", "tsconfig.json"] as const

/** Kernel clock ticks per second used to interpret /proc/<pid>/stat start time. */
const CLOCK_TICKS_PER_SECOND = 100

/** Length of truncated hex sha256 identities. */
const IDENTITY_HEX_LENGTH = 16

/** Env variable stamped into /proc/<pid>/environ when a self-reloading MCP server calls execve. */
export const MCP_BUILD_IDENTITY_ENV = "CMONIQ_MCP_BUILD_IDENTITY"

/** Parsed metadata from a `build-identity.json` stamp file. */
export interface BuildIdentityRecord {
  readonly identity: string
  readonly builtAt: string | null
  readonly identitySince: string | null
}

/** Details of the build currently loaded by a running Node process. */
export interface LoadedBuild {
  readonly entry: string
  readonly buildDir: string
  readonly identity: string | null
  /** Explicit build identity stamped into `/proc/<pid>/environ` after a self-execve reload. */
  readonly envIdentity?: string | null
  /** Timestamp (epoch ms) when `identity` was first stamped on disk (preserved across same-content rebuilds). */
  readonly identitySinceMs?: number | null
  readonly startedAt: number | null
  readonly builtAt: number | null
  readonly replacedAfterStart: boolean
}

function toPosix(pathValue: string): string {
  return pathValue.split(sep).join("/")
}

/** Compute a deterministic 16-char sha256 digest over sorted [key, content] pairs. */
export function hashEntries(entries: readonly (readonly [string, string | Buffer])[]): string {
  const hash = createHash("sha256")
  const sorted = [...entries].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
  for (const [key, content] of sorted) {
    hash.update(key)
    hash.update("\0")
    hash.update(content)
    hash.update("\n")
  }
  return hash.digest("hex").slice(0, IDENTITY_HEX_LENGTH)
}

/** Collect all regular files under a path (file or directory), ignoring node_modules and dist. */
function collectFiles(absPath: string, results: string[]): void {
  if (!existsSync(absPath)) return
  const stats = statSync(absPath)
  if (stats.isFile()) {
    results.push(absPath)
    return
  }
  if (!stats.isDirectory()) return
  for (const entry of readdirSync(absPath, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue
    collectFiles(join(absPath, entry.name), results)
  }
}

/** Compute source identity for a package from its tracked or on-disk input files. */
export function computePackageSourceIdentity(
  repoRoot: string,
  packageDir: string,
  extraInputs: readonly string[] = [],
  dependencies: readonly [string, string][] = [],
): string | null {
  const absPkg = resolve(repoRoot, packageDir)
  if (!existsSync(absPkg)) return null
  const inputPaths = [...new Set([...DEFAULT_BUILD_INPUT_PATHS, ...extraInputs])]
  const files: string[] = []
  for (const rel of inputPaths) {
    collectFiles(join(absPkg, rel), files)
  }
  if (files.length === 0) return null
  // A root-only lockfile change can alter the code that the compiler and service load.
  for (const name of ["package.json", "package-lock.json"]) {
    const path = join(repoRoot, name)
    if (existsSync(path) && !files.includes(path)) files.push(path)
  }
  const entries: [string, Buffer][] = files.map((filePath) => [
    toPosix(relative(repoRoot, filePath)),
    readFileSync(filePath),
  ])
  return hashEntries([...entries, ...dependencies])
}

/** Include transitive inputs through the already computed identities of direct dependencies. */
export function dependencyEntries(names: readonly string[], desired: ReadonlyMap<string, string | null>): [string, string][] {
  return names.map(name => [`dep:${name}`, desired.get(name) ?? "unknown"])
}

/** Compute content hash over arbitrary repo-relative watch paths (files or directories). */
export function computePathsIdentity(repoRoot: string, watchPaths: readonly string[]): string | null {
  const files: string[] = []
  for (const rel of watchPaths) {
    collectFiles(resolve(repoRoot, rel), files)
  }
  if (files.length === 0) return null
  const uniqueFiles = [...new Set(files)]
  const entries: [string, Buffer][] = uniqueFiles.map((filePath) => [
    toPosix(relative(repoRoot, filePath)),
    readFileSync(filePath),
  ])
  return hashEntries(entries)
}

/** Compute hash of root package.json, package-lock.json, and all configured package manifests and standalone lockfiles. */
export function computeWorkspaceDepsIdentity(repoRoot: string, packageDirs: readonly string[]): string | null {
  const candidates = [
    join(repoRoot, "package.json"),
    join(repoRoot, "package-lock.json"),
    ...packageDirs.flatMap((dir) => {
      const absDir = resolve(repoRoot, dir)
      return [join(absDir, "package.json"), join(absDir, "package-lock.json")]
    }),
  ]
  const entries: [string, Buffer][] = []
  for (const filePath of [...new Set(candidates)]) {
    if (!existsSync(filePath)) continue
    entries.push([toPosix(relative(repoRoot, filePath)), readFileSync(filePath)])
  }
  if (entries.length === 0) return null
  return hashEntries(entries)
}

/** Compute hash of a standalone package's own package.json and package-lock.json when it maintains a separate lockfile. */
export function computeStandalonePackageDepsIdentity(repoRoot: string, packageDir: string): string | null {
  const absRoot = resolve(repoRoot)
  const absPkg = resolve(absRoot, packageDir)
  if (absPkg === absRoot) return null
  const lockPath = join(absPkg, "package-lock.json")
  if (!existsSync(lockPath)) return null
  const entries: [string, Buffer][] = []
  for (const name of ["package.json", "package-lock.json"]) {
    const filePath = join(absPkg, name)
    if (!existsSync(filePath)) continue
    entries.push([toPosix(relative(absRoot, filePath)), readFileSync(filePath)])
  }
  if (entries.length === 0) return null
  return hashEntries(entries)
}

/** Read full metadata from a build-identity.json stamp, returning null when absent or invalid. */
export function readBuildIdentityRecord(buildDir: string): BuildIdentityRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(join(buildDir, BUILD_IDENTITY_FILE), "utf8")) as {
      identity?: unknown
      builtAt?: unknown
      identitySince?: unknown
    }
    if (typeof parsed?.identity !== "string" || parsed.identity.length === 0) return null
    const builtAt = typeof parsed.builtAt === "string" && parsed.builtAt.length > 0 ? parsed.builtAt : null
    const identitySince =
      typeof parsed.identitySince === "string" && parsed.identitySince.length > 0 ? parsed.identitySince : builtAt
    return { identity: parsed.identity, builtAt, identitySince }
  } catch {
    return null
  }
}

/** Read a build-identity.json stamp from a directory, returning null when absent or invalid. */
export function readBuildIdentity(buildDir: string): string | null {
  return readBuildIdentityRecord(buildDir)?.identity ?? null
}

/**
 * Write build-identity.json atomically into a build directory.
 *
 * Preserves `identitySince` when the content hash did not change (e.g. `wotter update --force`
 * on unchanged sources) so same-content rebuilds never falsely mark running servers as stale.
 */
export function writeBuildIdentity(buildDir: string, identity: string): void {
  mkdirSync(buildDir, { recursive: true })
  const existing = readBuildIdentityRecord(buildDir)
  const now = new Date().toISOString()
  const identitySince = existing?.identity === identity && existing.identitySince ? existing.identitySince : now
  const target = join(buildDir, BUILD_IDENTITY_FILE)
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ identity, builtAt: now, identitySince }, null, 2)}\n`, "utf8")
  renameSync(tmp, target)
}

/** Return the built bin entry files declared in a package's package.json. */
export function buildBinEntries(packageDir: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
      bin?: string | Record<string, string>
    }
    const bins = typeof manifest.bin === "string" ? [manifest.bin] : Object.values(manifest.bin ?? {})
    return bins.map((entry) => resolve(packageDir, entry)).filter((entry) => existsSync(entry))
  } catch {
    return []
  }
}

/** publish_build.mjs copies dist/src before Wotter can stamp it. Both launch paths matter. */
function buildDirectories(packageDir: string): string[] {
  const dist = join(packageDir, "dist")
  const dirs = new Set([dist, ...buildBinEntries(packageDir).map(entry => dirname(entry))])
  const pointer = join(dist, "current")
  if (existsSync(pointer)) {
    const id = readFileSync(pointer, "utf8").trim()
    if (!/^[a-f0-9]{12}$/.test(id)) return []
    dirs.add(join(dist, `build-${id}`, "src"))
  }
  return [...dirs]
}

/** A missing or mismatched published stamp needs a rebuild even if dist/ is current. */
export function readPackageBuildIdentity(packageDir: string): string | null {
  const ids = buildDirectories(packageDir).map(readBuildIdentity)
  return ids.length && ids.every(id => id === ids[0]) ? ids[0] : null
}

/** Only stamp a complete build of the inputs we saw before starting the compiler. */
export function stampPackageBuild(
  repoRoot: string,
  packageDir: string,
  extraInputs: readonly string[] = [],
  dependencies: readonly [string, string][] = [],
  expected?: string | null,
): string | null {
  const absPkg = resolve(repoRoot, packageDir)
  const identity = computePackageSourceIdentity(repoRoot, absPkg, extraInputs, dependencies)
  if (!identity || (expected !== undefined && expected !== identity)) return null
  const dirs = buildDirectories(absPkg)
  if (!dirs.length || dirs.some(dir => !existsSync(dir))) return null
  for (const dir of dirs) writeBuildIdentity(dir, identity)
  return identity
}

/** Resolve a cmdline argument to a `.js`/`.mjs` script path, following bin symlinks such as `~/.local/bin/rattorney`. */
export function resolveScriptToken(token: string): string | null {
  if (!token || token.startsWith("-")) return null
  if (token.endsWith(".js") || token.endsWith(".mjs")) {
    try {
      return realpathSync(token)
    } catch {
      return token
    }
  }
  if (!token.includes("/")) return null
  try {
    const resolved = realpathSync(token)
    return resolved.endsWith(".js") || resolved.endsWith(".mjs") ? resolved : null
  } catch {
    return null
  }
}

/** Extract the .js/.mjs entrypoint script executed by a running process via /proc/<pid>/cmdline. */
export function loadedScriptOf(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const parts = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean)
    for (const part of parts.slice(1)) {
      const resolved = resolveScriptToken(part)
      if (resolved) return resolved
    }
    return parts[0] ? resolveScriptToken(parts[0]) : null
  } catch {
    return null
  }
}

/** Read a single environment variable from `/proc/<pid>/environ`, returning null when absent or unreadable. */
export function readProcessEnvVar(pid: number, name: string): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const entries = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")
    const prefix = `${name}=`
    const found = entries.find((entry) => entry.startsWith(prefix))
    return found ? found.slice(prefix.length) : null
  } catch {
    return null
  }
}

/** Read process start timestamp in epoch milliseconds from /proc/<pid>/stat and /proc/uptime. */
export function processStartMs(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    const ticks = Number(fields[19])
    if (!Number.isFinite(ticks)) return null
    const uptime = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0])
    return Date.now() - uptime * 1000 + (ticks / CLOCK_TICKS_PER_SECOND) * 1000
  } catch {
    return null
  }
}

/** Inspect the build a running process loaded, detecting if files on disk were replaced after start. */
export function loadedBuildOf(pid: number): LoadedBuild | null {
  const entry = loadedScriptOf(pid)
  if (!entry) return null
  const buildDir = dirname(entry)
  const startedAt = processStartMs(pid)
  const mtimes: number[] = []
  for (const filePath of [entry, join(buildDir, BUILD_IDENTITY_FILE)]) {
    try {
      mtimes.push(statSync(filePath).mtimeMs)
    } catch {
      /* file absent */
    }
  }
  const builtAt = mtimes.length > 0 ? Math.max(...mtimes) : null
  const record = readBuildIdentityRecord(buildDir)
  const parsedIdentitySince = record?.identitySince ? Date.parse(record.identitySince) : Number.NaN
  const identitySinceMs = Number.isFinite(parsedIdentitySince) ? parsedIdentitySince : null
  const envIdentity = readProcessEnvVar(pid, MCP_BUILD_IDENTITY_ENV)
  return {
    entry,
    buildDir,
    identity: record?.identity ?? null,
    envIdentity,
    identitySinceMs,
    startedAt,
    builtAt,
    replacedAfterStart: startedAt !== null && builtAt !== null && builtAt > startedAt,
  }
}

/** Helper to check if a systemd user unit is active and return its MainPID (0 when inactive). */
export function readSystemdUnitPid(unit: string): { active: boolean; pid: number } {
  try {
    const env = systemdUserEnv()
    const activeState = execFileSync("systemctl", ["--user", "show", unit, "-p", "ActiveState", "--value"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    }).trim()
    const mainPid = Number(
      execFileSync("systemctl", ["--user", "show", unit, "-p", "MainPID", "--value"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5000,
      }).trim(),
    )
    return { active: activeState === "active", pid: Number.isFinite(mainPid) ? mainPid : 0 }
  } catch {
    return { active: false, pid: 0 }
  }
}
