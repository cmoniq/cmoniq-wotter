/** The order of two semver versions (SRQ-WOT-012). */

/**
 * Compare two semver versions; a prerelease sorts before the release of the same core.
 *
 * The npm registry answers with the versions of a package, and the plan needs the newest of them.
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
  return leftPre < rightPre ? -1 : 1
}

/** Split a version into its numeric core and its prerelease part. */
function splitSemver(version: string): [string, string | undefined] {
  const [core, prerelease] = version.split("-", 2)
  return [core ?? version, prerelease]
}
