/**
 * Fresh workspace `rizzler` CLI runner for `skills-rizzplay` deck inspection and compilation
 * (SRQ-WOT-001, SRQ-WOT-002).
 *
 * Node's ESM module cache pins `@cmoniq/cmoniq-rizzler` to the build on disk at process startup.
 * This module resolves the workspace `rizzler` CLI and runs it via `process.execPath` whenever
 * compiling decks or whenever the on-disk workspace build differs from the loaded module snapshot.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { connectTo } from "@cmoniq/cmoniq-logging"
import { runRizzler } from "@cmoniq/cmoniq-rizzler"
import { readPackageBuildIdentity } from "./build-identity.js"
import { spawnSyncCommand } from "./spawn-command.js"
import type { WotterTarget } from "./types.js"

const RIZZLER_PACKAGE_NAME = "@cmoniq/cmoniq-rizzler"
const DEFAULT_WORKSPACE_RIZZLER_SEGMENTS = ["08_devOps_projects", "rizzler"] as const
const DEFAULT_RIZZLER_CLI_REL = "dist/src/cli.js"
const MAX_PACKAGE_SEARCH_DEPTH = 4
const RIZZLER_CLI_TIMEOUT_MS = 30_000
const RIZZLER_CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const TEMP_SWAP_PREFIX = ".tmp-"
const COMPILED_JS_EXTENSIONS: ReadonlySet<string> = new Set([".js", ".mjs", ".cjs"])

/** Resolved workspace `rizzler` CLI entrypoint and enclosing package directory. */
export interface WorkspaceRizzlerCli {
  readonly cliPath: string
  readonly packageDir: string
}

/** Filesystem metadata snapshot of a `rizzler` `dist/src` tree at load time. */
export interface LoadedRizzlerSnapshot {
  readonly distSrcDir: string
  readonly packageDir: string | undefined
  readonly fingerprint: string
}

/** Execution options for `runFreshRizzler`. */
export interface RunFreshRizzlerOptions {
  readonly repoRoot: string
  readonly env?: NodeJS.ProcessEnv
  readonly targets?: readonly WotterTarget[]
  /** When true (deck compilation), always execute the workspace CLI subprocess when present. */
  readonly preferSubprocess?: boolean
  /** Override the loaded in-process module snapshot (for deterministic unit tests). */
  readonly loadedSnapshot?: LoadedRizzlerSnapshot | null
}

/** Result returned by `runFreshRizzler`. */
export interface RizzlerExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly source: "in-process" | "subprocess"
  readonly cliPath?: string
}

interface PackageManifest {
  readonly name?: unknown
  readonly bin?: unknown
}

function readPackageManifest(packageDir: string): PackageManifest | null {
  const manifestPath = join(packageDir, "package.json")
  if (!existsSync(manifestPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown
    return parsed && typeof parsed === "object" ? (parsed as PackageManifest) : null
  } catch {
    return null
  }
}

function canonicalPath(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

function resolveBinEntry(manifest: PackageManifest): string {
  if (typeof manifest.bin === "string" && manifest.bin.trim()) return manifest.bin.trim()
  if (manifest.bin && typeof manifest.bin === "object") {
    const rizzlerBin = (manifest.bin as Record<string, unknown>)["rizzler"]
    if (typeof rizzlerBin === "string" && rizzlerBin.trim()) return rizzlerBin.trim()
  }
  return DEFAULT_RIZZLER_CLI_REL
}

function resolveRizzlerCliInPackage(
  packageDir: string,
): { readonly matchedPackage: boolean; readonly resolved?: WorkspaceRizzlerCli } {
  const manifest = readPackageManifest(packageDir)
  if (manifest?.name !== RIZZLER_PACKAGE_NAME) return { matchedPackage: false }
  const cliPath = resolve(packageDir, resolveBinEntry(manifest))
  return { matchedPackage: true, resolved: existsSync(cliPath) ? { cliPath, packageDir } : undefined }
}

/** Locate the workspace `rizzler` CLI script via configured `package-build` targets or default monorepo path. */
export function resolveWorkspaceRizzlerCli(
  repoRoot: string,
  targets?: readonly WotterTarget[],
): WorkspaceRizzlerCli | undefined {
  let explicitPackageConfigured = false
  for (const target of targets ?? []) {
    if (target.kind !== "package-build") continue
    const candidate = resolveRizzlerCliInPackage(resolve(repoRoot, target.packageDir))
    if (candidate.matchedPackage) {
      explicitPackageConfigured = true
      if (candidate.resolved) return candidate.resolved
    }
  }
  if (explicitPackageConfigured) return undefined
  return resolveRizzlerCliInPackage(resolve(repoRoot, ...DEFAULT_WORKSPACE_RIZZLER_SEGMENTS)).resolved
}

function collectCompiledJsFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(TEMP_SWAP_PREFIX)) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) collectCompiledJsFiles(abs, out)
    else if (COMPILED_JS_EXTENSIONS.has(extname(entry.name))) out.push(abs)
  }
}

