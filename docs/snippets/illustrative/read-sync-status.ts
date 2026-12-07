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
