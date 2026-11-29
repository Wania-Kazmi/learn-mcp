// The get_sales_summary tool: sales added up for any dates, by month, product or customer.
//
// Like every tool here, it takes no company and no user as input, and no
// SQL. It works for the caller that the front door verified, and does its
// database work inside forTenant (see for-tenant.ts). The adding up is in summary.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { forTenant } from "./for-tenant";
import { addDays, describeRange, rangeOf } from "./periods";
import { READS_ONLY, errorResult, result, rupees, tableAsText } from "./results";
import { GROUPINGS, summarize } from "./summary";
import { runTool } from "./tool-call";
import { limitInput, onlyTakes, tableSchema, whenInputs } from "./tool-inputs";

const SUMMARY_FIELDS = ["group_by", "period", "from_date", "to_date", "limit"];

/** Registers get_sales_summary on a server, for the caller a request was verified for. */
export function registerSalesSummary(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Add up the sales of the signed-in user's company for any time, and split the total by month, by product or by customer. It returns the grand totals (orders, units, revenue, average order value) and the biggest groups, and says how much the groups it left out are worth, so the figures always add up. Choose the time with a period by name, or with from_date and to_date for an exact range. Amounts are in rupees. Use it for any question about how much was sold. To see the orders themselves use list_orders.",
      inputSchema: z.strictObject(
        {
          group_by: z
            .enum(GROUPINGS, { error: `group_by must be one of: ${GROUPINGS.join(", ")}.` })
            .describe("How to split the total: by calendar month, by product or by customer."),
          ...whenInputs,
          limit: limitInput(
            12,
            "How many groups to list, from 1 to 50: the products or customers with the most revenue, or the most recent months.",
          ),
        },
        { error: onlyTakes("get_sales_summary", SUMMARY_FIELDS, "The company always comes from the signed-in user.") },
      ),
      outputSchema: tableSchema.extend({
        groupBy: z.enum(GROUPINGS),
        dates: z.object({
          from_date: z.string().nullable().describe("The first day included, or null for no start."),
          to_date: z.string().nullable().describe("The last day included, or null for no end."),
        }),
        totals: z
          .object({
            orders: z.number(),
            units: z.number(),
            revenue: z.number(),
            averageOrderValue: z.number(),
          })
          .describe("Everything sold in these dates, whether or not its group is listed."),
        notShown: z
          .object({ groups: z.number(), revenue: z.number() })
          .describe("The groups left out of rows, and what they are worth together."),
      }),
      annotations: READS_ONLY,
    },
    ({ group_by, period, from_date, to_date, limit }) =>
      runTool("get_sales_summary", tenant, async () => {
        const when = rangeOf({ period, from_date, to_date }, new Date());
        if ("problem" in when) return errorResult(when.problem);
        const { range } = when;

        const summary = await forTenant(tenant, (db) => summarize(db, tenant.orgId, group_by, range, limit));
        const { totals, groups, notShown } = summary;

        const heading = `Sales by ${group_by}, ${describeRange(range)}:`;
        const text =
          totals.orders === 0
            ? [
                heading,
                range.from || range.to
                  ? "No sales in these dates. Try a longer time, such as period all_time."
                  : "Your company has no sales yet. create_order records an order.",
              ]
            : [
                heading,
                `Total: ${rupees(totals.revenue)} in ${totals.orders.toLocaleString("en-US")} orders (${totals.units.toLocaleString("en-US")} units). An average order is worth ${rupees(totals.averageOrderValue)}.`,
                ...tableAsText(groups),
                ...(notShown.groups > 0
                  ? [
                      `${notShown.groups.toLocaleString("en-US")} more (by ${group_by}) are not listed. Together they are worth ${rupees(notShown.revenue)}. Raise limit, up to 50, to see more.`,
                    ]
                  : []),
              ];

        return result(text.join("\n"), {
          groupBy: group_by,
          dates: { from_date: range.from, to_date: range.to ? addDays(range.to, -1) : null },
          totals,
          ...groups,
          notShown,
        });
      }),
  );
}
