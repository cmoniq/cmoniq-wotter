#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createLogger, type Logger } from "@cmoniq/cmoniq-logging"
import { parseCliArgs, usageFor } from "./cli-args.js"
import { defaultConfigPath } from "./config.js"
import {
  handleApplyCommand,
  handleDiscoverCommand,
  handlePlanCommand,
  handleShorthandPlanApply,
  handleToggleCommand,
} from "./control-plane-cli.js"
import type { ApplyDeps } from "./control-plane-apply.js"
import type { PlanDeps } from "./control-plane-plan.js"
import { HEALTH_DEGRADE_THRESHOLD, probeHealthTargets } from "./inspect-health.js"
import { inspectTargets, type InspectDeps } from "./inspect-targets.js"
import {
  runWotterDoctor,
  runWotterInit,
  runWotterUninstall,
} from "./lifecycle.js"
import {
  renderWotterDoctor,
  renderWotterInit,
  renderWotterUninstall,
} from "./lifecycle-render.js"
import { runWotterMcpStdio } from "./mcp-server.js"
import { handleMapCommand } from "./map-check-cli.js"
import { handleProjectsCommand } from "./projects-cli.js"
import { formatRefusal } from "./refusal.js"
import { serveLoop } from "./serve.js"
import { DEFAULT_LOCK_WAIT_SECONDS } from "./state-lock.js"
import type { TargetSnapshot, TargetUpdateResult } from "./types.js"
import { resolveWotterConfig } from "./user-config.js"
import { withVersions, versionText } from "./versions.js"
import { attachWotterTargetUiLinks } from "./ui-link.js"
import { updateTargets } from "./update-targets.js"

/** Output streams for testable CLI execution. */
export interface CliIo {
  readonly out: (text: string) => void
  readonly err: (text: string) => void
}

function createWotterLogger(): Logger {
  return createLogger({ name: "wotter", consolePrefix: false })
}

function readPackageVersion(): string {
  let cursor = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth <= 3; depth += 1) {
    const candidate = join(cursor, "package.json")
    if (existsSync(candidate)) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown }
        if (typeof parsed.version === "string" && parsed.version.trim().length > 0) return parsed.version.trim()
      } catch {
        break
      }
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return "0.0.0"
}

function formatStatusText(snapshots: readonly TargetSnapshot[]): string {
  if (snapshots.length === 0) return "No matching targets.\n"
  const lines = snapshots.map((s) => {
    const desired = s.desiredIdentity ?? "-"
    const observed = s.observedIdentity ?? "-"
    return `${s.status.padEnd(9)} ${s.kind.padEnd(16)} ${s.name.padEnd(26)} desired=${desired} observed=${observed} (${s.reason})${versionText(s.systemVersion)}`
  })
  return `${lines.join("\n")}\n`
}

function formatUpdateText(results: readonly TargetUpdateResult[]): string {
  if (results.length === 0) return "No matching targets.\n"
  const lines = results.map(
    (r) => `${r.action.padEnd(25)} ${r.kind.padEnd(16)} ${r.name.padEnd(26)} status=${r.status} (${r.reason})`,
  )
  return `${lines.join("\n")}\n`
}

/** Validate optional target name filters against configured targets. */
function validateTargetFilters(
  requested: readonly string[],
  configuredNames: readonly string[],
): string | null {
  for (const name of requested) {
    if (!configuredNames.includes(name)) {
      return formatRefusal({
        verdict: `REFUSED: unknown target "${name}".`,
        received: name,
        validOptions: configuredNames,
        wayOut: `Pass one of the configured target names or omit filters to run on all targets.`,
      })
    }
  }
  return null
}

