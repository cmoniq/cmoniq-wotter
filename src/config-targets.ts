import { isPlainObject } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import { invalidHealthCheck, invalidServiceProbe, parseBusyCheck, parseHealthCheck, parseOptionalUiFields } from "./config-probes.js"
import { formatRefusal } from "./refusal.js"
import {
  TARGET_KINDS,
  type HealthCheckTarget,
  type IdePluginSlotTarget,
  type McpServerTarget,
  type NpmPackageTarget,
  type PackageBuildTarget,
  type ServiceTarget,
  type SkillsRizzplayTarget,
  type TargetKind,
  type WotterTarget,
} from "./types.js"

const VALID_IDES: readonly AgenticIde[] = ["opencode", "claude-code", "antigravity", "codex"]
const HOST_KEYS = ["includedOnHosts", "excludedOnHosts"] as const
const PACKAGE_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "packageDir", "buildCommand", "inputPaths"] as const
const NPM_PACKAGE_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "tool", "packageName", "binName", "desiredVersion"] as const
const PLUGIN_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "ide", "modulePath"] as const
const SKILLS_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "mode", "deckDir", "tool", "deckFolder"] as const
const SERVICE_KEYS = [
  "name", "kind", "dependsOn", ...HOST_KEYS, "unit", "tool", "ownerField", "refreshCommand", "detached",
  "fallbackRestartCommand", "preCheckCommand", "packageDir", "pidAddressFile",
  "watchPaths", "busyCheck", "healthCheck", "required", "postRestartDelayMs", "uiUrl", "uiLabel",
] as const
const MCP_SERVER_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "tool", "packageDir", "commandMatch"] as const
const HEALTH_TARGET_KEYS = ["name", "kind", "dependsOn", ...HOST_KEYS, "healthCheck", "uiUrl", "uiLabel"] as const

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string }

export function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  context: string,
  configPath: string,
): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      return formatRefusal({
        verdict: `REFUSED: unknown configuration key "${key}" in ${context}.`,
        received: key,
        validOptions: allowed,
        wayOut: `Remove or fix "${key}" in ${configPath}.`,
      })
    }
  }
  return null
}

function readNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  context: string,
  configPath: string,
): ParseResult<string> {
  const value = obj[key]
  if (typeof value !== "string" || value.trim().length === 0) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "${key}" in ${context} must be a non-empty string.`,
        received: value,
        wayOut: `Set "${key}" to a non-empty string in ${configPath}.`,
      }),
    }
  }
  return { ok: true, value: value.trim() }
}

function readOptionalStringArray(
  obj: Record<string, unknown>,
  key: string,
  context: string,
  configPath: string,
): ParseResult<readonly string[] | undefined> {
  const value = obj[key]
  if (value === undefined) return { ok: true, value: undefined }
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string" && v.trim().length > 0)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "${key}" in ${context} must be a non-empty array of strings.`,
        received: value,
        wayOut: `Set "${key}" to an array of non-empty strings (or omit it) in ${configPath}.`,
      }),
    }
  }
  return { ok: true, value }
}

