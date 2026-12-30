import { isIP } from "node:net"
import { formatRefusal } from "./refusal.js"
import { UI_BIND_HOST } from "./register-ui.js"

/** Parse and validate an optional `uiHost` IP literal or `"localhost"` bind host. */
export function parseUiHost(
  rawVal: unknown,
  configPath: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly reason: string } {
  if (rawVal === undefined) return { ok: true, value: undefined }
  const trimmed = typeof rawVal === "string" ? rawVal.trim() : ""
  if (typeof rawVal !== "string" || trimmed.length === 0 || (isIP(trimmed) === 0 && trimmed !== "localhost")) {
    return {
      ok: false,
      reason: formatRefusal({
        verdict: `REFUSED: "uiHost" must be an IP address literal or "localhost".`,
        received: rawVal,
        validOptions: ["127.0.0.1", "0.0.0.0", "::1", "localhost"],
        wayOut: `Set "uiHost" to an IP address literal (e.g. "127.0.0.1" or "0.0.0.0") or omit it in ${configPath}.`,
      }),
    }
  }
  return { ok: true, value: trimmed }
}

/** Format a browsable host from a bind address (wildcard binds advertise loopback). */
export function advertisedUiHost(bindHost: string): string {
  if (bindHost === "0.0.0.0" || bindHost === "::") return UI_BIND_HOST
  return bindHost.includes(":") ? `[${bindHost}]` : bindHost
}
