import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { compareSemverVersions } from "../src/compare-semver-versions.js"

/** The precedence rules of semver 2.0.0 section 11, as pairs with the expected order. */
const PRECEDENCE_PAIRS: readonly (readonly [string, string, number])[] = [
  // The core version compares numerically, field by field.
  ["1.0.0", "2.0.0", -1],
  ["2.0.0", "1.0.0", 1],
  ["1.2.0", "1.10.0", -1],
  ["1.0.10", "1.0.9", 1],
  ["1.0.0", "1.0.0", 0],
  // A prerelease sorts before the release of the same core version.
  ["1.0.0-alpha", "1.0.0", -1],
  ["1.0.0", "1.0.0-alpha", 1],
  // Numeric identifiers compare numerically, not as text.
  ["1.0.0-2", "1.0.0-10", -1],
  ["1.0.0-rc.9", "1.0.0-rc.10", -1],
  // A numeric identifier has lower precedence than a non-numeric one.
  ["1.0.0-1", "1.0.0-alpha", -1],
  ["1.0.0-alpha", "1.0.0-1", 1],
  // Non-numeric identifiers compare lexically in ASCII order.
  ["1.0.0-alpha", "1.0.0-beta", -1],
  ["1.0.0-beta", "1.0.0-alpha", 1],
  // A larger set of pre-release fields has a higher precedence than a smaller one.
  ["1.0.0-alpha", "1.0.0-alpha.1", -1],
  ["1.0.0-alpha.1", "1.0.0-alpha", 1],
  // Equal versions compare equal.
  ["1.0.0-alpha.1", "1.0.0-alpha.1", 0],
]

describe("SRQ-WOT-012: the order of two semver versions follows the precedence rules of semver 2.0.0", () => {
  for (const [left, right, expected] of PRECEDENCE_PAIRS) {
    it(`orders ${left} against ${right}`, () => {
      assert.equal(compareSemverVersions(left, right), expected)
      assert.equal(compareSemverVersions(right, left), expected === 0 ? 0 : -expected)
    })
  }

  it("sorts the versions of a registry the way semver orders them", () => {
    const published = ["1.0.0", "1.1.0-rc.9", "1.1.0-rc.10", "1.1.0", "1.0.1-rc.1"]
    assert.deepEqual([...published].sort(compareSemverVersions), [
      "1.0.0",
      "1.0.1-rc.1",
      "1.1.0-rc.9",
      "1.1.0-rc.10",
      "1.1.0",
    ])
  })
})
