/**
 * k9o-salesforce: BFF handler for the Console iframe, `GET /sync/status`.
 *
 * It calls Salesforce nowhere. It reads this extension's own tables through the project tables client, and builds the
 * response field by field from an allowlist: from `salesforce_sync_state` only the org id, environment, install time and
 * last-event time are read (never the instance URL, scope, identity URL or token expiry), from the cursor table only the
 * channel, lag, last-event time and whether an error is recorded (never the error text), and the entity tables are
 * counted by key. Query strings and bodies are never logged.
 *
 * Left unbuilt (they call Salesforce or rotate the connection token, and wait on the platform's send route):
 * `POST /sync/backfill`, token refresh, `POST /soql/query`, outbound record writes, install and uninstall.
 */
import type { BffHandler, BffNamespace } from "@k9o/extension-runtime";
import { createExtensionClient } from "@k9o/extension-runtime";

export const SYNC_STATUS_PATH = "/sync/status";

/** Rows read per page and pages read per count. Counts are exact up to PAGE_SIZE * MAX_PAGES rows per table. */
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

const ORG = "salesforce_org_id";

/** The slice of `k9o.tables` this handler reads (structural; the real client also returns a page cursor). */
export type BffTables = {
  query(
    tableName: string,
    filter?: Record<string, unknown>,
    opts?: {
      select?: string[];
      order?: Array<{ field: string; dir: "asc" | "desc" }>;
      limit?: number;
      cursor?: string;
    },
  ): Promise<{ rows: Array<Record<string, unknown>>; cursor?: string | null }>;
};

export type ChannelView = { channel: string; lag_events: number; last_event_at?: number; last_sync_failed: boolean };

export type SyncStatusView = {
  salesforce_org_id: string;
  environment: "production" | "sandbox";
  installed_at?: number;
  last_event_at?: number;
  event_count: number;
  account_count: number;
  contact_count: number;
  opportunity_count: number;
  lead_count: number;
  lag_events: number;
  /** True when any channel's last sync recorded an error. The error text itself is never returned. */
  last_sync_failed: boolean;
  channels: ChannelView[];
};

function reply(status: number, code: string, message: string) {
  return { status, body: { code, message } };
}

function firstQuery(v: string | string[] | undefined): string {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s.trim() : "";
}

/** Reads rows of one org page by page, keeping only the selected columns, up to the page cap. */
async function scan(tables: BffTables, table: string, orgId: string, select: string[]): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await tables.query(table, { [ORG]: orgId }, {
      select,
      limit: PAGE_SIZE,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    // A gateway that ignores the filter must not count another org's rows.
    for (const r of res.rows) if (r[ORG] === orgId) out.push(r);
    if (res.cursor === undefined || res.cursor === null || res.cursor === "" || res.rows.length === 0) break;
    cursor = res.cursor;
  }
  return out;
}

function toSeconds(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return Math.floor(v > 1e11 ? v / 1000 : v);
  if (typeof v === "string") {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return Math.floor(t / 1000);
  }
  return undefined;
}

/** Builds the view the Console page reads (`SyncStateData`), from the org's own rows only. */
export async function buildSyncStatus(tables: BffTables, orgId: string): Promise<SyncStatusView | null> {
  const state = await scan(tables, "salesforce_sync_state", orgId, [ORG, "environment", "installed_at", "last_event_received"]);
  const row = state[0];
  if (row === undefined) return null;

  const [events, accounts, contacts, opportunities, leads, cursors] = await Promise.all([
    scan(tables, "salesforce_events", orgId, [ORG, "event_id"]),
    scan(tables, "salesforce_accounts", orgId, [ORG, "record_id"]),
    scan(tables, "salesforce_contacts", orgId, [ORG, "record_id"]),
    scan(tables, "salesforce_opportunities", orgId, [ORG, "record_id"]),
    scan(tables, "salesforce_leads", orgId, [ORG, "record_id"]),
    scan(tables, "salesforce_subscription_cursors", orgId, [ORG, "channel", "lag_events", "last_event_at", "last_error"]),
  ]);

  const channels: ChannelView[] = [];
  for (const c of cursors) {
    if (typeof c["channel"] !== "string" || c["channel"] === "") continue;
    const lag = typeof c["lag_events"] === "number" && Number.isFinite(c["lag_events"]) ? Math.max(0, Math.trunc(c["lag_events"])) : 0;
    const at = toSeconds(c["last_event_at"]);
    channels.push({
      channel: c["channel"],
      lag_events: lag,
      ...(at !== undefined ? { last_event_at: at } : {}),
      last_sync_failed: typeof c["last_error"] === "string" && c["last_error"] !== "",
    });
  }
  channels.sort((a, b) => a.channel.localeCompare(b.channel));

  const installed_at = toSeconds(row["installed_at"]);
  const last_event_at = toSeconds(row["last_event_received"]);
  return {
    salesforce_org_id: orgId,
    environment: row["environment"] === "sandbox" ? "sandbox" : "production",
    ...(installed_at !== undefined ? { installed_at } : {}),
    ...(last_event_at !== undefined ? { last_event_at } : {}),
    event_count: events.length,
    account_count: accounts.length,
    contact_count: contacts.length,
    opportunity_count: opportunities.length,
    lead_count: leads.length,
    lag_events: channels.reduce((n, c) => n + c.lag_events, 0),
    last_sync_failed: channels.some((c) => c.last_sync_failed),
    channels,
  };
}

export type BffDeps = {
  /** Builds the tables client for one dispatch from its `ctx.client`. */
  tablesFor: (ctx: Parameters<BffHandler>[1]) => BffTables;
};

export function makeBffHandlers(deps: BffDeps): { status: BffHandler } {
  const status: BffHandler = async (req, ctx) => {
    const orgId = firstQuery(req.query["salesforce_org_id"]);
    if (orgId === "") return reply(400, "invalid_request", "salesforce_org_id is required.");
    const view = await buildSyncStatus(deps.tablesFor(ctx), orgId);
    if (view === null) return reply(404, "not_found", "No Salesforce org with that id is connected.");
    return { status: 200, body: view };
  };
  return { status };
}

/** Registers the Console BFF handlers. The paths are exactly the manifest's declared external endpoints. */
export function registerBff(bff: BffNamespace, extensionSlug: string): void {
  const { status } = makeBffHandlers({
    tablesFor: (ctx) =>
      createExtensionClient({
        context: { ...ctx.client, extensionSlug: ctx.client.extensionSlug ?? extensionSlug },
      }).tables as unknown as BffTables,
  });
  bff.handle(SYNC_STATUS_PATH, status);
}
