// The check that keeps a tool for admins only.
//
// Membership decides which company's data a call may touch. The role decides
// what the call may do there. The role in the tenant context was read from
// the membership table for this very request (see tenant.ts), so an admin
// who was made a member a moment ago is already a member here.

import { type ToolResult, errorResult } from "./results";
import type { TenantContext } from "./tenant";

/**
 * Returns the refusal for a caller who is not an admin, or null for an admin.
 * `what` finishes the sentence "only an admin of your company can ...".
 *
 * The words say what happened (403), why, that trying again will not help,
 * and who can do it instead. A model that is only told "error" tries again.
 */
export function refusalUnlessAdmin(tenant: TenantContext, what: string): ToolResult | null {
  if (tenant.role === "admin") return null;
  return errorResult(
    `Not allowed (403 Forbidden): only an admin of your company can ${what}, and your role is member. Calling this tool again will give the same answer. An admin of your company can do it, or can make you an admin.`,
  );
}
