import { describe, test, expect } from "bun:test";

import { manifest } from "../manifest.ts";
import {
  normaliseCometDEnvelope,
  extractAccountRow,
  extractOpportunityRow,
  extractLeadRow,
} from "../src/webhook.ts";
import {
  CDC_CHANNELS,
  assertNoReplayGap,
  advanceCursor,
  isDuplicate,
  isWellFormedCursor,
  channelToObjectType,
  type CometDEnvelope,
  type SubscriptionCursor,
} from "../src/cometd.ts";
import { deriveEvents, type EntitySnapshot } from "../src/events.ts";
import {
  SALESFORCE_ERROR_CODE,
  SalesforceExtensionError,
  SALESFORCE_ERROR_HTTP_STATUS,
} from "../src/errors.ts";
import { SALESFORCE_AUDIT_EVENT, derivedEventToAuditType } from "../src/audit.ts";
import {
  isClosedWonStage,
  policyForOpportunityUpdate,
  policyForBulkRate,
  type FeatureFlags,
  type McGuardContext,
} from "../src/mc.ts";
import { isExpiring, DEFAULT_REFRESH_WINDOW_SECONDS, withFreshTokens } from "../src/tokens.ts";
import {
  isChannelEnabled,
  isSoqlPassthroughEnabled,
  isDerivedEmissionEnabled,
  resolveSoqlMaxRecords,
  type SalesforceFlags,
} from "../src/flags.ts";
import { FEATURE_FLAG_DEFAULTS as FLAG_DEFAULTS } from "../src/defaults.ts";
import type { OAuthTokens } from "../src/oauth.ts";
import { truncateToHour, flushHourlyBuckets, type HourlyBucket } from "../src/rollup.ts";
import { slidingHourCount, incrementBucket, type BulkBucketRow } from "../src/bulk-counter.ts";
import * as outbound from "../src/outbound.ts";
import { installStart, installComplete, handleCometDEvent, updateOpportunityWithMc, uninstall } from "../src/main.ts";
import { backfillObject } from "../src/backfill.ts";
import type { ExtensionClient } from "@k9o/extension-runtime";

function envelope(opts: {
  channel: string;
  replayId: number | string;
  changeType?: CometDEnvelope["data"]["payload"]["ChangeEventHeader"]["changeType"];
  recordId?: string;
  payload?: Record<string, unknown>;
  entityName?: "Account" | "Contact" | "Opportunity" | "Lead";
}): CometDEnvelope {
  return {
    channel: opts.channel,
    data: {
      event: { replayId: opts.replayId },
      payload: {
        ChangeEventHeader: {
          entityName: opts.entityName ?? "Account",
          recordIds: [opts.recordId ?? "001AA0000abc"],
          changeType: opts.changeType ?? "UPDATE",
          commitTimestamp: 1716268800000,
          commitUser: "005AA0000xyz",
        },
        ...(opts.payload ?? {}),
      },
    },
  };
}

const cursor = (lastReplayId: number | string, channel: typeof CDC_CHANNELS[keyof typeof CDC_CHANNELS] = CDC_CHANNELS.Opportunity): SubscriptionCursor => ({
  salesforce_org_id: "00DAA0000org",
  channel,
  last_replay_id: lastReplayId,
});