/** Validate a single target entry from configuration. */
export function parseTarget(raw: unknown, index: number, configPath: string): ParseResult<WotterTarget> {
  const context = `targets[${index}]`
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: ${context} must be a JSON object.`,
        received: raw,
        wayOut: `Define each entry of "targets" as a JSON object in ${configPath}.`,
      }),
    }
  }
  const nameRes = readNonEmptyString(raw, "name", context, configPath)
  if (!nameRes.ok) return nameRes
  const name = nameRes.value
  const namedContext = `target "${name}"`

  const kindRaw = raw.kind
  if (typeof kindRaw !== "string" || !(TARGET_KINDS as readonly string[]).includes(kindRaw)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: invalid target kind in ${namedContext}.`,
        received: kindRaw,
        validOptions: TARGET_KINDS,
        wayOut: `Set "kind" in ${namedContext} to one of ${TARGET_KINDS.join(", ")} in ${configPath}.`,
      }),
    }
  }
  const kind = kindRaw as TargetKind

  let dependsOn: readonly string[] = []
  if (raw.dependsOn !== undefined) {
    if (!Array.isArray(raw.dependsOn) || !raw.dependsOn.every((d) => typeof d === "string" && d.trim().length > 0)) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "dependsOn" in ${namedContext} must be an array of target names.`,
          received: raw.dependsOn,
          wayOut: `Set "dependsOn" to an array of target names in ${configPath}.`,
        }),
      }
    }
    dependsOn = raw.dependsOn.map((d) => d.trim())
  }

  const includedOnHosts = readOptionalStringArray(raw, "includedOnHosts", namedContext, configPath)
  if (!includedOnHosts.ok) return includedOnHosts
  const excludedOnHosts = readOptionalStringArray(raw, "excludedOnHosts", namedContext, configPath)
  if (!excludedOnHosts.ok) return excludedOnHosts
  const hostFilter = {
    ...(includedOnHosts.value ? { includedOnHosts: includedOnHosts.value } : {}),
    ...(excludedOnHosts.value ? { excludedOnHosts: excludedOnHosts.value } : {}),
  }

  if (kind === "package-build") {
    const unknown = rejectUnknownKeys(raw, PACKAGE_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    const packageDir = readNonEmptyString(raw, "packageDir", namedContext, configPath)
    if (!packageDir.ok) return packageDir
    const buildCommand = readOptionalStringArray(raw, "buildCommand", namedContext, configPath)
    if (!buildCommand.ok) return buildCommand
    const inputPaths = readOptionalStringArray(raw, "inputPaths", namedContext, configPath)
    if (!inputPaths.ok) return inputPaths
    const target: PackageBuildTarget = {
      name,
      kind,
      dependsOn,
      ...hostFilter,
      packageDir: packageDir.value,
      buildCommand: buildCommand.value,
      inputPaths: inputPaths.value,
    }
    return { ok: true, value: target }
  }

  if (kind === "ide-plugin-slot") {
    const unknown = rejectUnknownKeys(raw, PLUGIN_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    if (typeof raw.ide !== "string" || !(VALID_IDES as readonly string[]).includes(raw.ide)) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: invalid "ide" in ${namedContext}.`,
          received: raw.ide,
          validOptions: VALID_IDES,
          wayOut: `Set "ide" in ${namedContext} to one of ${VALID_IDES.join(", ")} in ${configPath}.`,
        }),
      }
    }
    const modulePath = readNonEmptyString(raw, "modulePath", namedContext, configPath)
    if (!modulePath.ok) return modulePath
    const target: IdePluginSlotTarget = {
      name,
      kind,
      dependsOn,
      ...hostFilter,
      ide: raw.ide as AgenticIde,
      modulePath: modulePath.value,
    }
    return { ok: true, value: target }
  }

  if (kind === "skills-rizzplay") {
    const unknown = rejectUnknownKeys(raw, SKILLS_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    if (raw.mode !== "deck" && raw.mode !== "tool") {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: invalid "mode" in ${namedContext}.`,
          received: raw.mode,
          validOptions: ["deck", "tool"],
          wayOut: `Set "mode" to "deck" or "tool" in ${configPath}.`,
        }),
      }
    }
    if (raw.mode === "deck") {
      const deckDir = readNonEmptyString(raw, "deckDir", namedContext, configPath)
      if (!deckDir.ok) return deckDir
      const target: SkillsRizzplayTarget = { name, kind, dependsOn, ...hostFilter, mode: "deck", deckDir: deckDir.value }
      return { ok: true, value: target }
    }
    const tool = readNonEmptyString(raw, "tool", namedContext, configPath)
    if (!tool.ok) return tool
    const deckFolder = raw.deckFolder !== undefined ? readNonEmptyString(raw, "deckFolder", namedContext, configPath) : null
    if (deckFolder && !deckFolder.ok) return deckFolder
    const target: SkillsRizzplayTarget = {
      name,
      kind,
      dependsOn,
      ...hostFilter,
      mode: "tool",
      tool: tool.value,
      deckFolder: deckFolder?.ok ? deckFolder.value : undefined,
    }
    return { ok: true, value: target }
  }

  if (kind === "mcp-server") {
    const unknown = rejectUnknownKeys(raw, MCP_SERVER_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    const tool = readNonEmptyString(raw, "tool", namedContext, configPath)
    if (!tool.ok) return tool
    const packageDir = readNonEmptyString(raw, "packageDir", namedContext, configPath)
    if (!packageDir.ok) return packageDir
    const commandMatch = readOptionalStringArray(raw, "commandMatch", namedContext, configPath)
    if (!commandMatch.ok) return commandMatch
    if (!commandMatch.value) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "commandMatch" is required for mcp-server ${namedContext}.`,
          received: raw.commandMatch,
          wayOut: `Set "commandMatch" to the required subcommand tokens (for example ["mcp"]) in ${configPath}.`,
        }),
      }
    }
    const target: McpServerTarget = {
      name,
      kind,
      dependsOn,
      ...hostFilter,
      tool: tool.value,
      packageDir: packageDir.value,
      commandMatch: commandMatch.value,
    }
    return { ok: true, value: target }
  }

  if (kind === "npm-package") {
    const unknown = rejectUnknownKeys(raw, NPM_PACKAGE_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    const tool = readNonEmptyString(raw, "tool", namedContext, configPath)
    if (!tool.ok) return tool
    const packageName = readNonEmptyString(raw, "packageName", namedContext, configPath)
    if (!packageName.ok) return packageName
    const binName = raw.binName !== undefined ? readNonEmptyString(raw, "binName", namedContext, configPath) : null
    if (binName && !binName.ok) return binName
    const desiredVersion = raw.desiredVersion !== undefined ? readNonEmptyString(raw, "desiredVersion", namedContext, configPath) : null
    if (desiredVersion && !desiredVersion.ok) return desiredVersion
    const target: NpmPackageTarget = {
      name, kind, dependsOn, ...hostFilter, tool: tool.value, packageName: packageName.value,
      ...(binName?.ok ? { binName: binName.value } : {}),
      ...(desiredVersion?.ok ? { desiredVersion: desiredVersion.value } : {}),
    }
    return { ok: true, value: target }
  }

  if (kind === "health-check") {
    const unknown = rejectUnknownKeys(raw, HEALTH_TARGET_KEYS, namedContext, configPath)
    if (unknown) return { ok: false, reason: unknown }
    if (raw.healthCheck === undefined) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "healthCheck" is required for health-check ${namedContext}.`,
          received: raw.healthCheck,
          wayOut: `Add a "healthCheck" object with "url", "command", or "systemdUnit" to ${namedContext} in ${configPath}.`,
        }),
      }
    }
    const healthCheck = parseHealthCheck(raw.healthCheck, namedContext, configPath)
    if (!healthCheck.ok) return healthCheck
    const invalid = invalidHealthCheck(name, healthCheck.value!, configPath)
    if (invalid) return { ok: false, reason: invalid }
    const uiFields = parseOptionalUiFields(raw, namedContext, configPath)
    if (!uiFields.ok) return uiFields
    const target: HealthCheckTarget = { name, kind, dependsOn, ...hostFilter, healthCheck: healthCheck.value!, ...uiFields.value }
    return { ok: true, value: target }
  }

  // kind === "service"
  const unknown = rejectUnknownKeys(raw, SERVICE_KEYS, namedContext, configPath)
  if (unknown) return { ok: false, reason: unknown }
  const hasUnit = raw.unit !== undefined
  const hasCmd = raw.refreshCommand !== undefined
  if (hasUnit === hasCmd) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: ${namedContext} must set exactly one of "unit" or "refreshCommand".`,
        received: { unit: raw.unit, refreshCommand: raw.refreshCommand },
        wayOut: `Specify either "unit" (for systemd user services) or "refreshCommand" (for command-refreshed services) in ${configPath}.`,
      }),
    }
  }
  const unit = hasUnit ? readNonEmptyString(raw, "unit", namedContext, configPath) : null
  if (unit && !unit.ok) return unit
  const tool = raw.tool !== undefined ? readNonEmptyString(raw, "tool", namedContext, configPath) : null
  if (tool && !tool.ok) return tool
  const refreshCommand = readOptionalStringArray(raw, "refreshCommand", namedContext, configPath)
  if (!refreshCommand.ok) return refreshCommand
  const fallbackRestartCommand = readOptionalStringArray(raw, "fallbackRestartCommand", namedContext, configPath)
  if (!fallbackRestartCommand.ok) return fallbackRestartCommand
  const preCheckCommand = readOptionalStringArray(raw, "preCheckCommand", namedContext, configPath)
  if (!preCheckCommand.ok) return preCheckCommand
  const watchPaths = readOptionalStringArray(raw, "watchPaths", namedContext, configPath)
  if (!watchPaths.ok) return watchPaths
  const packageDir = raw.packageDir !== undefined ? readNonEmptyString(raw, "packageDir", namedContext, configPath) : null
  if (packageDir && !packageDir.ok) return packageDir
  const pidAddressFile = raw.pidAddressFile !== undefined ? readNonEmptyString(raw, "pidAddressFile", namedContext, configPath) : null
  if (pidAddressFile && !pidAddressFile.ok) return pidAddressFile
  const busyCheck = parseBusyCheck(raw.busyCheck, namedContext, configPath)
  if (!busyCheck.ok) return busyCheck
  const healthCheck = parseHealthCheck(raw.healthCheck, namedContext, configPath)
  if (!healthCheck.ok) return healthCheck
  if (raw.detached !== undefined && typeof raw.detached !== "boolean") {
    return { ok: false, reason: formatRefusal({ verdict: `REFUSED: "detached" in ${namedContext} must be a boolean.`, received: raw.detached, wayOut: `Set "detached" to true or false (or omit it) in ${configPath}.` }) }
  }
  if (raw.required !== undefined && typeof raw.required !== "boolean") {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "required" in ${namedContext} must be a boolean.`,
        received: raw.required,
        wayOut: `Set "required" to true or false (or omit it) in ${configPath}.`,
      }),
    }
  }
  if (raw.postRestartDelayMs !== undefined && (!Number.isInteger(raw.postRestartDelayMs) || (raw.postRestartDelayMs as number) < 0)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "postRestartDelayMs" in ${namedContext} must be a non-negative integer.`,
        received: raw.postRestartDelayMs,
        wayOut: `Set "postRestartDelayMs" to a non-negative millisecond integer in ${configPath}.`,
      }),
    }
  }
  const uiFields = parseOptionalUiFields(raw, namedContext, configPath)
  if (!uiFields.ok) return uiFields
  const target: ServiceTarget = {
    name,
    kind,
    dependsOn,
    ...hostFilter,
    unit: unit?.ok ? unit.value : undefined,
    ...(tool?.ok ? { tool: tool.value } : {}),
    ...(raw.ownerField !== undefined ? { ownerField: raw.ownerField as ServiceTarget["ownerField"] } : {}),
    refreshCommand: refreshCommand.value,
    ...(typeof raw.detached === "boolean" ? { detached: raw.detached } : {}),
    ...(fallbackRestartCommand.value ? { fallbackRestartCommand: fallbackRestartCommand.value } : {}),
    preCheckCommand: preCheckCommand.value,
    packageDir: packageDir?.ok ? packageDir.value : undefined,
    pidAddressFile: pidAddressFile?.ok ? pidAddressFile.value : undefined,
    watchPaths: watchPaths.value,
    busyCheck: busyCheck.value,
    healthCheck: healthCheck.value,
    required: typeof raw.required === "boolean" ? raw.required : undefined,
    postRestartDelayMs: typeof raw.postRestartDelayMs === "number" ? raw.postRestartDelayMs : undefined,
    ...uiFields.value,
  }
  const invalid = invalidServiceProbe(target, configPath)
  if (invalid) return { ok: false, reason: invalid }
  return { ok: true, value: target }
}
