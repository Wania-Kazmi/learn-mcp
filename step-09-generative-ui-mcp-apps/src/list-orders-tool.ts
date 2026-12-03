// The list_orders tool: one page of the company's orders, newest first.
//
// Like every tool here, it takes no company and no user as input, and no
// SQL. It works for the caller that the front door verified, and does its
// database work inside forTenant (see for-tenant.ts). The query behind it is
// in orders.ts, and the note it hands out for the next page is in cursor.ts.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { CURSOR_MAX_LENGTH, type Search, USUAL_ORDERS_ON_A_PAGE, readCursor, sameSearch, writeCursor } from "./cursor";
import { forTenant } from "./for-tenant";
import { type After, listOrders } from "./orders";
import { type DateRange, addDays, describeRange, rangeOf } from "./periods";
import { READS_ONLY, errorResult, result, rupees, tableAsText } from "./results";
import { runTool } from "./tool-call";
import { limitInputWithoutUsual, onlyTakes, partOfName, whenInputs } from "./tool-inputs";
import { orderRowSchema, ordersPageSchema } from "./widget-contract";
import { screenUri } from "./widgets";

const LIST_ORDERS_FIELDS = ["period", "from_date", "to_date", "customer", "product", "limit", "cursor"];

/** Registers list_orders on a server, for the caller a request was verified for. */
export function registerListOrders(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the orders of the signed-in user's company, newest first, one page at a time. In an app that shows screens, they appear as a table on screen. Use it when the user wants to see, browse or look through orders. Narrow the list by time (a period by name, or from_date and to_date), by part of a customer's name, or by part of a product's name. Every page also says how many orders the search matches in all and what they are worth, so you rarely need every page. When nextCursor is not null there are more orders: the table has a button for the next page, and you can call list_orders again with that cursor, and nothing else, to get it yourself. Amounts are in rupees. A page shows each order's total, not its products: to see what is on one order, use get_order with its number. For totals use get_sales_summary, which shows a chart by month, product or customer, instead of adding up pages. The user sees the table, so do not repeat every row in your reply: say what the table shows and point out what matters.",
      inputSchema: z.strictObject(
        {
          ...whenInputs,
          customer: partOfName("customer").optional().describe("Part of a customer's name. Capitals do not matter."),
          product: partOfName("product")
            .optional()
            .describe("Part of a product's name. Only orders that hold such a product are listed. Capitals do not matter."),
          limit: limitInputWithoutUsual(
            `How many orders to return on a page, from 1 to 50. A first page holds ${USUAL_ORDERS_ON_A_PAGE} unless you say otherwise. A next page is as long as the page before it, so there is no need to send limit again with a cursor.`,
          ),
          cursor: z
            .string({ error: "cursor must be the nextCursor of an earlier list_orders result." })
            .max(CURSOR_MAX_LENGTH, "cursor must be the nextCursor of an earlier list_orders result.")
            .optional()
            .describe(
              "The nextCursor of the page before, to get the page after it. The cursor remembers the search and the page length, so send it alone.",
            ),
        },
        { error: onlyTakes("list_orders", LIST_ORDERS_FIELDS, "The company always comes from the signed-in user.") },
      ),
      outputSchema: ordersPageSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool: the orders table (see widgets.ts).
      // A chat app that shows no screens ignores this and shows the text below.
      _meta: { ui: { resourceUri: screenUri("orders-table") } },
    },
    (input) =>
      runTool("list_orders", tenant, async () => {
        const sent: Search = {
          period: input.period,
          from_date: input.from_date,
          to_date: input.to_date,
          customer: input.customer,
          product: input.product,
        };

        let search = sent;
        let range: DateRange;
        let after: After = null;
        let shownBefore = 0;
        // How long a page is: what the caller asks for now, else what the page before used.
        let pageLength = input.limit ?? USUAL_ORDERS_ON_A_PAGE;

        if (input.cursor === undefined) {
          const when = rangeOf(sent, new Date());
          if ("problem" in when) return errorResult(when.problem);
          range = when.range;
        } else {
          const cursor = await readCursor(tenant, input.cursor);
          if (!cursor) {
            return errorResult(
              "cursor is not one this server gave you for this company. Call list_orders again without a cursor to start from the newest order.",
            );
          }
          // With a cursor the search may be left out. If it is sent, it must be the cursor's own.
          const sentASearch = Object.values(sent).some((value) => value !== undefined);
          if (sentASearch && !sameSearch(sent, cursor.search)) {
            return errorResult(
              "This cursor belongs to a different search. To continue that search, send the cursor alone. To start a new search, leave the cursor out.",
            );
          }
          search = cursor.search;
          range = { from: cursor.from, to: cursor.to };
          after = { day: cursor.afterDay, orderNo: cursor.afterOrderNo };
          shownBefore = cursor.shown;
          pageLength = input.limit ?? cursor.limit;
        }

        const filters = { range, customer: search.customer ?? null, product: search.product ?? null };
        const page = await forTenant(tenant, (db) => listOrders(db, tenant.orgId, filters, after, pageLength));

        const last = page.orders.at(-1);
        const nextCursor =
          page.more && last
            ? await writeCursor(tenant, {
                search,
                from: range.from,
                to: range.to,
                afterDay: last.ordered_on,
                afterOrderNo: last.order_no,
                shown: shownBefore + page.orders.length,
                limit: pageLength,
              })
            : null;

        const narrowedBy = [
          describeRange(range),
          ...(filters.customer ? [`customer contains "${filters.customer}"`] : []),
          ...(filters.product ? [`product contains "${filters.product}"`] : []),
        ].join(", ");
        const { matching } = page;

        let text: string[];
        if (matching.orders === 0) {
          const narrowed = range.from || range.to || filters.customer || filters.product;
          text = [
            `No orders match (${narrowedBy}).`,
            narrowed
              ? "Try a wider search: a longer time, or a shorter part of the name."
              : "Your company has no orders yet. create_order records one.",
          ];
        } else if (page.orders.length === 0) {
          text = [`No more orders. All ${matching.orders.toLocaleString("en-US")} matching orders have been shown.`];
        } else {
          const left = matching.orders - shownBefore - page.orders.length;
          text = [
            `Orders ${shownBefore + 1} to ${shownBefore + page.orders.length} of ${matching.orders.toLocaleString("en-US")}, newest first (${narrowedBy}):`,
            ...tableAsText({ columns: Object.keys(orderRowSchema.shape), rows: page.orders }),
            `All ${matching.orders.toLocaleString("en-US")} matching orders together are worth ${rupees(matching.revenue)}, from ${matching.firstOrderOn} to ${matching.lastOrderOn}.`,
            nextCursor
              ? `${Math.max(left, 1).toLocaleString("en-US")} more. For the next page call list_orders with only this cursor: ${nextCursor}`
              : "This is the last page.",
          ];
        }

        return result(text.join("\n"), {
          orders: page.orders,
          returned: page.orders.length,
          nextCursor,
          matching,
          search: {
            from_date: range.from,
            to_date: range.to ? addDays(range.to, -1) : null,
            customer: filters.customer,
            product: filters.product,
          },
        });
      }),
  );
}