/** Execute the wotter CLI and return a numeric exit code. */
export async function runCli(
  argv: readonly string[],
  options: {
    readonly io?: CliIo
    readonly env?: NodeJS.ProcessEnv
    readonly logger?: Logger
    readonly signal?: AbortSignal
    readonly planDeps?: PlanDeps
    readonly applyDeps?: ApplyDeps
    readonly inspectDeps?: InspectDeps
    readonly fetchImpl?: typeof fetch
  } = {},
): Promise<number> {
  const io: CliIo = options.io ?? {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  }
  const env = options.env ?? process.env
  const parsed = parseCliArgs(argv, defaultConfigPath(env))

  if (parsed.kind === "help") {
    io.out(`${usageFor(parsed.command)}\n`)
    return 0
  }
  if (parsed.kind === "version") {
    io.out(`${readPackageVersion()}\n`)
    return 0
  }
  if (parsed.kind === "refusal") {
    io.err(`${parsed.reason}\n`)
    return 2
  }

  if (parsed.command === "discover") {
    return handleDiscoverCommand({
      problem: parsed.targets.length > 0 ? parsed.targets.join(" ") : undefined,
      json: parsed.json,
      out: io.out,
    })
  }

  if (parsed.command === "plan") {
    return handlePlanCommand(
      {
        positionals: parsed.targets,
        ide: parsed.ides?.[0],
        wireMcp: parsed.wireMcp,
        approveSettings: parsed.approveSettings,
        newest: parsed.newest,
        json: parsed.json,
        out: io.out,
        err: io.err,
      },
      { env, ...options.planDeps },
    )
  }

  if (parsed.command === "apply") {
    return handleApplyCommand(
      {
        positionals: parsed.targets,
        hash: parsed.hash,
        json: parsed.json,
        out: io.out,
        err: io.err,
      },
      { env, ...options.applyDeps },
    )
  }

  if (parsed.command === "install") {
    return handleShorthandPlanApply(
      {
        action: "install",
        targets: parsed.targets,
        yes: parsed.yes,
        ide: parsed.ides?.[0],
        wireMcp: parsed.wireMcp,
        approveSettings: parsed.approveSettings,
        newest: parsed.newest,
        json: parsed.json,
        out: io.out,
        err: io.err,
      },
      { env, ...options.planDeps },
      { env, ...options.applyDeps },
    )
  }

  if (parsed.command === "toggle") {
    return handleToggleCommand({
      positionals: parsed.targets,
      ide: parsed.ides?.[0],
      json: parsed.json,
      env,
      out: io.out,
      err: io.err,
    })
  }

  if (parsed.command === "projects") {
    return handleProjectsCommand({ json: parsed.json, env, nowMs: Date.now(), out: io.out, err: io.err })
  }

  if (parsed.command === "map") {
    return handleMapCommand({ positionals: parsed.targets, json: parsed.json, env, out: io.out, err: io.err })
  }

  if (parsed.command === "mcp") {
    await runWotterMcpStdio({
      env,
      configPath: parsed.configPath,
      explicitConfig: parsed.explicitConfig,
      planDeps: options.planDeps,
      applyDeps: options.applyDeps,
      inspectDeps: options.inspectDeps,
    })
    return 0
  }

  if (parsed.command === "init") {
    const result = runWotterInit({
      env,
      configPath: parsed.configPath,
      yes: parsed.yes,
      force: parsed.force,
      ...(parsed.ides ? { ides: parsed.ides } : {}),
    })
    if (parsed.json) {
      io.out(`${JSON.stringify(result, null, 2)}\n`)
    } else if (result.ok) {
      io.out(`${renderWotterInit(result)}\n`)
    } else {
      io.err(`${renderWotterInit(result)}\n`)
    }
    return result.ok ? 0 : 1
  }

  if (parsed.command === "doctor") {
    const result = runWotterDoctor({
      env,
      configPath: parsed.configPath,
      explicitConfig: parsed.explicitConfig,
      ...(parsed.ides ? { ides: parsed.ides } : {}),
      inspectDeps: options.inspectDeps,
    })
    io.out(parsed.json ? `${JSON.stringify(result, null, 2)}\n` : `${renderWotterDoctor(result)}\n`)
    return result.ok ? 0 : 1
  }

  if (parsed.command === "uninstall") {
    if (parsed.targets.length > 0) {
      return handleShorthandPlanApply(
        {
          action: "uninstall",
          targets: parsed.targets,
          yes: parsed.yes,
          ide: parsed.ides?.[0],
          wireMcp: false,
          approveSettings: false,
          newest: false,
          json: parsed.json,
          out: io.out,
          err: io.err,
        },
        { env, ...options.planDeps },
        { env, ...options.applyDeps },
      )
    }
    const result = runWotterUninstall({
      env,
      configPath: parsed.configPath,
      purge: parsed.purge,
    })
    io.out(parsed.json ? `${JSON.stringify(result, null, 2)}\n` : `${renderWotterUninstall(result)}\n`)
    return 0
  }

  const loaded = resolveWotterConfig(parsed.configPath, {
    explicitConfig: parsed.explicitConfig,
    env,
  })
  if (!loaded.ok) {
    io.err(`${loaded.reason}\n`)
    return 1
  }
  const config = loaded.config

  if (parsed.targets.length > 0) {
    const filterErr = validateTargetFilters(
      parsed.targets,
      config.targets.map((t) => t.name),
    )
    if (filterErr) {
      io.err(`${filterErr}\n`)
      return 2
    }
  }

  if (parsed.command === "check") {
    const configExists = existsSync(parsed.configPath)
    if (parsed.json) {
      io.out(
        `${JSON.stringify({ ok: true, mode: config.mode ?? "workstation", configExists, configPath: parsed.configPath, targetCount: config.targets.length }, null, 2)}\n`,
      )
    } else if (!configExists && !parsed.explicitConfig) {
      io.out(`OK: zero-config User Mode (no config file at ${parsed.configPath}; ${config.targets.length} derived targets)\n`)
    } else {
      io.out(`OK: ${parsed.configPath} (${config.targets.length} targets)\n`)
    }
    return 0
  }

  if (parsed.command === "status") {
    const local = inspectTargets(config, {
      filterNames: parsed.targets,
      deps: { ...options.inspectDeps, env, checkNpmUpdates: parsed.checkUpdates },
    })
    const probed = await probeHealthTargets(config, local, { fetchImpl: options.fetchImpl })
    const snapshots = parsed.versions ? await withVersions(config, probed, env) : probed
    if (parsed.json) {
      io.out(`${JSON.stringify({ command: "status", mode: config.mode ?? "workstation", targets: attachWotterTargetUiLinks(snapshots, env) }, null, 2)}\n`)
    } else {
      io.out(formatStatusText(snapshots))
    }
    return 0
  }

  const logger = options.logger ?? createWotterLogger()

  if (parsed.command === "update") {
    const summary = await updateTargets(config, {
      force: parsed.force,
      ...(parsed.wait ? { waitSeconds: DEFAULT_LOCK_WAIT_SECONDS } : {}),
      healthDegradeThreshold: HEALTH_DEGRADE_THRESHOLD,
      filterNames: parsed.targets,
      logger,
      fetchImpl: options.fetchImpl,
      inspectDeps: { ...options.inspectDeps, env },
    })
    if (summary.lockedOut) {
      const msg = formatRefusal({
        verdict: "REFUSED: another wotter update is already running.",
        wayOut: "Wait for the active update to finish and run wotter update again.",
      })
      io.err(`${msg}\n`)
      return 1
    }
    if (parsed.json) {
      io.out(`${JSON.stringify({ command: "update", ok: summary.ok, results: attachWotterTargetUiLinks(summary.results, env) }, null, 2)}\n`)
    } else {
      io.out(formatUpdateText(summary.results))
    }
    return summary.ok ? 0 : 1
  }

  // parsed.command === "serve"
  const controller = new AbortController()
  const onStop = () => controller.abort()
  if (!options.signal) {
    process.on("SIGINT", onStop)
    process.on("SIGTERM", onStop)
  }
  try {
    await serveLoop({ config, logger, signal: options.signal ?? controller.signal })
    return 0
  } finally {
    if (!options.signal) {
      process.off("SIGINT", onStop)
      process.off("SIGTERM", onStop)
    }
  }
}

function isDirectEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href
  } catch {
    return false
  }
}

if (isDirectEntry()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exitCode = 1
    })
}
