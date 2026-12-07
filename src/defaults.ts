/**
 * Code defaults for every feature flag. Boolean flags are also
 * declared in the manifest `feature_flags` array; non-boolean flags (numbers,
 * lists) are not manifest-declarable and live only here.
 */
export const FEATURE_FLAG_DEFAULTS = {
  max_orgs_per_project: 1,
  enabled_event_types: ["Account", "Contact", "Opportunity", "Lead"] as const,
  outbound_api_rate_limit_per_minute: 60,
  soql_passthrough_enabled: true,
  soql_max_records_per_query: 2000,
  backfill_max_records_per_object: 5000,
  transparency_anchor_emit_enabled: false,
  custody_mode_mandatory: false,
  mc_outbound_threshold_opportunity_closed_won: false,
  mc_outbound_threshold_bulk_updates_per_hour: 100,
  derived_event_emission_enabled: true,
  sandbox_mode_default: false,
} as const;
