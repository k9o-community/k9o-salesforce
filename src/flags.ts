/**
 * Feature-flag enforcement.
 *
 * Extension code reads flags through the helpers below only — never tier names
 * Code defaults live in src/defaults.ts (FEATURE_FLAG_DEFAULTS); boolean flags are also declared in the manifest `feature_flags`; runtime supplies
 * the per-install resolved flag set via the `flags` payload field on each
 * trigger invocation.
 */

import { FEATURE_FLAG_DEFAULTS } from "./defaults.ts";

export type SalesforceFlags = {
  max_orgs_per_project?: number;                            // -1 unlimited; default 1
  enabled_event_types?: readonly string[];                  // default ["Account","Contact","Opportunity","Lead"]
  outbound_api_rate_limit_per_minute?: number;              // -1 disabled; default 60
  soql_passthrough_enabled?: boolean;                       // default true
  soql_max_records_per_query?: number;                      // -1 Salesforce-cap; default 2000
  backfill_max_records_per_object?: number;                 // -1 no-cap; default 5000
  transparency_anchor_emit_enabled?: boolean;               // default false
  custody_mode_mandatory?: boolean;                         // default false
  mc_outbound_threshold_opportunity_closed_won?: boolean;   // default false
  mc_outbound_threshold_bulk_updates_per_hour?: number;     // default 100
  derived_event_emission_enabled?: boolean;                 // default true
  sandbox_mode_default?: boolean;                           // default false
};


const ENTITY_TO_CHANNEL_MAP: Record<string, string> = {
  Account: "/data/AccountChangeEvent",
  Contact: "/data/ContactChangeEvent",
  Opportunity: "/data/OpportunityChangeEvent",
  Lead: "/data/LeadChangeEvent",
};

/**
 * Resolve whether a CometD channel is allowed by the `enabled_event_types`
 * flag. The flag carries entity names (e.g. "Account"); we translate to the
 * canonical CDC channel path for comparison.
 */
export function isChannelEnabled(channel: string, flags: SalesforceFlags): boolean {
  const enabled = flags.enabled_event_types ?? FEATURE_FLAG_DEFAULTS.enabled_event_types;
  const enabledChannels = new Set(enabled.map((entity) => ENTITY_TO_CHANNEL_MAP[entity] ?? entity));
  return enabledChannels.has(channel);
}

export function isSoqlPassthroughEnabled(flags: SalesforceFlags): boolean {
  return flags.soql_passthrough_enabled ?? FEATURE_FLAG_DEFAULTS.soql_passthrough_enabled;
}

export function isDerivedEmissionEnabled(flags: SalesforceFlags): boolean {
  return flags.derived_event_emission_enabled ?? FEATURE_FLAG_DEFAULTS.derived_event_emission_enabled;
}

/**
 * Resolve the per-query records cap. Returns -1 if Salesforce-side default
 * (200/page) should apply with no extension-side cap.
 */
export function resolveSoqlMaxRecords(flags: SalesforceFlags): number {
  return flags.soql_max_records_per_query ?? FEATURE_FLAG_DEFAULTS.soql_max_records_per_query;
}

/**
 * Generic accessor: the resolved per-install value, else the code default.
 */
export function getFlag<K extends keyof typeof FEATURE_FLAG_DEFAULTS>(
  flags: SalesforceFlags,
  key: K,
): NonNullable<SalesforceFlags[K]> | (typeof FEATURE_FLAG_DEFAULTS)[K] {
  return (flags[key] ?? FEATURE_FLAG_DEFAULTS[key]) as never;
}
