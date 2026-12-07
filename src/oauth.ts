/**
 * k9o-salesforce — Salesforce OAuth 2.0 Web Server Flow helpers.
 *
 * Salesforce OAuth uses two distinct hosts:
 *   - login.salesforce.com    — production orgs
 *   - test.salesforce.com     — sandbox orgs
 *
 * Both expose:
 *   GET  /services/oauth2/authorize  (browser redirect)
 *   POST /services/oauth2/token      (code exchange + refresh)
 *   POST /services/oauth2/revoke     (uninstall token revocation)
 *
 * After successful exchange, the token response includes `instance_url`
 * (per-org host like `https://acme.my.salesforce.com`) which is the base
 * for all subsequent REST + SOQL calls. Refresh tokens are long-lived and
 * do NOT rotate on each refresh.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";

export type Environment = "production" | "sandbox";

const HOSTS: Record<Environment, string> = {
  production: "https://login.salesforce.com",
  sandbox: "https://test.salesforce.com",
};

export type OAuthConfig = {
  /** Connected App consumer_key from Salesforce Setup → App Manager */
  clientId: string;
  /** Connected App consumer_secret */
  clientSecret: string;
  /** K9O-side callback URL registered in Connected App Callback URL field */
  redirectUri: string;
  /** "production" → login.salesforce.com; "sandbox" → test.salesforce.com */
  environment: Environment;
  /** Scopes. Defaults to ["api", "refresh_token", "offline_access"]. Space-separated on wire. */
  scopes?: string[];
};

export type OAuthTokens = {
  accessToken: string;
  refreshToken: string;
  /** Per-org REST API base URL (e.g. "https://acme.my.salesforce.com") */
  instanceUrl: string;
  /** Salesforce user identity URL (e.g. "https://login.salesforce.com/id/00D.../005...") */
  identityUrl: string;
  scope: string;
  tokenType: string;
  /** Unix seconds when access_token expires; Salesforce default ~2h. */
  expiresAt: number;
};

const DEFAULT_SCOPES = ["api", "refresh_token", "offline_access"];

/**
 * authorizationUrl — build the Salesforce OAuth authorize redirect URL.
 *
 * Routes to login.salesforce.com (production) or test.salesforce.com (sandbox)
 * based on the `environment` config.
 */
export function authorizationUrl(config: OAuthConfig, state: string): string {
  const host = HOSTS[config.environment];
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: (config.scopes ?? DEFAULT_SCOPES).join(" "),
    state,
  });
  return `${host}/services/oauth2/authorize?${params.toString()}`;
}

/**
 * exchangeCode — exchange authorization code for tokens + instance_url.
 *
 * Salesforce returns 200 + { error, error_description } for application
 * errors as well — we detect the `error` field explicitly.
 */
export async function exchangeCode(
  config: Pick<OAuthConfig, "clientId" | "clientSecret" | "redirectUri" | "environment">,
  code: string,
  k9o: ExtensionClient,
): Promise<OAuthTokens> {
  const host = HOSTS[config.environment];
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    code,
  });

  const response = await k9o.fetch(`${host}/services/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: params.toString(),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "(unreadable)");
    throw new Error(`Salesforce OAuth token exchange HTTP failed (${response.status}): ${text}`);
  }
  return parseTokenResponse(await response.json() as Record<string, unknown>);
}

/**
 * refreshTokens — exchange a refresh_token for a new access_token.
 *
 * Salesforce refresh tokens are long-lived and do NOT rotate; the same
 * refresh_token is returned on each call. instance_url remains stable.
 */
export async function refreshTokens(
  config: Pick<OAuthConfig, "clientId" | "clientSecret" | "environment">,
  refreshToken: string,
  k9o: ExtensionClient,
): Promise<OAuthTokens> {
  const host = HOSTS[config.environment];
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
  });

  const response = await k9o.fetch(`${host}/services/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: params.toString(),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "(unreadable)");
    throw new Error(`Salesforce OAuth refresh HTTP failed (${response.status}): ${text}`);
  }
  const tokens = parseTokenResponse(await response.json() as Record<string, unknown>);
  // Salesforce refresh response doesn't include refresh_token; preserve from caller
  return { ...tokens, refreshToken };
}

function parseTokenResponse(raw: Record<string, unknown>): OAuthTokens {
  if (raw["error"] !== undefined) {
    const err = String(raw["error"]);
    const desc = String(raw["error_description"] ?? "");
    throw new Error(`Salesforce OAuth returned error: ${err}${desc ? ` (${desc})` : ""}`);
  }
  const accessToken = String(raw["access_token"] ?? "");
  const instanceUrl = String(raw["instance_url"] ?? "");
  if (!accessToken || !instanceUrl) {
    throw new Error("Salesforce OAuth response missing access_token or instance_url.");
  }
  // Salesforce access tokens nominally expire after ~2h; the "issued_at" field is unix ms
  const issuedAtMs = Number(raw["issued_at"] ?? Date.now());
  const expiresAt = Math.floor(issuedAtMs / 1000) + 7200; // 2-hour default

  return {
    accessToken,
    refreshToken: String(raw["refresh_token"] ?? ""),
    instanceUrl,
    identityUrl: String(raw["id"] ?? ""),
    scope: String(raw["scope"] ?? ""),
    tokenType: String(raw["token_type"] ?? "Bearer"),
    expiresAt,
  };
}
