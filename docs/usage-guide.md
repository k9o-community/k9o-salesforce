# Salesforce usage guide

The extension serves one read-only route. This guide has one task. The call is in the [API reference](api-reference.md); the placeholders are in the [README](README.md#8-placeholders). The snippet calls the extension through its handle, `k9o.extensions.get("salesforce")` on the `@k9o/core` client, and needs a caller with the `PROJECT_VIEWER` role or higher. The handle method is the `x-k9o-method` that `openapi.yaml` declares on the operation, `<group>.<verb>`: `GET /sync/status` is `sync.status`. The input object holds the route's query parameters under `query`, and no other key; the result holds the fields of its `200` answer. A handle method sends one request to the extension's declared route, with the caller's credential, and the gateway admits operator sessions only.

## Contents

1. [Read an org's connection and sync state](#1-read-an-orgs-connection-and-sync-state)

## 1. Read an org's connection and sync state

**Goal**: see how many accounts, contacts, opportunities and leads an org has in your project's tables, and how far each change channel is behind.

**Before you start**: the extension is enabled in the project, and `salesforce_sync_state` holds a row for the org. The extension writes no rows; the route answers `404 not_found` until a row exists.

1. Send `GET /sync/status?salesforce_org_id=<salesforce-org-id>`, or open the Console page `/extensions-admin/salesforce/orgs/<salesforce-org-id>/state`, which makes the same call.

`snippets/illustrative/read-sync-status.ts`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
// Read the connection and sync state of one connected Salesforce org. Counts rows in your project's own tables; calls Salesforce nowhere.
// Needs a caller with the PROJECT_VIEWER role or higher.
import { createClient } from "@k9o/core";

const k9o = createClient({
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const salesforce = k9o.extensions.get("salesforce");

try {
  const state = await salesforce.sync.status({ query: { salesforce_org_id: "<salesforce-org-id>" } });
  console.log(state.environment, state.account_count, state.opportunity_count, state.lag_events, state.channels);
} catch (error) {
  // invalid_request (salesforce_org_id missing); not_found (no sync row for that org).
  console.log(`Error: ${error instanceof Error ? error.message : error}`);
}
```

The same call with curl:

`snippets/illustrative/read-sync-status.sh`

```sh
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Read the connection and sync state of one connected Salesforce org. Counts rows in your project's own tables; calls Salesforce nowhere.
# Needs a caller with the PROJECT_VIEWER role or higher.
curl -X GET "<gateway-url>/@<project-slug>/extensions/salesforce/api/sync/status?salesforce_org_id=<salesforce-org-id>" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Accept: application/json"
```

**Check**: `200` with `salesforce_org_id`, `environment`, the five counts, `lag_events` (the sum over the channels), `last_sync_failed` and `channels`, sorted by channel name. `last_sync_failed` is `true` when any channel has an error recorded; the error text is never returned. The Console page shows a "Last sync failed" tag in that case, and "N events behind" when `lag_events` is above 0.

**When it goes wrong**: `404 not_found` (no row for that org in `salesforce_sync_state`); `400 invalid_request` (`salesforce_org_id` missing or blank).

