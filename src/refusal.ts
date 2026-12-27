/** Maximum edit distance accepted for a nearest-match suggestion. */
const MAX_SUGGESTION_DISTANCE = 3

/** Compute Levenshtein edit distance between two strings. */
function editDistance(left: string, right: string): number {
  const rows = left.length + 1
  const cols = right.length + 1
  const matrix: number[][] = Array.from({ length: rows }, () => Array<number>(cols).fill(0))
  for (let row = 0; row < rows; row += 1) matrix[row]![0] = row
  for (let col = 0; col < cols; col += 1) matrix[0]![col] = col
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1
      matrix[row]![col] = Math.min(
        matrix[row - 1]![col]! + 1,
        matrix[row]![col - 1]! + 1,
        matrix[row - 1]![col - 1]! + cost,
      )
    }
  }
  return matrix[left.length]![right.length]!
}

/** Return the closest candidate within MAX_SUGGESTION_DISTANCE, or null when none is close. */
export function nearestMatch(received: string, candidates: readonly string[]): string | null {
  let best: string | null = null
  let bestDistance = MAX_SUGGESTION_DISTANCE + 1
  const normalized = received.toLowerCase()
  for (const candidate of candidates) {
    const distance = editDistance(normalized, candidate.toLowerCase())
    if (distance < bestDistance) {
      bestDistance = distance
      best = candidate
    }
  }
  return best
}

/** Format a value literally so typos remain visible in diagnostic messages. */
export function describeLiteral(value: unknown): string {
  if (value === undefined) return "missing"
  if (typeof value === "string") return JSON.stringify(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

export interface RefusalOptions {
  readonly verdict: string
  readonly received?: unknown
  readonly validOptions?: readonly string[]
  readonly wayOut: string
}

/** Format a refusal naming verdict, received value, nearest match when applicable, and way out. */
export function formatRefusal(options: RefusalOptions): string {
  const lines: string[] = [options.verdict]
  if (options.received !== undefined) {
    lines.push(`  received: ${describeLiteral(options.received)}`)
  }
  if (options.validOptions && options.validOptions.length > 0) {
    if (typeof options.received === "string") {
      const suggestion = nearestMatch(options.received, options.validOptions)
      if (suggestion !== null) {
        lines.push(`  nearest valid option: ${suggestion}`)
      }
    }
    lines.push(`  valid options: ${options.validOptions.join(", ")}`)
  }
  lines.push(`  way out: ${options.wayOut}`)
  return lines.join("\n")
}
