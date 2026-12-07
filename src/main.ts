/**
 * k9o-salesforce — extension entrypoint.
 *
 * Composes oauth + CometD subscriber + derived-event detection + audit-event
 * emission + SOQL passthrough into the install / runtime surface the K9O
 * runtime invokes.
 */

import { createExtensionClient, type ExtensionClient } from "@k9o/extension-runtime";
import {
  authorizationUrl,
  exchangeCode,
  refreshTokens,
  type Environment,
  type OAuthConfig,
  type OAuthTokens,
} from "./oauth.ts";
import {
  normaliseCometDEnvelope,
  extractAccountRow,
  extractContactRow,
  extractOpportunityRow,
  extractLeadRow,
  type NormalisedEvent,
} from "./webhook.ts";
import {
  assertNoReplayGap,
  advanceCursor,
  isDuplicate,
  isWellFormedCursor,
  parseEventReplayId,
  type CometDEnvelope,
  type SubscriptionCursor,
  type CdcChannel,
} from "./cometd.ts";
import { deriveEvents, type DerivedEvent, type EntitySnapshot } from "./events.ts";
import {
  SALESFORCE_AUDIT_EVENT,
  emitAudit,
  derivedEventToAuditType,
} from "./audit.ts";
import { executeSoql, fetchNextPage, type SoqlResult } from "./soql.ts";
import { SalesforceExtensionError, SALESFORCE_ERROR_CODE } from "./errors.ts";
import * as outbound from "./outbound.ts";
import {
  policyForOpportunityUpdate,
  policyForBulkRate,
  evaluateMc,
  type McGuardContext,
  type McDecision,
  type FeatureFlags,
} from "./mc.ts";
import type { BffTables } from "./bff.ts";
import { refreshIfExpiring, type RefreshOutcome } from "./tokens.ts";
import {
  backfillAll,
  backfillObject,
  type BackfillContext,
  type BackfillObject,
  type BackfillPageHandler,
  type BackfillSummary,
} from "./backfill.ts";
import {
  isChannelEnabled,
  isSoqlPassthroughEnabled,
  isDerivedEmissionEnabled,
  resolveSoqlMaxRecords,
  type SalesforceFlags,
} from "./flags.ts";

export type InstallStartPayload = {
  config: {
    SALESFORCE_OAUTH_CLIENT_ID: string;
    SALESFORCE_OAUTH_CLIENT_SECRET: string;
    SALESFORCE_OAUTH_REDIRECT_URI: string;
    SALESFORCE_ENVIRONMENT: Environment;
    SALESFORCE_OAUTH_SCOPES?: string[];
  };
  state: string;
};

export type InstallStartResult = { authorizationUrl: string };

export type InstallCompletePayload = { code: string; state: string };

export type CometDEventPayload = {
  envelope: CometDEnvelope;
  salesforce_org_id: string;
  prior_snapshot: EntitySnapshot | null;
  flags?: SalesforceFlags;
};

export type CometDEventResult = {
  accepted: boolean;
  reason?: string;
  event?: NormalisedEvent;
  derived?: readonly DerivedEvent[];
  cursor?: SubscriptionCursor;
};

export type SoqlRequestPayload = { soql: string; flags?: SalesforceFlags };

type InstallState = {
  oauthConfig: OAuthConfig;
  tokens: OAuthTokens | null;
  tokenCipher: { accessCt: string; refreshCt: string; keyId: string } | null;
};

let _state: InstallState | null = null;

export {
  normaliseCometDEnvelope,
  refreshTokens,
  executeSoql,
  fetchNextPage,
  SalesforceExtensionError,
  SALESFORCE_ERROR_CODE,
  SALESFORCE_AUDIT_EVENT,
  outbound,
  refreshIfExpiring,
  backfillAll,
  backfillObject,
  policyForOpportunityUpdate,
  policyForBulkRate,
  evaluateMc,
};
export type { McDecision, FeatureFlags, McGuardContext, BackfillSummary, BackfillObject, RefreshOutcome };

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

