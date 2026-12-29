import { existsSync, readFileSync } from "node:fs"
import { cmoniqToolsPath, setCmoniqToolUi } from "@cmoniq/cmoniq-config"

/** Loopback-only host for wotter's read-only status Web UI (SRQ-WOT-006). */
export const UI_BIND_HOST = "127.0.0.1"

/** Tool key of wotter in `~/.config/cmoniq/cmoniq-tools.json`. */
export const WOTTER_TOOL_KEY = "wotter"

/** Default persistent loopback port for wotter's Service Cockpit UI. */
export const DEFAULT_WOTTER_UI_PORT = 4176

/** Display label registered for wotter's Service Cockpit UI in `cmoniq-tools.json`. */
export const WOTTER_UI_LABEL = "wotter Cockpit"

/** Read-only lightweight health route registered for wotter's UI in `cmoniq-tools.json`. */
export const WOTTER_UI_HEALTH_PATH = "/healthz"

/**
 * Register wotter's cockpit UI metadata in `cmoniq-tools.json` using `uiPort` from `configPath`
 * (or `DEFAULT_WOTTER_UI_PORT` when the config file does not exist yet). Fails loudly on corrupt
 * JSON or registry write errors; skips registration when `uiPort === 0` disables the UI.
 */
export function registerWotterUiFromConfig(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  let port = DEFAULT_WOTTER_UI_PORT
  if (existsSync(configPath)) {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { uiPort?: unknown }
    if (parsed.uiPort === 0) return null
    if (typeof parsed.uiPort === "number" && Number.isInteger(parsed.uiPort) && parsed.uiPort > 0) {
      port = parsed.uiPort
    }
  }
  const uiUrl = `http://${UI_BIND_HOST}:${port}`
  setCmoniqToolUi(cmoniqToolsPath(env), WOTTER_TOOL_KEY, {
    uiUrl,
    uiLabel: WOTTER_UI_LABEL,
    uiHealthPath: WOTTER_UI_HEALTH_PATH,
  })
  return uiUrl
}
