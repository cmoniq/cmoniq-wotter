#!/usr/bin/env node
/**
 * Health check of the commands that agents call by name: exits 0 only when each one answers `--version`.
 *
 * Usage: node scripts/check_commands.mjs <command> [<command> ...]
 *
 * A package build can be current while nothing on the PATH leads to it.
 */
import { spawnSync } from "node:child_process"

const TIMEOUT_MS = 5_000

const commands = process.argv.slice(2)
if (commands.length === 0) {
  console.error("Usage: check_commands.mjs <command> [<command> ...]")
  process.exit(2)
}

/** What is wrong with a command, or undefined when it answers. */
function findProblem(command) {
  // connection: outside — a command that a target in the settings of wotter names
  const { error, status, signal } = spawnSync(command, ["--version"], { stdio: "ignore", timeout: TIMEOUT_MS })
  if (error?.code === "ENOENT") {
    return `${command} is not on the PATH. Way out: ln -sf <repository>/08_devOps_projects/${command}/dist/src/cli.js ~/.local/bin/${command}`
  }
  if (error) return `${command} --version did not run: ${error.message}`
  if (status !== 0) return `${command} --version ended with ${signal ? `signal ${signal}` : `exit code ${status}`}. Way out: wotter update pkg-${command}`
  return undefined
}

const problems = commands.map(findProblem).filter(Boolean)
if (problems.length > 0) {
  console.error(problems.join(" | "))
  process.exit(1)
}