export async function installStart(
  payload: InstallStartPayload,
  _k9o: ExtensionClient = createExtensionClient(),
): Promise<InstallStartResult> {
  const {
    SALESFORCE_OAUTH_CLIENT_ID: clientId,
    SALESFORCE_OAUTH_CLIENT_SECRET: clientSecret,
    SALESFORCE_OAUTH_REDIRECT_URI: redirectUri,
    SALESFORCE_ENVIRONMENT: environment,
    SALESFORCE_OAUTH_SCOPES: scopes,
  } = payload.config;

  if (!clientId) throw new Error("SALESFORCE_OAUTH_CLIENT_ID is required.");
  if (!clientSecret) throw new Error("SALESFORCE_OAUTH_CLIENT_SECRET is required.");
  if (!redirectUri) throw new Error("SALESFORCE_OAUTH_REDIRECT_URI is required.");
  if (environment !== "production" && environment !== "sandbox") {
    throw new Error("SALESFORCE_ENVIRONMENT must be 'production' or 'sandbox'.");
  }
  if (!payload.state) throw new Error("OAuth state parameter is required.");
  try { new URL(redirectUri); } catch {
    throw new Error(`SALESFORCE_OAUTH_REDIRECT_URI is not a valid URL: ${redirectUri}`);
  }

  const oauthConfig: OAuthConfig = {
    clientId,
    clientSecret,
    redirectUri,
    environment,
    ...(scopes && scopes.length > 0 ? { scopes } : {}),
  };

  _state = { oauthConfig, tokens: null, tokenCipher: null };

  return { authorizationUrl: authorizationUrl(oauthConfig, payload.state) };
}

export async function installComplete(
  payload: InstallCompletePayload,
  k9o: ExtensionClient = createExtensionClient(),
): Promise<{ installed: true; instanceUrl: string; salesforce_org_id: string }> {
  if (!_state) throw new Error("k9o-salesforce: installStart must be called first.");
  const tokens = await exchangeCode(_state.oauthConfig, payload.code, k9o);

  const [{ data: accessEnc }, { data: refreshEnc }] = await Promise.all([
    k9o.kibo.encrypt(tokens.accessToken, "salesforce-access-token"),
    k9o.kibo.encrypt(tokens.refreshToken || "", "salesforce-refresh-token"),
  ]);

  _state.tokens = tokens;
  _state.tokenCipher = {
    accessCt: accessEnc.ciphertext,
    refreshCt: refreshEnc.ciphertext,
    keyId: accessEnc.keyId,
  };

  await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.INSTALL_COMPLETED, {
    instance_url: tokens.instanceUrl,
    environment: _state.oauthConfig.environment,
  });

  return {
    installed: true,
    instanceUrl: tokens.instanceUrl,
    salesforce_org_id: extractOrgIdFromIdentityUrl(tokens.identityUrl ?? ""),
  };
}

/** Rename an audit detail object's camelCase keys to snake_case at the emit boundary. */
function snakeKeys(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]),
  );
}

export async function uninstall(k9o: ExtensionClient = createExtensionClient()): Promise<void> {
  _state = null;
  await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.INSTALL_REMOVED, {});
}

function extractOrgIdFromIdentityUrl(identityUrl: string): string {
  const m = identityUrl.match(/\/id\/([^/]+)\/[^/]+$/);
  return m?.[1] ?? "";
}

// ---------------------------------------------------------------------------
// CometD Platform Event / CDC event handler
// ---------------------------------------------------------------------------

/**
 * Reads the stored cursor for (org, channel) from `salesforce_subscription_cursors`.
 * Returns undefined when no row exists (first event). Throws when the read fails.
 */
async function readStoredCursor(
  k9o: ExtensionClient,
  salesforceOrgId: string,
  channel: string,
): Promise<SubscriptionCursor | undefined> {
  const tables = k9o.tables as unknown as BffTables;
  const res = await tables.query(
    "salesforce_subscription_cursors",
    { salesforce_org_id: salesforceOrgId, channel },
    { select: ["salesforce_org_id", "channel", "last_replay_id"], limit: 1 },
  );
  const row = res.rows[0];
  if (row === undefined) return undefined;
  return {
    salesforce_org_id: salesforceOrgId,
    channel: channel as SubscriptionCursor["channel"],
    // int8 arrives as a decimal string; kept as read, validated by isWellFormedCursor.
    last_replay_id: row["last_replay_id"] as SubscriptionCursor["last_replay_id"],
  };
}

