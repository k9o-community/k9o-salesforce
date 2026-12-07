/**
 * Outbound Salesforce REST API — Stack-SDK surface.
 *
 * Composes CRUD against the per-org `instance_url` for Account / Contact /
 * Opportunity / Lead, plus the lead-convert action. Maps Salesforce REST
 * errors to the SALESFORCE_* typed-binding namespace.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import { SalesforceExtensionError, SALESFORCE_ERROR_CODE } from "./errors.ts";

const API_VERSION = "v59.0";

export type OutboundContext = {
  instanceUrl: string;
  accessToken: string;
};

export type AccountCreateInput = {
  name: string;
  industry?: string;
  type?: string;
  annual_revenue?: number;
  number_of_employees?: number;
  website?: string;
  owner_id?: string;
};

export type ContactCreateInput = {
  last_name: string;
  first_name?: string;
  account_id?: string;
  email?: string;
  phone?: string;
  title?: string;
  owner_id?: string;
};

export type OpportunityCreateInput = {
  name: string;
  stage_name: string;
  close_date: string;
  account_id?: string;
  amount?: number;
  probability?: number;
  owner_id?: string;
};

export type OpportunityUpdateInput = {
  opportunity_id: string;
  stage_name?: string;
  amount?: number;
  close_date?: string;
  probability?: number;
};

export type LeadCreateInput = {
  last_name: string;
  company: string;
  first_name?: string;
  email?: string;
  phone?: string;
  status?: string;
  owner_id?: string;
};

export type LeadConvertInput = {
  lead_id: string;
  converted_status: string;
  do_not_create_opportunity?: boolean;
  opportunity_name?: string;
  account_id?: string;
  contact_id?: string;
};

export type CreateResult = { id: string; success: true };
export type LeadConvertResult = {
  lead_id: string;
  account_id: string;
  contact_id: string;
  opportunity_id: string;
};

// ---------------------------------------------------------------------------
// REST primitives
// ---------------------------------------------------------------------------

async function sobjectCreate(
  ctx: OutboundContext,
  sobject: "Account" | "Contact" | "Opportunity" | "Lead",
  fields: Record<string, unknown>,
  k9o: ExtensionClient,
): Promise<CreateResult> {
  const url = `${ctx.instanceUrl.replace(/\/$/, "")}/services/data/${API_VERSION}/sobjects/${sobject}/`;
  const res = await k9o.fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(fields),
  });
  if (!res.ok) await throwForRestError(res, sobject, "create");
  const body = (await res.json()) as { id: string; success: boolean };
  return { id: body.id, success: true };
}

async function sobjectUpdate(
  ctx: OutboundContext,
  sobject: "Account" | "Contact" | "Opportunity" | "Lead",
  id: string,
  fields: Record<string, unknown>,
  k9o: ExtensionClient,
): Promise<void> {
  const url = `${ctx.instanceUrl.replace(/\/$/, "")}/services/data/${API_VERSION}/sobjects/${sobject}/${encodeURIComponent(id)}`;
  const res = await k9o.fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(fields),
  });
  if (!res.ok) await throwForRestError(res, sobject, "update", id);
}

async function sobjectDelete(
  ctx: OutboundContext,
  sobject: "Account" | "Contact" | "Opportunity" | "Lead",
  id: string,
  k9o: ExtensionClient,
): Promise<void> {
  const url = `${ctx.instanceUrl.replace(/\/$/, "")}/services/data/${API_VERSION}/sobjects/${sobject}/${encodeURIComponent(id)}`;
  const res = await k9o.fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${ctx.accessToken}` },
  });
  if (!res.ok) await throwForRestError(res, sobject, "delete", id);
}

// ---------------------------------------------------------------------------
// Typed binding surface
// ---------------------------------------------------------------------------

export const accounts = {
  create: (ctx: OutboundContext, input: AccountCreateInput, k9o: ExtensionClient) =>
    sobjectCreate(ctx, "Account", {
      Name: input.name,
      ...(input.industry !== undefined && { Industry: input.industry }),
      ...(input.type !== undefined && { Type: input.type }),
      ...(input.annual_revenue !== undefined && { AnnualRevenue: input.annual_revenue }),
      ...(input.number_of_employees !== undefined && { NumberOfEmployees: input.number_of_employees }),
      ...(input.website !== undefined && { Website: input.website }),
      ...(input.owner_id !== undefined && { OwnerId: input.owner_id }),
    }, k9o),
  update: (ctx: OutboundContext, id: string, fields: Partial<AccountCreateInput>, k9o: ExtensionClient) =>
    sobjectUpdate(ctx, "Account", id, mapAccountFields(fields), k9o),
  delete: (ctx: OutboundContext, id: string, k9o: ExtensionClient) =>
    sobjectDelete(ctx, "Account", id, k9o),
};

export const contacts = {
  create: (ctx: OutboundContext, input: ContactCreateInput, k9o: ExtensionClient) =>
    sobjectCreate(ctx, "Contact", mapContactFields(input), k9o),
  update: (ctx: OutboundContext, id: string, fields: Partial<ContactCreateInput>, k9o: ExtensionClient) =>
    sobjectUpdate(ctx, "Contact", id, mapContactFields(fields), k9o),
  delete: (ctx: OutboundContext, id: string, k9o: ExtensionClient) =>
    sobjectDelete(ctx, "Contact", id, k9o),
};

export const opportunities = {
  create: (ctx: OutboundContext, input: OpportunityCreateInput, k9o: ExtensionClient) =>
    sobjectCreate(ctx, "Opportunity", mapOpportunityFields(input), k9o),
  update: async (ctx: OutboundContext, input: OpportunityUpdateInput, k9o: ExtensionClient) =>
    sobjectUpdate(ctx, "Opportunity", input.opportunity_id, {
      ...(input.stage_name !== undefined && { StageName: input.stage_name }),
      ...(input.amount !== undefined && { Amount: input.amount }),
      ...(input.close_date !== undefined && { CloseDate: input.close_date }),
      ...(input.probability !== undefined && { Probability: input.probability }),
    }, k9o),
  delete: (ctx: OutboundContext, id: string, k9o: ExtensionClient) =>
    sobjectDelete(ctx, "Opportunity", id, k9o),
};

export const leads = {
  create: (ctx: OutboundContext, input: LeadCreateInput, k9o: ExtensionClient) =>
    sobjectCreate(ctx, "Lead", mapLeadFields(input), k9o),
  update: (ctx: OutboundContext, id: string, fields: Partial<LeadCreateInput>, k9o: ExtensionClient) =>
    sobjectUpdate(ctx, "Lead", id, mapLeadFields(fields), k9o),
  delete: (ctx: OutboundContext, id: string, k9o: ExtensionClient) =>
    sobjectDelete(ctx, "Lead", id, k9o),
  convert: async (ctx: OutboundContext, input: LeadConvertInput, k9o: ExtensionClient): Promise<LeadConvertResult> => {
    const url = `${ctx.instanceUrl.replace(/\/$/, "")}/services/data/${API_VERSION}/actions/standard/leadConvert/`;
    const res = await k9o.fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        inputs: [{
          // Salesforce's own leadConvert action input names.
          leadId: input.lead_id,
          convertedStatus: input.converted_status,
          doNotCreateOpportunity: input.do_not_create_opportunity ?? false,
          ...(input.opportunity_name !== undefined && { opportunityName: input.opportunity_name }),
          ...(input.account_id !== undefined && { accountId: input.account_id }),
          ...(input.contact_id !== undefined && { contactId: input.contact_id }),
        }],
      }),
    });
    if (!res.ok) await throwForRestError(res, "Lead", "convert", input.lead_id);
    const body = (await res.json()) as Array<{ outputValues?: Record<string, string>; isSuccess?: boolean; errors?: unknown }>;
    const first = body[0];
    if (!first?.isSuccess) {
      throw new SalesforceExtensionError(
        SALESFORCE_ERROR_CODE.RECORD_NOT_FOUND,
        `lead.convert failed for ${input.lead_id}: ${JSON.stringify(first?.errors ?? "unknown")}`,
      );
    }
    const out = first.outputValues ?? {};
    return {
      lead_id: input.lead_id,
      account_id: String(out["accountId"] ?? ""),
      contact_id: String(out["contactId"] ?? ""),
      opportunity_id: String(out["opportunityId"] ?? ""),
    };
  },
};

// ---------------------------------------------------------------------------
// Field mappers (snake_case input → Salesforce SObject API names)
// ---------------------------------------------------------------------------

function mapAccountFields(fields: Partial<AccountCreateInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.name !== undefined) out["Name"] = fields.name;
  if (fields.industry !== undefined) out["Industry"] = fields.industry;
  if (fields.type !== undefined) out["Type"] = fields.type;
  if (fields.annual_revenue !== undefined) out["AnnualRevenue"] = fields.annual_revenue;
  if (fields.number_of_employees !== undefined) out["NumberOfEmployees"] = fields.number_of_employees;
  if (fields.website !== undefined) out["Website"] = fields.website;
  if (fields.owner_id !== undefined) out["OwnerId"] = fields.owner_id;
  return out;
}

function mapContactFields(fields: Partial<ContactCreateInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.last_name !== undefined) out["LastName"] = fields.last_name;
  if (fields.first_name !== undefined) out["FirstName"] = fields.first_name;
  if (fields.account_id !== undefined) out["AccountId"] = fields.account_id;
  if (fields.email !== undefined) out["Email"] = fields.email;
  if (fields.phone !== undefined) out["Phone"] = fields.phone;
  if (fields.title !== undefined) out["Title"] = fields.title;
  if (fields.owner_id !== undefined) out["OwnerId"] = fields.owner_id;
  return out;
}

function mapOpportunityFields(fields: Partial<OpportunityCreateInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.name !== undefined) out["Name"] = fields.name;
  if (fields.stage_name !== undefined) out["StageName"] = fields.stage_name;
  if (fields.close_date !== undefined) out["CloseDate"] = fields.close_date;
  if (fields.account_id !== undefined) out["AccountId"] = fields.account_id;
  if (fields.amount !== undefined) out["Amount"] = fields.amount;
  if (fields.probability !== undefined) out["Probability"] = fields.probability;
  if (fields.owner_id !== undefined) out["OwnerId"] = fields.owner_id;
  return out;
}

function mapLeadFields(fields: Partial<LeadCreateInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.last_name !== undefined) out["LastName"] = fields.last_name;
  if (fields.first_name !== undefined) out["FirstName"] = fields.first_name;
  if (fields.company !== undefined) out["Company"] = fields.company;
  if (fields.email !== undefined) out["Email"] = fields.email;
  if (fields.phone !== undefined) out["Phone"] = fields.phone;
  if (fields.status !== undefined) out["Status"] = fields.status;
  if (fields.owner_id !== undefined) out["OwnerId"] = fields.owner_id;
  return out;
}

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

async function throwForRestError(
  res: Response,
  sobject: string,
  action: string,
  id?: string,
): Promise<never> {
  const text = await res.text().catch(() => "");
  const errorCode = sniffSalesforceErrorCode(text);
  const idTail = id ? ` ${id}` : "";

  if (res.status === 401 || errorCode === "INVALID_SESSION_ID") {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.TOKEN_REFRESH_FAILED,
      `${sobject}.${action}${idTail}: 401 INVALID_SESSION_ID — access token rejected`,
    );
  }
  if (res.status === 404 || errorCode === "NOT_FOUND" || errorCode === "ENTITY_IS_DELETED") {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.RECORD_NOT_FOUND,
      `${sobject}.${action}${idTail}: not found`,
    );
  }
  if (res.status === 400 && errorCode && errorCode.includes("INVALID")) {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.SOQL_QUERY_INVALID,
      `${sobject}.${action}${idTail}: ${errorCode} — ${text}`,
    );
  }
  if (res.status === 503 || errorCode === "REQUEST_LIMIT_EXCEEDED") {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.API_RATE_LIMITED,
      `${sobject}.${action}${idTail}: ${errorCode ?? res.status} — ${text}`,
    );
  }
  if (errorCode && (errorCode.includes("LIMIT") || errorCode.includes("GOVERNOR"))) {
    throw new SalesforceExtensionError(
      SALESFORCE_ERROR_CODE.GOVERNOR_LIMIT_EXCEEDED,
      `${sobject}.${action}${idTail}: ${errorCode} — ${text}`,
    );
  }
  throw new SalesforceExtensionError(
    SALESFORCE_ERROR_CODE.INSTANCE_URL_UNREACHABLE,
    `${sobject}.${action}${idTail}: HTTP ${res.status} ${errorCode ?? ""} — ${text}`,
  );
}

function sniffSalesforceErrorCode(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0]?.errorCode === "string") {
      return parsed[0].errorCode;
    }
  } catch { /* not JSON */ }
  return undefined;
}
