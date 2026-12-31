import { accessSync, constants, statSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { homeDir, isPlainObject, readJsonConfig, xdgConfigHome, xdgStateHome } from "@cmoniq/cmoniq-config"
import { parseUiHost } from "./ui-host.js"
import { parseWorkspaceDepsMode } from "./workspace-deps.js"
import {
  configVars,
  expandConfigString,
  expandTargetVars,
  filterSelectedTargets,
  resolveRepoRootFromConfig,
} from "./config-env.js"
import { parseTarget, rejectUnknownKeys, type ParseResult } from "./config-targets.js"
import { formatRefusal } from "./refusal.js"
import type { TargetKind, WotterConfig, WotterMode, WotterTarget } from "./types.js"

/** Default polling interval in seconds when omitted from config. */
export const DEFAULT_POLL_INTERVAL_SECONDS = 60

/** Default loopback port for the read-only status Web UI (0 disables). */
export const DEFAULT_UI_PORT = 4176

/** Top-level keys allowed in wotter configuration. */
export const CONFIG_KEYS = [
  "mode",
  "workspaceDepsMode",
  "repoRoot",
  "pollIntervalSeconds",
  "uiPort",
  "uiHost",
  "proxyPort",
  "stateDir",
  "pendingRefreshFile",
  "targets",
] as const

/** Natural phase ordering when targets do not have explicit edges between them. */
const KIND_PHASE: Record<TargetKind, number> = {
  "package-build": 0,
  "npm-package": 0,
  "ide-plugin-slot": 1,
  "skills-rizzplay": 1,
  service: 2,
  "mcp-server": 3,
  "health-check": 3,
}

/** Default path to wotter's configuration file. */
export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgConfigHome(env), "wotter", "config.json")
}

/** Default state directory for wotter lock and state files. */
export function defaultStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(xdgStateHome(env), "wotter")
}

/** Default pending-refresh marker file compatible with taskybara. */
export function defaultPendingRefreshPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["TASKYBARA_PENDING_REFRESH_FILE"]?.trim()
  if (override) return resolve(override)
  return join(xdgStateHome(env), "taskybara", "pending-refresh.json")
}

/** Verify that repoRoot exists and is a readable directory. */
function validateRepoRoot(rawPath: unknown, configPath: string, env: NodeJS.ProcessEnv): ParseResult<string> {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "repoRoot" is missing or empty in ${configPath}.`,
        received: rawPath,
        wayOut: `Set "repoRoot" to the readable path of the repository in ${configPath}.`,
      }),
    }
  }
  const inferredRoot = resolveRepoRootFromConfig(configPath, env)
  const expanded = expandConfigString(rawPath.trim(), { ...configVars(env), repoRoot: inferredRoot })
  const resolved = resolve(expanded)
  try {
    accessSync(resolved, constants.R_OK)
    if (!statSync(resolved).isDirectory()) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "repoRoot" is not a directory.`,
          received: resolved,
          wayOut: `Set "repoRoot" to an existing readable directory in ${configPath}.`,
        }),
      }
    }
  } catch {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "repoRoot" is missing or unreadable.`,
        received: resolved,
        wayOut: `Verify the path exists and is readable, or update "repoRoot" in ${configPath}.`,
      }),
    }
  }
  return { ok: true, value: resolved }
}

/** Topologically sort targets in dependency order, refusing unknown deps and cycles. */
export function sortTargets(
  targets: readonly WotterTarget[],
  configPath = "<config>",
): ParseResult<readonly WotterTarget[]> {
  const byName = new Map<string, WotterTarget>()
  for (const target of targets) {
    if (byName.has(target.name)) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: duplicate target name "${target.name}" in configuration.`,
          received: target.name,
          wayOut: `Give every target a unique "name" in ${configPath}.`,
        }),
      }
    }
    byName.set(target.name, target)
  }

  const allNames = [...byName.keys()]
  for (const target of targets) {
    for (const dep of target.dependsOn) {
      if (!byName.has(dep)) {
        return {
          ok: false,
          reason: formatRefusal({
            verdict: `REFUSED: target "${target.name}" depends on unknown target "${dep}".`,
            received: dep,
            validOptions: allNames,
            wayOut: `Fix "dependsOn" in target "${target.name}" in ${configPath}.`,
          }),
        }
      }
    }
  }

  // Detect cycles using 3-color DFS and record the exact cycle chain for diagnostics.
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const visit = (name: string): string | null => {
    color.set(name, 1)
    stack.push(name)
    const target = byName.get(name)!
    for (const dep of target.dependsOn) {
      const depColor = color.get(dep) ?? 0
      if (depColor === 1) {
        const cycleStart = stack.indexOf(dep)
        const cycle = [...stack.slice(cycleStart), dep].join(" -> ")
        return formatRefusal({
          verdict: `REFUSED: cyclic target dependency detected (${cycle}).`,
          received: cycle,
          wayOut: `Break the dependency cycle between targets in ${configPath}.`,
        })
      }
      if (depColor === 0) {
        const err = visit(dep)
        if (err) return err
      }
    }
    stack.pop()
    color.set(name, 2)
    return null
  }

  for (const target of targets) {
    if ((color.get(target.name) ?? 0) === 0) {
      const err = visit(target.name)
      if (err) return { ok: false, reason: err }
    }
  }

  // Kahn topological sort with deterministic phase + declaration-order priority.
  const indexOf = new Map<string, number>()
  targets.forEach((t, idx) => indexOf.set(t.name, idx))
  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const target of targets) {
    inDegree.set(target.name, target.dependsOn.length)
    dependents.set(target.name, [])
  }
  for (const target of targets) {
    for (const dep of target.dependsOn) {
      dependents.get(dep)!.push(target.name)
    }
  }

  const ready: WotterTarget[] = targets.filter((t) => inDegree.get(t.name) === 0)
  const compareReady = (left: WotterTarget, right: WotterTarget): number => {
    const phaseDiff = KIND_PHASE[left.kind] - KIND_PHASE[right.kind]
    if (phaseDiff !== 0) return phaseDiff
    return (indexOf.get(left.name) ?? 0) - (indexOf.get(right.name) ?? 0)
  }

  const ordered: WotterTarget[] = []
  while (ready.length > 0) {
    ready.sort(compareReady)
    const next = ready.shift()!
    ordered.push(next)
    for (const childName of dependents.get(next.name) ?? []) {
      const remaining = (inDegree.get(childName) ?? 1) - 1
      inDegree.set(childName, remaining)
      if (remaining === 0) ready.push(byName.get(childName)!)
    }
  }
  return { ok: true, value: ordered }
}

