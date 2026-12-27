#!/usr/bin/env node
/**
 * Health check of the service opencode: exits 0 only when OpenCode reports a plugin file as active.
 *
 * Usage: node scripts/check_opencode_plugin.mjs <plugin file name>
 *
 * OpenCode answers its other questions as usual while a plugin is missing. A long-running process
 * keeps the modules it loaded, so a plugin can fail after a reload although every file is right.
 */
import { execFileSync } from "node:child_process"
import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const WAIT_MS = Number(process.env.WOTTER_PLUGIN_WAIT_MS ?? 10_000)
const POLL_MS = Math.min(300, Math.max(10, Math.floor(WAIT_MS / 5)))
const LOG_TAIL_BYTES = 2 * 1024 * 1024

const file = process.argv[2]
if (!file) {
  console.error("Usage: check_opencode_plugin.mjs <plugin file name>")
  process.exit(2)
}

/** The plugin as OpenCode lists it, or undefined while OpenCode does not list it. */
function readPlugin() {
  const answer = execFileSync("opencode", ["api", "get", "/api/plugin"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: WAIT_MS,
    maxBuffer: 10 * 1024 * 1024,
  })
  return JSON.parse(answer).data.find(({ source }) => source.path && basename(source.path) === file)
}

/** The cause that OpenCode logged under the reference of a failure; its answer holds no cause. */
function readLoggedCause(ref) {
  if (!ref) return undefined
  const path = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "log", "opencode.log")
  let descriptor
  try {
    descriptor = openSync(path, "r")
    const { size } = fstatSync(descriptor)
    const tail = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES))
    readSync(descriptor, tail, 0, tail.length, size - tail.length)
    const line = tail.toString("utf8").split("\n").findLast((entry) => entry.includes(`ref=${ref} `))
    return line?.match(/cause="(?:Cause\(\[Die\()?(.*?)(?:\)\]\))?"(?: |$)/)?.[1]
  } catch {
    // The log only adds detail: without it the failure is reported with the error of OpenCode.
    return undefined
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

/** The way out comes before the cause: wotter shortens a long reason at its end. */
function refuse(verdict, cause) {
  console.error(`${verdict} Way out: opencode service restart, then wotter update opencode.${cause ? ` Cause: ${cause}` : ""}`)
  process.exit(1)
}

// After a reload OpenCode lists no plugin until it has loaded them.
const deadline = Date.now() + WAIT_MS
let plugin
let problem
do {
  try {
    plugin = readPlugin()
    problem = undefined
  } catch (error) {
    problem = String(error.stderr || error.message).trim()
  }
  if (plugin) break
  await delay(POLL_MS)
} while (Date.now() < deadline)

if (!plugin) refuse(`OpenCode did not list ${file}.`, problem)
if (plugin.state.status !== "active") {
  refuse(`OpenCode did not load ${file}.`, readLoggedCause(plugin.state.ref) ?? plugin.state.error)
}