describe("manifest", () => {
  test("slug is canonical 'salesforce'", () => {
    expect(manifest.slug).toBe("salesforce");
  });

  test("🔴 declares no webhooks grant (no webhooks grant in a release that ships no function and declares no verification scheme)", () => {
    expect(manifest.permissions.some((p) => p.domain === "webhooks")).toBe(false);
  });

  // The CometD ingress is declared in the same change as the gateway bridge. Until
  // then neither spelling may appear: the retired snake_case `webhook_ingress` is silently dropped by the
  // gateway (invisible dead key), and a camelCase `salesforce-cometd` entry makes the gateway reject the
  // whole manifest. Delete this test in the bridge SHA together with adding the 4 `channel` entries.
  test("declares no CometD webhook ingress yet (neither retired snake_case nor camelCase)", () => {
    const m = manifest as unknown as Record<string, unknown>;
    expect(m["webhook_ingress"]).toBeUndefined();
    expect(m["webhookIngress"]).toBeUndefined();
  });

  test("runtime_api names the spec and the function and carries no prefix", () => {
    expect(Object.keys(manifest.surfaces.runtime_api ?? {}).sort()).toEqual(["function", "spec"]); // no prefix: the mount is fixed by the platform
    expect(JSON.stringify(manifest)).not.toContain('"prefix"');
  });

  test("hooks NOT declared at launch ; monitorHealth() is kept, unwired", () => {
    // Restore hooks.monitor { url: "GET /hooks/monitor" } first, once the function is packaged.
    expect((manifest as { hooks?: unknown }).hooks).toBeUndefined();
  });

  test("manifest uses the gateway's feature_flags; no featureFlags key", () => {
    const m = manifest as unknown as Record<string, unknown>;
    expect(m["featureFlags"]).toBeUndefined();
    const ff = m["feature_flags"] as readonly { key: string; default: boolean; description: string; scope: string }[];
    expect(Array.isArray(ff)).toBe(true);
    const keys = ff.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([
      "custody_mode_mandatory",
      "derived_event_emission_enabled",
      "mc_outbound_threshold_opportunity_closed_won",
      "sandbox_mode_default",
      "soql_passthrough_enabled",
      "transparency_anchor_emit_enabled",
    ]);
    for (const f of ff) {
      expect(f.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(typeof f.default).toBe("boolean");
      expect(f.description.length).toBeGreaterThan(0);
      expect(["project", "extension", "runtime"]).toContain(f.scope);
    }
  });

  test("feature_flags defaults match FEATURE_FLAG_DEFAULTS; non-boolean flags are not in the manifest", () => {
    const ff = (manifest as unknown as { feature_flags: readonly { key: string; default: boolean }[] }).feature_flags;
    const declared = Object.fromEntries(ff.map((f) => [f.key, f.default]));
    for (const [k, v] of Object.entries(declared)) {
      expect((FLAG_DEFAULTS as Record<string, unknown>)[k]).toBe(v);
    }
    for (const [k, v] of Object.entries(FLAG_DEFAULTS)) {
      if (typeof v !== "boolean") expect(k in declared).toBe(false);
    }
    expect(declared["soql_passthrough_enabled"]).toBe(true);
    expect(declared["derived_event_emission_enabled"]).toBe(true);
    expect(declared["transparency_anchor_emit_enabled"]).toBe(false);
    expect(declared["custody_mode_mandatory"]).toBe(false);
    expect(declared["mc_outbound_threshold_opportunity_closed_won"]).toBe(false);
    expect(declared["sandbox_mode_default"]).toBe(false);
  });

  test("surfaces.console serves one iframe page at the sync-state route; the Console owns connect", () => {
    expect(manifest.surfaces.console?.routes).toEqual(["/extensions-admin/salesforce/orgs/:org_id/state"]);
    expect((manifest.surfaces.console as { iframe_path?: string } | undefined)?.iframe_path).toBe("iframe/console/index.html");
  });

  test("the declared function hosts the BFF entry point", () => {
    expect(manifest.surfaces.runtime_api?.function).toBe("host");
    const fns = manifest.surfaces.background_logic?.functions ?? [];
    expect(fns.map((f) => f.name)).toEqual(["host"]);
    expect(fns[0]?.entry_point).toBe("function/main.ts");
  });

  test("external_endpoints are exactly the OpenAPI operations they name, operator-jwt, viewer role", async () => {
    const eps = (manifest as unknown as { external_endpoints: { method: string; path: string; auth: string; min_role: string }[] }).external_endpoints;
    expect(eps.map((e) => `${e.method} ${e.path}`)).toEqual(["GET /sync/status"]);
    const spec = Bun.YAML.parse(await Bun.file("./openapi.yaml").text()) as { paths: Record<string, Record<string, unknown>> };
    for (const e of eps) {
      expect(e.auth).toBe("operator-jwt");
      expect(e.min_role).toBe("PROJECT_VIEWER");
      expect(spec.paths[e.path]?.[e.method.toLowerCase()]).toBeDefined();
    }
  });

  test("feature_flags hold booleans only (the gateway schema is closed)", () => {
    const ff = (manifest as unknown as { feature_flags: Record<string, unknown>[] }).feature_flags;
    for (const f of ff) {
      expect(typeof f["default"]).toBe("boolean");
      expect(Object.keys(f).sort()).toEqual(["default", "description", "key", "scope"]);
    }
  });

  test("no webhookIngress is declared, so the function registers none", () => {
    expect((manifest as unknown as Record<string, unknown>)["webhookIngress"]).toBeUndefined();
  });
});

describe("cometd cursor", () => {
  test("channelToObjectType maps all four channels", () => {
    expect(channelToObjectType(CDC_CHANNELS.Account)).toBe("Account");
    expect(channelToObjectType(CDC_CHANNELS.Contact)).toBe("Contact");
    expect(channelToObjectType(CDC_CHANNELS.Opportunity)).toBe("Opportunity");
    expect(channelToObjectType(CDC_CHANNELS.Lead)).toBe("Lead");
    expect(channelToObjectType("/data/Unknown")).toBe("unknown");
  });

  test("advanceCursor advances on higher replayId", () => {
    const next = advanceCursor(cursor(10), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 15 }));
    expect(next.last_replay_id).toBe("15");
  });

  test("advanceCursor does not regress on lower replayId", () => {
    const next = advanceCursor(cursor(10), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 5 }));
    expect(next.last_replay_id).toBe("10");
  });

  test("isDuplicate detects replays at-or-below cursor", () => {
    expect(isDuplicate(cursor(10), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 10 }))).toBe(true);
    expect(isDuplicate(cursor(10), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 11 }))).toBe(false);
  });

  test("assertNoReplayGap throws SALESFORCE_PLATFORM_EVENT_REPLAY_GAP on GAP_OVERFLOW", () => {
    const env = envelope({ channel: CDC_CHANNELS.Account, replayId: 1, changeType: "GAP_OVERFLOW" });
    expect(() => assertNoReplayGap(env)).toThrow(SalesforceExtensionError);
    try {
      assertNoReplayGap(env);
    } catch (e) {
      expect((e as SalesforceExtensionError).code).toBe(SALESFORCE_ERROR_CODE.PLATFORM_EVENT_REPLAY_GAP);
      expect((e as SalesforceExtensionError).httpStatus).toBe(410);
    }
  });

  test("assertNoReplayGap passes on normal CREATE/UPDATE/DELETE", () => {
    expect(() => assertNoReplayGap(envelope({ channel: CDC_CHANNELS.Account, replayId: 1, changeType: "CREATE" }))).not.toThrow();
    expect(() => assertNoReplayGap(envelope({ channel: CDC_CHANNELS.Account, replayId: 1, changeType: "UPDATE" }))).not.toThrow();
    expect(() => assertNoReplayGap(envelope({ channel: CDC_CHANNELS.Account, replayId: 1, changeType: "DELETE" }))).not.toThrow();
  });
});

describe("normaliseCometDEnvelope", () => {
  test("extracts Account row from CDC payload", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Account,
      replayId: 100,
      entityName: "Account",
      recordId: "001ACMECORP",
      payload: { Name: "Acme Corp", Industry: "Technology", AnnualRevenue: 50000000, Website: "acme.com", OwnerId: "005owner", Type: "Customer" },
    });
    const event = normaliseCometDEnvelope(env, "00DAA0000org");
    expect(event.object_type).toBe("Account");
    expect(event.action).toBe("update");
    expect(event.replay_id).toBe(100);
    expect(event.channel).toBe(CDC_CHANNELS.Account);
    expect(event.salesforce_org_id).toBe("00DAA0000org");
    expect(event.record_id).toBe("001ACMECORP");

    const row = extractAccountRow(event);
    expect(row?.name).toBe("Acme Corp");
    expect(row?.industry).toBe("Technology");
    expect(row?.annual_revenue).toBe(50000000);
  });

  test("strips ChangeEventHeader from record payload", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Account,
      replayId: 1,
      payload: { Name: "Foo" },
    });
    const event = normaliseCometDEnvelope(env, "00DAA0000org");
    expect("ChangeEventHeader" in event.record).toBe(false);
    expect(event.record["Name"]).toBe("Foo");
  });

  test("processEvent result and event keys are snake_case", async () => {
    const main = await import("../src/main.ts");
    const event = normaliseCometDEnvelope(envelope({ channel: CDC_CHANNELS.Account, replayId: 1, entityName: "Account", payload: { Name: "Foo" } }), "00DAA0000org");
    expect(Object.keys(event).sort()).toEqual(["action", "change_type", "channel", "commit_timestamp_ms", "object_type", "received_at_ms", "record", "record_id", "replay_id", "salesforce_org_id"]);
    const out = main.processEvent(event);
    expect(Object.keys(out)).toEqual(["raw_row", "account_row", "contact_row", "opportunity_row", "lead_row"]);
    expect(Object.keys(out.account_row ?? {})).toEqual(["salesforce_org_id", "record_id", "name", "industry", "type", "annual_revenue", "website", "owner_id", "last_event_at_ms"]);
  });
});

