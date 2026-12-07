/**
 * k9o-salesforce — Salesforce OAuth + SOQL + Webhooks bidirectional connector.
 *
 * Pattern B (Anchor-class): OAuth 2.0 Web Server Flow against login.salesforce.com
 * (or test.salesforce.com for sandbox installs) + webhook receiver with
 * HMAC-SHA256 signature verification (operator-configured in Apex/Flow callout)
 * + bidirectional sync of Account / Contact / Opportunity / Lead to project
 * tables. WASM runtime.
 *
 * Auth note: Salesforce uses login.salesforce.com (production) OR
 * test.salesforce.com (sandboxes). After authorization, Salesforce returns an
 * `instance_url` per-org (e.g. `https://acme.my.salesforce.com`) which is the
 * base for all subsequent REST + SOQL calls. The extension persists this URL
 * with the encrypted tokens.
 *
 * Webhook note: Salesforce has no built-in webhook signing. The operator
 * configures HMAC-SHA256 signing in their Apex trigger / Flow HTTP callout
 * using a shared secret (k9o-side `salesforce-webhook-secret`). The webhook
 * receiver verifies `X-K9O-Signature: sha256=<hex>` over the raw body.
 *
 * Surfaces:
 *   - Runtime API `/api/k9o-salesforce` — install / OAuth callback / webhook /
 *     SOQL query passthrough.
 *   - Background logic (WASM) — token refresh scheduler + SOQL backfill sync.
 *
 * Schema (k9o_<proj_id>_ext_salesforce):
 *   - salesforce_events: raw inbound webhook event ledger
 *   - salesforce_accounts: materialised Account entity
 *   - salesforce_contacts: materialised Contact entity
 *   - salesforce_opportunities: materialised Opportunity entity
 *   - salesforce_leads: materialised Lead entity
 *   - salesforce_sync_state: per-org cursor + instance_url + token expiry
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

/**
 * FeatureFlagDeclaration. Only boolean defaults are supported; non-boolean flags
 * (number / string[]) are not declared. Local typed-intersect bridges
 * until SDK substrate propagates `feature_flags` onto the base `Manifest` type.
 */
type FeatureFlagDeclaration = {
  readonly key: string;
  readonly default: boolean;
  readonly description: string;
  readonly scope: "project" | "extension" | "runtime";
};

/**
 * Salesforce-specific manifest type augments the base `Manifest` with:
 *   - `feature_flags`: the declared feature flags
 *   - `hooks.monitor`: the health monitor hook, ahead of the SDK type
 */
/**
 * The platform fixes the runtime API mount, so the manifest declares no `prefix`; the installed SDK type still lists it
 * as required, so this bridge makes it optional until the SDK type drops it.
 */
type SurfacesWithoutPrefix = Omit<Manifest["surfaces"], "runtime_api"> & {
  readonly runtime_api?: Omit<NonNullable<Manifest["surfaces"]["runtime_api"]>, "prefix"> & { readonly prefix?: never };
};

type SalesforceManifest = Omit<Manifest, "hooks" | "surfaces"> & {
  readonly surfaces: SurfacesWithoutPrefix;
  readonly hooks?: NonNullable<Manifest["hooks"]> & {
    readonly monitor?: { readonly url: string };
  };
  readonly feature_flags?: readonly FeatureFlagDeclaration[];
};

