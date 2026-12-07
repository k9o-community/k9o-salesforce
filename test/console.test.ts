/**
 * Console UI tests: route map, route selection and the Console host bridge. No DOM in the bun test environment.
 */
import { describe, expect, test } from "bun:test";
import { ConnectionAndSync, CONSOLE_ROUTES_MAP, resolveRoute, _fmtEpoch, _needsSelection, _channelShortName, _stateForLoadError } from "../src/console.tsx";
import { manifest } from "../manifest.ts";
import { createHost, applyTheme, ApiError } from "../src/ui/host.ts";
import { createElement } from "react";
// @ts-expect-error react-dom/server ships no types here (only used by this test)
import { renderToStaticMarkup } from "react-dom/server";

describe("CONSOLE_ROUTES_MAP", () => {
  test("serves only the sync-state page; the Console owns connect and install", () => {
    expect(Object.keys(CONSOLE_ROUTES_MAP)).toEqual(["/extensions-admin/salesforce/orgs/:org_id/state"]);
    expect(CONSOLE_ROUTES_MAP["/extensions-admin/salesforce/orgs/:org_id/state"]).toBe(ConnectionAndSync);
  });
  test("every route key is declared by manifest.surfaces.console.routes, and the manifest declares no more", () => {
    const declared: readonly string[] = manifest.surfaces?.console?.routes ?? [];
    expect([...declared].sort()).toEqual(Object.keys(CONSOLE_ROUTES_MAP).sort());
  });
});

describe("resolveRoute", () => {
  test("the page carries its org id", () => {
    expect(resolveRoute("orgs/00D1/state")).toEqual({ view: "state", params: { org_id: "00D1" } });
    expect(resolveRoute("orgs/00D%2F2/state")).toEqual({ view: "state", params: { org_id: "00D/2" } });
  });
  test("leading and trailing slashes are ignored", () => {
    expect(resolveRoute("/orgs/00D1/state/").params).toEqual({ org_id: "00D1" });
  });
  test("absent, empty or unknown routes show the page without an org", () => {
    for (const r of [undefined, "", "/", "install", "soql", "orgs/00D1", "orgs//state", "orgs/a/b/state", "orgs/%E0%A4%A/state"]) {
      expect(resolveRoute(r)).toEqual({ view: "state", params: {} });
    }
  });
});

describe("helpers", () => {
  test("_fmtEpoch shows a dash for a missing time", () => {
    expect(_fmtEpoch(undefined)).toBe("—");
  });
  test("_channelShortName trims the CDC channel path", () => {
    expect(_channelShortName("/data/AccountChangeEvent")).toBe("Account");
  });
  test("_needsSelection is true for undefined, empty and blank ids, false for a real id", () => {
    expect(_needsSelection(undefined)).toBe(true);
    expect(_needsSelection("")).toBe(true);
    expect(_needsSelection("  ")).toBe(true);
    expect(_needsSelection("00D1")).toBe(false);
  });
});

describe("load failures", () => {
  test("a 404 from /sync/status is the empty state, not an error", () => {
    expect(_stateForLoadError(new ApiError("not_found", "No Salesforce org with that id is connected.", 404))).toEqual({ status: "empty" });
  });
  test("other failures stay on the error notice", () => {
    expect(_stateForLoadError(new ApiError("X", "down", 503))).toEqual({ status: "error", message: "down" });
    expect(_stateForLoadError(new ApiError("X", "bad", 400))).toEqual({ status: "error", message: "bad" });
    expect(_stateForLoadError(new Error("boom"))).toEqual({ status: "error", message: "boom" });
  });
  test("the page shows 'No sync recorded yet' after a 404, keeps Refresh, and shows no error notice", async () => {
    const calls: string[] = [];
    const host = { api: async (_m: string, path: string) => { calls.push(path); throw new ApiError("not_found", "x", 404); }, toast: () => {} };
    // Drive the same state transition the effect makes, then render that state through the page's own branch.
    const { _renderForState } = await import("../src/console.tsx");
    await host.api("GET", "/sync/status?salesforce_org_id=00D1").catch((e) => {
      const html = renderToStaticMarkup(_renderForState(_stateForLoadError(e), "00D1"));
      expect(html).toContain("No sync recorded yet");
      expect(html).toContain("This org has not synced yet.");
      expect(html).toContain("Refresh");
      expect(html).not.toContain("Couldn&#x27;t load");
      expect(html).not.toContain("Couldn't load");
    });
    expect(calls).toHaveLength(1);
  });
});