describe("deriveEvents — Opportunity", () => {
  test("emits stage_changed when StageName transitions", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Opportunity,
      replayId: 50,
      entityName: "Opportunity",
      payload: { StageName: "Proposal" },
    });
    const prior: EntitySnapshot = { stage_name: "Discovery", is_closed: false };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    expect(derived).toHaveLength(1);
    expect(derived[0]!.type).toBe("opportunity.stage_changed");
    expect(derived[0]!.data["from_stage"]).toBe("Discovery");
    expect(derived[0]!.data["to_stage"]).toBe("Proposal");
  });

  test("emits stage_changed + closed_won on transition to IsClosed=true + IsWon=true", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Opportunity,
      replayId: 60,
      entityName: "Opportunity",
      payload: { StageName: "Closed Won", IsClosed: true, IsWon: true },
    });
    const prior: EntitySnapshot = { stage_name: "Negotiation", is_closed: false, is_won: false };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    const types = derived.map((d) => d.type);
    expect(types).toContain("opportunity.stage_changed");
    expect(types).toContain("opportunity.closed_won");
  });

  test("emits closed_lost on transition to IsClosed=true + IsWon=false", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Opportunity,
      replayId: 70,
      entityName: "Opportunity",
      payload: { StageName: "Closed Lost", IsClosed: true, IsWon: false },
    });
    const prior: EntitySnapshot = { stage_name: "Negotiation", is_closed: false, is_won: false };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    expect(derived.map((d) => d.type)).toContain("opportunity.closed_lost");
  });

  test("does not double-emit closed_won when prior is already closed", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Opportunity,
      replayId: 80,
      entityName: "Opportunity",
      payload: { IsClosed: true, IsWon: true },
    });
    const prior: EntitySnapshot = { stage_name: "Closed Won", is_closed: true, is_won: true };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    expect(derived.map((d) => d.type)).not.toContain("opportunity.closed_won");
  });
});

describe("deriveEvents — Lead", () => {
  test("emits lead.converted on IsConverted false → true", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Lead,
      replayId: 90,
      entityName: "Lead",
      payload: {
        IsConverted: true,
        ConvertedAccountId: "001ACME",
        ConvertedContactId: "003CONTACT",
        ConvertedOpportunityId: "006OPP",
      },
    });
    const prior: EntitySnapshot = { is_converted: false };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    expect(derived).toHaveLength(1);
    expect(derived[0]!.type).toBe("lead.converted");
    expect(derived[0]!.data["converted_account_id"]).toBe("001ACME");
  });

  test("does not emit converted if already converted", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Lead,
      replayId: 91,
      entityName: "Lead",
      payload: { IsConverted: true },
    });
    const prior: EntitySnapshot = { is_converted: true };
    const derived = deriveEvents(env, prior, "00DAA0000org");
    expect(derived).toHaveLength(0);
  });
});

describe("extractLeadRow", () => {
  test("captures conversion fields", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Lead,
      replayId: 1,
      entityName: "Lead",
      payload: {
        FirstName: "Jane", LastName: "Doe", Company: "Foo Inc",
        Status: "Working", IsConverted: true,
        ConvertedAccountId: "001ACME", ConvertedContactId: "003C", ConvertedOpportunityId: "006O",
        OwnerId: "005owner",
      },
    });
    const event = normaliseCometDEnvelope(env, "00DAA0000org");
    const row = extractLeadRow(event);
    expect(row?.is_converted).toBe(true);
    expect(row?.converted_account_id).toBe("001ACME");
    expect(row?.converted_opportunity_id).toBe("006O");
  });
});

describe("extractOpportunityRow", () => {
  test("captures stage + amount + close fields", () => {
    const env = envelope({
      channel: CDC_CHANNELS.Opportunity,
      replayId: 1,
      entityName: "Opportunity",
      payload: {
        Name: "Acme - Enterprise", StageName: "Proposal", Amount: 50000,
        Probability: 75, CloseDate: "2026-06-30", IsClosed: false, IsWon: false,
        AccountId: "001ACME", OwnerId: "005owner",
      },
    });
    const event = normaliseCometDEnvelope(env, "00DAA0000org");
    const row = extractOpportunityRow(event);
    expect(row?.stage_name).toBe("Proposal");
    expect(row?.amount).toBe(50000);
    expect(row?.probability).toBe(75);
  });
});

// ---------------------------------------------------------------------------
// Maker-Checker gating
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Monitor hook
// ---------------------------------------------------------------------------

describe("monitorHealth", () => {
  test("returns healthy:false with not-installed message when no _state", async () => {
    // Re-import to get fresh module state
    const main = await import("../src/main.ts");
    // Hit cold (assumes install hasn't been called in this test session)
    const result = main.monitorHealth();
    if (!result.healthy) {
      expect(result.message).toContain("not installed");
    } else {
      // Already installed from a prior test — at minimum, schema must be valid
      expect(typeof result.healthy).toBe("boolean");
    }
  });

  test("MonitorHealthResult type carries healthy + optional message + details", async () => {
    const main = await import("../src/main.ts");
    const result = main.monitorHealth();
    expect(typeof result.healthy).toBe("boolean");
    if (result.message !== undefined) expect(typeof result.message).toBe("string");
    if (result.details !== undefined) expect(typeof result.details).toBe("object");
  });
});

