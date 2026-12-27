import { formatRefusal } from "./refusal.js"
import { WOTTER_IDES, type WotterIde } from "./lifecycle.js"

/** Supported CLI subcommands. */
export const COMMANDS = [
  "status",
  "update",
  "serve",
  "check",
  "init",
  "doctor",
  "uninstall",
  "discover",
  "plan",
  "apply",
  "install",
  "toggle",
  "mcp",
  "help",
] as const
export type WotterCommand = (typeof COMMANDS)[number]

/** Valid flags per subcommand. */
const COMMAND_FLAGS: Record<Exclude<WotterCommand, "help">, readonly string[]> = {
  status: ["--versions", "--check-updates", "--config", "--json", "--help", "-h"],
  update: ["--config", "--json", "--force", "--wait", "--help", "-h"],
  serve: ["--config", "--help", "-h"],
  check: ["--config", "--json", "--help", "-h"],
  init: ["--config", "--yes", "--force", "--ide", "--json", "--help", "-h"],
  doctor: ["--config", "--ide", "--json", "--help", "-h"],
  uninstall: ["--config", "--purge", "--yes", "--ide", "--json", "--help", "-h"],
  discover: ["--json", "--help", "-h"],
  plan: ["--ide", "--wire-mcp", "--approve-settings", "--json", "--help", "-h"],
  apply: ["--hash", "--json", "--help", "-h"],
  install: ["--yes", "--ide", "--wire-mcp", "--approve-settings", "--json", "--help", "-h"],
  toggle: ["--ide", "--json", "--help", "-h"],
  mcp: ["--config", "--help", "-h"],
}

/** Usage text printed for --help or help. */
export const USAGE = [
  "Usage (wotter / cmoniq):",
  "  wotter discover  [problem] [--json]",
  "  wotter plan      <install|update|uninstall> [pack|tool...] [--ide <name>] [--wire-mcp] [--approve-settings] [--json]",
  "  wotter apply     <planId> [--hash <planHash>] [--json]",
  "  wotter install   <pack|tool...> [--yes] [--ide <name>] [--wire-mcp] [--approve-settings] [--json]",
  "  wotter toggle    <enable|disable> [--ide <name>] [<tool>] [--json]",
  "  wotter mcp       [--config <path>]",
  "  wotter init      [--config <path>] [--yes] [--force] [--ide <name>] [--json]",
  "  wotter status    [--versions] [--check-updates] [--config <path>] [--json] [<target>...]",
  "  wotter update    [--config <path>] [--json] [--force] [--wait] [<target>...]",
  "  wotter doctor    [--config <path>] [--ide <name>] [--json]",
  "  wotter uninstall [pack|tool...] [--yes] [--config <path>] [--purge] [--json]",
  "  wotter serve     [--config <path>]",
  "  wotter check     [--config <path>] [--json]",
  "  wotter --version",
  "  wotter help",
].join("\n")

export type ParsedCli =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "refusal"; readonly reason: string }
  | {
      readonly kind: "command"
      readonly command: Exclude<WotterCommand, "help">
      readonly configPath: string
      readonly explicitConfig: boolean
      readonly versions: boolean
      readonly checkUpdates: boolean
      readonly wireMcp: boolean
      readonly approveSettings: boolean
      readonly hash?: string
      readonly json: boolean
      readonly force: boolean
      readonly wait: boolean
      readonly yes: boolean
      readonly purge: boolean
      readonly ides?: readonly WotterIde[]
      readonly targets: readonly string[]
    }

const NO_POSITIONAL_COMMANDS = new Set<Exclude<WotterCommand, "help">>([
  "serve",
  "check",
  "init",
  "doctor",
  "mcp",
])

