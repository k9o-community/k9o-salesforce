/**
 * k9o-salesforce — SOQL query helper.
 *
 * Outbound SOQL queries against the per-org `instance_url`. Used by background
 * sync jobs for backfill (e.g. on install, query all open opportunities to
 * populate salesforce_opportunities table).
 *
 * Endpoint:
 *   GET {instance_url}/services/data/v59.0/query/?q=<URL-encoded SOQL>
 *
 * Response shape:
 *   {
 *     "totalSize": 42,
 *     "done": true,
 *     "records": [ { attributes: {...}, Id: "001...", Name: "...", ... }, ... ],
 *     "nextRecordsUrl": "/services/data/v59.0/query/01g..."  // present when done=false
 *   }
 */

import type { ExtensionClient } from "@k9o/extension-runtime";

const API_VERSION = "v59.0";

export type SoqlRequest = {
  instanceUrl: string;        // "https://acme.my.salesforce.com"
  accessToken: string;        // sf access_token (caller decrypts via Kibo)
  soql: string;               // "SELECT Id, Name FROM Account LIMIT 200"
};

export type SoqlResult = {
  total_size: number;
  done: boolean;
  records: Array<Record<string, unknown>>;
  /** Path-only (relative); caller composes with instance_url to fetch next page */
  next_records_url: string;
};

/**
 * executeSoql — run a SOQL query against an installed Salesforce org.
 *
 * Throws on HTTP error or Salesforce-API error array. Returns the raw record
 * page; caller handles pagination via `next_records_url`.
 */
export async function executeSoql(req: SoqlRequest, k9o: ExtensionClient): Promise<SoqlResult> {
  if (!req.instanceUrl) throw new Error("instanceUrl is required.");
  if (!req.accessToken) throw new Error("accessToken is required.");
  if (!req.soql) throw new Error("soql is required.");

  const url = `${req.instanceUrl.replace(/\/$/, "")}/services/data/${API_VERSION}/query/?q=${encodeURIComponent(req.soql)}`;
  const response = await k9o.fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${req.accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "(unreadable)");
    throw new Error(`Salesforce SOQL query failed (${response.status}): ${text}`);
  }

  const raw = (await response.json()) as Record<string, unknown>;
  // Salesforce returns an array body on validation errors with HTTP 200 in some legacy paths;
  // we don't see that in /query but defensively check.
  if (Array.isArray(raw)) {
    throw new Error(`Salesforce SOQL returned error array: ${JSON.stringify(raw)}`);
  }

  return {
    total_size: Number(raw["totalSize"] ?? 0),
    done: Boolean(raw["done"]),
    records: Array.isArray(raw["records"]) ? (raw["records"] as Array<Record<string, unknown>>) : [],
    next_records_url: String(raw["nextRecordsUrl"] ?? ""),
  };
}

/**
 * fetchNextPage — fetch a continuation page using the relative path returned
 * from a prior call's `next_records_url`.
 */
export async function fetchNextPage(
  instanceUrl: string,
  accessToken: string,
  next_records_url: string,
  k9o: ExtensionClient,
): Promise<SoqlResult> {
  if (!next_records_url) throw new Error("next_records_url is required.");
  // next_records_url is path-relative (e.g. "/services/data/v59.0/query/01g..."); compose with host
  const url = `${instanceUrl.replace(/\/$/, "")}${next_records_url}`;
  const response = await k9o.fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "(unreadable)");
    throw new Error(`Salesforce SOQL pagination failed (${response.status}): ${text}`);
  }
  const raw = (await response.json()) as Record<string, unknown>;
  return {
    total_size: Number(raw["totalSize"] ?? 0),
    done: Boolean(raw["done"]),
    records: Array.isArray(raw["records"]) ? (raw["records"] as Array<Record<string, unknown>>) : [],
    next_records_url: String(raw["nextRecordsUrl"] ?? ""),
  };
}