/** Load and strictly validate a wotter configuration file. */
export function loadConfig(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly ok: true; readonly config: WotterConfig } | { readonly ok: false; readonly reason: string } {
  let raw: Record<string, unknown>
  try {
    raw = readJsonConfig(configPath)
  } catch (err) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: could not read configuration file ${configPath}.`,
        received: err instanceof Error ? err.message : String(err),
        wayOut: `Create or repair the JSON configuration file at ${configPath}, or pass --config <path>.`,
      }),
    }
  }
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: configuration root in ${configPath} must be a JSON object.`,
        received: raw,
        wayOut: `Write a JSON object with "repoRoot" and "targets" in ${configPath}.`,
      }),
    }
  }

  const unknownTop = rejectUnknownKeys(raw, CONFIG_KEYS, "top-level configuration", configPath)
  if (unknownTop) return { ok: false, reason: unknownTop }

  let mode: WotterMode | undefined
  if (raw.mode !== undefined) {
    if (raw.mode !== "workstation" && raw.mode !== "user") {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "mode" must be "workstation" or "user" in ${configPath}.`,
          received: raw.mode,
          validOptions: ["workstation", "user"],
          wayOut: `Set "mode" to "user" or "workstation" (or omit it) in ${configPath}.`,
        }),
      }
    }
    mode = raw.mode
  }

  const rawTargets = Array.isArray(raw.targets) ? raw.targets : []
  const needsRepoRoot =
    raw.repoRoot !== undefined ||
    mode === "workstation" ||
    rawTargets.some((t) => {
      if (!isPlainObject(t)) return false
      const k = t["kind"]
      if (k === "package-build") return true
      if (k === "skills-rizzplay" && t["mode"] === "deck") return true
      if (k === "service" && (Array.isArray(t["watchPaths"]) || (typeof t["packageDir"] === "string" && !isAbsolute(t["packageDir"])))) return true
      if (k === "mcp-server" && typeof t["packageDir"] === "string" && !isAbsolute(t["packageDir"])) return true
      if (k === "ide-plugin-slot" && typeof t["modulePath"] === "string" && !isAbsolute(t["modulePath"])) return true
      return false
    })

  let resolvedRepoRoot = homeDir(env)
  if (needsRepoRoot) {
    const repoRootRes = validateRepoRoot(raw.repoRoot, configPath, env)
    if (!repoRootRes.ok) return repoRootRes
    resolvedRepoRoot = repoRootRes.value
  }
  const vars = { ...configVars(env), repoRoot: resolvedRepoRoot }

  let pollIntervalSeconds = DEFAULT_POLL_INTERVAL_SECONDS
  if (raw.pollIntervalSeconds !== undefined) {
    if (!Number.isInteger(raw.pollIntervalSeconds) || (raw.pollIntervalSeconds as number) <= 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "pollIntervalSeconds" must be a positive integer.`,
          received: raw.pollIntervalSeconds,
          wayOut: `Set "pollIntervalSeconds" to a positive integer such as 60 in ${configPath}.`,
        }),
      }
    }
    pollIntervalSeconds = raw.pollIntervalSeconds as number
  }

  const parsePort = (field: "uiPort" | "proxyPort", rawVal: unknown, hint: string): ParseResult<number> => {
    if (!Number.isInteger(rawVal) || (rawVal as number) < 0 || (rawVal as number) > 65535) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "${field}" must be an integer between 0 and 65535.`,
          received: rawVal,
          wayOut: `Set "${field}" to ${hint} in ${configPath}.`,
        }),
      }
    }
    return { ok: true, value: rawVal as number }
  }

  let uiPort = DEFAULT_UI_PORT
  if (raw.uiPort !== undefined) {
    const parsedUiPort = parsePort("uiPort", raw.uiPort, `a valid loopback port such as ${DEFAULT_UI_PORT} (or 0 to disable)`)
    if (!parsedUiPort.ok) return parsedUiPort
    uiPort = parsedUiPort.value
  }

  const parsedUiHost = parseUiHost(raw.uiHost, configPath)
  if (!parsedUiHost.ok) return parsedUiHost
  const uiHost = parsedUiHost.value

  const parsedWorkspaceDepsMode = parseWorkspaceDepsMode(raw.workspaceDepsMode, configPath)
  if (!parsedWorkspaceDepsMode.ok) return parsedWorkspaceDepsMode
  const workspaceDepsMode = parsedWorkspaceDepsMode.value

  let proxyPort: number | undefined
  if (raw.proxyPort !== undefined) {
    const parsedProxyPort = parsePort("proxyPort", raw.proxyPort, `80 (default), another loopback port, or 0 to disable`)
    if (!parsedProxyPort.ok) return parsedProxyPort
    proxyPort = parsedProxyPort.value
  }

  const parsePathField = (field: "stateDir" | "pendingRefreshFile", rawVal: unknown, fallback: string): ParseResult<string> => {
    if (rawVal === undefined) return { ok: true, value: fallback }
    if (typeof rawVal !== "string" || rawVal.trim().length === 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "${field}" must be a non-empty string.`,
          received: rawVal,
          wayOut: `Set "${field}" to a valid path (or omit it) in ${configPath}.`,
        }),
      }
    }
    return { ok: true, value: resolve(expandConfigString(rawVal.trim(), vars)) }
  }
  const stateDirRes = parsePathField("stateDir", raw.stateDir, defaultStateDir(env))
  if (!stateDirRes.ok) return stateDirRes
  const stateDir = stateDirRes.value
  const pendingRes = parsePathField("pendingRefreshFile", raw.pendingRefreshFile, defaultPendingRefreshPath(env))
  if (!pendingRes.ok) return pendingRes
  const pendingRefreshFile = pendingRes.value

  const rawTargetList = raw.targets === undefined && mode === "user" ? [] : raw.targets
  if (!Array.isArray(rawTargetList) || (rawTargetList.length === 0 && mode !== "user")) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "targets" must be a non-empty array in ${configPath}.`,
        received: raw.targets,
        wayOut: `Add at least one target entry to "targets" in ${configPath}.`,
      }),
    }
  }

  const parsedTargets: WotterTarget[] = []
  for (let index = 0; index < rawTargetList.length; index += 1) {
    const res = parseTarget(rawTargetList[index], index, configPath)
    if (!res.ok) return res
    parsedTargets.push(expandTargetVars(res.value, vars))
  }

  const activeTargets = filterSelectedTargets(parsedTargets, env)

  const sorted = sortTargets(activeTargets, configPath)
  if (!sorted.ok) return sorted

  return {
    ok: true,
    config: {
      mode: mode ?? (needsRepoRoot ? "workstation" : "user"),
      ...(workspaceDepsMode !== undefined ? { workspaceDepsMode } : {}),
      repoRoot: resolvedRepoRoot,
      pollIntervalSeconds,
      uiPort,
      ...(uiHost !== undefined ? { uiHost } : {}),
      ...(proxyPort !== undefined ? { proxyPort } : {}),
      stateDir,
      pendingRefreshFile,
      targets: sorted.value,
    },
  }
}
