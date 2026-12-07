# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Read the connection and sync state of one connected Salesforce org. Counts rows in your project's own tables; calls Salesforce nowhere.
# Needs a caller with the PROJECT_VIEWER role or higher.
curl -X GET "<gateway-url>/@<project-slug>/extensions/salesforce/api/sync/status?salesforce_org_id=<salesforce-org-id>" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Accept: application/json"
