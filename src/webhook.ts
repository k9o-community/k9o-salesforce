/**
 * k9o-salesforce — CometD Platform Event / CDC envelope normaliser.
 *
 * Events arrive over the CometD subscriber path: the gateway-substrate subscriber bridge delivers parsed CometD
 * envelopes; verification is performed at handshake by the bridge; the
 * extension normalises payloads + extracts per-entity rows.
 */

import type { CometDEnvelope } from "./cometd.ts";
import { channelToObjectType } from "./cometd.ts";

export type SalesforceObjectType = "Account" | "Contact" | "Opportunity" | "Lead" | "unknown";

export type SalesforceAction =
  | "create" | "update" | "delete" | "undelete"
  | "stage_changed" | "closed_won" | "closed_lost" | "converted"
  | "unknown";

export type NormalisedEvent = {
  object_type: SalesforceObjectType;
  action: SalesforceAction;
  salesforce_org_id: string;
  record_id: string;
  record: Record<string, unknown>;
  replay_id: number | string;
  channel: string;
  change_type: string;
  commit_timestamp_ms: number;
  received_at_ms: number;
};

export function normaliseCometDEnvelope(env: CometDEnvelope, salesforceOrgId: string): NormalisedEvent {
  const header = env.data.payload.ChangeEventHeader;
  const objectType = channelToObjectType(env.channel) as SalesforceObjectType;
  const action = cdcChangeTypeToAction(header.changeType);

  return {
    object_type: objectType,
    action,
    salesforce_org_id: salesforceOrgId,
    record_id: header.recordIds[0] ?? "",
    record: stripHeader(env.data.payload),
    replay_id: env.data.event.replayId,
    channel: env.channel,
    change_type: header.changeType,
    commit_timestamp_ms: header.commitTimestamp,
    received_at_ms: Date.now(),
  };
}

function cdcChangeTypeToAction(t: string): SalesforceAction {
  switch (t) {
    case "CREATE": return "create";
    case "UPDATE": return "update";
    case "DELETE": return "delete";
    case "UNDELETE": return "undelete";
    default: return "unknown";
  }
}

function stripHeader(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(payload)) {
    if (k !== "ChangeEventHeader") out[k] = payload[k];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entity extractors — read normalised CometD-derived payloads.
// ---------------------------------------------------------------------------

export type AccountRow = {
  salesforce_org_id: string;
  record_id: string;
  name: string;
  industry: string;
  type: string;
  annual_revenue: number;
  website: string;
  owner_id: string;
  last_event_at_ms: number;
};

export function extractAccountRow(event: NormalisedEvent): AccountRow | null {
  if (event.object_type !== "Account") return null;
  const r = event.record;
  return {
    salesforce_org_id: event.salesforce_org_id,
    record_id: event.record_id,
    name: String(r["Name"] ?? ""),
    industry: String(r["Industry"] ?? ""),
    type: String(r["Type"] ?? ""),
    annual_revenue: Number(r["AnnualRevenue"] ?? 0),
    website: String(r["Website"] ?? ""),
    owner_id: String(r["OwnerId"] ?? ""),
    last_event_at_ms: event.received_at_ms,
  };
}

export type ContactRow = {
  salesforce_org_id: string;
  record_id: string;
  account_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  title: string;
  owner_id: string;
  last_event_at_ms: number;
};

export function extractContactRow(event: NormalisedEvent): ContactRow | null {
  if (event.object_type !== "Contact") return null;
  const r = event.record;
  return {
    salesforce_org_id: event.salesforce_org_id,
    record_id: event.record_id,
    account_id: String(r["AccountId"] ?? ""),
    first_name: String(r["FirstName"] ?? ""),
    last_name: String(r["LastName"] ?? ""),
    email: String(r["Email"] ?? ""),
    phone: String(r["Phone"] ?? ""),
    title: String(r["Title"] ?? ""),
    owner_id: String(r["OwnerId"] ?? ""),
    last_event_at_ms: event.received_at_ms,
  };
}

export type OpportunityRow = {
  salesforce_org_id: string;
  record_id: string;
  account_id: string;
  name: string;
  stage_name: string;
  amount: number;
  probability: number;
  close_date: string;
  is_closed: boolean;
  is_won: boolean;
  owner_id: string;
  last_event_at_ms: number;
};

export function extractOpportunityRow(event: NormalisedEvent): OpportunityRow | null {
  if (event.object_type !== "Opportunity") return null;
  const r = event.record;
  return {
    salesforce_org_id: event.salesforce_org_id,
    record_id: event.record_id,
    account_id: String(r["AccountId"] ?? ""),
    name: String(r["Name"] ?? ""),
    stage_name: String(r["StageName"] ?? ""),
    amount: Number(r["Amount"] ?? 0),
    probability: Number(r["Probability"] ?? 0),
    close_date: String(r["CloseDate"] ?? ""),
    is_closed: Boolean(r["IsClosed"]),
    is_won: Boolean(r["IsWon"]),
    owner_id: String(r["OwnerId"] ?? ""),
    last_event_at_ms: event.received_at_ms,
  };
}

export type LeadRow = {
  salesforce_org_id: string;
  record_id: string;
  first_name: string;
  last_name: string;
  email: string;
  company: string;
  status: string;
  is_converted: boolean;
  converted_account_id: string;
  converted_contact_id: string;
  converted_opportunity_id: string;
  owner_id: string;
  last_event_at_ms: number;
};

export function extractLeadRow(event: NormalisedEvent): LeadRow | null {
  if (event.object_type !== "Lead") return null;
  const r = event.record;
  return {
    salesforce_org_id: event.salesforce_org_id,
    record_id: event.record_id,
    first_name: String(r["FirstName"] ?? ""),
    last_name: String(r["LastName"] ?? ""),
    email: String(r["Email"] ?? ""),
    company: String(r["Company"] ?? ""),
    status: String(r["Status"] ?? ""),
    is_converted: Boolean(r["IsConverted"]),
    converted_account_id: String(r["ConvertedAccountId"] ?? ""),
    converted_contact_id: String(r["ConvertedContactId"] ?? ""),
    converted_opportunity_id: String(r["ConvertedOpportunityId"] ?? ""),
    owner_id: String(r["OwnerId"] ?? ""),
    last_event_at_ms: event.received_at_ms,
  };
}