/**
 * Process one CometD envelope: replay-gap detection, dedup, normalisation,
 * derived-event derivation, audit emission. Materialisation to entity tables
 * is performed by the runtime via the returned entity rows.
 */
export async function handleCometDEvent(
  payload: CometDEventPayload,
  k9o: ExtensionClient = createExtensionClient(),
): Promise<CometDEventResult> {
  if (!_state) return { accepted: false, reason: "extension not installed" };

  const { envelope, salesforce_org_id: salesforceOrgId, prior_snapshot: priorSnapshot, flags = {} } = payload;

  if (typeof salesforceOrgId !== "string" || salesforceOrgId === "") {
    return { accepted: false, reason: "missing_salesforce_org_id" };
  }
  // The cursor is authoritative only from this extension's own table. A `cursor` field in the
  // invocation payload is ignored, so a caller cannot switch duplicate detection off by omitting it.
  // A failed read refuses the event (fail closed).
  let cursor: SubscriptionCursor | undefined;
  try {
    cursor = await readStoredCursor(k9o, salesforceOrgId, envelope.channel);
  } catch {
    return { accepted: false, reason: "cursor_read_failed" };
  }
  // A stored cursor with a non-numeric last_replay_id would switch duplicate
  // detection off (`x <= undefined` is false). Refuse and audit instead.
  if (cursor !== undefined && !isWellFormedCursor(cursor)) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SYNC_CURSOR_REFUSED, {
      salesforce_org_id: salesforceOrgId, channel: envelope.channel, reason: "malformed_cursor",
    });
    return { accepted: false, reason: "malformed_cursor" };
  }

  // The event's own replayId must be a non-negative integer (number or canonical string); the
  // dedup comparison is BigInt and cannot run on anything else.
  if (parseEventReplayId(envelope.data.event.replayId) === undefined) {
    return { accepted: false, reason: "malformed_replay_id", ...(cursor !== undefined ? { cursor } : {}) };
  }

  if (!isChannelEnabled(envelope.channel, flags)) {
    return { accepted: false, reason: "channel_disabled_by_enabled_event_types_flag", ...(cursor !== undefined ? { cursor } : {}) };
  }

  try {
    assertNoReplayGap(envelope);
  } catch (err) {
    if (err instanceof SalesforceExtensionError && err.code === SALESFORCE_ERROR_CODE.PLATFORM_EVENT_REPLAY_GAP) {
      await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SYNC_BACKFILL_STARTED, {
        salesforce_org_id: salesforceOrgId, channel: envelope.channel, reason: "replay_gap",
      });
    }
    throw err;
  }

  if (cursor !== undefined && isDuplicate(cursor, envelope)) {
    return { accepted: false, reason: "duplicate replayId", cursor };
  }

  const event = normaliseCometDEnvelope(envelope, salesforceOrgId);
  const derived = isDerivedEmissionEnabled(flags)
    ? deriveEvents(envelope, priorSnapshot, salesforceOrgId)
    : [];
  const advanced = cursor !== undefined
    ? advanceCursor(cursor, envelope)
    : { salesforce_org_id: salesforceOrgId, channel: envelope.channel as SubscriptionCursor["channel"], last_replay_id: String(envelope.data.event.replayId) };

  for (const d of derived) {
    await emitAudit(k9o, derivedEventToAuditType(d), {
      salesforce_org_id: d.salesforce_org_id,
      record_id: d.record_id,
      channel: d.channel,
      replay_id: d.replay_id,
      ...snakeKeys(d.data),
    });
  }

  return { accepted: true, event, derived, cursor: advanced };
}

/**
 * Extract entity rows for a normalised event. Sparse output: only the row
 * matching event.object_type is populated.
 */
