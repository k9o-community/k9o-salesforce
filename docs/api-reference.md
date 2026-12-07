# Salesforce API reference

Every route, table and error of Salesforce. For orientation, see the [README](README.md).

The extension has one function, `host`, served by the `bun` runtime in the sandbox tier. It handles one route. It declares no schedule, no webhook ingress and no settings, and writes no audit events.

## Contents

1. [Functions](#1-functions)
2. [Routes](#2-routes)
3. [Tables](#3-tables)
4. [Schedules](#4-schedules)
5. [Settings](#5-settings)
6. [Events the extension writes](#6-events-the-extension-writes)
7. [Errors](#7-errors)

## 1. Functions

`host` serves the Console route in section 2. It exposes no other function.

## 2. Routes

The URL of every route is `<gateway-url>/@<project-slug>/extensions/salesforce/api<path>`. `openapi.yaml` lists ten more paths (`/install`, `/uninstall`, `/webhook`, `/sync/backfill`, `/streaming/cdc`, `/outbound/{sobject}`, `/outbound/opportunities/update-with-mc`, `/soql/query`, `/tokens/refresh-tick`, `/sync/rollup-tick`); the function handles none of them and the manifest declares only `/sync/status`.

### `GET /sync/status`

Handle method: `sync.status`

Returns one org's connection and sync state from this extension's tables. It calls Salesforce nowhere.

| | |
|---|---|
| Called by | operator token, and the Console page |
| Needs | `PROJECT_VIEWER` or higher |
| Idempotent | yes (read only) |
| Limits | 1,000 rows a page, 10 pages a count |

**Input** (query)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `salesforce_org_id` | string | yes | | The org id as stored in `salesforce_org_id`. Surrounding spaces are removed; blank is refused. |

**Output** (`200`). Times are unix seconds. A field with no value is omitted.

| Field | Type | Notes |
|---|---|---|
| `salesforce_org_id` | string | The org id. |
| `environment` | string | `sandbox` when `salesforce_sync_state.environment` is `sandbox`, otherwise `production`. |
| `installed_at` | integer | From `installed_at`. |
| `last_event_at` | integer | From `last_event_received`. |
| `event_count`, `account_count`, `contact_count`, `opportunity_count`, `lead_count` | integer | Rows of the org in the table. |
| `lag_events` | integer | Sum of `lag_events` over the channels. |
| `last_sync_failed` | boolean | `true` when any channel has a non-empty `last_error`. The text is not returned. |
| `channels` | array of object | `{ channel, lag_events, last_event_at?, last_sync_failed }`, sorted by `channel`. Rows with an empty channel are skipped. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `invalid_request` | 400 | `salesforce_org_id` missing or blank. | Send the org id. |
| `not_found` | 404 | No `salesforce_sync_state` row for the org. | None in this extension: it writes no rows. |

The error body is `{ "code", "message" }`. A row from another org is never counted, even if the table service ignores the filter.

**Example**: `snippets/illustrative/read-sync-status.ts` (SDK), then `snippets/illustrative/read-sync-status.sh` (curl)

## 3. Tables

Seven tables, created by the migrations in `migrations/` (the hourly SOQL and bulk-update counter tables of 1.0.x were dropped in 1.0.7: nothing wrote or read them). The extension reads all seven for the route and writes none. Each read returns up to 1,000 rows a page.

| Table | Key | Columns |
|---|---|---|
| `salesforce_events` | `event_id` | `object_type`, `action`, `salesforce_org_id`, `record_id`, `occurred_at_seconds`, `received_at`, `replay_id`, `channel`, `change_type`. Indexes by org and time, object, record; unique on org, channel and `replay_id`. |
| `salesforce_accounts` | `salesforce_org_id`, `record_id` | `name`, `industry`, `type`, `annual_revenue`, `website`, `owner_id`, `last_event_at`. Index by owner. |
| `salesforce_contacts` | `salesforce_org_id`, `record_id` | `account_id`, `first_name`, `last_name`, `email`, `phone`, `title`, `owner_id`, `last_event_at`. Indexes by account and lower-case email. |
| `salesforce_opportunities` | `salesforce_org_id`, `record_id` | `account_id`, `name`, `stage_name`, `amount`, `probability`, `close_date`, `is_closed`, `is_won`, `owner_id`, `last_event_at`. Indexes by stage, account and open opportunities. |
| `salesforce_leads` | `salesforce_org_id`, `record_id` | `first_name`, `last_name`, `email`, `company`, `status`, `is_converted`, `converted_account_id`, `converted_contact_id`, `converted_opportunity_id`, `owner_id`, `last_event_at`. Indexes by status and unconverted leads. |
| `salesforce_sync_state` | `salesforce_org_id` | `instance_url`, `environment`, `identity_url`, `scope`, `token_expires_at`, `last_event_id`, `last_event_received`, `installed_at`. |
| `salesforce_subscription_cursors` | `salesforce_org_id`, `channel` | `last_replay_id` (BIGINT, default -1), `lag_events`, `last_event_at`, `last_error`. |

Text columns default to empty, counts to 0, booleans to false. The route selects only `salesforce_org_id` and `event_id` from the event table, `salesforce_org_id` and `record_id` from the entity tables, `salesforce_org_id`, `environment`, `installed_at` and `last_event_received` from `salesforce_sync_state`, and `salesforce_org_id`, `channel`, `lag_events`, `last_event_at` and `last_error` from the cursor table. Retention: no purge is declared.

## 4. Schedules

None.

## 5. Settings

None. The manifest declares six boolean feature flags, listed in the [README](README.md#4-install-and-configure); the route does not read them.

## 6. Events the extension writes

None.

## 7. Errors

| Code | Status | Meaning | Retry |
|---|---|---|---|
| `invalid_request` | 400 | `salesforce_org_id` missing or blank. | After a fix. |
| `not_found` | 404 | No sync row for the org. | No. |

Inputs the extension code refuses (the handlers behind the unregistered paths in `openapi.yaml`; no route returns them today):

- The duplicate cursor comes from storage only: the extension reads the row of `salesforce_subscription_cursors` for the event's `salesforce_org_id` and `channel`. A `cursor` field in the invocation payload is ignored. No row means a first event: no duplicate check, and a new cursor is returned for the runtime to persist. If the read fails, the event is refused with `accepted: false` and reason `cursor_read_failed`.
- The stored `last_replay_id` is a BIGINT, which the database driver returns as a decimal string. The extension accepts a non-negative integer number or a canonical decimal string (`0`, or 1 to 19 digits with no sign, no leading zero, no spaces), and compares replay ids as BigInt, so values above 2^53 stay exact. The column default `-1` (number or the string `-1`) is accepted only as the sentinel for no events processed yet: the first event is not a duplicate and seeds the cursor. The returned `last_replay_id` is always a decimal string, which the runtime persists unchanged.
- A change event whose stored cursor has any other `last_replay_id` (a leading zero such as `007`, a sign such as `+5` or `-5`, empty, a float, `NaN`, null, or more than 19 digits) is refused with `accepted: false` and reason `malformed_cursor`, and the extension writes the audit event `extension.salesforce.sync.cursor_refused` with `salesforce_org_id`, `channel` and `reason`. The event is never processed with duplicate detection off.
- A change event without `salesforce_org_id` is refused with `accepted: false` and reason `missing_salesforce_org_id`.
- An opportunity update whose `bulk_updates_this_hour` is missing, not a number or negative is refused with an error; the bulk-rate guard never passes on a missing count.
- `prior_snapshot` may be absent; it means there is no prior state. Its fields are snake_case and all optional (`stage_name`, `is_closed`, `is_won`, `is_converted`, `converted_account_id`, `converted_contact_id`, `converted_opportunity_id`); an absent field reads as no prior state.
- A change event whose own `replayId` is not a non-negative integer (a number or a canonical decimal string) is refused with `accepted: false` and reason `malformed_replay_id`.
- Derived events carry snake_case fields: `record_id`, `replay_id`, and in `data` `from_stage`, `to_stage`, `stage_name`, `converted_account_id`, `converted_contact_id`, `converted_opportunity_id`.

The gateway answers `401` and `403` before a request reaches the extension. The `SALESFORCE_*` codes in `src/errors.ts` belong to code the function does not serve; no route returns them.
