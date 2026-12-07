/**
 * Audit event emission.
 *
 * 11 event types covering install lifecycle, webhook verification, outbound API
 * MC envelope, derived high-value events, token rotation, and sync backfill.
 * Per-record CDC materialisation + per-SOQL telemetry are EXCLUDED from the
 * audit ledger (covered by `documents.write` substrate + aggregated rollup).
 */

import type { ExtensionClient } from "@k9o/extension-runtime";

export const SALESFORCE_AUDIT_EVENT = {
  INSTALL_COMPLETED: "extension.salesforce.install.completed",
  INSTALL_REFRESHED: "extension.salesforce.install.refreshed",
  INSTALL_REMOVED: "extension.salesforce.install.removed",
  WEBHOOK_SIGNATURE_VALID: "extension.salesforce.webhook.signature_valid",
  WEBHOOK_SIGNATURE_INVALID: "extension.salesforce.webhook.signature_invalid",
  OUTBOUND_API_PROPOSED: "extension.salesforce.outbound_api.proposed",
  OUTBOUND_API_APPLIED: "extension.salesforce.outbound_api.applied",
  OUTBOUND_API_REJECTED: "extension.salesforce.outbound_api.rejected",
  OUTBOUND_API_FAILED: "extension.salesforce.outbound_api.failed",
  SOQL_QUERY_EXECUTED: "extension.salesforce.soql_query.executed",
  OPPORTUNITY_STAGE_CHANGED: "extension.salesforce.opportunity.stage_changed",
  OPPORTUNITY_CLOSED_WON: "extension.salesforce.opportunity.closed_won",
  OPPORTUNITY_CLOSED_LOST: "extension.salesforce.opportunity.closed_lost",
  LEAD_CONVERTED: "extension.salesforce.lead.converted",
  TOKEN_ROTATED: "extension.salesforce.token.rotated",
  TOKEN_EXPIRED: "extension.salesforce.token.expired",
  SYNC_BACKFILL_STARTED: "extension.salesforce.sync.backfill_started",
  SYNC_BACKFILL_COMPLETED: "extension.salesforce.sync.backfill_completed",
  SYNC_CURSOR_REFUSED: "extension.salesforce.sync.cursor_refused",
  SYNC_BACKFILL_FAILED: "extension.salesforce.sync.backfill_failed",
} as const;

export type SalesforceAuditEventType =
  (typeof SALESFORCE_AUDIT_EVENT)[keyof typeof SALESFORCE_AUDIT_EVENT];

export async function emitAudit(
  k9o: ExtensionClient,
  eventType: SalesforceAuditEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  await k9o.audit.emit(eventType, payload);
}

import type { DerivedEvent } from "./events.ts";

/** Map a DerivedEvent to its corresponding audit event type. */
export function derivedEventToAuditType(d: DerivedEvent): SalesforceAuditEventType {
  switch (d.type) {
    case "opportunity.stage_changed": return SALESFORCE_AUDIT_EVENT.OPPORTUNITY_STAGE_CHANGED;
    case "opportunity.closed_won":    return SALESFORCE_AUDIT_EVENT.OPPORTUNITY_CLOSED_WON;
    case "opportunity.closed_lost":   return SALESFORCE_AUDIT_EVENT.OPPORTUNITY_CLOSED_LOST;
    case "lead.converted":            return SALESFORCE_AUDIT_EVENT.LEAD_CONVERTED;
  }
}
