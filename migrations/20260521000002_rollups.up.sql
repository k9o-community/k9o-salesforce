-- k9o-salesforce — SOQL hourly rollup + bulk-update per-hour counter.

-- Hourly SOQL telemetry aggregation per spec section 9 "aggregated per hour
-- into soql_query.executed rollup". Increments via runtime counter
-- writes; flushed to extension.salesforce.soql_query.executed audit event
-- by the rollup tick.
CREATE TABLE salesforce_soql_query_hourly (
  salesforce_org_id     TEXT NOT NULL,
  hour_bucket           TIMESTAMPTZ NOT NULL,   -- truncated to hour
  query_count           BIGINT NOT NULL DEFAULT 0,
  total_records         BIGINT NOT NULL DEFAULT 0,
  flushed_at            TIMESTAMPTZ,            -- null until rollup tick flushes
  PRIMARY KEY (salesforce_org_id, hour_bucket)
);

CREATE INDEX salesforce_soql_query_hourly_unflushed
  ON salesforce_soql_query_hourly (hour_bucket)
  WHERE flushed_at IS NULL;

-- Per-org bulk-update counter for mc_outbound_threshold_bulk_updates_per_hour
-- gating. Sliding-hour buckets evaluated by mc.ts.
CREATE TABLE salesforce_bulk_update_counter (
  salesforce_org_id     TEXT NOT NULL,
  hour_bucket           TIMESTAMPTZ NOT NULL,
  update_count          BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (salesforce_org_id, hour_bucket)
);

CREATE INDEX salesforce_bulk_update_counter_recent
  ON salesforce_bulk_update_counter (salesforce_org_id, hour_bucket DESC);
