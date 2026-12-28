import { CMONIQ_SERVICE_OWNER_FIELDS, isPlainObject } from "@cmoniq/cmoniq-config"
import { formatRefusal } from "./refusal.js"
import type { ServiceBusyCheck, ServiceHealthCheck, ServiceTarget } from "./types.js"

const BUSY_KEYS = ["command", "jsonEmptyArrayField", "jsonEmptyObjectField", "checkUnitChildren", "exitNonZeroWhenBusyCommand"] as const
const HEALTH_KEYS = ["url", "serviceAddressFile", "serviceAddressPath", "expectStatus", "expectJsonField", "expectJsonValue", "command", "systemdUnit", "timeoutMs"] as const

export type ProbeParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string }

function rejectUnknownProbeKeys(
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

function readOptionalProbeStrings(
  obj: Record<string, unknown>,
  key: string,
  context: string,
  configPath: string,
): ProbeParseResult<readonly string[] | undefined> {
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

/** Parse and validate an optional busyCheck block on a service wotter target. */
export function parseBusyCheck(raw: unknown, context: string, configPath: string): ProbeParseResult<ServiceBusyCheck | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "busyCheck" in ${context} must be a JSON object.`,
        received: raw,
        wayOut: `Set "busyCheck" to an object with keys (${BUSY_KEYS.join(", ")}) in ${configPath}.`,
      }),
    }
  }
  const unknown = rejectUnknownProbeKeys(raw, BUSY_KEYS, `${context}.busyCheck`, configPath)
  if (unknown) return { ok: false, reason: unknown }
  const command = readOptionalProbeStrings(raw, "command", `${context}.busyCheck`, configPath)
  if (!command.ok) return command
  const exitCmd = readOptionalProbeStrings(raw, "exitNonZeroWhenBusyCommand", `${context}.busyCheck`, configPath)
  if (!exitCmd.ok) return exitCmd
  if (raw.jsonEmptyArrayField !== undefined && (typeof raw.jsonEmptyArrayField !== "string" || !raw.jsonEmptyArrayField.trim())) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "jsonEmptyArrayField" in ${context}.busyCheck must be a non-empty string.`,
        received: raw.jsonEmptyArrayField,
        wayOut: `Set "jsonEmptyArrayField" to a JSON field name in ${configPath}.`,
      }),
    }
  }
  if (raw.jsonEmptyObjectField !== undefined && (typeof raw.jsonEmptyObjectField !== "string" || !raw.jsonEmptyObjectField.trim())) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "jsonEmptyObjectField" in ${context}.busyCheck must be a non-empty string.`,
        received: raw.jsonEmptyObjectField,
        wayOut: `Set "jsonEmptyObjectField" to a JSON field name in ${configPath}.`,
      }),
    }
  }
  if (raw.checkUnitChildren !== undefined && typeof raw.checkUnitChildren !== "boolean") {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "checkUnitChildren" in ${context}.busyCheck must be a boolean.`,
        received: raw.checkUnitChildren,
        wayOut: `Set "checkUnitChildren" to true or false in ${configPath}.`,
      }),
    }
  }
  return {
    ok: true,
    value: {
      command: command.value,
      jsonEmptyArrayField: typeof raw.jsonEmptyArrayField === "string" ? raw.jsonEmptyArrayField.trim() : undefined,
      jsonEmptyObjectField: typeof raw.jsonEmptyObjectField === "string" ? raw.jsonEmptyObjectField.trim() : undefined,
      checkUnitChildren: typeof raw.checkUnitChildren === "boolean" ? raw.checkUnitChildren : undefined,
      exitNonZeroWhenBusyCommand: exitCmd.value,
    },
  }
}

