import { describe, expect, test } from "bun:test";
import { createExtensionClient } from "@k9o/extension-runtime";
import { manifest } from "../manifest.ts";
import { SYNC_STATUS_PATH, makeBffHandlers, registerBff, type BffTables } from "../src/bff.ts";

const CTX = { client: { pluginToken: "tok_secret_value", baseUrl: "http://x", projectId: "p", projectSlug: "p" } } as never;

function stub(data: Record<string, Array<Record<string, unknown>>>) {
  const tables: BffTables = {
    async query(name, filter, opts) {
      let rows = (data[name] ?? []).filter((r) => Object.entries(filter ?? {}).every(([k, v]) => r[k] === v));
      if (opts?.select) rows = rows.map((r) => Object.fromEntries(opts.select!.map((k) => [k, r[k]])));
      return { rows, cursor: null };
    },
  };
  return tables;
}

const seed = () => ({
  salesforce_sync_state: [
    {
      salesforce_org_id: "00D1",
      instance_url: "https://CANARY-INSTANCE.example",
      environment: "sandbox",
      identity_url: "https://CANARY-IDENTITY.example",
      scope: "CANARY_SCOPE",
      token_expires_at: 1999999999,
      access_token: "CANARY_ACCESS_TOKEN",
      refresh_token: "CANARY_REFRESH_TOKEN",
      last_event_id: "CANARY_EVENT_ID",
      last_event_received: "2026-11-05T10:00:00Z",
      installed_at: "2026-10-01T09:00:00Z",
    },
    { salesforce_org_id: "00D2", environment: "production", installed_at: "2026-10-02T09:00:00Z" },
  ],
  salesforce_events: [
    { salesforce_org_id: "00D1", event_id: "e1", payload: "CANARY_PAYLOAD" },
    { salesforce_org_id: "00D1", event_id: "e2" },
    { salesforce_org_id: "00D2", event_id: "e9" },
  ],
  salesforce_accounts: [
    { salesforce_org_id: "00D1", record_id: "001A", name: "CANARY_ACCOUNT_NAME" },
    { salesforce_org_id: "00D1", record_id: "001B" },
    { salesforce_org_id: "00D2", record_id: "001Z" },
  ],
  salesforce_contacts: [{ salesforce_org_id: "00D1", record_id: "003A", email: "canary@example.test" }],
  salesforce_opportunities: [{ salesforce_org_id: "00D1", record_id: "006A" }],
  salesforce_leads: [],
  salesforce_subscription_cursors: [
    { salesforce_org_id: "00D1", channel: "/data/OpportunityChangeEvent", last_replay_id: 77, lag_events: 4, last_event_at: "2026-11-05T09:00:00Z", last_error: "CANARY_ERROR_TEXT" },
    { salesforce_org_id: "00D1", channel: "/data/AccountChangeEvent", last_replay_id: 12, lag_events: 0, last_event_at: "2026-11-05T08:00:00Z", last_error: "" },
    { salesforce_org_id: "00D2", channel: "/data/LeadChangeEvent", last_replay_id: 1, lag_events: 50, last_error: "" },
  ],
});

function setup() {
  const h = makeBffHandlers({ tablesFor: () => stub(seed()) });
  const req = (over: Record<string, unknown>) =>
    ({ path: SYNC_STATUS_PATH, params: {}, method: "GET", query: {}, headers: {}, body: null, ...over }) as never;
  return { h, req };
}

