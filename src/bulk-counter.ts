/**
 * Per-org bulk-update sliding-hour counter — spec section 14
 * (mc_outbound_threshold_bulk_updates_per_hour).
 *
 * MC.ts policyForBulkRate consumes a `bulkUpdatesThisHour` count; this module
 * defines the read + increment helpers the runtime composes against the
 * salesforce_bulk_update_counter table.
 *
 * Sliding-hour semantics: a single 60-minute rolling window. The
 * window-aligned count is the sum of two hour-buckets weighted by their
 * intersection with the window, but we use a simpler "current + prior"
 * approximation: max(current_hour, current_hour + prior_hour * fraction).
 */

import { truncateToHour } from "./rollup.ts";

/** Hour-bucket row read by the runtime from salesforce_bulk_update_counter. */
export type BulkBucketRow = {
  hourBucket: string;     // ISO timestamp truncated to hour
  updateCount: number;
};

/**
 * Compute the sliding-60-min bulk-update count given the current + most-recent
 * prior hour buckets. The current bucket contributes 100% of its count; the
 * prior bucket contributes the fraction of the prior hour still within the
 * 60-min window from `now`.
 */
export function slidingHourCount(
  buckets: readonly BulkBucketRow[],
  nowMs: number,
): number {
  const currentHourIso = truncateToHour(nowMs);
  const current = buckets.find((b) => b.hourBucket === currentHourIso);
  const prior = buckets
    .filter((b) => b.hourBucket < currentHourIso)
    .sort((a, b) => b.hourBucket.localeCompare(a.hourBucket))[0];

  const currentCount = current?.updateCount ?? 0;
  if (!prior) return currentCount;

  const currentBucketStartMs = Date.parse(currentHourIso);
  const minutesIntoHour = (nowMs - currentBucketStartMs) / 60000;
  const priorFraction = Math.max(0, Math.min(1, (60 - minutesIntoHour) / 60));
  return currentCount + Math.floor(prior.updateCount * priorFraction);
}

/** The bucket-key to increment when a bulk update happens at `nowMs`. */
export function incrementBucket(nowMs: number): string {
  return truncateToHour(nowMs);
}
