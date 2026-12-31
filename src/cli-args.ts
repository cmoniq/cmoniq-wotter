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
  "projects",
  "map",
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
  plan: ["--ide", "--wire-mcp", "--approve-settings", "--newest", "--json", "--help", "-h"],
  apply: ["--hash", "--json", "--help", "-h"],
  install: ["--yes", "--ide", "--wire-mcp", "--approve-settings", "--newest", "--json", "--help", "-h"],
  toggle: ["--ide", "--json", "--help", "-h"],
  projects: ["--json", "--help", "-h"],
  map: ["--json", "--help", "-h"],
  mcp: ["--config", "--help", "-h"],
}

/** Single-line usage synopsis per subcommand. */
const COMMAND_SYNOPSIS: Record<Exclude<WotterCommand, "help">, string> = {
  discover: "wotter discover  [problem] [--json]",
  plan: "wotter plan      <install|update|uninstall> [pack|tool...] [--ide <name>] [--wire-mcp] [--approve-settings] [--newest] [--json]",
  apply: "wotter apply     <planId> [--hash <planHash>] [--json]",
  install: "wotter install   <pack|tool...> [--yes] [--ide <name>] [--wire-mcp] [--approve-settings] [--newest] [--json]",
  toggle: "wotter toggle    <enable|disable> [--ide <name>] [<tool>] [--json]",
  projects: "wotter projects  [--json]",
  map: "wotter map       check [--json]",
  mcp: "wotter mcp       [--config <path>]",
  init: "wotter init      [--config <path>] [--yes] [--force] [--ide <name>] [--json]",
  status: "wotter status    [--versions] [--check-updates] [--config <path>] [--json] [<target>...]",
  update: "wotter update    [--config <path>] [--json] [--force] [--wait] [<target>...]",
  doctor: "wotter doctor    [--config <path>] [--ide <name>] [--json]",
  uninstall: "wotter uninstall [pack|tool...] [--yes] [--config <path>] [--purge] [--ide <name>] [--json]",
  serve: "wotter serve     [--config <path>]",
  check: "wotter check     [--config <path>] [--json]",
}

/** Usage text printed for --help or help. */
export const USAGE = [
  "Usage (wotter / cmoniq):",
  `  ${COMMAND_SYNOPSIS.discover}`,
  `  ${COMMAND_SYNOPSIS.plan}`,
  `  ${COMMAND_SYNOPSIS.apply}`,
  `  ${COMMAND_SYNOPSIS.install}`,
  `  ${COMMAND_SYNOPSIS.toggle}`,
  `  ${COMMAND_SYNOPSIS.projects}`,
  `  ${COMMAND_SYNOPSIS.map}`,
  `  ${COMMAND_SYNOPSIS.mcp}`,
  `  ${COMMAND_SYNOPSIS.init}`,
  `  ${COMMAND_SYNOPSIS.status}`,
  `  ${COMMAND_SYNOPSIS.update}`,
  `  ${COMMAND_SYNOPSIS.doctor}`,
  `  ${COMMAND_SYNOPSIS.uninstall}`,
  `  ${COMMAND_SYNOPSIS.serve}`,
  `  ${COMMAND_SYNOPSIS.check}`,
  "  wotter --version | -V",
  "  wotter help [<command>] | --help | -h",
].join("\n")

/** Usage text for the CLI or a specific subcommand. */
export function usageFor(command?: Exclude<WotterCommand, "help">): string {
  if (!command) return USAGE
  return [
    `Usage (wotter ${command}):`,
    `  ${COMMAND_SYNOPSIS[command]}`,
    `Flags: ${COMMAND_FLAGS[command].join(", ")}`,
  ].join("\n")
}

export type ParsedCli =
  | { readonly kind: "help"; readonly command?: Exclude<WotterCommand, "help"> }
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
      readonly newest: boolean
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
  "projects",
  "mcp",
])

const SINGLE_IDE_COMMANDS = new Set<Exclude<WotterCommand, "help">>([
  "plan",
  "install",
  "toggle",
])

/** Parse CLI arguments strictly, refusing unknown subcommands, unknown flags, or missing values. */
export function parseCliArgs(argv: readonly string[], defaultConfigPath: string): ParsedCli {
  const first = argv[0]
  if (first === undefined || first === "--help" || first === "-h") {
    return { kind: "help" }
  }
  if (first === "help") {
    const topic = argv[1]
    if (topic === undefined || topic === "--help" || topic === "-h") {
      return { kind: "help" }
    }
    if (argv.length > 2 || !(COMMANDS as readonly string[]).includes(topic) || topic === "help") {
      const bad = argv.length > 2 ? argv[2]! : topic
      return {
        kind: "refusal",
        reason: formatRefusal({
          verdict: `REFUSED: unknown help topic "${bad}".`,
          received: bad,
          validOptions: COMMANDS.filter((c) => c !== "help"),
          wayOut: `Run "wotter help" or "wotter help <command>" with one of the valid commands.`,
        }),
      }
    }
    return { kind: "help", command: topic as Exclude<WotterCommand, "help"> }
  }
  if (first === "--version" || first === "-V") {
    if (argv.length > 1) {
      const extra = argv[1]!
      return {
        kind: "refusal",
        reason: formatRefusal({
          verdict: `REFUSED: "${first}" does not accept extra arguments ("${extra}").`,
          received: extra,
          validOptions: ["--version", "-V"],
          wayOut: `Run "wotter --version" with no extra arguments.`,
        }),
      }
    }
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
  let newest = false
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
      return { kind: "help", command }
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
      if (arg === "--newest") { newest = true; continue }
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

  if ((SINGLE_IDE_COMMANDS.has(command) || (command === "uninstall" && targets.length > 0)) && ides.length > 1) {
    return {
      kind: "refusal",
      reason: formatRefusal({
        verdict: `REFUSED: "wotter ${command}" accepts at most one "--ide" flag.`,
        received: ides,
        validOptions: WOTTER_IDES,
        wayOut: `Pass a single "--ide <name>" (for example "--ide ${ides[0]}").`,
      }),
    }
  }
  if (command === "uninstall" && targets.length > 0 && purge) {
    return {
      kind: "refusal",
      reason: formatRefusal({
        verdict: `REFUSED: "--purge" cannot be combined with pack or tool uninstall ("wotter uninstall ${targets.join(" ")}").`,
        received: "--purge",
        wayOut: `Remove "--purge" when uninstalling packs or tools (user data is always preserved), or run bare "wotter uninstall --purge" to remove wotter's own config.`,
      }),
    }
  }
  if (command === "uninstall" && targets.length === 0 && ides.length > 0) {
    return {
      kind: "refusal",
      reason: formatRefusal({
        verdict: `REFUSED: "--ide" is only supported when uninstalling a pack or tool, not bare "wotter uninstall".`,
        received: ides,
        wayOut: `Run bare "wotter uninstall [--purge]" without "--ide", or specify a pack or tool name.`,
      }),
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
    newest,
    ...(hash ? { hash } : {}),
    force,
    wait,
    yes,
    purge,
    ...(ides.length > 0 ? { ides } : {}),
    targets,
  }
}
