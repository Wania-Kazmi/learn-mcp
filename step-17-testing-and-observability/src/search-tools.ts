// The tools of this step: search the policies by meaning, find a product by
// meaning, and (for admins) load a policy document. Each has a file of its own.

import type { McpServer } from "@modelcontextprotocol/server";
import { registerAddPolicyDocument } from "./add-policy-tool";
import { registerFindProducts } from "./find-products-tool";
import { registerSearchSalesPolicy } from "./search-policy-tool";
import type { TenantContext } from "./tenant";

/**
 * Registers the search tools on a server. The factory calls this for every
 * request, with the tenant that request was verified for.
 */
export function registerSearchTools(server: McpServer, tenant: TenantContext): void {
  registerSearchSalesPolicy(server, tenant);
  registerFindProducts(server, tenant);
  registerAddPolicyDocument(server, tenant);
}
