/**
 * Maker-Checker gating composition — `mc_outbound_threshold_*`.
 *
 * Routes outbound API calls through `k9o.policy.evaluate` when:
 *   - `mc_outbound_threshold_opportunity_closed_won` is true AND the call
 *     advances an Opportunity to a closed-won stage, OR
 *   - `mc_outbound_threshold_bulk_updates_per_hour` is exceeded for the org.
 *
 * Pending decisions return `{ pending: true, pendingId }`; the caller is
 * responsible for surfacing the Lookout PendingBadge + emitting the
 * `outbound_api.proposed` audit event.
 */

import type { ExtensionClient, PolicyResult } from "@k9o/extension-runtime";

export type McDecision =
  | { applied: true }
  | { applied: false; pending: true; pending_id: string; estimated_resolution_at: string | null }
  | { applied: false; rejected: true; reason: string };

export type FeatureFlags = {
  mc_outbound_threshold_opportunity_closed_won?: boolean;
  mc_outbound_threshold_bulk_updates_per_hour?: number;
};

const CLOSED_WON_STAGE_TOKENS = ["closed won", "closed-won", "closedwon"];

export function isClosedWonStage(stageName: string | undefined): boolean {
  if (!stageName) return false;
  const norm = stageName.toLowerCase().trim();
  return CLOSED_WON_STAGE_TOKENS.includes(norm);
}

export type McGuardContext = {
  flags: FeatureFlags;
  bulkUpdatesThisHour: number;
  salesforceOrgId: string;
};

/**
 * Decide whether an outbound mutation requires MC evaluation. Returns the
 * policy id to evaluate (e.g. "salesforce.opportunity.closed_won") or null
 * when no gate applies.
 */
export function policyForOpportunityUpdate(
  stageName: string | undefined,
  ctx: McGuardContext,
): string | null {
  if (ctx.flags.mc_outbound_threshold_opportunity_closed_won === true && isClosedWonStage(stageName)) {
    return "salesforce.opportunity.closed_won";
  }
  return policyForBulkRate(ctx);
}

export function policyForBulkRate(ctx: McGuardContext): string | null {
  const cap = ctx.flags.mc_outbound_threshold_bulk_updates_per_hour;
  if (typeof cap === "number" && cap > 0
    && (!Number.isFinite(ctx.bulkUpdatesThisHour) || ctx.bulkUpdatesThisHour >= cap)) {
    return "salesforce.outbound.bulk_rate";
  }
  return null;
}

/**
 * Evaluate the MC policy and return a structured decision. Synchronous
 * `allowed: true` → applied; synchronous `allowed: false` → rejected;
 * `pending: true` → caller queues + emits `outbound_api.proposed`.
 */
export async function evaluateMc(
  k9o: ExtensionClient,
  policyId: string,
  context: Record<string, unknown>,
): Promise<McDecision> {
  const result: PolicyResult = await k9o.policy.evaluate(policyId, context);
  if (result.pending) {
    return {
      applied: false,
      pending: true,
      pending_id: result.pendingId,
      estimated_resolution_at: result.estimatedResolutionAt,
    };
  }
  if (result.allowed) return { applied: true };
  return { applied: false, rejected: true, reason: `policy ${policyId} denied` };
}
