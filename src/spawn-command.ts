/**
 * Re-export of the shared cross-platform command resolution and safe Windows `.cmd`/`.bat`
 * invocation helpers from `@cmoniq/cmoniq-config` (SRQ-WOT-007, SRQ-WOT-008).
 */
export {
  WIN32_DEFAULT_PATHEXT,
  prepareCommandInvocation,
  resolveWindowsExecutable,
  spawnSyncCommand,
  type PrepareCommandOptions,
  type PreparedCommandInvocation,
} from "@cmoniq/cmoniq-config"
