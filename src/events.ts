/**
 * Derived high-value event detection.
 *
 * Salesforce CDC emits raw Account/Contact/Opportunity/Lead create/update/delete
 * envelopes. Customers value derived events with semantic meaning:
 *
 *   - opportunity.stage_changed (any StageName transition)
 *   - opportunity.closed_won    (StageName → IsClosed=true AND IsWon=true)
 *   - opportunity.closed_lost   (StageName → IsClosed=true AND IsWon=false)
 *   - lead.converted            (IsConverted: false → true)
 *
 * Derivation runs alongside raw event emission; both fire downstream to
 * Pathmaker workflow triggers.
 */

import type { CometDEnvelope } from "./cometd.ts";

export type DerivedEventType =
  | "opportunity.stage_changed"
  | "opportunity.closed_won"
  | "opportunity.closed_lost"
  | "lead.converted";

export type DerivedEvent = {
  type: DerivedEventType;
  salesforce_org_id: string;
  record_id: string;
  channel: string;
  replay_id: number | string;
  data: Record<string, unknown>;
};

export type EntitySnapshot = {
  stage_name?: string;
  is_closed?: boolean;
  is_won?: boolean;
  is_converted?: boolean;
  converted_account_id?: string;
  converted_contact_id?: string;
  converted_opportunity_id?: string;
};

/**
 * Derive high-value events by comparing the incoming CDC envelope's payload
 * against the prior persisted snapshot. CDC payloads carry only changed
 * fields, so absent fields imply no change.
 */
export function deriveEvents(
  env: CometDEnvelope,
  prior: EntitySnapshot | null,
  salesforceOrgId: string,
): readonly DerivedEvent[] {
  const header = env.data.payload.ChangeEventHeader;
  const entity = header.entityName;
  const recordId = header.recordIds[0] ?? "";
  // Kept as Salesforce delivered it (number or string); never converted through Number.
  const replayId = env.data.event.replayId;
  const out: DerivedEvent[] = [];

  if (entity === "Opportunity") {
    const newStage = readString(env.data.payload, "StageName");
    const newIsClosed = readBool(env.data.payload, "IsClosed");
    const newIsWon = readBool(env.data.payload, "IsWon");

    const stageChanged = newStage !== undefined && newStage !== prior?.stage_name;
    if (stageChanged) {
      out.push({
        type: "opportunity.stage_changed",
        salesforce_org_id: salesforceOrgId, record_id: recordId, channel: env.channel, replay_id: replayId,
        data: { from_stage: prior?.stage_name ?? null, to_stage: newStage },
      });
    }

    const transitionedToClosed = newIsClosed === true && prior?.is_closed !== true;
    if (transitionedToClosed) {
      const isWon = newIsWon ?? prior?.is_won ?? false;
      out.push({
        type: isWon ? "opportunity.closed_won" : "opportunity.closed_lost",
        salesforce_org_id: salesforceOrgId, record_id: recordId, channel: env.channel, replay_id: replayId,
        data: { stage_name: newStage ?? prior?.stage_name ?? null },
      });
    }
  }

  if (entity === "Lead") {
    const newIsConverted = readBool(env.data.payload, "IsConverted");
    const justConverted = newIsConverted === true && prior?.is_converted !== true;
    if (justConverted) {
      out.push({
        type: "lead.converted",
        salesforce_org_id: salesforceOrgId, record_id: recordId, channel: env.channel, replay_id: replayId,
        data: {
          converted_account_id: readString(env.data.payload, "ConvertedAccountId") ?? "",
          converted_contact_id: readString(env.data.payload, "ConvertedContactId") ?? "",
          converted_opportunity_id: readString(env.data.payload, "ConvertedOpportunityId") ?? "",
        },
      });
    }
  }

  return out;
}

function readString(payload: Record<string, unknown>, field: string): string | undefined {
  const v = payload[field];
  return typeof v === "string" ? v : undefined;
}

function readBool(payload: Record<string, unknown>, field: string): boolean | undefined {
  const v = payload[field];
  return typeof v === "boolean" ? v : undefined;
}