export function processEvent(event: NormalisedEvent): {
  raw_row: NormalisedEvent;
  account_row: ReturnType<typeof extractAccountRow>;
  contact_row: ReturnType<typeof extractContactRow>;
  opportunity_row: ReturnType<typeof extractOpportunityRow>;
  lead_row: ReturnType<typeof extractLeadRow>;
} {
  return {
    raw_row: event,
    account_row: extractAccountRow(event),
    contact_row: extractContactRow(event),
    opportunity_row: extractOpportunityRow(event),
    lead_row: extractLeadRow(event),
  };
}

// ---------------------------------------------------------------------------
// SOQL passthrough
// ---------------------------------------------------------------------------

export async function runSoqlQuery(
  payload: SoqlRequestPayload,
  k9o: ExtensionClient = createExtensionClient(),
): Promise<SoqlResult & { truncated_by_flag?: boolean }> {
  if (!_state) throw new Error("k9o-salesforce: installStart must be called first.");
  if (!_state.tokens) throw new Error("k9o-salesforce: installComplete must be called before SOQL queries.");

  const flags = payload.flags ?? {};
  if (!isSoqlPassthroughEnabled(flags)) {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.FEATURE_DISABLED,
      "SOQL passthrough is disabled by feature flag soql_passthrough_enabled=false",
    );
  }

  const result = await executeSoql(
    { instanceUrl: _state.tokens.instanceUrl, accessToken: _state.tokens.accessToken, soql: payload.soql },
    k9o,
  );

  const cap = resolveSoqlMaxRecords(flags);
  let truncatedByFlag = false;
  let records = result.records;
  if (cap > 0 && records.length > cap) {
    records = records.slice(0, cap);
    truncatedByFlag = true;
  }

  await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SOQL_QUERY_EXECUTED, {
    total_size: result.total_size,
    done: result.done,
    cap,
    truncated_by_flag: truncatedByFlag,
  });

  return { ...result, records, ...(truncatedByFlag ? { truncated_by_flag: true } : {}) };
}

// ---------------------------------------------------------------------------
// Monitor hook
// ---------------------------------------------------------------------------

export type MonitorHealthResult = {
  healthy: boolean;
  message?: string;
  details?: Record<string, unknown>;
};

/**
 * monitorHealth — platform-cadenced liveness check handler (GET /hooks/monitor).
 *
 * Returns healthy:true when the extension is installed + tokens are present.
 * Returns healthy:false when not installed (no _state); platform flags extension
 * degraded after 3 consecutive failures.
 */
export function monitorHealth(): MonitorHealthResult {
  if (!_state) {
    return { healthy: false, message: "extension not installed" };
  }
  const hasTokens = _state.tokenCipher !== null;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const tokenExpiresAt = _state.tokens?.expiresAt ?? 0;
  const tokenExpired = hasTokens && tokenExpiresAt > 0 && tokenExpiresAt <= nowSeconds;
  if (tokenExpired) {
    return {
      healthy: false,
      message: "access token expired; awaiting tokenRefreshTick",
      details: { tokens_present: hasTokens, expires_at: tokenExpiresAt },
    };
  }
  return {
    healthy: true,
    message: hasTokens
      ? "salesforce integration operational"
      : "installed — awaiting OAuth completion",
    details: {
      tokens_present: hasTokens,
      instance_url: _state.tokens?.instanceUrl ?? null,
      environment: _state.oauthConfig.environment,
    },
  };
}

// ---------------------------------------------------------------------------
// Outbound mutation with MC gating
// ---------------------------------------------------------------------------

export type OpportunityUpdateMcPayload = {
  input: outbound.OpportunityUpdateInput;
  flags: FeatureFlags;
  bulk_updates_this_hour: number;
};

export type OpportunityUpdateMcResult =
  | { applied: true }
  | { applied: false; pending: true; pending_id: string; estimated_resolution_at: string | null }
  | { applied: false; rejected: true; reason: string };

