/**
 * Hourly SOQL telemetry rollup — spec section 9 "audit-vs-telemetry discipline".
 *
 * Per-call SOQL emission would saturate the audit ledger on busy orgs; spec
 * mandates aggregation into hourly soql_query.executed buckets. The runtime
 * accumulates per-hour counts in salesforce_soql_query_hourly + invokes
 * rollupTick() on a periodic schedule (default once per hour, just after the
 * hour boundary). The tick flushes all unflushed buckets to audit then marks
 * them as flushed.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import { SALESFORCE_AUDIT_EVENT, emitAudit } from "./audit.ts";

export type HourlyBucket = {
  salesforceOrgId: string;
  hourBucket: string;       // ISO timestamp truncated to hour
  queryCount: number;
  totalRecords: number;
};

export type RollupTickResult = {
  flushed_buckets: number;
  total_queries: number;
  total_records: number;
};

/** Truncate a Date (or ms epoch) to the start of its hour as an ISO string. */
export function truncateToHour(ms: number): string {
  const d = new Date(ms);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

/**
 * Compose a rollup tick result by emitting one audit event per supplied bucket.
 * Caller provides the unflushed buckets read from salesforce_soql_query_hourly
 * + receives the flushed bucket identifiers to mark in the same transaction.
 */
export async function flushHourlyBuckets(
  buckets: readonly HourlyBucket[],
  k9o: ExtensionClient,
): Promise<RollupTickResult> {
  let totalQueries = 0;
  let totalRecords = 0;

  for (const b of buckets) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SOQL_QUERY_EXECUTED, {
      salesforce_org_id: b.salesforceOrgId,
      hour_bucket: b.hourBucket,
      query_count: b.queryCount,
      total_records: b.totalRecords,
      rollup: true,
    });
    totalQueries += b.queryCount;
    totalRecords += b.totalRecords;
  }

  return {
    flushed_buckets: buckets.length,
    total_queries: totalQueries,
    total_records: totalRecords,
  };
}
