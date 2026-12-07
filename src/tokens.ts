/**
 * Token rotation tick — `token-refresh-tick`.
 *
 * Salesforce access tokens nominally expire after ~2h; refresh tokens are
 * long-lived and do NOT rotate. The platform scheduler invokes
 * `refreshIfExpiring` per-org on a periodic tick (default every 15 min); if
 * the access token's `expiresAt` is within the safety window, we exchange the
 * refresh token for a fresh access token.
 *
 * On refresh failure (revoked / network), throws SALESFORCE_TOKEN_REFRESH_FAILED.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import { refreshTokens, type OAuthConfig, type OAuthTokens } from "./oauth.ts";
import { SalesforceExtensionError, SALESFORCE_ERROR_CODE } from "./errors.ts";
import { SALESFORCE_AUDIT_EVENT, emitAudit } from "./audit.ts";

/** Default safety window: refresh if less than 10 min remain on the access token. */
export const DEFAULT_REFRESH_WINDOW_SECONDS = 600;

export type RefreshOutcome =
  | { refreshed: true; tokens: OAuthTokens }
  | { refreshed: false; reason: "still_valid" };

export function isExpiring(tokens: { expiresAt: number }, nowSeconds: number, windowSeconds: number = DEFAULT_REFRESH_WINDOW_SECONDS): boolean {
  return tokens.expiresAt - nowSeconds <= windowSeconds;
}

export async function refreshIfExpiring(
  oauthConfig: Pick<OAuthConfig, "clientId" | "clientSecret" | "environment">,
  tokens: OAuthTokens,
  k9o: ExtensionClient,
  opts?: { nowSeconds?: number; windowSeconds?: number },
): Promise<RefreshOutcome> {
  const now = opts?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const window = opts?.windowSeconds ?? DEFAULT_REFRESH_WINDOW_SECONDS;

  if (!isExpiring(tokens, now, window)) {
    return { refreshed: false, reason: "still_valid" };
  }

  if (!tokens.refreshToken) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.TOKEN_EXPIRED, {
      instance_url: tokens.instanceUrl,
      reason: "missing_refresh_token",
    });
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED,
      "access token expired and no refresh_token available; re-OAuth required",
    );
  }

  try {
    const fresh = await refreshTokens(oauthConfig, tokens.refreshToken, k9o);
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.TOKEN_ROTATED, {
      instance_url: fresh.instanceUrl,
      expires_at: fresh.expiresAt,
    });
    return { refreshed: true, tokens: fresh };
  } catch (err) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.TOKEN_EXPIRED, {
      instance_url: tokens.instanceUrl,
      reason: "refresh_failed",
      error: err instanceof Error ? err.message : String(err),
    });
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED,
      `Salesforce refresh_token grant failed: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

/**
 * Execute an outbound operation; if it throws SALESFORCE_TOKEN_REFRESH_FAILED
 * (mid-call 401 INVALID_SESSION_ID), refresh the access token via the
 * refresh_token grant and retry the operation exactly once with the fresh
 * tokens. Second failure rethrows.
 */
export async function withFreshTokens<T>(
  oauthConfig: Pick<OAuthConfig, "clientId" | "clientSecret" | "environment">,
  tokens: OAuthTokens,
  operation: (currentTokens: OAuthTokens) => Promise<T>,
  k9o: ExtensionClient,
): Promise<{ value: T; tokensRotated: OAuthTokens | null }> {
  try {
    const value = await operation(tokens);
    return { value, tokensRotated: null };
  } catch (err) {
    if (!(err instanceof SalesforceExtensionError) || err.code !== SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED) {
      throw err;
    }
    if (!tokens.refreshToken) throw err;
    const fresh = await refreshTokens(oauthConfig, tokens.refreshToken, k9o);
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.TOKEN_ROTATED, {
      instance_url: fresh.instanceUrl,
      expires_at: fresh.expiresAt,
      reason: "retry_after_401",
    });
    const value = await operation(fresh);
    return { value, tokensRotated: fresh };
  }
}