export async function updateOpportunityWithMc(
  payload: OpportunityUpdateMcPayload,
  k9o: ExtensionClient = createExtensionClient(),
): Promise<OpportunityUpdateMcResult> {
  const bulk = payload.bulk_updates_this_hour;
  if (typeof bulk !== "number" || !Number.isFinite(bulk) || bulk < 0) {
    throw new Error("k9o-salesforce: bulk_updates_this_hour is required and must be a non-negative number.");
  }
  if (!_state?.tokens) {
    throw new Error("k9o-salesforce: installComplete required before outbound mutation.");
  }
  const ctx = {
    instanceUrl: _state.tokens.instanceUrl,
    accessToken: _state.tokens.accessToken,
  };
  const guard: McGuardContext = {
    flags: payload.flags,
    bulkUpdatesThisHour: payload.bulk_updates_this_hour,
    salesforceOrgId: extractOrgIdFromIdentityUrl(_state.tokens.identityUrl ?? ""),
  };
  const policyId = policyForOpportunityUpdate(payload.input.stage_name, guard);

  if (policyId) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.OUTBOUND_API_PROPOSED, {
      sobject: "Opportunity", action: "update",
      opportunity_id: payload.input.opportunity_id,
      stage_name: payload.input.stage_name,
      policy_id: policyId,
    });
    const decision: McDecision = await evaluateMc(k9o, policyId, {
      opportunityId: payload.input.opportunity_id,
      stageName: payload.input.stage_name,
      amount: payload.input.amount,
    });
    if (decision.applied !== true) {
      const eventType = "rejected" in decision
        ? SALESFORCE_AUDIT_EVENT.OUTBOUND_API_REJECTED
        : SALESFORCE_AUDIT_EVENT.OUTBOUND_API_PROPOSED;
      await emitAudit(k9o, eventType, {
        sobject: "Opportunity", action: "update",
        opportunity_id: payload.input.opportunity_id,
        ..."rejected" in decision ? { reason: decision.reason } : { pending_id: decision.pending_id },
      });
      return decision;
    }
  }

  try {
    await outbound.opportunities.update(ctx, payload.input, k9o);
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.OUTBOUND_API_APPLIED, {
      sobject: "Opportunity", action: "update",
      opportunity_id: payload.input.opportunity_id,
      stage_name: payload.input.stage_name,
    });
    return { applied: true };
  } catch (err) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.OUTBOUND_API_FAILED, {
      sobject: "Opportunity", action: "update",
      opportunity_id: payload.input.opportunity_id,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Token refresh tick
// ---------------------------------------------------------------------------

export async function tokenRefreshTick(
  k9o: ExtensionClient = createExtensionClient(),
): Promise<RefreshOutcome> {
  if (!_state?.tokens) {
    return { refreshed: false, reason: "still_valid" };
  }
  const outcome = await refreshIfExpiring(_state.oauthConfig, _state.tokens, k9o);
  if (outcome.refreshed) {
    _state.tokens = outcome.tokens;
    const [{ data: accessEnc }, { data: refreshEnc }] = await Promise.all([
      k9o.kibo.encrypt(outcome.tokens.accessToken, "salesforce-access-token"),
      k9o.kibo.encrypt(outcome.tokens.refreshToken || "", "salesforce-refresh-token"),
    ]);
    _state.tokenCipher = {
      accessCt: accessEnc.ciphertext,
      refreshCt: refreshEnc.ciphertext,
      keyId: accessEnc.keyId,
    };
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Backfill tick
// ---------------------------------------------------------------------------

export type BackfillTickPayload = {
  max_records_per_object?: number;
  onPage: BackfillPageHandler;
};

export async function backfillTick(
  payload: BackfillTickPayload,
  k9o: ExtensionClient = createExtensionClient(),
): Promise<readonly BackfillSummary[]> {
  if (!_state?.tokens) {
    throw new Error("k9o-salesforce: installComplete required before backfill.");
  }
  const ctx: BackfillContext = {
    instanceUrl: _state.tokens.instanceUrl,
    accessToken: _state.tokens.accessToken,
    salesforceOrgId: extractOrgIdFromIdentityUrl(_state.tokens.identityUrl ?? ""),
    maxRecordsPerObject: payload.max_records_per_object ?? 5000,
  };
  return backfillAll(ctx, payload.onPage, k9o);
}
