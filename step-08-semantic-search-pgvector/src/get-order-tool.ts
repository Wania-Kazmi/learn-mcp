// The get_order tool: one order, with its lines, found by its number.
//
// AN ORDER NUMBER IS UNIQUE INSIDE A COMPANY, NOT ACROSS COMPANIES. The tool
// takes the number and nothing else. The company is the tenant's, from the
// verified token. So an order of another company with that very number is,
// for this caller, an order that does not exist. The reply says so in the
// same words as for a number that no company has, and it does not repeat
// the number. A model that guesses numbers learns nothing about anybody else.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./for-tenant";
import { orderByNumber } from "./orders";
import { READS_ONLY, result, rupees, tableAsText } from "./results";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";

const ORDER_NO_HELP = "order_no must be an order number such as SO-1042: letters, digits and dashes, at most 64 characters.";

/** Registers get_order on a server, for the tenant a request was verified for. */
export function registerGetOrder(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_order",
    {
      title: "Get one order",
      description:
        "Show one order of the signed-in user's company, found by its number: the customer, the day, every product on it with its quantity and price, and the total. Use it when the user names an order, such as SO-1042. An order number belongs to one company. The tool only looks in the company the user connected as, and returns order: null when that company has no order with this number. To find orders by customer, product or date, use list_orders. Amounts are in rupees.",
      inputSchema: z.strictObject(
        {
          order_no: z
            .string({ error: ORDER_NO_HELP })
            .trim()
            // The server writes every number in capitals, so "so-1042" means SO-1042.
            .toUpperCase()
            .regex(/^[A-Z0-9][A-Z0-9-]{0,63}$/, ORDER_NO_HELP)
            .describe("The order's number, such as SO-1042. Capitals do not matter."),
        },
        { error: onlyTakes("get_order", ["order_no"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: z.object({
        order: z
          .object({
            order_no: z.string(),
            ordered_on: z.string().describe("The day the order was placed, as YYYY-MM-DD."),
            customer: z.string(),
            city: z.string(),
            lines: z.array(
              z.object({
                product: z.string(),
                quantity: z.number(),
                unit_price: z.number().describe("The price of one unit on this order, in rupees."),
                line_total: z.number(),
              }),
            ),
            total: z.number().describe("What the order is worth, in rupees."),
          })
          .nullable()
          .describe("The order, or null when the user's company has no order with this number."),
      }),
      annotations: READS_ONLY,
    },
    ({ order_no }) =>
      runTool("get_order", tenant, async () => {
        const order = await forTenant(tenant, (db) => orderByNumber(db, tenant.orgId, order_no));

        // Not an error: the question was understood, and the answer is "no such order".
        if (!order) {
          return result("Your company has no order with that number. list_orders shows the orders it has, newest first.", { order: null });
        }
        return result(
          [
            `Order ${order.order_no} for ${order.customer} (${order.city}), dated ${order.ordered_on}.`,
            ...tableAsText({ columns: ["product", "quantity", "unit_price", "line_total"], rows: order.lines }),
            `Total: ${rupees(order.total)}.`,
          ].join("\n"),
          { order },
        );
      }),
  );
}
