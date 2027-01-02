/** The order of two semver versions (SRQ-WOT-012). */

/**
 * Compare two semver versions; a prerelease sorts before the release of the same core.
 *
 * The npm registry answers with the versions of a package, and the plan needs the newest of them.
 * The precedence follows semver 2.0.0 section 11, so a numeric prerelease identifier compares
 * numerically and `1.0.0-rc.10` is newer than `1.0.0-rc.9`.
 */
export function compareSemverVersions(left: string, right: string): number {
  const [leftCore, leftPre] = splitSemver(left)
  const [rightCore, rightPre] = splitSemver(right)
  const leftParts = leftCore.split(".").map((part) => Number.parseInt(part, 10) || 0)
  const rightParts = rightCore.split(".").map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  if (leftPre === rightPre) return 0
  if (leftPre === undefined) return 1
  if (rightPre === undefined) return -1
  return comparePrerelease(leftPre, rightPre)
}

/** Split a version into its numeric core and its prerelease part; the build metadata does not count. */
function splitSemver(version: string): [string, string | undefined] {
  const withoutBuild = version.split("+")[0] ?? version
  const separator = withoutBuild.indexOf("-")
  if (separator < 0) return [withoutBuild, undefined]
  return [withoutBuild.slice(0, separator), withoutBuild.slice(separator + 1)]
}

/** Compare two prerelease parts by their identifiers; a longer set of them has the higher precedence. */
function comparePrerelease(left: string, right: string): number {
  const leftIdentifiers = left.split(".")
  const rightIdentifiers = right.split(".")
  const shared = Math.min(leftIdentifiers.length, rightIdentifiers.length)
  for (let index = 0; index < shared; index += 1) {
    const difference = compareIdentifier(leftIdentifiers[index] ?? "", rightIdentifiers[index] ?? "")
    if (difference !== 0) return difference
  }
  if (leftIdentifiers.length === rightIdentifiers.length) return 0
  return leftIdentifiers.length > rightIdentifiers.length ? 1 : -1
}

/** Compare two prerelease identifiers: numeric ones by value, the others lexically. */
function compareIdentifier(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)
  if (leftNumeric && rightNumeric) return compareNumericIdentifier(left, right)
  // A numeric identifier has a lower precedence than a non-numeric one.
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
  if (left === right) return 0
  return left < right ? -1 : 1
}

/** Compare two numeric identifiers by their value, beyond the range of a safe integer. */
function compareNumericIdentifier(left: string, right: string): number {
  const leftDigits = left.replace(/^0+(?=\d)/, "")
  const rightDigits = right.replace(/^0+(?=\d)/, "")
  if (leftDigits.length !== rightDigits.length) return leftDigits.length > rightDigits.length ? 1 : -1
  if (leftDigits === rightDigits) return 0
  return leftDigits > rightDigits ? 1 : -1
}