function computeDistFingerprint(distSrcDir: string, packageDir: string | undefined): string | null {
  try {
    const files: string[] = []
    collectCompiledJsFiles(distSrcDir, files)
    const entries = files
      .map((abs) => {
        const rel = relative(distSrcDir, abs).split(sep).join("/")
        const st = statSync(abs, { bigint: true })
        return `${rel}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
      })
      .sort()
    entries.push(`build-identity:${packageDir ? (readPackageBuildIdentity(packageDir) ?? "") : ""}`)
    return entries.join("\n")
  } catch {
    return null
  }
}

function findEnclosingRizzlerPackageDir(startDir: string): string | undefined {
  let current = startDir
  for (let depth = 0; depth <= MAX_PACKAGE_SEARCH_DEPTH; depth += 1) {
    if (readPackageManifest(current)?.name === RIZZLER_PACKAGE_NAME) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/** Capture a stat + build-identity snapshot for a built `rizzler` CLI directory. */
export function captureRizzlerDistSnapshot(
  cliOrIndexPath: string,
  packageDir?: string,
): LoadedRizzlerSnapshot | null {
  const distSrcDir = dirname(canonicalPath(cliOrIndexPath))
  const resolvedPkgDir = packageDir ? canonicalPath(packageDir) : findEnclosingRizzlerPackageDir(distSrcDir)
  const fingerprint = computeDistFingerprint(distSrcDir, resolvedPkgDir)
  return fingerprint === null ? null : { distSrcDir, packageDir: resolvedPkgDir, fingerprint }
}

const LOADED_RIZZLER_SNAPSHOT: LoadedRizzlerSnapshot | null = (() => {
  try {
    const resolvedUrl = import.meta.resolve(RIZZLER_PACKAGE_NAME)
    return resolvedUrl.startsWith("file:") ? captureRizzlerDistSnapshot(fileURLToPath(resolvedUrl)) : null
  } catch {
    return null
  }
})()

/** Return true only when `resolved` matches the loaded `dist/src` directory with an unchanged fingerprint. */
export function isWorkspaceRizzlerMatchingLoaded(
  resolved: WorkspaceRizzlerCli,
  snapshot: LoadedRizzlerSnapshot | null = LOADED_RIZZLER_SNAPSHOT,
): boolean {
  if (!snapshot) return false
  const cliDistSrcDir = dirname(canonicalPath(resolved.cliPath))
  if (cliDistSrcDir !== snapshot.distSrcDir) return false
  const currentFingerprint = computeDistFingerprint(cliDistSrcDir, canonicalPath(resolved.packageDir))
  return currentFingerprint !== null && currentFingerprint === snapshot.fingerprint
}

/** Run `rizzler` via the fresh workspace CLI subprocess when present and needed, or in-process otherwise. */
export function runFreshRizzler(args: readonly string[], options: RunFreshRizzlerOptions): RizzlerExecResult {
  const resolved = resolveWorkspaceRizzlerCli(options.repoRoot, options.targets)
  const snapshot = options.loadedSnapshot !== undefined ? options.loadedSnapshot : LOADED_RIZZLER_SNAPSHOT
  if (!resolved || (!options.preferSubprocess && isWorkspaceRizzlerMatchingLoaded(resolved, snapshot))) {
    let stdout = ""
    let stderr = ""
    const exitCode = runRizzler(args, { out: (t) => { stdout += t }, err: (t) => { stderr += t } })
    return { exitCode, stdout, stderr, source: "in-process" }
  }
  connectTo("rizzler", "cli")
  const res = spawnSyncCommand(process.execPath, [resolved.cliPath, ...args], {
    env: options.env ?? process.env,
    encoding: "utf8",
    timeout: RIZZLER_CLI_TIMEOUT_MS,
    maxBuffer: RIZZLER_CLI_MAX_BUFFER_BYTES,
  })
  const stdout = typeof res.stdout === "string" ? res.stdout : ""
  const rawStderr = typeof res.stderr === "string" ? res.stderr : ""
  if (res.error) {
    const stderr = rawStderr ? `${rawStderr.trimEnd()}\n${res.error.message}` : res.error.message
    return { exitCode: 1, stdout, stderr, source: "subprocess", cliPath: resolved.cliPath }
  }
  if (res.status === null) {
    const note = res.signal ? `rizzler CLI terminated by signal ${res.signal}` : "rizzler CLI exited without status"
    return { exitCode: 1, stdout, stderr: rawStderr ? `${rawStderr.trimEnd()}\n${note}` : note, source: "subprocess", cliPath: resolved.cliPath }
  }
  return { exitCode: res.status, stdout, stderr: rawStderr, source: "subprocess", cliPath: resolved.cliPath }
}
