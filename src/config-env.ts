import { existsSync, realpathSync } from "node:fs"
import { hostname } from "node:os"
import { dirname, join, resolve } from "node:path"
import { cmoniqToolsPath, homeDir, readCmoniqToolsRegistry, type CmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { isIdeEnabledInRegistry } from "@cmoniq/cmoniq-ide-adapter"
import type { WotterTarget } from "./types.js"

/** Variables expanded inside wotter configuration strings. */
export interface ConfigPathVars {
  readonly home: string
  readonly repoRoot?: string
}

/**
 * Infer the repository root from `WOTTER_REPO_ROOT` or by walking up from the
 * real path of the configuration file (following symlinks into the checkout).
 */
export function resolveRepoRootFromConfig(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env["WOTTER_REPO_ROOT"]?.trim()
  if (override) return resolve(override)
  let current: string
  try {
    current = dirname(realpathSync(configPath))
  } catch {
    current = dirname(resolve(configPath))
  }
  while (true) {
    if (existsSync(join(current, "08_devOps_projects", "wotter", "package.json"))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return resolve(import.meta.dirname, "../../..")
}

/** Expand `${HOME}`, `${REPO_ROOT}`, and leading `~` in a config string. */
export function expandConfigString(value: string, vars: ConfigPathVars): string {
  let out = value.replaceAll("${HOME}", vars.home)
  if (vars.repoRoot !== undefined) {
    out = out.replaceAll("${REPO_ROOT}", vars.repoRoot)
  }
  if (out === "~") return vars.home
  if (out.startsWith("~/")) return join(vars.home, out.slice(2))
  return out
}

/** Expand config variables in an optional command argument array. */
export function expandCommandArgs(
  args: readonly string[] | undefined,
  vars: Required<ConfigPathVars>,
): readonly string[] | undefined {
  return args ? args.map((arg) => expandConfigString(arg, vars)) : undefined
}

/** Expand config variables across all path/command fields of a parsed target. */
export function expandTargetVars(target: WotterTarget, vars: Required<ConfigPathVars>): WotterTarget {
  switch (target.kind) {
    case "package-build":
      return {
        ...target,
        packageDir: expandConfigString(target.packageDir, vars),
        buildCommand: expandCommandArgs(target.buildCommand, vars),
      }
    case "npm-package":
      return target
    case "ide-plugin-slot":
      return {
        ...target,
        modulePath: expandConfigString(target.modulePath, vars),
      }
    case "skills-rizzplay":
      return {
        ...target,
        deckDir: target.deckDir ? expandConfigString(target.deckDir, vars) : undefined,
        deckFolder: target.deckFolder ? expandConfigString(target.deckFolder, vars) : undefined,
      }
    case "mcp-server":
      return {
        ...target,
        packageDir: target.packageDir ? expandConfigString(target.packageDir, vars) : undefined,
      }
    case "health-check":
      return {
        ...target,
        healthCheck: {
          ...target.healthCheck,
          command: expandCommandArgs(target.healthCheck.command, vars),
          serviceAddressFile: target.healthCheck.serviceAddressFile
            ? expandConfigString(target.healthCheck.serviceAddressFile, vars)
            : undefined,
        },
      }
    case "service":
      return {
        ...target,
        packageDir: target.packageDir ? expandConfigString(target.packageDir, vars) : undefined,
        pidAddressFile: target.pidAddressFile ? expandConfigString(target.pidAddressFile, vars) : undefined,
        refreshCommand: expandCommandArgs(target.refreshCommand, vars),
        fallbackRestartCommand: expandCommandArgs(target.fallbackRestartCommand, vars),
        preCheckCommand: expandCommandArgs(target.preCheckCommand, vars),
        busyCheck: target.busyCheck
          ? {
              ...target.busyCheck,
              command: expandCommandArgs(target.busyCheck.command, vars),
              exitNonZeroWhenBusyCommand: expandCommandArgs(target.busyCheck.exitNonZeroWhenBusyCommand, vars),
            }
          : undefined,
        healthCheck: target.healthCheck
          ? {
              ...target.healthCheck,
              command: expandCommandArgs(target.healthCheck.command, vars),
              serviceAddressFile: target.healthCheck.serviceAddressFile
                ? expandConfigString(target.healthCheck.serviceAddressFile, vars)
                : undefined,
            }
          : undefined,
      }
  }
}

/** Hostname used for `includedOnHosts` / `excludedOnHosts` target selection. */
export function currentHostname(env: NodeJS.ProcessEnv = process.env): string {
  return env["WOTTER_HOSTNAME"]?.trim() || hostname()
}

/** Return true when a target applies to `host`. */
export function isHostSelected(
  includedOnHosts: readonly string[] | undefined,
  excludedOnHosts: readonly string[] | undefined,
  host: string,
): boolean {
  if (includedOnHosts && includedOnHosts.length > 0 && !includedOnHosts.includes(host)) {
    return false
  }
  if (excludedOnHosts && excludedOnHosts.includes(host)) {
    return false
  }
  return true
}

/** Filter targets by host and disabled IDE toggles in `cmoniq-tools.json`, pruning excluded deps. */
export function filterSelectedTargets(
  targets: readonly WotterTarget[],
  env: NodeJS.ProcessEnv = process.env,
): WotterTarget[] {
  const host = currentHostname(env)
  let toolsRegistry: CmoniqToolsRegistry | undefined
  try {
    toolsRegistry = readCmoniqToolsRegistry(cmoniqToolsPath(env))
  } catch {
    toolsRegistry = undefined
  }
  const excluded = new Set<string>()
  for (const target of targets) {
    const ideDisabled =
      target.kind === "ide-plugin-slot" &&
      toolsRegistry !== undefined &&
      !isIdeEnabledInRegistry(toolsRegistry, target.ide)
    if (!isHostSelected(target.includedOnHosts, target.excludedOnHosts, host) || ideDisabled) {
      excluded.add(target.name)
    }
  }
  return targets
    .filter((target) => !excluded.has(target.name))
    .map((target) =>
      target.dependsOn.some((dep) => excluded.has(dep))
        ? { ...target, dependsOn: target.dependsOn.filter((dep) => !excluded.has(dep)) }
        : target,
    )
}

/** Build config path variables from an environment and optional repoRoot. */
export function configVars(env: NodeJS.ProcessEnv = process.env, repoRoot?: string): ConfigPathVars {
  return { home: homeDir(env), ...(repoRoot !== undefined ? { repoRoot } : {}) }
}

/**
 * Ensure `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` are populated for
 * `systemctl --user` calls, including non-PAM Windows `wsl.exe` invocations.
 */
export function systemdUserEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return env
  const xdgRuntimeDir = env["XDG_RUNTIME_DIR"]?.trim() || `/run/user/${process.getuid()}`
  const dbus = env["DBUS_SESSION_BUS_ADDRESS"]?.trim() || `unix:path=${xdgRuntimeDir}/bus`
  if (env["XDG_RUNTIME_DIR"] === xdgRuntimeDir && env["DBUS_SESSION_BUS_ADDRESS"] === dbus) {
    return env
  }
  return { ...env, XDG_RUNTIME_DIR: xdgRuntimeDir, DBUS_SESSION_BUS_ADDRESS: dbus }
}

/** Return true when systemd is PID 1 on this host (overridable via `WOTTER_ASSUME_SYSTEMD`). */
export function hasSystemdUserBus(env: NodeJS.ProcessEnv = process.env): boolean {
  const override = env["WOTTER_ASSUME_SYSTEMD"]?.trim()
  if (override === "0") return false
  if (override === "1") return true
  return process.platform === "linux" && existsSync("/run/systemd/system")
}