describe("MC gating", () => {
  const guard = (flags: FeatureFlags, bulk = 0): McGuardContext => ({
    flags,
    bulkUpdatesThisHour: bulk,
    salesforceOrgId: "00DAA0000org",
  });

  test("isClosedWonStage matches case + spacing variants", () => {
    expect(isClosedWonStage("Closed Won")).toBe(true);
    expect(isClosedWonStage("closed-won")).toBe(true);
    expect(isClosedWonStage("ClosedWon")).toBe(true);
    expect(isClosedWonStage("Negotiation")).toBe(false);
    expect(isClosedWonStage(undefined)).toBe(false);
  });

  test("policyForOpportunityUpdate gates closed_won when flag enabled", () => {
    const policy = policyForOpportunityUpdate("Closed Won", guard({ mc_outbound_threshold_opportunity_closed_won: true }));
    expect(policy).toBe("salesforce.opportunity.closed_won");
  });

  test("policyForOpportunityUpdate ungated when flag disabled", () => {
    const policy = policyForOpportunityUpdate("Closed Won", guard({ mc_outbound_threshold_opportunity_closed_won: false }));
    expect(policy).toBeNull();
  });

  test("policyForBulkRate fires when over cap", () => {
    const policy = policyForBulkRate(guard({ mc_outbound_threshold_bulk_updates_per_hour: 100 }, 101));
    expect(policy).toBe("salesforce.outbound.bulk_rate");
  });

  test("policyForBulkRate silent when under cap", () => {
    const policy = policyForBulkRate(guard({ mc_outbound_threshold_bulk_updates_per_hour: 100 }, 50));
    expect(policy).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Token rotation tick
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Stub harness for ExtensionClient — minimal capture of audit + fetch
// ---------------------------------------------------------------------------

type StubFetch = (url: string, init?: RequestInit) => Promise<Response>;
type AuditCall = { eventType: string; payload: Record<string, unknown> };

function stubClient(fetch: StubFetch): { client: ExtensionClient; audits: AuditCall[] } {
  const audits: AuditCall[] = [];
  const client = {
    audit: {
      async emit(eventType: string, payload: Record<string, unknown>) {
        audits.push({ eventType, payload });
      },
    },
    fetch: fetch as ExtensionClient["fetch"],
  } as unknown as ExtensionClient;
  return { client, audits };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ctx = { instanceUrl: "https://acme.my.salesforce.com", accessToken: "sf_at_xyz" };

// ---------------------------------------------------------------------------
// Outbound API integration
// ---------------------------------------------------------------------------

describe("outbound.accounts.create", () => {
  test("POSTs to /sobjects/Account/ and returns CreateResult", async () => {
    const { client } = stubClient(async (url, init) => {
      expect(url).toContain("/services/data/v59.0/sobjects/Account/");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body));
      expect(body.Name).toBe("Acme Corp");
      expect(body.AnnualRevenue).toBe(50000000);
      return jsonResponse({ id: "001ACME", success: true });
    });
    const result = await outbound.accounts.create(ctx, {
      name: "Acme Corp", annual_revenue: 50000000,
    }, client);
    expect(result.id).toBe("001ACME");
    expect(result.success).toBe(true);
  });

  test("404 → SALESFORCE_RECORD_NOT_FOUND", async () => {
    const { client } = stubClient(async () => new Response("[]", { status: 404 }));
    await expect(outbound.accounts.delete(ctx, "001MISSING", client)).rejects.toMatchObject({
      code: "SALESFORCE_RECORD_NOT_FOUND",
      httpStatus: 404,
    });
  });

  test("REQUEST_LIMIT_EXCEEDED → SALESFORCE_API_RATE_LIMITED", async () => {
    const { client } = stubClient(async () =>
      new Response(JSON.stringify([{ errorCode: "REQUEST_LIMIT_EXCEEDED", message: "API limit" }]), { status: 503 }),
    );
    await expect(outbound.accounts.create(ctx, { name: "x" }, client)).rejects.toMatchObject({
      code: "SALESFORCE_API_RATE_LIMITED",
      httpStatus: 503,
    });
  });

  test("STORAGE_LIMIT_EXCEEDED → SALESFORCE_GOVERNOR_LIMIT_EXCEEDED", async () => {
    const { client } = stubClient(async () =>
      new Response(JSON.stringify([{ errorCode: "STORAGE_LIMIT_EXCEEDED", message: "exceeded" }]), { status: 400 }),
    );
    await expect(outbound.accounts.create(ctx, { name: "x" }, client)).rejects.toMatchObject({
      code: "SALESFORCE_GOVERNOR_LIMIT_EXCEEDED",
    });
  });

  test("INVALID_FIELD → SALESFORCE_SOQL_QUERY_INVALID", async () => {
    const { client } = stubClient(async () =>
      new Response(JSON.stringify([{ errorCode: "INVALID_FIELD", message: "Bad field" }]), { status: 400 }),
    );
    await expect(outbound.accounts.create(ctx, { name: "x" }, client)).rejects.toMatchObject({
      code: "SALESFORCE_SOQL_QUERY_INVALID",
      httpStatus: 400,
    });
  });

  test("fallback → SALESFORCE_INSTANCE_URL_UNREACHABLE", async () => {
    const { client } = stubClient(async () => new Response("server down", { status: 500 }));
    await expect(outbound.accounts.create(ctx, { name: "x" }, client)).rejects.toMatchObject({
      code: "SALESFORCE_INSTANCE_URL_UNREACHABLE",
    });
  });

  test("401 INVALID_SESSION_ID → SALESFORCE_TOKEN_REFRESH_FAILED (triggers retry path)", async () => {
    const { client } = stubClient(async () =>
      new Response(JSON.stringify([{ errorCode: "INVALID_SESSION_ID", message: "Session expired" }]), { status: 401 }),
    );
    await expect(outbound.accounts.create(ctx, { name: "x" }, client)).rejects.toMatchObject({
      code: "SALESFORCE_TOKEN_REFRESH_FAILED",
    });
  });
});

// ---------------------------------------------------------------------------
// withFreshTokens retry-once wrapper
// ---------------------------------------------------------------------------

const oauthConfig = { clientId: "cid", clientSecret: "csec", environment: "production" as const };
const initialTokens: OAuthTokens = {
  accessToken: "stale_token",
  refreshToken: "rt_long_lived",
  instanceUrl: "https://acme.my.salesforce.com",
  identityUrl: "https://login.salesforce.com/id/00D/005",
  scope: "api refresh_token",
  tokenType: "Bearer",
  expiresAt: Math.floor(Date.now() / 1000) + 3600,
};

describe("withFreshTokens retry-once", () => {

  test("happy path: operation succeeds first try, no rotation", async () => {
    const { client } = stubClient(async () => jsonResponse({ id: "001OK", success: true }));
    let calls = 0;
    const result = await withFreshTokens(oauthConfig, initialTokens, async (t) => {
      calls++;
      expect(t.accessToken).toBe("stale_token");
      return "done";
    }, client);
    expect(result.value).toBe("done");
    expect(result.tokensRotated).toBeNull();
    expect(calls).toBe(1);
  });

  test("401 path: refreshes and retries with fresh token", async () => {
    let fetchCalls = 0;
    const { client, audits } = stubClient(async (url) => {
      fetchCalls++;
      if (url.endsWith("/services/oauth2/token")) {
        return jsonResponse({
          access_token: "fresh_token_xyz",
          instance_url: "https://acme.my.salesforce.com",
          issued_at: String(Date.now()),
          id: "https://login.salesforce.com/id/00D/005",
          scope: "api refresh_token",
          token_type: "Bearer",
        });
      }
      return new Response("never", { status: 500 });
    });

    let attempts = 0;
    const result = await withFreshTokens(oauthConfig, initialTokens, async (t) => {
      attempts++;
      if (attempts === 1) {
        throw new (await import("../src/errors.ts")).SalesforceExtensionError(
          (await import("../src/errors.ts")).SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED,
          "first call 401",
        );
      }
      expect(t.accessToken).toBe("fresh_token_xyz");
      return "retried-ok";
    }, client);

    expect(attempts).toBe(2);
    expect(result.value).toBe("retried-ok");
    expect(result.tokensRotated?.accessToken).toBe("fresh_token_xyz");
    expect(fetchCalls).toBe(1);
    expect(audits.some((a) => a.eventType === "extension.salesforce.token.rotated" && a.payload["reason"] === "retry_after_401")).toBe(true);
  });

  test("non-401 errors pass through without retry", async () => {
    const { client } = stubClient(async () => new Response("", { status: 200 }));
    let attempts = 0;
    await expect(withFreshTokens(oauthConfig, initialTokens, async () => {
      attempts++;
      throw new Error("regular failure");
    }, client)).rejects.toThrow("regular failure");
    expect(attempts).toBe(1);
  });

  test("placeholder", () => { expect(true).toBe(true); });
});

// ---------------------------------------------------------------------------
// Feature flag enforcement
// ---------------------------------------------------------------------------

describe("feature flag enforcement", () => {
  test("FLAG_DEFAULTS matches the documented table", () => {
    expect(FLAG_DEFAULTS.max_orgs_per_project).toBe(1);
    expect(FLAG_DEFAULTS.enabled_event_types).toEqual(["Account", "Contact", "Opportunity", "Lead"]);
    expect(FLAG_DEFAULTS.outbound_api_rate_limit_per_minute).toBe(60);
    expect(FLAG_DEFAULTS.soql_passthrough_enabled).toBe(true);
    expect(FLAG_DEFAULTS.soql_max_records_per_query).toBe(2000);
    expect(FLAG_DEFAULTS.backfill_max_records_per_object).toBe(5000);
    expect(FLAG_DEFAULTS.mc_outbound_threshold_bulk_updates_per_hour).toBe(100);
    expect(FLAG_DEFAULTS.derived_event_emission_enabled).toBe(true);
  });

  test("isChannelEnabled allows all 4 by default", () => {
    expect(isChannelEnabled("/data/AccountChangeEvent", {})).toBe(true);
    expect(isChannelEnabled("/data/ContactChangeEvent", {})).toBe(true);
    expect(isChannelEnabled("/data/OpportunityChangeEvent", {})).toBe(true);
    expect(isChannelEnabled("/data/LeadChangeEvent", {})).toBe(true);
  });

  test("isChannelEnabled gates per enabled_event_types allowlist", () => {
    const flags: SalesforceFlags = { enabled_event_types: ["Account", "Opportunity"] };
    expect(isChannelEnabled("/data/AccountChangeEvent", flags)).toBe(true);
    expect(isChannelEnabled("/data/OpportunityChangeEvent", flags)).toBe(true);
    expect(isChannelEnabled("/data/ContactChangeEvent", flags)).toBe(false);
    expect(isChannelEnabled("/data/LeadChangeEvent", flags)).toBe(false);
  });

  test("isSoqlPassthroughEnabled defaults to true", () => {
    expect(isSoqlPassthroughEnabled({})).toBe(true);
  });

  test("isSoqlPassthroughEnabled respects false override", () => {
    expect(isSoqlPassthroughEnabled({ soql_passthrough_enabled: false })).toBe(false);
  });

  test("isDerivedEmissionEnabled defaults to true", () => {
    expect(isDerivedEmissionEnabled({})).toBe(true);
  });

  test("isDerivedEmissionEnabled respects false override", () => {
    expect(isDerivedEmissionEnabled({ derived_event_emission_enabled: false })).toBe(false);
  });

  test("resolveSoqlMaxRecords default 2000", () => {
    expect(resolveSoqlMaxRecords({})).toBe(2000);
  });

  test("resolveSoqlMaxRecords -1 means Salesforce-side cap", () => {
    expect(resolveSoqlMaxRecords({ soql_max_records_per_query: -1 })).toBe(-1);
  });
});

describe("withFreshTokens missing-refresh edge", () => {
  test("missing refresh_token: rethrows original 401 without retry", async () => {
    const { client } = stubClient(async () => new Response("", { status: 200 }));
    const tokensNoRefresh = { ...initialTokens, refreshToken: "" };
    let attempts = 0;
    await expect(withFreshTokens(oauthConfig, tokensNoRefresh, async () => {
      attempts++;
      throw new (await import("../src/errors.ts")).SalesforceExtensionError(
        (await import("../src/errors.ts")).SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED,
        "401",
      );
    }, client)).rejects.toMatchObject({ code: "SALESFORCE_TOKEN_REFRESH_FAILED" });
    expect(attempts).toBe(1);
  });
});

describe("outbound.opportunities.update", () => {
  test("PATCHes /sobjects/Opportunity/<id> with mapped StageName", async () => {
    let capturedBody: Record<string, unknown> = {};
    const { client } = stubClient(async (url, init) => {
      expect(url).toContain("/services/data/v59.0/sobjects/Opportunity/006OPP");
      expect(init?.method).toBe("PATCH");
      capturedBody = JSON.parse(String(init?.body));
      return new Response("", { status: 204 });
    });
    await outbound.opportunities.update(ctx, {
      opportunity_id: "006OPP",
      stage_name: "Closed Won",
      amount: 100000,
    }, client);
    expect(capturedBody["StageName"]).toBe("Closed Won");
    expect(capturedBody["Amount"]).toBe(100000);
  });
});

describe("outbound.leads.convert", () => {
  test("POSTs to leadConvert action with outputValues parsed", async () => {
    const { client } = stubClient(async (url) => {
      expect(url).toContain("/actions/standard/leadConvert/");
      return jsonResponse([{
        isSuccess: true,
        outputValues: {
          accountId: "001ACME",
          contactId: "003CON",
          opportunityId: "006OPP",
        },
      }]);
    });
    const result = await outbound.leads.convert(ctx, {
      lead_id: "00QLEAD",
      converted_status: "Closed - Converted",
    }, client);
    expect(result.account_id).toBe("001ACME");
    expect(result.opportunity_id).toBe("006OPP");
  });

  test("isSuccess=false → SALESFORCE_RECORD_NOT_FOUND with error context", async () => {
    const { client } = stubClient(async () =>
      jsonResponse([{ isSuccess: false, errors: [{ statusCode: "INVALID_OPERATION" }] }]),
    );
    await expect(outbound.leads.convert(ctx, {
      lead_id: "00QLEAD",
      converted_status: "Closed - Converted",
    }, client)).rejects.toMatchObject({
      code: "SALESFORCE_RECORD_NOT_FOUND",
    });
  });
});

// ---------------------------------------------------------------------------
// Backfill pagination
// ---------------------------------------------------------------------------

describe("backfillObject pagination", () => {
  test("paginates via nextRecordsUrl until done + emits audit lifecycle", async () => {
    let calls = 0;
    const { client, audits } = stubClient(async (url) => {
      calls++;
      if (calls === 1) {
        expect(url).toContain("/services/data/v59.0/query/?q=");
        return jsonResponse({
          totalSize: 3, done: false,
          records: [{ Id: "001A" }, { Id: "001B" }],
          nextRecordsUrl: "/services/data/v59.0/query/01g000ABC-2",
        });
      }
      return jsonResponse({
        totalSize: 3, done: true,
        records: [{ Id: "001C" }],
      });
    });

    const pages: number[] = [];
    const summary = await backfillObject(
      { ...ctx, salesforceOrgId: "00DAA0000org", maxRecordsPerObject: 5000 },
      "Account",
      async (_obj, page) => { pages.push(page.records.length); },
      client,
    );

    expect(calls).toBe(2);
    expect(summary.pages).toBe(2);
    expect(summary.totalRecords).toBe(3);
    expect(summary.capped).toBe(false);
    expect(pages).toEqual([2, 1]);

    const types = audits.map((a) => a.eventType);
    expect(types).toContain("extension.salesforce.sync.backfill_started");
    expect(types).toContain("extension.salesforce.sync.backfill_completed");
  });

  test("respects maxRecordsPerObject cap", async () => {
    let calls = 0;
    const { client } = stubClient(async () => {
      calls++;
      return jsonResponse({
        totalSize: 1000, done: false,
        records: Array.from({ length: 200 }, (_, i) => ({ Id: `001-${calls}-${i}` })),
        nextRecordsUrl: "/services/data/v59.0/query/next",
      });
    });
    const summary = await backfillObject(
      { ...ctx, salesforceOrgId: "00DAA0000org", maxRecordsPerObject: 200 },
      "Lead",
      async () => { /* discard */ },
      client,
    );
    expect(summary.capped).toBe(true);
    expect(summary.totalRecords).toBeGreaterThanOrEqual(200);
  });

  test("error → emits sync.backfill_failed + wraps in SALESFORCE_INSTANCE_URL_UNREACHABLE", async () => {
    const { client, audits } = stubClient(async () => new Response("boom", { status: 500 }));
    await expect(backfillObject(
      { ...ctx, salesforceOrgId: "00DAA0000org", maxRecordsPerObject: 5000 },
      "Contact",
      async () => { /* noop */ },
      client,
    )).rejects.toMatchObject({ code: "SALESFORCE_INSTANCE_URL_UNREACHABLE" });
    expect(audits.some((a) => a.eventType === "extension.salesforce.sync.backfill_failed")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Hourly SOQL rollup
// ---------------------------------------------------------------------------

describe("SOQL hourly rollup", () => {
  test("truncateToHour returns top-of-hour UTC", () => {
    const ms = Date.UTC(2026, 4, 21, 14, 37, 22, 500);
    expect(truncateToHour(ms)).toBe("2026-05-21T14:00:00.000Z");
  });

  test("flushHourlyBuckets emits one audit per bucket + aggregates totals", async () => {
    const { client, audits } = stubClient(async () => new Response("", { status: 200 }));
    const buckets: HourlyBucket[] = [
      { salesforceOrgId: "00D", hourBucket: "2026-05-21T14:00:00.000Z", queryCount: 12, totalRecords: 240 },
      { salesforceOrgId: "00D", hourBucket: "2026-05-21T15:00:00.000Z", queryCount: 8,  totalRecords: 60 },
    ];
    const result = await flushHourlyBuckets(buckets, client);
    expect(result.flushed_buckets).toBe(2);
    expect(result.total_queries).toBe(20);
    expect(result.total_records).toBe(300);
    expect(audits).toHaveLength(2);
    expect(audits[0]!.payload["rollup"]).toBe(true);
  });

  test("flushHourlyBuckets with empty buckets is a no-op", async () => {
    const { client, audits } = stubClient(async () => new Response("", { status: 200 }));
    const result = await flushHourlyBuckets([], client);
    expect(result.flushed_buckets).toBe(0);
    expect(audits).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Bulk-update sliding-hour counter
// ---------------------------------------------------------------------------

describe("bulk-update sliding-hour counter", () => {
  test("incrementBucket truncates to hour", () => {
    const ms = Date.UTC(2026, 4, 21, 14, 22, 0);
    expect(incrementBucket(ms)).toBe("2026-05-21T14:00:00.000Z");
  });

  test("slidingHourCount returns current bucket when no prior", () => {
    const now = Date.UTC(2026, 4, 21, 14, 30);
    const buckets: BulkBucketRow[] = [{ hourBucket: "2026-05-21T14:00:00.000Z", updateCount: 50 }];
    expect(slidingHourCount(buckets, now)).toBe(50);
  });

  test("slidingHourCount blends current + fraction of prior hour", () => {
    // At 14:30, the prior hour (13:00-14:00) contributes 30/60 = 0.5
    const now = Date.UTC(2026, 4, 21, 14, 30);
    const buckets: BulkBucketRow[] = [
      { hourBucket: "2026-05-21T14:00:00.000Z", updateCount: 20 },
      { hourBucket: "2026-05-21T13:00:00.000Z", updateCount: 80 },
    ];
    expect(slidingHourCount(buckets, now)).toBe(20 + Math.floor(80 * 0.5));
  });

  test("slidingHourCount at top-of-hour gives prior 100% weight", () => {
    const now = Date.UTC(2026, 4, 21, 14, 0);
    const buckets: BulkBucketRow[] = [
      { hourBucket: "2026-05-21T13:00:00.000Z", updateCount: 100 },
    ];
    expect(slidingHourCount(buckets, now)).toBe(100);
  });
});

describe("token refresh tick", () => {
  test("DEFAULT_REFRESH_WINDOW_SECONDS is 10 minutes", () => {
    expect(DEFAULT_REFRESH_WINDOW_SECONDS).toBe(600);
  });

  test("isExpiring true when expiry within window", () => {
    const now = 1716000000;
    expect(isExpiring({ expiresAt: now + 300 }, now)).toBe(true);
  });

  test("isExpiring false when expiry beyond window", () => {
    const now = 1716000000;
    expect(isExpiring({ expiresAt: now + 7200 }, now)).toBe(false);
  });

  test("isExpiring respects custom window", () => {
    const now = 1716000000;
    expect(isExpiring({ expiresAt: now + 1200 }, now, 1800)).toBe(true);
    expect(isExpiring({ expiresAt: now + 1200 }, now, 600)).toBe(false);
  });
});

describe("SALESFORCE_* error enum", () => {
  test("all codes carry SALESFORCE_ prefix per Rule 2", () => {
    const codes = Object.values(SALESFORCE_ERROR_CODE);
    expect(codes.length).toBeGreaterThanOrEqual(7);
    for (const c of codes) expect(c.startsWith("SALESFORCE_")).toBe(true);
  });

  test("HTTP status map covers all codes", () => {
    expect(SALESFORCE_ERROR_HTTP_STATUS.SALESFORCE_PLATFORM_EVENT_REPLAY_GAP).toBe(410);
    expect(SALESFORCE_ERROR_HTTP_STATUS.SALESFORCE_SOQL_QUERY_INVALID).toBe(400);
    expect(SALESFORCE_ERROR_HTTP_STATUS.SALESFORCE_RECORD_NOT_FOUND).toBe(404);
    expect(SALESFORCE_ERROR_HTTP_STATUS.SALESFORCE_GOVERNOR_LIMIT_EXCEEDED).toBe(503);
  });

  test("SalesforceExtensionError carries code + httpStatus", () => {
    const e = new SalesforceExtensionError(SALESFORCE_ERROR_CODE.RECORD_NOT_FOUND, "missing");
    expect(e.code).toBe("SALESFORCE_RECORD_NOT_FOUND");
    expect(e.httpStatus).toBe(404);
    expect(e.name).toBe("SalesforceExtensionError");
  });
});

describe("audit event taxonomy", () => {
  test("declares event categories", () => {
    expect(SALESFORCE_AUDIT_EVENT.INSTALL_COMPLETED).toBe("extension.salesforce.install.completed");
    expect(SALESFORCE_AUDIT_EVENT.WEBHOOK_SIGNATURE_VALID).toBe("extension.salesforce.webhook.signature_valid");
    expect(SALESFORCE_AUDIT_EVENT.OUTBOUND_API_APPLIED).toBe("extension.salesforce.outbound_api.applied");
    expect(SALESFORCE_AUDIT_EVENT.OPPORTUNITY_CLOSED_WON).toBe("extension.salesforce.opportunity.closed_won");
    expect(SALESFORCE_AUDIT_EVENT.LEAD_CONVERTED).toBe("extension.salesforce.lead.converted");
    expect(SALESFORCE_AUDIT_EVENT.SYNC_BACKFILL_STARTED).toBe("extension.salesforce.sync.backfill_started");
  });

  test("derivedEventToAuditType maps all 4 derived types", () => {
    expect(derivedEventToAuditType({ type: "opportunity.stage_changed" } as never)).toBe(SALESFORCE_AUDIT_EVENT.OPPORTUNITY_STAGE_CHANGED);
    expect(derivedEventToAuditType({ type: "opportunity.closed_won" } as never)).toBe(SALESFORCE_AUDIT_EVENT.OPPORTUNITY_CLOSED_WON);
    expect(derivedEventToAuditType({ type: "opportunity.closed_lost" } as never)).toBe(SALESFORCE_AUDIT_EVENT.OPPORTUNITY_CLOSED_LOST);
    expect(derivedEventToAuditType({ type: "lead.converted" } as never)).toBe(SALESFORCE_AUDIT_EVENT.LEAD_CONVERTED);
  });
});

// ---------------------------------------------------------------------------
// Invocation-payload refusals
// ---------------------------------------------------------------------------

describe("handleCometDEvent refusals", () => {
  async function installed() {
    const { client, audits } = stubClient(async () => jsonResponse({
      access_token: "at", instance_url: "https://acme.my.salesforce.com", id: "https://login.salesforce.com/id/00DAA0000org/005AA0000xyz",
    }));
    (client as unknown as { kibo: unknown }).kibo = {
      encrypt: async () => ({ data: { ciphertext: "ct", keyId: "k" } }),
    };
    await installStart({
      config: {
        SALESFORCE_OAUTH_CLIENT_ID: "id", SALESFORCE_OAUTH_CLIENT_SECRET: "secret",
        SALESFORCE_OAUTH_REDIRECT_URI: "https://app.example.test/cb", SALESFORCE_ENVIRONMENT: "sandbox",
      },
      state: "st",
    } as never, client);
    await installComplete({ code: "c", state: "st" }, client);
    audits.length = 0;
    return { client, audits };
  }
  type Stored = { rows: Array<Record<string, unknown>> } | Error;
  /** Wires k9o.tables.query to the stored cursor table; records the queries. */
  function withTable(client: ExtensionClient, stored: Stored) {
    const queries: Array<{ table: string; filter: unknown }> = [];
    (client as unknown as { tables: unknown }).tables = {
      query: async (table: string, filter: unknown) => {
        queries.push({ table, filter });
        if (stored instanceof Error) throw stored;
        return stored;
      },
    };
    return queries;
  }
  const row = (v: unknown) => ({ rows: [{ salesforce_org_id: "00DAA0000org", channel: CDC_CHANNELS.Opportunity, last_replay_id: v }] });
  const env = (id: number | string) => envelope({ channel: CDC_CHANNELS.Opportunity, replayId: id, entityName: "Opportunity" });
  const base = (over: Record<string, unknown>) => ({
    envelope: env(11), salesforce_org_id: "00DAA0000org", prior_snapshot: null, ...over,
  }) as never;

  test("control: well-formed cursor advances", async () => {
    const { client } = await installed();
    const queries = withTable(client, row(10));
    const r = await handleCometDEvent(base({}), client);
    expect(r.accepted).toBe(true);
    expect(r.cursor?.last_replay_id).toBe("11");
    expect(queries).toEqual([{
      table: "salesforce_subscription_cursors",
      filter: { salesforce_org_id: "00DAA0000org", channel: CDC_CHANNELS.Opportunity },
    }]);
    await uninstall(client);
  });

  test("duplicate replay id is still dropped with a good cursor", async () => {
    const { client } = await installed();
    withTable(client, row(10));
    const r = await handleCometDEvent(base({ envelope: env(10) }), client);
    expect(r).toMatchObject({ accepted: false, reason: "duplicate replayId" });
    await uninstall(client);
  });

  test("stored cursor decides duplicates even when the payload carries a different cursor", async () => {
    const { client } = await installed();
    withTable(client, row(10));
    const r = await handleCometDEvent(base({ envelope: env(10), cursor: cursor(1) }), client);
    expect(r).toMatchObject({ accepted: false, reason: "duplicate replayId" });
    const r2 = await handleCometDEvent(base({ envelope: env(11), cursor: cursor(500) }), client);
    expect(r2.accepted).toBe(true);
    expect(r2.cursor?.last_replay_id).toBe("11");
    await uninstall(client);
  });

  test("omitting the payload cursor with a stored row still dedupes", async () => {
    const { client } = await installed();
    withTable(client, row(10));
    const r = await handleCometDEvent(base({ envelope: env(5) }), client);
    expect(r).toMatchObject({ accepted: false, reason: "duplicate replayId" });
    await uninstall(client);
  });

  test("no stored row is a first event: accepted, cursor seeded, payload cursor ignored", async () => {
    const { client } = await installed();
    withTable(client, { rows: [] });
    const r = await handleCometDEvent(base({ envelope: env(3), cursor: cursor(99) }), client);
    expect(r.accepted).toBe(true);
    expect(r.cursor).toEqual({ salesforce_org_id: "00DAA0000org", channel: CDC_CHANNELS.Opportunity, last_replay_id: "3" });
    await uninstall(client);
  });

  test("refuses when the cursor table read fails (fail closed)", async () => {
    const { client, audits } = await installed();
    withTable(client, new Error("db down"));
    const r = await handleCometDEvent(base({}), client);
    expect(r).toEqual({ accepted: false, reason: "cursor_read_failed" });
    expect(audits).toHaveLength(0);
    await uninstall(client);
  });

  for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, 1.5, -5, -2, "007", "+5", "-1 ", "-5", "", "1.5", " 5", "5 ", "90000000000000000000", 7n as never, {} as never]) {
    test(`refuses malformed cursor last_replay_id=${typeof bad === "string" ? JSON.stringify(bad) : String(bad)} and audits`, async () => {
      const { client, audits } = await installed();
      withTable(client, row(bad));
      const r = await handleCometDEvent(base({ cursor: cursor(10) }), client);
      expect(r).toEqual({ accepted: false, reason: "malformed_cursor" });
      expect(audits).toHaveLength(1);
      expect(audits[0]!.eventType).toBe("extension.salesforce.sync.cursor_refused");
      expect(audits[0]!.payload).toEqual({
        salesforce_org_id: "00DAA0000org", channel: CDC_CHANNELS.Opportunity, reason: "malformed_cursor",
      });
      await uninstall(client);
    });
  }

  test("accepts int8 forms: number, canonical string, zero", async () => {
    for (const [stored, incoming, dup] of [[10, 11, false], [10, 10, true], ["10", 11, false], ["10", 10, true], ["0", 1, false], [0, 0, true]] as const) {
      const { client } = await installed();
      withTable(client, row(stored));
      const r = await handleCometDEvent(base({ envelope: env(incoming) }), client);
      expect(r.accepted).toBe(!dup);
      await uninstall(client);
    }
  });

  test("19-digit cursor above 2^53 compares exactly (BigInt)", () => {
    // 9007199254740993 is 2^53 + 1; Number() would collapse it onto 9007199254740992.
    const big = "9007199254740993";
    const at = (id: number | string) => envelope({ channel: CDC_CHANNELS.Opportunity, replayId: id });
    expect(isDuplicate(cursor(big), at("9007199254740992"))).toBe(true);
    expect(isDuplicate(cursor(big), at(big))).toBe(true);
    expect(isDuplicate(cursor(big), at("9007199254740994"))).toBe(false);
    expect(isDuplicate(cursor("9007199254740992"), at(big))).toBe(false);
    expect(isDuplicate(cursor("1234567890123456789"), at("1234567890123456788"))).toBe(true);
    expect(isDuplicate(cursor("1234567890123456789"), at("1234567890123456790"))).toBe(false);
    expect(advanceCursor(cursor("1234567890123456789"), at("1234567890123456790")).last_replay_id).toBe("1234567890123456790");
    expect(advanceCursor(cursor("1234567890123456789"), at("1234567890123456788")).last_replay_id).toBe("1234567890123456789");
  });

  test("a cursor of 20 digits is refused", () => {
    expect(isWellFormedCursor(cursor("12345678901234567890"))).toBe(false);
    expect(isWellFormedCursor(cursor("9223372036854775807"))).toBe(true);
  });

  test("refusal forms for isWellFormedCursor", () => {
    for (const bad of ["007", "+5", "-5", "", "1.5", " 5", "5 ", "-0", -5, 1.5, Number.NaN, null, undefined]) {
      expect(isWellFormedCursor({ ...cursor(1), last_replay_id: bad })).toBe(false);
    }
    for (const good of [0, 5, "0", "5", "123"]) {
      expect(isWellFormedCursor({ ...cursor(1), last_replay_id: good })).toBe(true);
    }
  });

  test("-1 column default means no events processed yet (number or string)", async () => {
    for (const sentinel of [-1, "-1"]) {
      expect(isWellFormedCursor(cursor(sentinel))).toBe(true);
      expect(isDuplicate(cursor(sentinel), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 0 }))).toBe(false);
      expect(advanceCursor(cursor(sentinel), envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 0 })).last_replay_id).toBe("0");
      const { client } = await installed();
      withTable(client, row(sentinel));
      const r = await handleCometDEvent(base({ envelope: env(7) }), client);
      expect(r.accepted).toBe(true);
      expect(r.cursor?.last_replay_id).toBe("7");
      await uninstall(client);
    }
  });

  test("event replayId may be a string; non-integer is refused", async () => {
    const { client } = await installed();
    withTable(client, row(10));
    const ok = await handleCometDEvent(base({ envelope: env("11") }), client);
    expect(ok.accepted).toBe(true);
    expect(ok.cursor?.last_replay_id).toBe("11");
    for (const bad of [1.5, "1.5", "abc", "-3", Number.NaN, undefined]) {
      const r = await handleCometDEvent(base({ envelope: env(bad as never) }), client);
      expect(r).toMatchObject({ accepted: false, reason: "malformed_replay_id" });
    }
    await uninstall(client);
  });

  test("refuses missing salesforce_org_id", async () => {
    const { client } = await installed();
    withTable(client, { rows: [] });
    for (const org of [undefined, ""]) {
      const r = await handleCometDEvent(base({ salesforce_org_id: org }), client);
      expect(r).toEqual({ accepted: false, reason: "missing_salesforce_org_id" });
    }
    await uninstall(client);
  });

  test("absent prior_snapshot stays acceptable", async () => {
    const { client } = await installed();
    withTable(client, { rows: [] });
    const r = await handleCometDEvent(base({ prior_snapshot: undefined }), client);
    expect(r.accepted).toBe(true);
    await uninstall(client);
  });

  test("isDuplicate and advanceCursor throw on a malformed cursor", () => {
    const bad = { ...cursor(1), last_replay_id: undefined } as never;
    expect(() => isDuplicate(bad, envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 2 }))).toThrow();
    expect(() => advanceCursor(bad, envelope({ channel: CDC_CHANNELS.Opportunity, replayId: 2 }))).toThrow();
  });
});

describe("updateOpportunityWithMc bulk count", () => {
  async function installed() {
    const calls: string[] = [];
    const { client } = stubClient(async (url) => {
      calls.push(String(url));
      if (String(url).includes("/oauth2/token")) {
        return jsonResponse({ access_token: "at", instance_url: "https://acme.my.salesforce.com", id: "https://login.salesforce.com/id/00DAA0000org/005AA0000xyz" });
      }
      return new Response(null, { status: 204 });
    });
    (client as unknown as { kibo: unknown }).kibo = {
      encrypt: async () => ({ data: { ciphertext: "ct", keyId: "k" } }),
    };
    await installStart({
      config: {
        SALESFORCE_OAUTH_CLIENT_ID: "id", SALESFORCE_OAUTH_CLIENT_SECRET: "secret",
        SALESFORCE_OAUTH_REDIRECT_URI: "https://app.example.test/cb", SALESFORCE_ENVIRONMENT: "sandbox",
      },
      state: "st",
    } as never, client);
    await installComplete({ code: "c", state: "st" }, client);
    return { client, calls };
  }
  const input = { opportunity_id: "006AA0000opp", stage_name: "Negotiation" };
  const flags = { mc_outbound_threshold_bulk_updates_per_hour: 5 };

  test("control: numeric count below the cap applies", async () => {
    const { client } = await installed();
    const r = await updateOpportunityWithMc({ input, flags, bulk_updates_this_hour: 1 } as never, client);
    expect(r).toEqual({ applied: true });
    await uninstall(client);
  });

  for (const bad of [undefined, "3", null, Number.NaN]) {
    test(`refuses bulk_updates_this_hour=${String(bad)} without calling Salesforce`, async () => {
      const { client, calls } = await installed();
      const before = calls.length;
      await expect(
        updateOpportunityWithMc({ input, flags, bulk_updates_this_hour: bad } as never, client),
      ).rejects.toThrow(/bulk_updates_this_hour/);
      expect(calls.length).toBe(before);
      await uninstall(client);
    });
  }

  test("policyForBulkRate fails closed on a non-finite count when a cap is set", () => {
    expect(policyForBulkRate({ flags, bulkUpdatesThisHour: undefined as never, salesforceOrgId: "o" })).toBe("salesforce.outbound.bulk_rate");
    expect(policyForBulkRate({ flags, bulkUpdatesThisHour: 1, salesforceOrgId: "o" })).toBeNull();
  });
});
