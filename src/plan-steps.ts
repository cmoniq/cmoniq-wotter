/**
 * The steps of a control-plane plan: the commands an install, an update or an uninstall runs.
 */
import { join } from "node:path"
import { cmoniqToolsPath, xdgConfigHome } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "@cmoniq/cmoniq-ide-adapter"
import {
  homeProxySettingsPaths,
  userNpmrcPath,
  type ControlPlaneStep,
  type PlanAction,
  type PlanStepKind,
} from "./control-plane-types.js"
import {
  isRizzstructionsInstalled,
  readGovernedTools,
  readSupervisorCommand,
  readUnassignedRizzdeckTools,
  RIZZSTRUCTIONS_TOOL,
} from "./read-machine-state.js"
import { rollbackCommandFor, type PlannedPackageVersion } from "./resolve-package-versions.js"
import type { CatalogTool } from "./user-catalog.js"

const SHELL_OPERATOR_RE = /[;&|`$<>]/

function parseSimpleCommandArgv(command: string): readonly string[] | null {
  const trimmed = command.trim()
  if (!trimmed || SHELL_OPERATOR_RE.test(trimmed)) return null
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return tokens.length > 0 ? tokens : null
}

/**
 * Build the steps of a plan action, the commands that undo them and the paths they touch.
 */
export function buildStepsForAction(
  action: PlanAction,
  tools: readonly CatalogTool[],
  versions: readonly PlannedPackageVersion[],
  options: {
    readonly ide?: AgenticIde
    readonly wireMcp: boolean
    readonly approveSettings: boolean
    readonly env: NodeJS.ProcessEnv
    readonly unconfigured: ReadonlySet<string>
    readonly userNpmPrefix?: string
  },
): {
  readonly steps: readonly ControlPlaneStep[]
  readonly rollbackCommands: readonly string[]
  readonly touchedPaths: readonly string[]
  readonly requiresReload: boolean
} {
  const steps: ControlPlaneStep[] = []
  const packages = tools.map((t) => t.packageName)

  if (action === "install" || action === "update") {
    if (options.userNpmPrefix) {
      steps.push({
        kind: "npm-prefix-setup",
        tool: "npm",
        command: ["npm", "config", "set", "prefix", options.userNpmPrefix],
        summary: `Configure user-owned global npm prefix "${options.userNpmPrefix}" (current prefix is not writable without sudo)`,
      })
    }
    const stepKind: PlanStepKind = action === "install" ? "npm-install" : "npm-update"
    const specs = versions.map((v) => `${v.packageName}@${v.targetVersion}`)
    steps.push({
      kind: stepKind,
      tool: tools.map((t) => t.tool).join(","),
      packageName: packages.join(" "),
      command: ["npm", "install", "-g", ...specs],
      summary: `${action === "install" ? "Install" : "Update"} ${specs.join(", ")} globally via npm`,
    })

    for (const t of tools) {
      if (!t.hasInit) continue
      const initArgs = [t.binName, "init", "--yes", "--json"]
      if (t.tool === "rizzstructions") {
        initArgs.push("--packs", "simplicity-first,testing-and-reliability")
        // No other tool has the flag `--ide` at its `init`.
        if (options.ide) initArgs.push("--ide", options.ide)
      }
      steps.push({
        kind: "tool-init",
        tool: t.tool,
        command: initArgs,
        summary: `Initialize ${t.tool} additively without overwriting editor settings`,
      })
    }

    // An update plan refreshes every planned tool with its own `update` command (SRQ-WOT-011).
    if (action === "update") {
      for (const t of tools) {
        if (!t.updateCommand) continue
        steps.push({
          kind: "tool-update",
          tool: t.tool,
          command: t.updateCommand.split(/\s+/).filter(Boolean),
          summary: `Bring ${t.tool} to the version of the tested set`,
        })
      }
    }

    const plansRizz = tools.some((t) => t.tool === RIZZSTRUCTIONS_TOOL)
    const hasRizz = plansRizz || isRizzstructionsInstalled(options.env)
    let hasAdoptStep = false
    if (hasRizz) {
      const governed = readGovernedTools(options.env)
      const plannedToolNames = new Set(tools.map((t) => t.tool))
      for (const t of tools) {
        if (t.tool !== RIZZSTRUCTIONS_TOOL && t.hasRizzdeck && !governed.has(t.tool)) {
          hasAdoptStep = true
          steps.push({
            kind: "rizzstructions-adopt",
            tool: t.tool,
            command: [RIZZSTRUCTIONS_TOOL, "adopt", t.tool],
            summary: `Register ${t.tool}'s rizzdeck under rizzstructions governance`,
          })
        }
      }
      if (plansRizz) {
        for (const existingTool of readUnassignedRizzdeckTools(options.env)) {
          if (plannedToolNames.has(existingTool) || governed.has(existingTool)) continue
          hasAdoptStep = true
          steps.push({
            kind: "rizzstructions-adopt",
            tool: existingTool,
            command: [RIZZSTRUCTIONS_TOOL, "adopt", existingTool],
            summary: `Register ${existingTool}'s rizzdeck under rizzstructions governance`,
          })
        }
      }
    }

    const daemonTools = [
      ...tools.filter((t) => t.tool === "rizzstructions" && t.hasDaemon && t.daemonCommand),
      ...tools.filter((t) => t.tool !== "rizzstructions" && t.hasDaemon && t.daemonCommand),
    ]
    for (const t of daemonTools) {
      if (options.unconfigured.has(t.tool)) continue
      const { previousVersion, targetVersion } = versions[tools.indexOf(t)]!
      const supervisor = readSupervisorCommand(t.tool, "start", options.env)
      const cmd = supervisor ?? parseSimpleCommandArgv(t.daemonCommand!)
      if (!cmd) continue
      steps.push({
        kind: "start-daemon",
        tool: t.tool,
        command: cmd,
        summary: supervisor
          ? `Ask the supervisor of ${t.tool} to start its service: ${cmd.join(" ")}`
          : `Start ${cmd.join(" ")} detached in the background`,
        ...(previousVersion !== null && previousVersion !== targetVersion ? { replacesVersion: previousVersion } : {}),
      })
    }

    // The wiring names one tool at a time: a plan wires the MCP server of a planned tool only (SRQ-WOT-013).
    const ideCliTool = tools.find((t) => t.hasIdeCli)
    if (options.wireMcp && ideCliTool) {
      for (const target of tools.filter((t) => t.hasMcp)) {
        steps.push({
          kind: "ide-mcp-wire",
          tool: target.tool,
          command: [ideCliTool.binName, "ide", "mcp", "wire", "--tool", target.tool],
          summary: `Wire the MCP server of ${target.tool} via ${ideCliTool.tool} ide mcp wire --tool ${target.tool}`,
        })
      }
    }
    if (options.approveSettings && ideCliTool) {
      steps.push({
        kind: "ide-settings-approve",
        tool: ideCliTool.tool,
        command: [ideCliTool.binName, "ide", "settings", "approve"],
        summary: `Approve Cmoniq agent permissions via ${ideCliTool.tool} ide settings approve`,
      })
    }

    const rollbackCommands = tools.map((t, index) => rollbackCommandFor(t, versions[index]!)).reverse()
    const registryPath = cmoniqToolsPath(options.env)
    const cfgRoot = xdgConfigHome(options.env)
    const touchedPaths = [
      ...new Set([
        ...(options.userNpmPrefix ? [userNpmrcPath(options.env), options.userNpmPrefix] : []),
        registryPath,
        ...tools.map((t) => join(cfgRoot, t.tool)),
        ...(hasAdoptStep ? [join(cfgRoot, RIZZSTRUCTIONS_TOOL)] : []),
        ...(tools.some((t) => t.modifiesHomeProxySettings) ? homeProxySettingsPaths(options.env) : []),
        ...(options.wireMcp ? ["~/.claude.json", "~/.gemini/config/mcp_config.json", "~/.codex/config.toml"] : []),
      ]),
    ]
    return {
      steps,
      rollbackCommands,
      touchedPaths,
      requiresReload: tools.some((t) => t.hasInit || t.hasMcp) || options.wireMcp,
    }
  }

  for (const t of [...tools].reverse()) {
    const undo = parseSimpleCommandArgv(t.undoCommand)
    // A tool that `init` registered is unregistered by its own `uninstall`, also when its undo names only npm.
    const tokens = undo?.[0] === "npm" && t.hasInit ? [t.binName, "uninstall"] : undo
    if (tokens && tokens[0] !== "npm") {
      steps.push({
        kind: "tool-uninstall",
        tool: t.tool,
        command: tokens,
        summary: `Unregister ${t.tool} hooks and registry entries (preserving local data)`,
      })
    }
    steps.push({
      kind: "npm-uninstall",
      tool: t.tool,
      packageName: t.packageName,
      command: ["npm", "uninstall", "-g", t.packageName],
      summary: `Uninstall global package ${t.packageName} (preserving local data)`,
    })
  }
  return {
    steps,
    rollbackCommands: [`wotter plan install ${tools.map((t) => t.tool).join(" ")}`],
    touchedPaths: [
      cmoniqToolsPath(options.env),
      ...(tools.some((t) => t.modifiesHomeProxySettings) ? homeProxySettingsPaths(options.env) : []),
    ],
    requiresReload: true,
  }
}
