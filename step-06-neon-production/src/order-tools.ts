// The three tools of this step: page through orders, add up sales, record an order.
// Each one has a file of its own.

import type { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./caller";
import { registerCreateOrder } from "./create-order-tool";
import { registerListOrders } from "./list-orders-tool";
import { registerSalesSummary } from "./sales-summary-tool";

/**
 * Registers the three tools on a server. The factory calls this for every
 * request, with the caller that request was verified for.
 */
export function registerOrderTools(server: McpServer, caller: Caller): void {
  registerListOrders(server, caller);
  registerSalesSummary(server, caller);
  registerCreateOrder(server, caller);
}
