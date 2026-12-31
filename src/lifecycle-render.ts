/**
 * Human-readable text formatters for wotter lifecycle commands (`init`, `doctor`, `uninstall`).
 */
import { formatDoctorConnectionLines } from "@cmoniq/cmoniq-map"
import {
  WOTTER_TOOL,
  type WotterDoctorResult,
  type WotterInitResult,
  type WotterUninstallResult,
} from "./lifecycle.js"

/** Format `wotter init` for human output. */
export function renderWotterInit(result: WotterInitResult): string {
  if (!result.applied) {
    return [
      "REFUSED: wotter init requires --yes to modify files on this machine.",
      `  config: ${result.configExists ? "keep existing" : "create"} ${result.configPath}`,
      `  registry: upsert tools.${WOTTER_TOOL} in ${result.registryPath}`,
      "  skills: install bundled rizzdeck via rizzler",
      `  way out: ${result.nextStep}`,
    ].join("\n")
  }
  return [
    "OK: wotter init complete",
    `  config: ${result.configWritten ? "wrote" : "kept"} ${result.configPath}`,
    `  registry: updated ${result.registryPath}`,
    `  skills: ${result.skillsWritten} file(s) written`,
  ].join("\n")
}

/** Format `wotter doctor` for human output. */
export function renderWotterDoctor(result: WotterDoctorResult): string {
  const head = result.ok ? "OK: wotter doctor passed" : "FAIL: wotter doctor found issues"
  const lines = result.checks.map((check) =>
    check.ok
      ? `  [ok]   ${check.name}: ${check.detail}`
      : `  [fail] ${check.name}: ${check.detail}${check.remediation ? ` -> run: ${check.remediation}` : ""}`,
  )
  for (const line of formatDoctorConnectionLines(result.connections)) lines.push(`  [map]  ${line}`)
  return [head, ...lines].join("\n")
}

/** Format `wotter uninstall` for human output. */
export function renderWotterUninstall(result: WotterUninstallResult): string {
  const configLine = result.configRemoved
    ? `  config: purged ${result.configPath}`
    : result.configPreserved
      ? `  config: preserved ${result.configPath} (pass --purge to remove)`
      : `  config: absent (${result.configPath})`
  return [
    "OK: wotter uninstall complete",
    `  skills: ${result.skillsRemoved.length} file(s) removed`,
    `  registry: ${result.registryRemoved ? "removed" : "not registered"} in ${result.registryPath}`,
    configLine,
  ].join("\n")
}
