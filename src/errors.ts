/**
 * SALESFORCE_* extension-typed-binding error codes.
 * (Extension-emitted errors live in the extension's typed-binding
 * namespace, with a SCREAMING_SNAKE slug prefix.)
 *
 * Platform errors (`K9O_UNAUTHORIZED`, `K9O_FORBIDDEN`, `K9O_VALIDATION_ERROR`,
 * `K9O_CONFIG_VALUE_OUT_OF_BOUNDS`, `K9O_BFF_INTERNAL_ERROR`) are emitted by
 * the substrate and are NOT redeclared here.
 */

export const SALESFORCE_ERROR_CODE = {
  /** Salesforce 24h per-org API quota exhausted. REACTIVE-DETECTION. */
  API_RATE_LIMITED: "SALESFORCE_API_RATE_LIMITED",

  /** OAuth refresh-token exchange failed (revoked / network / instance migrated). REACTIVE-DETECTION. */
  TOKEN_REFRESH_FAILED: "SALESFORCE_TOKEN_REFRESH_FAILED",

  /** SOQL syntactically invalid; returned verbatim by Salesforce. */
  SOQL_QUERY_INVALID: "SALESFORCE_SOQL_QUERY_INVALID",

  /** Outbound call targets a record that does not exist or was deleted. */
  RECORD_NOT_FOUND: "SALESFORCE_RECORD_NOT_FOUND",

  /** CometD replayId older than Salesforce's 72h retention window; subscription must restart from cursor. REACTIVE-DETECTION. */
  PLATFORM_EVENT_REPLAY_GAP: "SALESFORCE_PLATFORM_EVENT_REPLAY_GAP",

  /** Per-org `instance_url` unreachable (network OR org migrated). REACTIVE-DETECTION. */
  INSTANCE_URL_UNREACHABLE: "SALESFORCE_INSTANCE_URL_UNREACHABLE",

  /** Salesforce per-transaction governor limit hit (SOQL rows / DML rows / heap size). */
  GOVERNOR_LIMIT_EXCEEDED: "SALESFORCE_GOVERNOR_LIMIT_EXCEEDED",

  /** Capability gated off by a feature flag (e.g. soql_passthrough_enabled=false). */
  FEATURE_DISABLED: "SALESFORCE_FEATURE_DISABLED",
} as const;

export type SalesforceErrorCode =
  (typeof SALESFORCE_ERROR_CODE)[keyof typeof SALESFORCE_ERROR_CODE];

/** HTTP status mapping. */
export const SALESFORCE_ERROR_HTTP_STATUS: Record<SalesforceErrorCode, number> = {
  SALESFORCE_API_RATE_LIMITED: 503,
  SALESFORCE_TOKEN_REFRESH_FAILED: 503,
  SALESFORCE_SOQL_QUERY_INVALID: 400,
  SALESFORCE_RECORD_NOT_FOUND: 404,
  SALESFORCE_PLATFORM_EVENT_REPLAY_GAP: 410,
  SALESFORCE_INSTANCE_URL_UNREACHABLE: 503,
  SALESFORCE_GOVERNOR_LIMIT_EXCEEDED: 503,
  SALESFORCE_FEATURE_DISABLED: 400,
};

export class SalesforceExtensionError extends Error {
  readonly code: SalesforceErrorCode;
  readonly httpStatus: number;
  override readonly cause?: unknown;

  constructor(code: SalesforceErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "SalesforceExtensionError";
    this.code = code;
    this.httpStatus = SALESFORCE_ERROR_HTTP_STATUS[code];
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}
