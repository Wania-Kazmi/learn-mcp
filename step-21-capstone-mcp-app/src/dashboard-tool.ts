// The show_dashboard tool (step 19): a sales dashboard that the model
// describes and the server fills.
//
// The model sends a title, a time and one to four views from a fixed
// catalog: an "approved parts" screen (book lesson 20.10). The server fills
// every view with the company's own figures (dashboard.ts), and the
// dashboard screen draws them (widgets/screens/dashboard.tsx). Like every
// tool here, it takes no company and no person: both come from the verified
// token, and the views read only through forTenant.
//
// It only reads. Recording an order, approving a report or importing stay
// with their own tools and their own checks: a dashboard is for looking.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { fillDashboard, problemWith } from "./dashboard";
import { rangeOf } from "./periods";
import { PLAIN_LINE } from "./playbook";
import { READS_ONLY, errorResult, result } from "./results";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes, whenInputs } from "./tool-inputs";
import { DASHBOARD_VIEWS, MOST_PANELS, MOST_ROWS_IN_A_PANEL, VIEWS_WITH_A_CHOICE, dashboardSchema } from "./widget-contract";
import { screenUri } from "./widgets";

const DASHBOARD_FIELDS = ["title", "period", "from_date", "to_date", "panels"];
const PANEL_FIELDS = ["show", "as", "limit"];
const TITLE_HELP = "title must be 1 to 60 characters of plain text on one line.";
const PANELS_HELP = `panels must hold 1 to ${MOST_PANELS} views.`;

/** What the model reads to choose this tool, and to choose its views. */
export const DASHBOARD_DESCRIPTION = [
  "Show a sales dashboard of the signed-in user's company: one to four panels, chosen from a fixed list of views, which the server fills with the company's own figures. In an app that shows screens it appears as a dashboard on screen, with KPI cards, charts and tables.",
  "Use it when the person asks how the company did over a time (an overview), how a time compares with the one before, for a sales forecast, for revenue by category or by city, for the slowest-selling products, or for several of these at once, such as their own work at a glance.",
  "Do not use it for one breakdown by month, by product or by customer: get_sales_summary draws that chart. To browse orders use list_orders, to follow one report use get_report_status, and to record an order use open_order_form.",
  "The views: totals (revenue, orders, units and average order, each with its change against the period before); by_month, by_product, by_customer, by_category and by_city (a chart, or a table with as); forecast (the next 3 months, estimated from the last 12 complete months whatever the period: an estimate, not a promise); slow_products (fewest units first); recent_orders; my_draft (the person's draft order); my_imports (their newest import); reports (the company's newest sales report); recent_events (the last 7 days).",
  'Choose the time with period ("last_quarter" is the calendar quarter before this one) or with from_date and to_date. Amounts are in rupees. Every figure comes from the database, never from you.',
].join(" ");

/** Registers show_dashboard on a server, for the caller a request was verified for. */
export function registerDashboard(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show a sales dashboard",
      description: DASHBOARD_DESCRIPTION,
      inputSchema: z.strictObject(
        {
          title: z
            .string({ error: TITLE_HELP })
            .trim()
            .min(1, TITLE_HELP)
            .max(60, TITLE_HELP)
            .refine((title) => PLAIN_LINE.test(title), "title may hold only plain text on one line: no control or invisible characters, and none of < > ` \\.")
            .optional()
            .describe('A short title in the person\'s own terms, such as "How we did in Q3". Shown as text.'),
          ...whenInputs,
          panels: z
            .array(
              z.strictObject(
                {
                  show: z.enum(DASHBOARD_VIEWS, { error: `show must be one of: ${DASHBOARD_VIEWS.join(", ")}.` }).describe("The view to show (see the tool's description)."),
                  as: z
                    .enum(["chart", "table"], { error: 'as must be "chart" or "table".' })
                    .optional()
                    .describe(`A chart or a table, for ${VIEWS_WITH_A_CHOICE.join(", ")} only. A chart unless the person wants exact figures.`),
                  limit: z
                    .number({ error: `limit must be a whole number from 1 to ${MOST_ROWS_IN_A_PANEL}.` })
                    .int(`limit must be a whole number from 1 to ${MOST_ROWS_IN_A_PANEL}.`)
                    .min(1, `limit must be a whole number from 1 to ${MOST_ROWS_IN_A_PANEL}.`)
                    .max(MOST_ROWS_IN_A_PANEL, `limit must be a whole number from 1 to ${MOST_ROWS_IN_A_PANEL}.`)
                    .optional()
                    .describe(`How many rows or groups, from 1 to ${MOST_ROWS_IN_A_PANEL}. Usually 5 for a list, and every month of the time for by_month.`),
                },
                { error: onlyTakes("A panel of show_dashboard", PANEL_FIELDS, "A view never takes a company: it always comes from the signed-in user.") },
              ),
              { error: PANELS_HELP },
            )
            .min(1, PANELS_HELP)
            .max(MOST_PANELS, PANELS_HELP)
            .describe(`One to ${MOST_PANELS} views, in the order to show them, each at most once.`),
        },
        { error: onlyTakes("show_dashboard", DASHBOARD_FIELDS, "The company always comes from the signed-in user.") },
      ),
      outputSchema: dashboardSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool: the dashboard (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("dashboard") } },
    },
    ({ title, period, from_date, to_date, panels }) =>
      runTool("show_dashboard", tenant, async () => {
        const problem = problemWith(panels);
        if (problem) return errorResult(problem);
        const today = new Date();
        const when = { period, from_date, to_date };
        const asked = rangeOf(when, today);
        if ("problem" in asked) return errorResult(asked.problem);
        const { dashboard, text } = await fillDashboard(tenant, { ...(title ? { title } : {}), when, panels }, asked.range, today);
        return result(text, dashboard);
      }),
  );
}