export const manifest: SalesforceManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "salesforce",
  name: "Salesforce",
  version: "1.0.12",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Read-only Salesforce sync page for the Console: record counts and change-channel state for one org, read from this extension's tables. It serves one status route; it makes no Salesforce call.",
  permissions: [
    // No documents, collections, attributes or webhooks grants. The extension's function calls none of them; a webhook subscription needs a declared verification scheme and a handler first.
    // Read: the Console's sync-status route counts this extension's own rows.
    { domain: "tables", action: "read", qualifier: "_self" },
    { domain: "tables", action: "schema", qualifier: "_self" },
  ],
  external_endpoints: [
    {
      method: "GET",
      path: "/sync/status",
      auth: "operator-jwt",
      min_role: "PROJECT_VIEWER",
      description: "Connection and sync state of one connected Salesforce org for the Console page: record counts, change channels. Makes no Salesforce call.",
    },
  ],
  surfaces: {
    // The Console frames one page (`bun run build:iframe` -> static/iframe/console/) at the sync-state route. The Console owns connect and install.
    console: {
      routes: ["/extensions-admin/salesforce/orgs/:org_id/state"],
      // Required by the SDK's ConsoleSurface type, as in the Stripe extension; the Console loads iframe_path, not this file.
      bundle: "./dist/console.js",
      iframe_path: "iframe/console/index.html",
    },
    // `function` names the sandbox function that serves the Console's BFF route (`GET /sync/status`).
    runtime_api: { spec: "./openapi.yaml", function: "host" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "host",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "function/main.ts",
          description: "Serves the Console's read-only sync-status route; reads salesforce_* tables, calls no Salesforce API.",
        },
      ],
    },
  },
  // NO `webhookIngress` HERE ON PURPOSE. The CometD ingress
  // (`salesforce-cometd`) is declared in the same change that adds the gateway
  // CometD bridge: 4 camelCase entries, one `channel` each (/data/AccountChangeEvent,
  // ContactChangeEvent, OpportunityChangeEvent, LeadChangeEvent), plus the `requires[]`
  // OAuth credential: the token, the channel field and the delivery path are added
  // together. Declared earlier, the gateway either silently DROPS it (the retired snake_case
  // `webhook_ingress` key, which is what v1.0.3 shipped: measured 0 entries kept on origin/dev)
  // or REJECTS the whole manifest (`salesforce-cometd` is not yet in its scheme union), so an
  // early declaration is either invisible or blocks install. test/main.test.ts pins the absence.
  schema: {
    tables: [
      "salesforce_events",
      "salesforce_accounts",
      "salesforce_contacts",
      "salesforce_opportunities",
      "salesforce_leads",
      "salesforce_sync_state",
      "salesforce_subscription_cursors", // migration 20260521000001_cometd
    ],
    migrations: "./migrations/",
  },
  // Personal data, one entry per table. Nothing in the packaged function writes these tables: the
  // Console status route only reads them. A `contact` subject is its email column.
  personal_data: [
    {
      table: "salesforce_contacts",
      subject_kind: "contact",
      subject_column: "email",
      columns: [
        { name: "email", class: "contact" },
        { name: "phone", class: "contact" },
        { name: "first_name", class: "identifier" },
        { name: "last_name", class: "identifier" },
        { name: "title", class: "content" },
        { name: "owner_id", class: "identifier" },
        { name: "record_id", class: "identifier" },
      ],
    },
    {
      table: "salesforce_leads",
      subject_kind: "contact",
      subject_column: "email",
      columns: [
        { name: "email", class: "contact" },
        { name: "first_name", class: "identifier" },
        { name: "last_name", class: "identifier" },
        { name: "company", class: "content" },
        { name: "owner_id", class: "identifier" },
        { name: "record_id", class: "identifier" },
      ],
    },
    // Organisation and deal records: no column names a person (owner_id is a Salesforce staff user id).
    { table: "salesforce_accounts", no_personal_data: true },
    { table: "salesforce_opportunities", no_personal_data: true },
    // Ids, type, action and times only: the raw change-event body is not stored.
    { table: "salesforce_events", no_personal_data: true },
    { table: "salesforce_sync_state", no_personal_data: true },
    { table: "salesforce_subscription_cursors", no_personal_data: true },
  ],
  attribution: {
    built_by: "kilimanjaro",
  },
  listing: {
    tagline: "Read-only Salesforce sync status for the Console.",
    documentation_url: "https://github.com/k9o-community/k9o-salesforce/docs/",
    long_description: `**Read-only Salesforce sync status for the Console.** The extension gives the Console a page for one Salesforce org: counts of accounts, contacts, opportunities, leads and events, and the state of each change channel (events behind, last event, whether the last sync failed). The numbers come from tables in your project; the extension makes no call to Salesforce and holds no Salesforce credential.

It keeps the tables \`salesforce_events\`, \`salesforce_accounts\`, \`salesforce_contacts\`, \`salesforce_opportunities\`, \`salesforce_leads\`, \`salesforce_sync_state\` and \`salesforce_subscription_cursors\`, and serves one route, \`GET /sync/status\`. The route answers with one org's counts and channel state read from those tables, or not found when \`salesforce_sync_state\` has no row for the org.`,
    categories_secondary: ["crm", "sales", "enterprise"],
    keywords: ["salesforce", "crm", "sales", "sync", "enterprise"],
  } as Manifest["listing"] & {
    readonly appIconUrl?: string;
    readonly bannerUrl?: string;
    readonly previewUrls?: readonly string[];
  },
  // feature_flags: only boolean defaults are supported.
  // 6 of 12 spec flags are boolean and declared here; 6 non-boolean
  // flags (max_orgs_per_project / enabled_event_types / outbound_api_rate_limit_per_minute
  // / soql_max_records_per_query / backfill_max_records_per_object /
  // mc_outbound_threshold_bulk_updates_per_hour) are not declared:
  // the manifest has no non-boolean flag types. The 6 non-boolean flags are
  // NOT in the manifest (the gateway schema is closed); their defaults live in
  // FEATURE_FLAG_DEFAULTS (src/defaults.ts); helpers live in src/flags.ts.
  feature_flags: [
    {
      key: "soql_passthrough_enabled",
      default: true,
      description: "SOQL query availability. Declared; the status route does not read this flag.",
      scope: "project",
    },
    {
      key: "transparency_anchor_emit_enabled",
      default: false,
      description: "Transparency anchor inclusion. Declared; the status route does not read this flag.",
      scope: "project",
    },
    {
      key: "custody_mode_mandatory",
      default: false,
      description: "Token custody mode. Declared; the status route does not read this flag.",
      scope: "extension",
    },
    {
      key: "mc_outbound_threshold_opportunity_closed_won",
      default: false,
      description: "Approval of closed-won opportunity updates. Declared; the status route does not read this flag.",
      scope: "project",
    },
    {
      key: "derived_event_emission_enabled",
      default: true,
      description: "Derived opportunity and lead events. Declared; the status route does not read this flag.",
      scope: "extension",
    },
    {
      key: "sandbox_mode_default",
      default: false,
      description: "Default environment for new connections (production = false; sandbox = true). Declared; the status route does not read this flag.",
      scope: "project",
    },
  ],
};
