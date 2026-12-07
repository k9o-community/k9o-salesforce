/**
 * Post-install backfill scheduler — `sync-backfill-tick`,
 * `backfill_max_records_per_object`.
 *
 * On install completion + on replay-gap recovery, paginates SOQL over the 4
 * core entities (Account / Contact / Opportunity / Lead) and yields record
 * pages for the runtime to materialise into the per-entity tables. The
 * extension code does NOT write to the DB directly — the runtime composes
 * the page rows into the platform-substrate `documents.write` path.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import { executeSoql, fetchNextPage, type SoqlResult } from "./soql.ts";
import { SALESFORCE_AUDIT_EVENT, emitAudit } from "./audit.ts";
import { SalesforceExtensionError, SALESFORCE_ERROR_CODE } from "./errors.ts";

export type BackfillObject = "Account" | "Contact" | "Opportunity" | "Lead";

export type BackfillContext = {
  instanceUrl: string;
  accessToken: string;
  salesforceOrgId: string;
  maxRecordsPerObject: number;
};

export type BackfillPageHandler = (
  object: BackfillObject,
  page: SoqlResult,
  totalSoFar: number,
) => Promise<void>;

export type BackfillSummary = {
  object: BackfillObject;
  totalRecords: number;
  pages: number;
  capped: boolean;
};

const SOQL_PER_OBJECT: Record<BackfillObject, string> = {
  Account:     "SELECT Id, Name, Industry, Type, AnnualRevenue, NumberOfEmployees, Website, OwnerId, LastModifiedDate FROM Account ORDER BY LastModifiedDate DESC",
  Contact:     "SELECT Id, AccountId, FirstName, LastName, Email, Phone, Title, OwnerId, LastModifiedDate FROM Contact ORDER BY LastModifiedDate DESC",
  Opportunity: "SELECT Id, AccountId, Name, StageName, Amount, Probability, CloseDate, IsClosed, IsWon, OwnerId, LastModifiedDate FROM Opportunity ORDER BY LastModifiedDate DESC",
  Lead:        "SELECT Id, FirstName, LastName, Email, Company, Status, IsConverted, ConvertedAccountId, ConvertedContactId, ConvertedOpportunityId, OwnerId, LastModifiedDate FROM Lead ORDER BY LastModifiedDate DESC",
};

export async function backfillObject(
  ctx: BackfillContext,
  object: BackfillObject,
  onPage: BackfillPageHandler,
  k9o: ExtensionClient,
): Promise<BackfillSummary> {
  await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SYNC_BACKFILL_STARTED, {
    salesforce_org_id: ctx.salesforceOrgId,
    object,
    max_records: ctx.maxRecordsPerObject,
  });

  let totalRecords = 0;
  let pages = 0;
  let capped = false;

  try {
    let result = await executeSoql({
      instanceUrl: ctx.instanceUrl,
      accessToken: ctx.accessToken,
      soql: SOQL_PER_OBJECT[object],
    }, k9o);
    pages += 1;
    totalRecords += result.records.length;
    await onPage(object, result, totalRecords);

    while (!result.done && result.next_records_url) {
      if (ctx.maxRecordsPerObject > 0 && totalRecords >= ctx.maxRecordsPerObject) {
        capped = true;
        break;
      }
      result = await fetchNextPage(ctx.instanceUrl, ctx.accessToken, result.next_records_url, k9o);
      pages += 1;
      totalRecords += result.records.length;
      await onPage(object, result, totalRecords);
    }

    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SYNC_BACKFILL_COMPLETED, {
      salesforce_org_id: ctx.salesforceOrgId,
      object,
      total_records: totalRecords,
      pages,
      capped,
    });
    return { object, totalRecords, pages, capped };
  } catch (err) {
    await emitAudit(k9o, SALESFORCE_AUDIT_EVENT.SYNC_BACKFILL_FAILED, {
      salesforce_org_id: ctx.salesforceOrgId,
      object,
      total_records: totalRecords,
      pages,
      error: err instanceof Error ? err.message : String(err),
    });
    if (err instanceof SalesforceExtensionError) throw err;
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.INSTANCE_URL_UNREACHABLE,
      `backfill ${object} failed at page ${pages + 1}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

/** Backfill all 4 core entities sequentially. */
export async function backfillAll(
  ctx: BackfillContext,
  onPage: BackfillPageHandler,
  k9o: ExtensionClient,
): Promise<readonly BackfillSummary[]> {
  const out: BackfillSummary[] = [];
  for (const o of ["Account", "Contact", "Opportunity", "Lead"] as const) {
    out.push(await backfillObject(ctx, o, onPage, k9o));
  }
  return out;
}
