/**
 * CometD Platform Event / CDC subscriber.
 *
 * The Salesforce Streaming API delivers Change Data Capture and Platform Event
 * envelopes via the CometD long-polling protocol. The WASM extension runtime
 * does not hold a persistent CometD socket itself — the gateway substrate
 * subscriber-side bridge delivers
 * parsed envelopes to this extension via `handleCometDEvent`. This module
 * defines the envelope shape + cursor advance + replay-gap detection.
 */

import { SalesforceExtensionError, SALESFORCE_ERROR_CODE } from "./errors.ts";

export const CDC_CHANNELS = {
  Account: "/data/AccountChangeEvent",
  Contact: "/data/ContactChangeEvent",
  Opportunity: "/data/OpportunityChangeEvent",
  Lead: "/data/LeadChangeEvent",
} as const;

export type CdcChannel = (typeof CDC_CHANNELS)[keyof typeof CDC_CHANNELS];

export type CdcChangeType =
  | "CREATE"
  | "UPDATE"
  | "DELETE"
  | "UNDELETE"
  | "GAP_CREATE"
  | "GAP_UPDATE"
  | "GAP_DELETE"
  | "GAP_OVERFLOW";

/** Raw CometD envelope delivered by the Streaming API subscriber bridge. */
export type CometDEnvelope = {
  channel: string;
  data: {
    event: {
      replayId: number | string;
      EventApiName?: string;
    };
    payload: {
      ChangeEventHeader: {
        entityName: "Account" | "Contact" | "Opportunity" | "Lead";
        recordIds: readonly string[];
        changeType: CdcChangeType;
        changeOrigin?: string;
        transactionKey?: string;
        sequenceNumber?: number;
        commitTimestamp: number;
        commitUser: string;
      };
      [field: string]: unknown;
    };
  };
};

export type SubscriptionCursor = {
  salesforce_org_id: string;
  channel: CdcChannel;
  /**
   * The stored column is BIGINT, which the database driver returns as a decimal string. The
   * extension returns a string always, so the runtime persists the value with no precision loss
   * (a replay id can exceed 2^53). A number is accepted on input.
   */
  last_replay_id: number | string;
};

/**
 * Detect a replay-gap: Salesforce delivers `GAP_*` changeType when the
 * subscriber's requested replayId is older than the 72h retention window.
 * The extension surfaces SALESFORCE_PLATFORM_EVENT_REPLAY_GAP so the runtime
 * can restart the subscription + trigger SOQL backfill.
 */
export function assertNoReplayGap(env: CometDEnvelope): void {
  const t = env.data.payload.ChangeEventHeader.changeType;
  if (t === "GAP_CREATE" || t === "GAP_UPDATE" || t === "GAP_DELETE" || t === "GAP_OVERFLOW") {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.PLATFORM_EVENT_REPLAY_GAP,
      `replay-gap on ${env.channel} (changeType=${t}); restart subscription + SOQL backfill required`,
    );
  }
}

/** Canonical non-negative decimal integer, at most 19 digits (int8 range), no sign, no leading zero. */
const CANONICAL_REPLAY_ID = /^(0|[1-9][0-9]{0,18})$/;

/**
 * The column default for last_replay_id is -1. A stored -1 (number or the string "-1") means
 * "no events processed yet": nothing is a duplicate and the first event seeds the cursor. It is
 * accepted ONLY as that default sentinel; every other signed value is malformed.
 */
const NO_EVENTS_YET = -1n;

/**
 * Parse a stored cursor value to BigInt, or undefined when malformed. Accepts a finite
 * non-negative integer number, a canonical decimal string, or the -1 default sentinel.
 */
function parseCursorReplayId(v: unknown): bigint | undefined {
  if (typeof v === "number") {
    if (v === -1) return NO_EVENTS_YET;
    if (!Number.isInteger(v) || v < 0) return undefined;
    return BigInt(v);
  }
  if (typeof v === "string") {
    if (v === "-1") return NO_EVENTS_YET;
    return CANONICAL_REPLAY_ID.test(v) ? BigInt(v) : undefined;
  }
  return undefined;
}

/**
 * Parse the replayId of a Salesforce event (number or string) to BigInt, or undefined when it is
 * not a non-negative integer. Never goes through Number for strings: a long can exceed 2^53.
 */
export function parseEventReplayId(v: unknown): bigint | undefined {
  if (typeof v === "number") {
    return Number.isInteger(v) && v >= 0 ? BigInt(v) : undefined;
  }
  if (typeof v === "string") {
    return CANONICAL_REPLAY_ID.test(v) ? BigInt(v) : undefined;
  }
  return undefined;
}

/** A stored cursor is usable only when its last_replay_id parses (see parseCursorReplayId). */
export function isWellFormedCursor(c: unknown): c is SubscriptionCursor {
  return typeof c === "object" && c !== null
    && parseCursorReplayId((c as { last_replay_id?: unknown }).last_replay_id) !== undefined;
}

function assertWellFormedCursor(prev: SubscriptionCursor): bigint {
  const id = isWellFormedCursor(prev) ? parseCursorReplayId(prev.last_replay_id) : undefined;
  if (id === undefined) {
    throw new Error("k9o-salesforce: malformed cursor (last_replay_id is not a canonical non-negative integer).");
  }
  return id;
}

function requireEventReplayId(env: CometDEnvelope): bigint {
  const id = parseEventReplayId(env.data.event.replayId);
  if (id === undefined) {
    throw new Error("k9o-salesforce: malformed event replayId (not a non-negative integer).");
  }
  return id;
}

export function advanceCursor(prev: SubscriptionCursor, env: CometDEnvelope): SubscriptionCursor {
  const last = assertWellFormedCursor(prev);
  const incoming = requireEventReplayId(env);
  if (last !== NO_EVENTS_YET && incoming <= last) return { ...prev, last_replay_id: last.toString() };
  return { ...prev, last_replay_id: incoming.toString() };
}

export function isDuplicate(prev: SubscriptionCursor, env: CometDEnvelope): boolean {
  const last = assertWellFormedCursor(prev);
  const incoming = requireEventReplayId(env);
  if (last === NO_EVENTS_YET) return false;
  return incoming <= last;
}

export function channelToObjectType(channel: string): "Account" | "Contact" | "Opportunity" | "Lead" | "unknown" {
  switch (channel) {
    case CDC_CHANNELS.Account: return "Account";
    case CDC_CHANNELS.Contact: return "Contact";
    case CDC_CHANNELS.Opportunity: return "Opportunity";
    case CDC_CHANNELS.Lead: return "Lead";
    default: return "unknown";
  }
}
