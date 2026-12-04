// The show_dashboard tool: a dashboard of the stockroom that the model
// describes and the server fills.
//
// The model sends a title and one to four views from a fixed catalog: an
// "approved parts" screen (book lesson 20.10). The server fills every view
// with the company's own figures (dashboard.ts), and the dashboard screen
// draws them (widgets/screens/dashboard.tsx). Like every tool here, it
// takes no company and no person: both come from the verified token, and
// the views read only through forTenant.
//
// It only reads. Recording a movement or an order stays with its own tool
// and its own checks: a dashboard is for looking.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARED_DAYS, SLOW_DAYS, fillDashboard, problemWith } from "./dashboard";
import { PLAIN_LINE } from "./playbook";
import { READS_ONLY, errorResult, result } from "./results";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { DASHBOARD_VIEWS, MOST_PANELS, MOST_ROWS_IN_A_PANEL, VIEWS_WITH_A_CHOICE, dashboardSchema } from "./widget-contract";
import { screenUri } from "./widgets";

const DASHBOARD_FIELDS = ["title", "panels"];
const PANEL_FIELDS = ["show", "as", "limit"];
const TITLE_HELP = "title must be 1 to 60 characters of plain text on one line.";
const PANELS_HELP = `panels must hold 1 to ${MOST_PANELS} views.`;
const LIMIT_HELP = `limit must be a whole number from 1 to ${MOST_ROWS_IN_A_PANEL}.`;

/** What the model reads to choose this tool, and to choose its views. */
export const DASHBOARD_DESCRIPTION = [
  "Show a dashboard of the stockroom of the signed-in user's company, as it stands today: one to four panels, chosen from a fixed list of views, which the server fills with the company's own figures. In an app that shows screens it appears as a dashboard on screen, with KPI cards, charts and tables.",
  "Use it when the person asks for an overview of the stock, how the stockroom is doing, or for several of these at once: what the stock is worth, what is low, stock by category, how much goes out each month, what is on order, or what does not sell.",
  "Do not use it to look up products (list_stock), to decide what to order (open_reorder_form), or for one order (get_purchase_order).",
  `The views: stock_totals (what the stock is worth and the units on hand, each with its change against ${COMPARED_DAYS} days ago, how many products are low, and how many purchase orders are not finished); low_stock (products at or below their reorder level); stock_by_category (what each category is worth: a chart, or a table with as); movements_by_month (the units that went out each month, with this month so far: a chart, or a table with as that also has deliveries and corrections; limit is the number of months); open_orders (purchase orders that wait, or still have goods to come); slow_stock (stock of which none went out for ${SLOW_DAYS} days or more, the most money first).`,
  "It takes no time: a stockroom is looked at as it stands. Every figure comes from the database, never from you.",
].join(" ");

/** Registers show_dashboard on a server, for the caller a request was verified for. */
export function registerDashboard(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show a stock dashboard",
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
            .describe('A short title in the person\'s own terms, such as "The stockroom this morning". Shown as text.'),
          panels: z
            .array(
              z.strictObject(
                {
                  show: z.enum(DASHBOARD_VIEWS, { error: `show must be one of: ${DASHBOARD_VIEWS.join(", ")}.` }).describe("The view to show (see the tool's description)."),
                  as: z
                    .enum(["chart", "table"], { error: 'as must be "chart" or "table".' })
                    .optional()
                    .describe(`A chart or a table, for ${VIEWS_WITH_A_CHOICE.join(" and ")} only. A chart unless the person wants exact figures.`),
                  limit: z.number({ error: LIMIT_HELP }).int(LIMIT_HELP).min(1, LIMIT_HELP).max(MOST_ROWS_IN_A_PANEL, LIMIT_HELP).optional().describe(`How many rows, groups or months, from 1 to ${MOST_ROWS_IN_A_PANEL}. Usually 5 to 8 for a list, and 6 months for movements_by_month.`),
                },
                { error: onlyTakes("A panel of show_dashboard", PANEL_FIELDS, "A view never takes a company: it always comes from the signed-in user.") },
              ),
              { error: PANELS_HELP },
            )
            .min(1, PANELS_HELP)
            .max(MOST_PANELS, PANELS_HELP)
            .describe(`One to ${MOST_PANELS} views, in the order to show them, each at most once.`),
        },
        { error: onlyTakes("show_dashboard", DASHBOARD_FIELDS, "The company always comes from the signed-in user, and a dashboard always shows today.") },
      ),
      outputSchema: dashboardSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool: the dashboard (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("dashboard") } },
    },
    ({ title, panels }) =>
      runTool("show_dashboard", tenant, async () => {
        const problem = problemWith(panels);
        if (problem) return errorResult(problem);
        const { dashboard, text } = await fillDashboard(tenant, { ...(title ? { title } : {}), panels }, new Date());
        return result(text, dashboard);
      }),
  );
}
