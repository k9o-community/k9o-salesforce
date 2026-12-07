# Salesforce

Salesforce gives the Console a read-only connection and sync page for a Salesforce org: counts of accounts, contacts, opportunities, leads and events, and the state of each change channel, read from tables in your project. It makes no call to Salesforce. The extension ships the tables and the status route; it does not write rows into them.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

1. Enable the extension in your project. It has no settings to change ([section 4](#4-install-and-configure)).
2. Make sure `salesforce_sync_state` holds a row for the org ([section 2](#2-what-it-does-and-does-not-do)).
3. Install the client: `npm install @k9o/core`.

Read the status of an org through the extension's handle.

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

The answer is `200` with the counts and `channels`, or `404 not_found` when `salesforce_sync_state` has no row for that org. The [usage guide](usage-guide.md#1-read-an-orgs-connection-and-sync-state) reads the answer field by field. More files are in [snippets/](snippets/).

## 2. What it does and does not do

It does:

- Serve one route, `GET /sync/status`, that returns one org's counts and channel state from this extension's own tables, and a Console page that shows it.
- Create seven tables in your project: `salesforce_events`, `salesforce_accounts`, `salesforce_contacts`, `salesforce_opportunities`, `salesforce_leads`, `salesforce_sync_state`, `salesforce_subscription_cursors`.
- Build the answer from a fixed list of columns. Tokens, the instance URL, scope, event payloads, record fields and error text are not read.

It does not:

- Write any row. The function registers no webhook path and no scheduled step, so nothing fills the tables. Until a row exists in `salesforce_sync_state` for an org, the route answers `404 not_found`.
- Receive Salesforce events. The manifest declares no `webhookIngress`; the change-event and webhook code in the repository is not wired to a route.
- Connect, install or uninstall an org, refresh tokens, back-fill, run SOQL queries or create and update Salesforce records. `openapi.yaml` lists `/install`, `/uninstall`, `/webhook`, `/sync/backfill`, `/streaming/cdc`, `/outbound/{sobject}`, `/outbound/opportunities/update-with-mc`, `/soql/query`, `/tokens/refresh-tick` and `/sync/rollup-tick`; the function handles none of them.
- Read or hold a Salesforce credential. Connecting an org belongs to the Console.

## 3. Requirements

- An operator token with the `PROJECT_VIEWER` role or higher, to read the route.
- The permissions the manifest requests on the extension's own tables: `tables` `read`, `create` and `schema`.
- The Console, to open the page at `/extensions-admin/salesforce/orgs/:org_id/state`.
- `@k9o/core`, the client the Quick start example imports.

## 4. Install and configure

There are no settings. The manifest declares six feature flags (`soql_passthrough_enabled`, `transparency_anchor_emit_enabled`, `custody_mode_mandatory`, `mc_outbound_threshold_opportunity_closed_won`, `derived_event_emission_enabled`, `sandbox_mode_default`); the status route does not read them, so changing one changes nothing it returns. The extension has no install route.

The one route is `GET /sync/status?salesforce_org_id=<salesforce-org-id>`, for `PROJECT_VIEWER` and above. The URL is `<gateway-url>/@<project-slug>/extensions/salesforce/api/sync/status`. The Console page calls the route for you as the signed-in operator. See the [API reference](api-reference.md).

## 5. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `404 not_found` | `salesforce_sync_state` has no row for that `salesforce_org_id`. The extension writes none. | Add the row from outside the extension. |
| Console page "No sync recorded yet" | The same 404. | As above. |
| `400 invalid_request` | `salesforce_org_id` is missing or blank. | Send the org id. |
| `401` or `403` from the gateway | The token is missing or invalid, or its role is below `PROJECT_VIEWER`. | Use an operator token with the role. |

## 6. What it stores and where it sends data

**Stores**: nothing itself. It reads all seven tables of your project (`salesforce_sync_state`, `salesforce_events`, the four entity tables and `salesforce_subscription_cursors`); their columns are in the [API reference](api-reference.md#3-tables). The entity tables have columns for names, emails and phone numbers, and the status route never selects them.

**Sends**: nothing. The function serves the status route, calls no outside host and holds no credential. The OAuth code that ships in the repository names `login.salesforce.com` (production orgs), `test.salesforce.com` (sandbox orgs) and each org's own instance host (`<org>.my.salesforce.com`); no route calls them, and you allow-list them only if you wire that code yourself.

## 7. Limits

| Limit | Value |
|---|---|
| Rows read per page | 1,000 |
| Pages read per count | 10, so a count is exact up to 10,000 rows per table and org |

## 8. Placeholders

| Placeholder | Meaning | Where to find it |
|---|---|---|
| `<gateway-url>`, `<project-slug>` | The project's gateway URL and slug. | Given by the platform for your project. |
| `<org-slug>` | The slug of your organization. | The Console, in the project settings. |
| `K9O_API_KEY` | The environment variable that holds your project API key. | Created by a project administrator in the Console. |
| `<operator-token>` | An operator token with the `PROJECT_VIEWER` role or higher. | Created for your project by an administrator. |
| `<salesforce-org-id>` | A Salesforce org id as stored in `salesforce_org_id`, such as one starting `00D`. | The `salesforce_org_id` column of `salesforce_sync_state`. |

## 9. Where to go next

- [Usage guide](usage-guide.md): read an org's status and read the answer.
- [API reference](api-reference.md): the route, tables and errors.
- [Snippets](snippets/): the code files the pages quote.
