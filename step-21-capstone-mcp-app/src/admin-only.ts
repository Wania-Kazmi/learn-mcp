// The check that keeps a tool for managers only.
//
// Membership decides which company's data a call may touch. The role decides
// what the call may do there. A company has two kinds of people:
//
//   a manager   the company's owner, or a person the owner made an admin.
//               Approves and cancels purchase orders, keeps the products and
//               suppliers, sets the company's rules, manages its people.
//   staff       everybody else. Looks up stock, records what happens to it,
//               asks for purchase orders.
//
// The role in the tenant context was read from the membership table for this
// very request (see tenant.ts), so a manager who was made staff a moment ago
// is already staff here.

import { type ToolResult, errorResult } from "./results";
import type { TenantContext } from "./tenant";

/** What the two roles are called in every answer. The sign-in database calls them admin and member. */
export const roleWord = (role: TenantContext["role"]): "manager" | "staff" => (role === "admin" ? "manager" : "staff");

/** True for a manager of the company. */
export const isManager = (tenant: Pick<TenantContext, "role">): boolean => tenant.role === "admin";

/**
 * Returns the refusal for a caller who is not a manager, or null for a
 * manager. `what` finishes the sentence "only a manager of your company can ...".
 *
 * The words say what happened (403), why, that trying again will not help,
 * and who can do it instead. A model that is only told "error" tries again.
 */
export function refusalUnlessManager(tenant: TenantContext, what: string): ToolResult | null {
  if (isManager(tenant)) return null;
  return errorResult(
    `Not allowed (403 Forbidden): only a manager of your company can ${what}, and you are one of its staff. Calling this tool again will give the same answer. A manager of your company can do it, or can make you a manager.`,
  );
}
