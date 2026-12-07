import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { manifest } from "../manifest.ts";

// The public text of this extension states only what the packaged function serves. These tests pin the
// listing, the manifest and package descriptions and the OpenAPI text against claims the code does not back.

const root = new URL("..", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { description: string };
const openapi = readFileSync(new URL("openapi.yaml", root), "utf8");
const listing = manifest.listing as unknown as {
  tagline: string;
  long_description: string;
  documentation_url?: string;
  keywords?: readonly string[];
};

const publicText = [
  manifest.description,
  listing.tagline,
  listing.long_description,
  (listing.keywords ?? []).join(" "),
  pkg.description,
  openapi,
].join("\n");

// Claims the code at HEAD does not back, removed from the public text.
const REMOVED_CLAIMS: readonly string[] = [
  "Pathmaker",
  "reverse-ETL",
  "Install via Salesforce OAuth",
  "HMAC-SHA256",
  "X-K9O-Signature",
  "non-rotating",
  "Salesforce CRM integration",
  "outbound API",
  "Anchor-class",
  "bidirectional",
  "cycle" + "-2",
  "cycle" + "-3",
  "cycle" + "-4",
  "W" + "2 Commit",
  "W" + "6 PL",
  "broad" + "cast-006",
  "InstallWizard",
  "Webhook events from your Apex"
];

const UNSERVED_PATHS: readonly string[] = ["/install", "/uninstall", "/webhook", "/sync/backfill", "/streaming/cdc", "/outbound/{sobject}", "/outbound/opportunities/update-with-mc", "/soql/query", "/tokens/refresh-tick", "/sync/rollup-tick"];
const SERVED_PATHS: readonly string[] = ["/sync/status"];

function pathBlock(path: string): string {
  const start = openapi.indexOf(`\n  ${path}:\n`);
  if (start < 0) throw new Error(`openapi.yaml has no path ${path}`);
  const rest = openapi.slice(start + 1);
  const next = rest.slice(1).search(/\n  \S/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

describe("listing", () => {
  test("the tagline is 64 characters or fewer", () => {
    expect(listing.tagline.length).toBeGreaterThan(0);
    expect(listing.tagline.length).toBeLessThanOrEqual(64);
  });

  test("the manifest description is 280 characters or fewer", () => {
    expect(manifest.description.length).toBeLessThanOrEqual(280);
  });

  test("documentation_url is the docs folder of this extension's repository", () => {
    expect(listing.documentation_url).toBe(`https://github.com/k9o-community/k9o-${manifest.slug}/docs/`);
  });

  test("removed claims are absent from the manifest, package and OpenAPI text", () => {
    const lower = publicText.toLowerCase();
    for (const claim of REMOVED_CLAIMS) expect(lower.includes(claim.toLowerCase()) ? claim : null).toBeNull();
  });

  test("public text has no status words, internal names or banned words", () => {
    expect(/coming soon|\bproduct\b|\bhonest/i.test(publicText)).toBe(false);
  });

  test("every declared path without a handler says so in plain terms", () => {
    for (const path of UNSERVED_PATHS) expect(pathBlock(path)).toContain("No handler is registered for this operation.");
  });

  test("a path with a handler does not say it has none", () => {
    for (const path of SERVED_PATHS) expect(pathBlock(path)).not.toContain("No handler is registered for this operation.");
  });

  test("the OpenAPI text and the listing carry no status language", () => {
    expect(openapi).not.toMatch(/not served|this release|later release|coming soon/i);
    const long = listing.long_description;
    expect(long).not.toMatch(/not served|this release|later release|coming soon/i);
    expect(long).not.toMatch(/\byet\b/i);
    expect(manifest.description).not.toMatch(/not served|this release|later release|coming soon|\byet\b/i);
  });
});
