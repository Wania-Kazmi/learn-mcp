// A limit on all of a person's calls.
//
// WHY. The write limit (write-limit.ts) counts only the calls that change
// something, 20 a minute. Reading is cheap one call at a time, but not in
// thousands: each is a database query. One person (or one stolen token)
// sending reads in a loop would use up the Free plan's daily allowances for
// every company. So every call to /mcp is counted too.
//
// HOW. Cloudflare's rate limiting binding (MCP_CALLS in wrangler.jsonc): 120
// units a minute for each person in each company, counted at the door, after
// the token and before the scope and the MCP server. The 120 is set there, in
// the binding's "limit", and nowhere in the code. A call that adds up the
// whole stockroom costs more units than one that reads a row, because it
// costs more.
//
// WHAT IT IS NOT. The binding counts in each Cloudflare location, and its
// counts are approximate: a burst can pass a little over the limit before the
// counters meet. It is a brake on abuse, not an exact quota. The exact limits
// that matter stay where they are, in a Durable Object: 20 changes a minute
// for each person, and the units of the company's plan for the month.

import { env } from "cloudflare:workers";
import { type TenantContext, tenantKey } from "./tenant";

/** Calls that cost more than one unit: those that add up the whole stockroom. */
export const CALL_WEIGHTS: Record<string, number> = {
  // Every product of every supplier, with its figures.
  open_reorder_form: 2,
  // Up to four panels, each adding up as much as the reorder form.
  show_dashboard: 8,
};

/** How many units a call costs. */
export const unitsOf = (toolName: string | undefined) => (toolName !== undefined && Object.hasOwn(CALL_WEIGHTS, toolName) ? (CALL_WEIGHTS[toolName] ?? 1) : 1);

/**
 * Counts a call against the person's limit. Returns true when the limit is
 * reached and the call must not go ahead.
 */
export async function callLimitReached(tenant: TenantContext, toolName: string | undefined): Promise<boolean> {
  const { success } = await env.MCP_CALLS.limit({ key: tenantKey(tenant, "user", tenant.userId), delta: unitsOf(toolName) });
  return !success;
}
