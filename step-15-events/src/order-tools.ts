// The tools for orders: page through them, look one up by its number, add up
// sales, record an order, and open the order form. Each one has a file of its own.

import type { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";
import { registerCreateOrder } from "./create-order-tool";
import { registerGetOrder } from "./get-order-tool";
import { registerListOrders } from "./list-orders-tool";
import { registerOpenOrderForm } from "./order-form-tool";
import { registerSalesSummary } from "./sales-summary-tool";

/**
 * Registers the order tools on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerOrderTools(server: McpServer, tenant: TenantContext): void {
  registerListOrders(server, tenant);
  registerGetOrder(server, tenant);
  registerSalesSummary(server, tenant);
  registerCreateOrder(server, tenant);
  registerOpenOrderForm(server, tenant);
}