describe("sync status", () => {
  test("found: page shape, counts and channels scoped to the org", async () => {
    const { h, req } = setup();
    const r = await h.status(req({ query: { salesforce_org_id: "00D1" } }), CTX);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      salesforce_org_id: "00D1",
      environment: "sandbox",
      installed_at: Math.floor(Date.parse("2026-10-01T09:00:00Z") / 1000),
      last_event_at: Math.floor(Date.parse("2026-11-05T10:00:00Z") / 1000),
      event_count: 2,
      account_count: 2,
      contact_count: 1,
      opportunity_count: 1,
      lead_count: 0,
      lag_events: 4,
      last_sync_failed: true,
      channels: [
        { channel: "/data/AccountChangeEvent", lag_events: 0, last_event_at: Math.floor(Date.parse("2026-11-05T08:00:00Z") / 1000), last_sync_failed: false },
        { channel: "/data/OpportunityChangeEvent", lag_events: 4, last_event_at: Math.floor(Date.parse("2026-11-05T09:00:00Z") / 1000), last_sync_failed: true },
      ],
    });
  });

  test("allowlist: no canary secret, token, URL, scope, email, name or error text appears in the response", async () => {
    const { h, req } = setup();
    const r = await h.status(req({ query: { salesforce_org_id: "00D1" } }), CTX);
    expect(JSON.stringify(r.body)).not.toMatch(/CANARY|token|tok_secret|canary@|instance_url|identity|scope|77/i);
    expect(Object.keys(r.body as object).sort()).toEqual([
      "account_count", "channels", "contact_count", "environment", "event_count", "installed_at",
      "lag_events", "last_event_at", "last_sync_failed", "lead_count", "opportunity_count", "salesforce_org_id",
    ]);
  });

  test("a stored error is reported as last_sync_failed only; its text never appears", async () => {
    const data = seed();
    data.salesforce_subscription_cursors[0]!["last_error"] = "INVALID_FIELD on Account 'ACME CANARY CUSTOMER' 4111-CANARY";
    const h = makeBffHandlers({ tablesFor: () => stub(data) });
    const mk = (id: string) => ({ path: "", params: {}, method: "GET", query: { salesforce_org_id: id }, headers: {}, body: null }) as never;
    const r = await h.status(mk("00D1"), CTX);
    expect((r.body as Record<string, unknown>)["last_sync_failed"]).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/CANARY|INVALID_FIELD|4111/);
    data.salesforce_subscription_cursors[0]!["last_error"] = "";
    expect(((await h.status(mk("00D1"), CTX)).body as Record<string, unknown>)["last_sync_failed"]).toBe(false);
  });

  test("the handler never selects a column outside the allowlist", async () => {
    const selected = new Set<string>();
    const tables: BffTables = {
      async query(name, filter, opts) {
        for (const c of opts?.select ?? []) selected.add(`${name}.${c}`);
        return stub(seed()).query(name, filter, opts);
      },
    };
    const h = makeBffHandlers({ tablesFor: () => tables });
    await h.status({ path: "", params: {}, method: "GET", query: { salesforce_org_id: "00D1" }, headers: {}, body: null } as never, CTX);
    for (const col of selected) expect(col).not.toMatch(/token|secret|instance_url|identity_url|scope|payload|email|name$/);
    expect(selected.size).toBeGreaterThan(0);
  });

  test("unknown org is 404", async () => {
    const { h, req } = setup();
    expect((await h.status(req({ query: { salesforce_org_id: "00Dnope" } }), CTX)).status).toBe(404);
  });

  test("missing id is 400", async () => {
    const { h, req } = setup();
    expect((await h.status(req({ query: {} }), CTX)).status).toBe(400);
    expect((await h.status(req({ query: { salesforce_org_id: "  " } }), CTX)).status).toBe(400);
  });

  test("a gateway that ignores the filter does not leak another org's rows", async () => {
    const data = seed();
    const tables: BffTables = { async query(name) { return { rows: data[name as keyof typeof data] ?? [], cursor: null }; } };
    const h = makeBffHandlers({ tablesFor: () => tables });
    const r = await h.status({ path: "", params: {}, method: "GET", query: { salesforce_org_id: "00D1" }, headers: {}, body: null } as never, CTX);
    const b = r.body as Record<string, unknown>;
    expect(b["account_count"]).toBe(2);
    expect(b["event_count"]).toBe(2);
    expect((b["channels"] as unknown[]).length).toBe(2);
  });
});

describe("registration", () => {
  test("registers exactly the manifest's declared endpoint paths", () => {
    const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
    registerBff(bff, "salesforce");
    const declared = (manifest as unknown as { external_endpoints: { path: string; auth: string }[] }).external_endpoints;
    expect([...bff.registeredPaths()].sort()).toEqual(declared.map((e) => e.path).sort());
    expect(declared.map((e) => e.path)).toEqual([SYNC_STATUS_PATH]);
    for (const e of declared) expect(e.auth).toBe("operator-jwt");
  });
});
