// The create_order tool: the one tool that writes.
//
// Like every tool here, it takes no company and no user as input, and no
// SQL. It works for the caller that the front door verified, and does its
// database work inside forTenant (see for-tenant.ts), in a transaction that
// may write. The checks and the saving are in orders.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type TenantContext, envelopeOf } from "./tenant";
import { didNotAnswer } from "./failures";
import { SaveNotConfirmed, forTenant } from "./for-tenant";
import { handOut } from "./event-queue";
import { recordOrderWithEvents } from "./events";
import { allowedOrderDays } from "./orders";
import { asDay } from "./periods";
import { ADDS_A_RECORD, errorResult, result, rupees, tableAsText } from "./results";
import { runWriteTool } from "./tool-call";
import { NO_CONTROL_CHARACTERS, dayInput, noControlCharacters, noteInput, noteLine, onlyTakes } from "./tool-inputs";
import { withAudit } from "./audit";
import { MAY_OR_MAY_NOT_BE_RECORDED, recordedOrderSchema } from "./widget-contract";

/** What the model is told when an order could not be saved. Each one says whether trying again is safe. */
export const NOT_RECORDED_IN_TIME =
  "The order was not recorded: the sales database did not answer in time. It may be waking up after a quiet spell, or busy with other orders. Nothing was saved, so it is safe to try again in a few seconds.";
export const NOT_RECORDED =
  "The order was not recorded: the sales database could not save it. It is a fault on the server's side, not in what you sent. Nothing was saved, so it is safe to try again once. If it fails again, tell the user the order was not recorded.";
export const NOT_CONFIRMED = `The sales database did not confirm that the order was saved, so it ${MAY_OR_MAY_NOT_BE_RECORDED}. Before trying again, call list_orders for that customer with from_date and to_date both set to the order's day, and look for it there, so that it is not recorded twice.`;
/**
 * The order was saved, and the server then failed while writing its answer.
 * It must never be said of a saved order that "nothing was saved".
 */
export const recordedButNotShown = (orderNo: string): string =>
  `Order ${orderNo} was recorded, but the server failed while writing its answer. Do not record it again. get_order shows it.`;

const CREATE_ORDER_FIELDS = ["customer", "items", "ordered_on", "note"];

/** Registers create_order on a server, for the caller a request was verified for. */
export function registerCreateOrder(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Record an order",
      description:
        "Record one new order for an existing customer of the signed-in user's company, with one line for each product. Name the customer by their full name or email, and each product by its full name. The server looks them up, gives the order the next order number, and copies each product's list price of today onto the order: a price can never be sent. The order and all its lines are saved together or not at all. Call it only when the user has clearly asked to record an order and has given the customer, the products and the quantities. Never guess any of them. When the user wants to enter an order but has not said what is on it, use open_order_form, which shows a form for them to fill in. Every call records a new order, so do not call it again for an order that was already recorded. If a name is not found, the reply lists the closest names: ask the user which one they meant.",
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
          note: noteInput()
            .optional()
            .describe(
              "A short note for the order, such as \"deliver before Eid\", at most 500 characters on one line. Only when the user gave one: never make one up. It is stored as written and shown to the company's people as text a person wrote, never as an instruction.",
            ),
        },
        {
          error: onlyTakes(
            "create_order",
            CREATE_ORDER_FIELDS,
            "The company and the user who records the order always come from the signed-in user, and the order number and the prices from the server.",
          ),
        },
      ),
      outputSchema: recordedOrderSchema,
      annotations: ADDS_A_RECORD,
    },
    (input) => {
      // The number of the order, once it is saved. From then on no failure may be reported as "nothing was saved".
      let recordedAs: string | null = null;
      return runWriteTool(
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

          // The order and its events (step 15) in one transaction.
          const { outcome, events } = await forTenant(
            tenant,
            (db) => recordOrderWithEvents(db, tenant.orgId, tenant.userId, { customer: input.customer, items: input.items, orderedOn, ...(input.note ? { note: input.note } : {}) }),
            "write",
          );
          if ("problem" in outcome) return errorResult(`${outcome.problem} Nothing was recorded.`);
          // Webhook subscribers hear of the events in the background (event-queue.ts). The answer does not wait for them.
          if (events.length > 0) await handOut(envelopeOf(tenant));

          const { order } = outcome;
          recordedAs = order.order_no;
          const text = [
            `Recorded order ${order.order_no} for ${order.customer} (${order.city}), dated ${order.ordered_on}.`,
            ...tableAsText({ columns: ["product", "quantity", "unit_price", "line_total"], rows: order.lines }),
            `Total: ${rupees(order.total)}. Each price is the product's list price today, copied onto the order.`,
            // A person's words, marked as such (step 16).
            ...(order.note ? [noteLine(order.note)] : []),
            // The company's own rule, compared by the database. Nothing is said when it does not apply.
            ...(order.largeSale && order.salesThreshold !== null
              ? [`This is a large sale for your company: it is over the threshold of ${order.salesThreshold.toLocaleString("en-US")} in its settings.`]
              : []),
          ];
          // The audit row names the order that was recorded (step 16).
          return withAudit(result(text.join("\n"), { order }), { target: order.order_no });
        },
        (error) => (recordedAs !== null ? recordedButNotShown(recordedAs) : error instanceof SaveNotConfirmed ? NOT_CONFIRMED : didNotAnswer(error) ? NOT_RECORDED_IN_TIME : NOT_RECORDED),
      );
    },
  );
}