describe("ConnectionAndSync render", () => {
  test("an empty id renders the empty state and issues no api() call; no install or write controls", () => {
    const calls: unknown[][] = [];
    const host = { api: async (...a: unknown[]) => { calls.push(a); return { data: {} }; }, toast: () => {} };
    const html = renderToStaticMarkup(createElement(ConnectionAndSync as never, { host, params: {} } as never));
    expect(html).toContain("No org selected");
    expect(html).not.toMatch(/Install|Authorize|backfill|Rotate|SOQL|<button/i);
    expect(calls).toHaveLength(0);
  });
  test("with an id the page renders its header and never the word 'product'", () => {
    const host = { api: async () => ({ data: {} }), toast: () => {} };
    const html = renderToStaticMarkup(createElement(ConnectionAndSync as never, { host, params: { org_id: "00D1" } } as never));
    expect(html).not.toContain("No org selected");
    expect(html).toContain("00D1");
    expect(html.toLowerCase()).not.toContain("product");
  });
});

type Listener = (e: { source: unknown; origin: string; data: unknown }) => void;
function fakeWindow() {
  const listeners: Listener[] = [];
  const sent: { msg: any; origin: string }[] = [];
  const parent = { postMessage: (msg: unknown, origin: string) => sent.push({ msg, origin }) };
  const win = {
    parent,
    document: { documentElement: { classList: { add() {}, remove() {} }, style: { setProperty() {} } } },
    addEventListener: (_: string, l: Listener) => listeners.push(l),
    removeEventListener: () => {},
  };
  const deliver = (origin: string, data: unknown, source: unknown = parent) => listeners.forEach((l) => l({ source, origin, data }));
  return { win: win as unknown as Window, sent, deliver };
}

describe("createHost — Console bridge", () => {
  test("acks the context, pins the Console origin and sends nothing to '*'", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: { projectSlug: "p" } });
    await host.whenReady();
    expect(sent[0]).toEqual({ msg: { type: "k9o:ext:ack" }, origin: "https://console.example" });
    host.toast("success", "Done.");
    expect(sent[1]?.origin).toBe("https://console.example");
    expect(sent.every((s) => s.origin !== "*")).toBe(true);
  });

  test("an api call resolves with the host's answer and rejects with its error", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: {} });
    const ok = host.api("GET", "/sync/status");
    const id = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    deliver("https://console.example", { type: "k9o:host:api-response", payload: { requestId: id, ok: true, status: 200, data: { a: 1 } } });
    expect(await ok).toEqual({ status: 200, data: { a: 1 } });

    const bad = host.api("GET", "/sync/status?accountId=00D1");
    const id2 = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    deliver("https://console.example", { type: "k9o:host:api-response", payload: { requestId: id2, ok: false, status: 503, error: { code: "X", message: "down" } } });
    await expect(bad).rejects.toMatchObject({ code: "X", status: 503, message: "down" });
  });

  test("a reply from another origin or another window is ignored", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: {} });
    const p = host.api("GET", "/x");
    const id = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    const reply = { type: "k9o:host:api-response", payload: { requestId: id, ok: true, status: 200, data: {} } };
    deliver("https://evil.example", reply);
    deliver("https://console.example", reply, {});
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    host.dispose();
    await expect(p).rejects.toBeInstanceOf(ApiError);
  });

  test("refuses to call before the Console has answered", async () => {
    const { win } = fakeWindow();
    await expect(createHost(win).api("GET", "/x")).rejects.toMatchObject({ code: "API_NO_HOST" });
  });
});

test("applyTheme writes only custom properties", () => {
  const set: Record<string, string> = {};
  const cls = new Set<string>();
  const root = { style: { setProperty: (k: string, v: string) => (set[k] = v) }, classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) } } as unknown as HTMLElement;
  applyTheme(root, { tokens: { "--color-text-primary": "#fff", color: "red" }, theme: "dark" });
  expect(set).toEqual({ "--color-text-primary": "#fff" });
  expect(cls.has("dark")).toBe(true);
});

describe("createHost — route from the context", () => {
  const ctx = (route?: unknown) => ({ type: "k9o:host:context", payload: route === undefined ? {} : { route } });

  test("a context without a route gives an empty route", async () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    expect(host.route()).toBe("");
    deliver("https://console.example", ctx());
    expect((await host.whenReady()).route).toBe("");
    expect(host.route()).toBe("");
  });

  test("reads the route and notifies when a later context changes it", async () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    const seen: string[] = [];
    host.onRoute((r) => seen.push(r));
    deliver("https://console.example", ctx("orgs/00D1/state"));
    await host.whenReady();
    expect(host.route()).toBe("orgs/00D1/state");
    deliver("https://console.example", ctx("orgs/00D1/state"));
    deliver("https://console.example", ctx("orgs/00D2/state"));
    deliver("https://console.example", ctx());
    expect(seen).toEqual(["orgs/00D1/state", "orgs/00D2/state", ""]);
  });

  test("a non-string route is ignored and unsubscribe stops notifications", () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    const seen: string[] = [];
    const off = host.onRoute((r) => seen.push(r));
    deliver("https://console.example", ctx(42));
    expect(host.route()).toBe("");
    off();
    deliver("https://console.example", ctx("orgs/a/state"));
    expect(seen).toEqual([]);
  });

  test("a context from another window does not change the route", () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", ctx("orgs/a/state"), {});
    expect(host.route()).toBe("");
  });
});

