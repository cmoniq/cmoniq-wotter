/** The warnings in the stderr of a command: each starts with `WARNING:`, and its further lines are indented (SRQ-WOT-018). */
export function readWarnings(stderr: string): readonly string[] {
  return (stderr.match(/^WARNING:.*(?:\r?\n[ \t]+\S.*)*/gm) ?? []).map((warning) => warning.replaceAll("\r", "").trimEnd())
}
