// The create_order tool: the one tool that writes.
//
// Like every tool here, it takes no company and no user as input, and no
// SQL. It works for the caller that the front door verified, and does its
// database work inside forTenant (see for-tenant.ts), in a transaction that
// may write. The checks and the saving are in orders.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { didNotAnswer } from "./failures";
import { SaveNotConfirmed, forTenant } from "./for-tenant";
import { allowedOrderDays, recordOrder } from "./orders";
import { asDay } from "./periods";
import { ADDS_A_RECORD, errorResult, result, rupees, tableAsText } from "./results";
import { runTool } from "./tool-call";
import { NO_CONTROL_CHARACTERS, dayInput, noControlCharacters, onlyTakes } from "./tool-inputs";

/** What the model is told when an order could not be saved. Each one says whether trying again is safe. */
const NOT_RECORDED_IN_TIME =
  "The order was not recorded: the sales database did not answer in time. It may be waking up after a quiet spell, or busy with other orders. Nothing was saved, so it is safe to try again in a few seconds.";
const NOT_RECORDED =
  "The order was not recorded: the sales database could not save it. It is a fault on the server's side, not in what you sent. Nothing was saved, so it is safe to try again once. If it fails again, tell the user the order was not recorded.";
const NOT_CONFIRMED =
  "The sales database did not confirm that the order was saved, so it may or may not be recorded. Before trying again, call list_orders and look for it among the newest orders, so that it is not recorded twice.";

const CREATE_ORDER_FIELDS = ["customer", "items", "ordered_on"];

/** Registers create_order on a server, for the caller a request was verified for. */
export function registerCreateOrder(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Record an order",
      description:
        "Record one new order for an existing customer of the signed-in user's company, with one line for each product. Name the customer by their full name or email, and each product by its full name. The server looks them up, gives the order the next order number, and copies each product's list price of today onto the order: a price can never be sent. The order and all its lines are saved together or not at all. Call it only when the user has clearly asked to record an order and has given the customer, the products and the quantities. Never guess any of them. Every call records a new order, so do not call it again for an order that was already recorded. If a name is not found, the reply lists the closest names: ask the user which one they meant.",
      inputSchema: z.strictObject(
        {
          customer: z
            .string({ error: "customer must be the customer's full name or email." })
            .trim()
            .min(1, "customer must be the customer's full name or email.")
            .max(120, "customer must be at most 120 characters.")
            .regex(NO_CONTROL_CHARACTERS, noControlCharacters("customer"))
            .describe("The customer's full name, such as Lahore Traders, or their email. Capitals do not matter."),
          items: z
            .array(
              z.strictObject(
                {
                  product: z
                    .string({ error: "product must be the product's full name." })
                    .trim()
                    .min(1, "product must be the product's full name.")
                    .max(120, "product must be at most 120 characters.")
                    .regex(NO_CONTROL_CHARACTERS, noControlCharacters("product"))
                    .describe("The product's full name, such as Cooking Oil 5L."),
                  quantity: z
                    .number({ error: "quantity must be a whole number from 1 to 100000." })
                    .int("quantity must be a whole number from 1 to 100000.")
                    .min(1, "quantity must be a whole number from 1 to 100000.")
                    .max(100_000, "quantity must be a whole number from 1 to 100000.")
                    .describe("How many units, a whole number from 1 to 100000."),
                },
                {
                  error: onlyTakes(
                    "An item",
                    ["product", "quantity"],
                    "The price is copied from the product by the server and cannot be sent.",
                  ),
                },
              ),
              { error: "items must be a list of products, each with product and quantity." },
            )
            .min(1, "items must hold at least one product.")
            .max(50, "items may hold at most 50 products. Record a bigger order as two orders.")
            .describe("The products on the order. List each product once, with its total quantity."),
          ordered_on: dayInput("ordered_on")
            .optional()
            .describe("The day the order was placed, as YYYY-MM-DD. Leave it out for today. It may be up to a year back."),
        },
        {
          error: onlyTakes(
            "create_order",
            CREATE_ORDER_FIELDS,
            "The company and the user who records the order always come from the signed-in user, and the order number and the prices from the server.",
          ),
        },
      ),
      outputSchema: z.object({
        order: z.object({
          order_no: z.string().describe("The number the server gave the order."),
          ordered_on: z.string(),
          customer: z.string(),
          city: z.string(),
          lines: z.array(
            z.object({
              product: z.string(),
              quantity: z.number(),
              unit_price: z.number().describe("The product's list price when the order was recorded, in rupees."),
              line_total: z.number(),
            }),
          ),
          total: z.number().describe("What the order is worth, in rupees."),
          largeSale: z
            .boolean()
            .nullable()
            .describe("True when the order is worth more than the company's own threshold for a large sale (see get_company_settings). Null when the company has not set one."),
          salesThreshold: z.number().nullable().describe("That threshold, or null when the company has not set one."),
        }),
      }),
      annotations: ADDS_A_RECORD,
    },
    (input) =>
      runTool(
        "create_order",
        tenant,
        async () => {
          const today = new Date();
          const orderedOn = input.ordered_on ?? asDay(today);
          const { earliest, latest } = allowedOrderDays(today);
          if (orderedOn < earliest || orderedOn > latest) {
            return errorResult(
              `ordered_on must be from ${earliest} to ${latest}: an order may be dated up to a year back and not in the future. Nothing was recorded.`,
            );
          }
          // The same name twice is caught here. Two spellings of one product are caught once the names are looked up.
          const names = input.items.map((item) => item.product.toLowerCase());
          const twice = input.items.find((item, index) => names.indexOf(item.product.toLowerCase()) !== index);
          if (twice) {
            return errorResult(`${twice.product} is listed twice. Put each product once, with the total quantity. Nothing was recorded.`);
          }

          const outcome = await forTenant(
            tenant,
            (db) => recordOrder(db, tenant.orgId, tenant.userId, { customer: input.customer, items: input.items, orderedOn }),
            "write",
          );
          if ("problem" in outcome) return errorResult(`${outcome.problem} Nothing was recorded.`);

          const { order } = outcome;
          return result(
            [
              `Recorded order ${order.order_no} for ${order.customer} (${order.city}), dated ${order.ordered_on}.`,
              ...tableAsText({ columns: ["product", "quantity", "unit_price", "line_total"], rows: order.lines }),
              `Total: ${rupees(order.total)}. Each price is the product's list price today, copied onto the order.`,
              // The company's own rule, compared by the database. Nothing is said when it does not apply.
              ...(order.largeSale && order.salesThreshold !== null
                ? [`This is a large sale for your company: it is over the threshold of ${order.salesThreshold.toLocaleString("en-US")} in its settings.`]
                : []),
            ].join("\n"),
            { order },
          );
        },
        (error) => (error instanceof SaveNotConfirmed ? NOT_CONFIRMED : didNotAnswer(error) ? NOT_RECORDED_IN_TIME : NOT_RECORDED),
      ),
  );
}
