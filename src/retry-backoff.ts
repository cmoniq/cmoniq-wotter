import type { TargetFailureRecord, TargetSnapshot, WotterTarget } from "./types.js"

/** Initial retry delay (ms) after a required service fails under `wotter serve` (2 minutes). */
export const REQUIRED_SERVICE_RETRY_INITIAL_MS = 2 * 60_000

/** Maximum retry backoff cap (ms) for a persistently failing required service (30 minutes). */
export const REQUIRED_SERVICE_RETRY_MAX_MS = 30 * 60_000

/** Compute bounded exponential backoff (2m, 4m, 8m, 16m, capped at 30m) for a required service. */
export function computeRequiredServiceBackoffMs(consecutiveFailures: number): number {
  const exponent = Math.max(0, Math.min(consecutiveFailures - 1, 10))
  return Math.min(REQUIRED_SERVICE_RETRY_INITIAL_MS * 2 ** exponent, REQUIRED_SERVICE_RETRY_MAX_MS)
}

/** Decide whether `wotter serve` should suppress retrying an unchanged failed target right now. */
export function checkUnchangedFailureSuppression(
  target: WotterTarget,
  priorFailure: TargetFailureRecord | undefined,
  snapshot: TargetSnapshot,
  currentDepsHash: string | null,
  nowMs: number,
): { readonly suppressed: boolean; readonly nextRetryAt?: string } {
  if (!priorFailure || priorFailure.desiredIdentity === null || priorFailure.desiredIdentity !== snapshot.desiredIdentity) {
    return { suppressed: false }
  }
  if (target.kind === "package-build" && priorFailure.workspaceDepsHash !== currentDepsHash) {
    return { suppressed: false }
  }
  if (target.kind === "service" && target.required === true) {
    const parsedNextRetry = priorFailure.nextRetryAt ? Date.parse(priorFailure.nextRetryAt) : Number.NaN
    const parsedFailedAt = Date.parse(priorFailure.failedAt)
    const retryAtMs = Number.isFinite(parsedNextRetry)
      ? parsedNextRetry
      : Number.isFinite(parsedFailedAt)
        ? parsedFailedAt + REQUIRED_SERVICE_RETRY_INITIAL_MS
        : Number.NaN
    if (Number.isFinite(retryAtMs) && nowMs < retryAtMs) {
      return { suppressed: true, nextRetryAt: new Date(retryAtMs).toISOString() }
    }
    return { suppressed: false }
  }
  return { suppressed: true }
}

/** Construct a persisted failure record, adding bounded retry backoff fields for required services. */
export function buildTargetFailureRecord(
  target: WotterTarget,
  priorFailure: TargetFailureRecord | undefined,
  desiredIdentity: string | null,
  reason: string,
  currentDepsHash: string | null,
  nowMs: number,
): TargetFailureRecord {
  const sameIdentityAsPrior =
    priorFailure !== undefined &&
    priorFailure.desiredIdentity !== null &&
    priorFailure.desiredIdentity === desiredIdentity
  const isRequiredService = target.kind === "service" && target.required === true
  const consecutiveFailures = isRequiredService
    ? (sameIdentityAsPrior ? (priorFailure.consecutiveFailures ?? 1) + 1 : 1)
    : undefined
  const nextRetryAt =
    consecutiveFailures !== undefined
      ? new Date(nowMs + computeRequiredServiceBackoffMs(consecutiveFailures)).toISOString()
      : undefined
  return {
    desiredIdentity,
    reason,
    failedAt: new Date(nowMs).toISOString(),
    ...(target.kind === "package-build" && { workspaceDepsHash: currentDepsHash }),
    ...(consecutiveFailures !== undefined && { consecutiveFailures, nextRetryAt }),
  }
}