/** Parse CLI arguments strictly, refusing unknown subcommands, unknown flags, or missing values. */
export function parseCliArgs(argv: readonly string[], defaultConfigPath: string): ParsedCli {
  const first = argv[0]
  if (first === undefined || first === "help" || first === "--help" || first === "-h") {
    return { kind: "help" }
  }
  if (first === "--version" || first === "-V") {
    return { kind: "version" }
  }
  if (!(COMMANDS as readonly string[]).includes(first)) {
    return {
      kind: "refusal",
      reason: formatRefusal({
        verdict: `REFUSED: unknown subcommand "${first}".`,
        received: first,
        validOptions: COMMANDS,
        wayOut: `Run "wotter help" to see valid commands.`,
      }),
    }
  }

  const command = first as Exclude<WotterCommand, "help">
  const allowedFlags = COMMAND_FLAGS[command]
  let configPath = defaultConfigPath
  let explicitConfig = false
  let versions = false
  let checkUpdates = false
  let wireMcp = false
  let approveSettings = false
  let hash: string | undefined
  let json = false
  let force = false
  let wait = false
  let yes = false
  let purge = false
  const ides: WotterIde[] = []
  const targets: string[] = []

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--help" || arg === "-h") {
      return { kind: "help" }
    }
    if (arg.startsWith("-")) {
      if (!allowedFlags.includes(arg)) {
        return {
          kind: "refusal",
          reason: formatRefusal({
            verdict: `REFUSED: unknown flag "${arg}" for "wotter ${command}".`,
            received: arg,
            validOptions: allowedFlags,
            wayOut: `Remove "${arg}" or run "wotter help".`,
          }),
        }
      }
      if (arg === "--config") {
        const next = argv[index + 1]
        if (next === undefined || next.startsWith("-")) {
          return {
            kind: "refusal",
            reason: formatRefusal({
              verdict: `REFUSED: "--config" requires a file path.`,
              received: next,
              wayOut: `Pass a path after --config, e.g. "wotter ${command} --config ~/.config/wotter/config.json".`,
            }),
          }
        }
        configPath = next
        explicitConfig = true
        index += 1
        continue
      }
      if (arg === "--hash") {
        const next = argv[index + 1]
        if (next === undefined || next.startsWith("-")) {
          return {
            kind: "refusal",
            reason: formatRefusal({
              verdict: `REFUSED: "--hash" requires a planHash value.`,
              received: next,
              wayOut: `Pass the planHash returned by wotter plan after --hash.`,
            }),
          }
        }
        hash = next
        index += 1
        continue
      }
      if (arg === "--ide") {
        const next = argv[index + 1]
        if (next === undefined || !(WOTTER_IDES as readonly string[]).includes(next)) {
          return {
            kind: "refusal",
            reason: formatRefusal({
              verdict: `REFUSED: unknown IDE "${next ?? ""}" for "--ide".`,
              received: next,
              validOptions: WOTTER_IDES,
              wayOut: `Pass one of ${WOTTER_IDES.join(", ")} after --ide.`,
            }),
          }
        }
        ides.push(next as WotterIde)
        index += 1
        continue
      }
      if (arg === "--versions") { versions = true; continue }
      if (arg === "--check-updates") { checkUpdates = true; continue }
      if (arg === "--wire-mcp") { wireMcp = true; continue }
      if (arg === "--approve-settings") { approveSettings = true; continue }
      if (arg === "--json") { json = true; continue }
      if (arg === "--force") { force = true; continue }
      if (arg === "--wait") { wait = true; continue }
      if (arg === "--yes") { yes = true; continue }
      if (arg === "--purge") { purge = true; continue }
    } else {
      if (NO_POSITIONAL_COMMANDS.has(command)) {
        return {
          kind: "refusal",
          reason: formatRefusal({
            verdict: `REFUSED: "wotter ${command}" does not accept positional arguments.`,
            received: arg,
            wayOut: `Run "wotter ${command}" without positional arguments.`,
          }),
        }
      }
      targets.push(arg)
    }
  }

  return {
    kind: "command",
    command,
    configPath,
    explicitConfig,
    json,
    versions,
    checkUpdates,
    wireMcp,
    approveSettings,
    ...(hash ? { hash } : {}),
    force,
    wait,
    yes,
    purge,
    ...(ides.length > 0 ? { ides } : {}),
    targets,
  }
}