/** Parse and validate a healthCheck block for a service or health-check wotter target. */
export function parseHealthCheck(raw: unknown, context: string, configPath: string): ProbeParseResult<ServiceHealthCheck | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "healthCheck" in ${context} must be a JSON object.`,
        received: raw,
        wayOut: `Set "healthCheck" to an object with keys (${HEALTH_KEYS.join(", ")}) in ${configPath}.`,
      }),
    }
  }
  const unknown = rejectUnknownProbeKeys(raw, HEALTH_KEYS, `${context}.healthCheck`, configPath)
  if (unknown) return { ok: false, reason: unknown }
  const command = readOptionalProbeStrings(raw, "command", `${context}.healthCheck`, configPath)
  if (!command.ok) return command
  if (raw.url !== undefined && (typeof raw.url !== "string" || !raw.url.trim())) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "url" in ${context}.healthCheck must be a non-empty string.`,
        received: raw.url,
        wayOut: `Set "url" to a valid HTTP URL in ${configPath}.`,
      }),
    }
  }
  if (raw.serviceAddressFile !== undefined && (typeof raw.serviceAddressFile !== "string" || !raw.serviceAddressFile.trim())) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "serviceAddressFile" in ${context}.healthCheck must be a non-empty string.`,
        received: raw.serviceAddressFile,
        wayOut: `Set "serviceAddressFile" to a JSON address file path in ${configPath}.`,
      }),
    }
  }
  if (raw.serviceAddressPath !== undefined && (typeof raw.serviceAddressPath !== "string" || !raw.serviceAddressPath.trim())) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "serviceAddressPath" in ${context}.healthCheck must be a non-empty string.`,
        received: raw.serviceAddressPath,
        wayOut: `Set "serviceAddressPath" to a URL path such as "/healthz" in ${configPath}.`,
      }),
    }
  }
  if (raw.systemdUnit !== undefined && (typeof raw.systemdUnit !== "string" || !raw.systemdUnit.trim() || /\s/.test(raw.systemdUnit.trim()))) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "systemdUnit" in ${context}.healthCheck must be a non-empty systemd unit name without whitespace.`,
        received: raw.systemdUnit,
        wayOut: `Set "systemdUnit" to a unit name such as "rattorney-worktree-clean.timer" in ${configPath}.`,
      }),
    }
  }
  if (raw.expectJsonField !== undefined && typeof raw.expectJsonField !== "string") {
    return { ok: false, reason: formatRefusal({ verdict: `REFUSED: invalid expectJsonField in ${context}.`, received: raw.expectJsonField, wayOut: "Provide a non-empty JSON field name." }) }
  }
  if (raw.expectStatus !== undefined && (!Number.isInteger(raw.expectStatus) || (raw.expectStatus as number) < 100 || (raw.expectStatus as number) > 599)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "expectStatus" in ${context}.healthCheck must be an HTTP status integer (100-599).`,
        received: raw.expectStatus,
        wayOut: `Set "expectStatus" to an integer such as 200 in ${configPath}.`,
      }),
    }
  }
  if (raw.timeoutMs !== undefined && (!Number.isInteger(raw.timeoutMs) || (raw.timeoutMs as number) <= 0)) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "timeoutMs" in ${context}.healthCheck must be a positive integer.`,
        received: raw.timeoutMs,
        wayOut: `Set "timeoutMs" to a positive millisecond integer in ${configPath}.`,
      }),
    }
  }
  return {
    ok: true,
    value: {
      url: typeof raw.url === "string" ? raw.url.trim() : undefined,
      serviceAddressFile: typeof raw.serviceAddressFile === "string" ? raw.serviceAddressFile.trim() : undefined,
      serviceAddressPath: typeof raw.serviceAddressPath === "string" ? raw.serviceAddressPath.trim() : undefined,
      expectStatus: typeof raw.expectStatus === "number" ? raw.expectStatus : undefined,
      expectJsonField: typeof raw.expectJsonField === "string" ? raw.expectJsonField.trim() : undefined,
      expectJsonValue: raw.expectJsonValue as string | number | boolean | undefined,
      command: command.value,
      systemdUnit: typeof raw.systemdUnit === "string" ? raw.systemdUnit.trim() : undefined,
      timeoutMs: typeof raw.timeoutMs === "number" ? raw.timeoutMs : undefined,
    },
  }
}

/** Reject incomplete or conflicting healthCheck probe configurations. */
export function invalidHealthCheck(name: string, health: ServiceHealthCheck, path: string): string | undefined {
  const refuse = (received: unknown, wayOut: string) => formatRefusal({
    verdict: `REFUSED: invalid health check for "${name}" in ${path}.`,
    received,
    wayOut,
  })
  const modeCount = [Boolean(health.command), Boolean(health.url), Boolean(health.systemdUnit), Boolean(health.serviceAddressFile)].filter(Boolean).length
  if (modeCount !== 1) {
    return refuse(health, 'Set exactly one of "healthCheck.url", "healthCheck.serviceAddressFile", "healthCheck.command", or "healthCheck.systemdUnit".')
  }
  if (health.serviceAddressPath !== undefined && !health.serviceAddressFile) {
    return refuse(health, 'Use "serviceAddressPath" only together with "serviceAddressFile".')
  }
  if (health.url) {
    if (!URL.canParse(health.url) || !["http:", "https:"].includes(new URL(health.url).protocol)) {
      return refuse(health.url, "Use an absolute HTTP or HTTPS health check URL.")
    }
  } else if (!health.serviceAddressFile && (health.expectStatus !== undefined || health.expectJsonField !== undefined || health.expectJsonValue !== undefined)) {
    return refuse(health, "Use HTTP expectations only with a health check URL or serviceAddressFile.")
  }
  if (health.expectJsonField !== undefined || health.expectJsonValue !== undefined) {
    if (!health.expectJsonField || !["string", "number", "boolean"].includes(typeof health.expectJsonValue)) {
      return refuse(health, "Set a non-empty expectJsonField and a string, number or boolean expectJsonValue together.")
    }
  }
}

/** Reject checks whose missing or conflicting fields would silently disable a safeguard. */
export function invalidServiceProbe(target: ServiceTarget, path: string): string | undefined {
  const refuse = (received: unknown, wayOut: string) => formatRefusal({
    verdict: `REFUSED: invalid service check for "${target.name}" in ${path}.`,
    received,
    wayOut,
  })
  if (target.tool && !target.unit) {
    return refuse(target.tool, 'Use "tool" only with "unit".')
  }
  if (target.ownerField !== undefined && (!target.tool || !CMONIQ_SERVICE_OWNER_FIELDS.includes(target.ownerField))) {
    return refuse(target.ownerField, `Set "ownerField" together with "tool" to ${CMONIQ_SERVICE_OWNER_FIELDS.join(" or ")}.`)
  }
  const busy = target.busyCheck
  if (busy) {
    const jsonFieldCount = Number(Boolean(busy.jsonEmptyArrayField)) + Number(Boolean(busy.jsonEmptyObjectField))
    if (jsonFieldCount > 1) {
      return refuse(busy, 'Set at most one of "jsonEmptyArrayField" or "jsonEmptyObjectField".')
    }
    if (Boolean(busy.command) !== (jsonFieldCount === 1)) {
      return refuse(busy, 'Set "busyCheck.command" together with "jsonEmptyArrayField" or "jsonEmptyObjectField".')
    }
    if (busy.checkUnitChildren && !target.unit) {
      return refuse(busy, 'Use "checkUnitChildren" only with a systemd unit.')
    }
    if (!busy.command && !busy.exitNonZeroWhenBusyCommand && !busy.checkUnitChildren) {
      return refuse(busy, "Configure at least one active busy check or omit busyCheck.")
    }
  }
  if (target.pidAddressFile && (!target.packageDir || target.unit)) {
    return refuse(target.pidAddressFile, "Use pidAddressFile with packageDir and refreshCommand.")
  }
  if (target.packageDir && !target.unit && !target.pidAddressFile) {
    return refuse(target.packageDir, "Provide pidAddressFile to verify the running package after refreshCommand.")
  }
  if (target.fallbackRestartCommand) {
    if (!target.refreshCommand) {
      return refuse(target.fallbackRestartCommand, 'Use "fallbackRestartCommand" only with "refreshCommand".')
    }
    if (!target.healthCheck || !target.busyCheck) {
      return refuse(target.fallbackRestartCommand, 'Set both "busyCheck" and "healthCheck" alongside "fallbackRestartCommand".')
    }
  }
  if (!target.healthCheck) return
  return invalidHealthCheck(target.name, target.healthCheck, path)
}

/** Parse and validate optional `uiUrl` (http/https) and `uiLabel` cockpit fields on a target. */
export function parseOptionalUiFields(
  obj: Record<string, unknown>,
  context: string,
  configPath: string,
): ProbeParseResult<{ readonly uiUrl?: string; readonly uiLabel?: string }> {
  let uiUrl: string | undefined
  if (obj.uiUrl !== undefined) {
    if (typeof obj.uiUrl !== "string" || obj.uiUrl.trim().length === 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "uiUrl" in ${context} must be a non-empty http(s) URL string.`,
          received: obj.uiUrl,
          wayOut: `Set "uiUrl" to an http:// or https:// URL in ${configPath}.`,
        }),
      }
    }
    const trimmed = obj.uiUrl.trim()
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "uiUrl" in ${context} must be a valid http(s) URL.`,
          received: trimmed,
          wayOut: `Set "uiUrl" to an http:// or https:// URL in ${configPath}.`,
        }),
      }
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "uiUrl" in ${context} must use http:// or https://.`,
          received: trimmed,
          validOptions: ["http:", "https:"],
          wayOut: `Use an http:// or https:// URL for "uiUrl" in ${configPath}.`,
        }),
      }
    }
    uiUrl = trimmed
  }
  let uiLabel: string | undefined
  if (obj.uiLabel !== undefined) {
    if (typeof obj.uiLabel !== "string" || obj.uiLabel.trim().length === 0) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "uiLabel" in ${context} must be a non-empty string.`,
          received: obj.uiLabel,
          wayOut: `Set "uiLabel" to a non-empty string (or omit it) in ${configPath}.`,
        }),
      }
    }
    if (!uiUrl) {
      return {
        ok: false,
        reason: formatRefusal({
          verdict: `REFUSED: "uiLabel" in ${context} requires "uiUrl".`,
          received: obj.uiLabel,
          wayOut: `Add "uiUrl" alongside "uiLabel" (or remove "uiLabel") in ${configPath}.`,
        }),
      }
    }
    uiLabel = obj.uiLabel.trim()
  }
  return { ok: true, value: { ...(uiUrl ? { uiUrl } : {}), ...(uiLabel ? { uiLabel } : {}) } }
}
