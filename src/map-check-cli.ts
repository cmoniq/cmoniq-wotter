/**
 * CLI handler for `wotter map check [--json]` (SRQ-WOT-019).
 *
 * Shows the state of the personal extension and every connection check result from
 * `@cmoniq/cmoniq-map`. Exits 1 when the personal extension is `invalid` or at least one
 * result is `wrong`, and 0 otherwise.
 */
import { readConnectionData, type ConnectionData, type MapExtensionInvalidReason } from "@cmoniq/cmoniq-config"
import { checkConnections, type CheckedConnection } from "@cmoniq/cmoniq-map"
import { formatRefusal } from "./refusal.js"

/** Structured JSON report returned by `wotter map check --json`. */
export interface WotterMapCheckReport {
  readonly command: "map check"
  readonly ok: boolean
  readonly extension: {
    readonly state: "loaded" | "absent" | "invalid"
    readonly reason?: MapExtensionInvalidReason
  }
  readonly results: readonly CheckedConnection[]
}

/** Run the connection map check against this machine's connection data. */
export function runWotterMapCheck(options: {
  readonly env?: NodeJS.ProcessEnv
  readonly data?: ConnectionData
} = {}): WotterMapCheckReport {
  const data = options.data ?? readConnectionData(options.env ?? process.env)
  const results = checkConnections(data)
  const extension =
    data.extension.state === "invalid"
      ? { state: "invalid" as const, reason: data.extension.reason }
      : { state: data.extension.state }
  const ok = extension.state !== "invalid" && !results.some((entry) => entry.result === "wrong")
  return {
    command: "map check",
    ok,
    extension,
    results,
  }
}

function formatResultLine(entry: CheckedConnection): string {
  const parts: string[] = [`[${entry.result}] ${entry.from} -> ${entry.to} (${entry.type})`]
  if (entry.address !== undefined) parts.push(`address=${entry.address}`)
  if (entry.values !== undefined && entry.values.length > 0) {
    const rendered = entry.values
      .map((item) => `${item.setting}: actual=${item.actual === null ? "unset" : String(item.actual)}, recommended=${String(item.recommended)}`)
      .join("; ")
    parts.push(rendered)
  }
  if (entry.reason !== undefined) parts.push(`— ${entry.reason}`)
  const head = parts.join(" ")
  return entry.wayOut !== undefined ? `${head}\n    way out: ${entry.wayOut}` : head
}

/** Render a human-readable summary of `wotter map check`. */
export function formatWotterMapCheckText(report: WotterMapCheckReport): string {
  const lines: string[] = []
  if (report.extension.state === "invalid") {
    lines.push(`Personal extension: invalid (${report.extension.reason ?? "invalid"})`)
  } else if (report.extension.state === "absent") {
    lines.push("Personal extension: absent")
  } else {
    lines.push("Personal extension: loaded")
  }

  if (report.results.length === 0) {
    lines.push("No connection findings.")
  } else {
    for (const entry of report.results) lines.push(formatResultLine(entry))
  }
  return `${lines.join("\n")}\n`
}

/** Execute `wotter map check [--json]` and return exit code 0, 1, or 2. */
export function handleMapCommand(options: {
  readonly positionals: readonly string[]
  readonly json: boolean
  readonly env: NodeJS.ProcessEnv
  readonly out: (text: string) => void
  readonly err: (text: string) => void
  readonly data?: ConnectionData
}): number {
  const [sub, ...rest] = options.positionals
  if (sub !== "check" || rest.length > 0) {
    const received = options.positionals.length > 0 ? options.positionals.join(" ") : "<none>"
    options.err(
      `${formatRefusal({
        verdict: `REFUSED: unsupported "wotter map" subcommand "${received}".`,
        received,
        validOptions: ["check"],
        wayOut: 'Run "wotter map check [--json]".',
      })}\n`,
    )
    return 2
  }

  let report: WotterMapCheckReport
  try {
    report = runWotterMapCheck({ env: options.env, data: options.data })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    options.err(`ERROR: could not check connection map: ${detail}\n`)
    return 1
  }

  options.out(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatWotterMapCheckText(report))
  return report.ok ? 0 : 1
}
