// The dashboard (step 19), across companies: can any view of one company's
// dashboard ever show anything of another company, or of another person in
// the same company?
//
// Two companies in the same tables: Alpha and Bravo. The dashboard takes no
// company: every view is filled inside the caller's own transaction.

import { beforeAll, describe, expect, it } from "vitest";
import { DASHBOARD_VIEWS, type Dashboard, dashboardSchema } from "../../src/widget-contract";
import { memberOf } from "../../test/companies";
import { mcpClient, textOf } from "../../test/mcp";
import { opened, withoutRowLevelSecurity } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, ALPHA_REVENUE, BRAVO_ONLY, BRAVO_REVENUE, type User, alphaAndBravo } from "./two-companies";

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await alphaAndBravo());
});

/** Every view of the catalog, in dashboards of four, as many rows as a panel holds: the dashboards and all their text. */
async function everyView(who: { accessToken: string }): Promise<{ dashboards: Dashboard[]; text: string }> {
  const dashboards: Dashboard[] = [];
  let text = "";
  for (let start = 0; start < DASHBOARD_VIEWS.length; start += 4) {
    const panels = DASHBOARD_VIEWS.slice(start, start + 4).map((show) => ({ show, limit: 12 }));
    const reply = await mcpClient(who.accessToken).callTool("show_dashboard", { panels });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    dashboards.push(dashboardSchema.parse(reply.result.structuredContent));
    text += textOf(reply);
  }
  return { dashboards, text };
}

/** The revenue on a set of dashboards' KPI cards: all time, as no time was asked for. */
function revenueOf(dashboards: Dashboard[]): number | undefined {
  const totals = dashboards.flatMap((dashboard) => dashboard.panels).find((panel) => panel.view === "totals");
  return totals?.part === "kpis" ? totals.figures[0]?.value : undefined;
}

describe("every view of the dashboard, across companies", () => {
  it("shows each company its own figures, and nothing of the other's", async () => {
    const ofAlpha = await everyView(alpha);
    const ofBravo = await everyView(bravo);
    const alphaSaw = JSON.stringify(ofAlpha.dashboards) + ofAlpha.text;
    const bravoSaw = JSON.stringify(ofBravo.dashboards) + ofBravo.text;

    expect(alphaSaw).not.toMatch(BRAVO_ONLY);
    expect(bravoSaw).not.toMatch(ALPHA_ONLY);
    // And each its own sales, to the rupee.
    expect(revenueOf(ofAlpha.dashboards)).toBe(ALPHA_REVENUE);
    expect(revenueOf(ofBravo.dashboards)).toBe(BRAVO_REVENUE);
  });

  it("fills a dashboard on one connection, in one transaction, for each call", async () => {
    const start = opened.length;
    await everyView(bravo);
    // One call for every four views, and one connection for each call.
    expect(opened.slice(start)).toHaveLength(Math.ceil(DASHBOARD_VIEWS.length / 4));
  });

  it("keeps to the caller's company with row-level security out of the way", async () => {
    // As the owner, the database hides nothing: only the queries' own "where org_id = $1" keeps Bravo's rows out.
    const { dashboards, text } = await withoutRowLevelSecurity(() => everyView(alpha));
    const saw = JSON.stringify(dashboards) + text;
    expect(saw).not.toMatch(BRAVO_ONLY);
    expect(revenueOf(dashboards)).toBe(ALPHA_REVENUE);
  });
});

describe("a person's own work, inside one company", () => {
  it("shows each person their own draft, never a colleague's", async () => {
    await mcpClient(alpha.accessToken).callTool("add_to_draft", { customer: ALPHA_OWN.email, items: [{ product: ALPHA_OWN.product, quantity: 3 }] });
    const colleague = await memberOf(alpha, "Alpha Admin");

    const draftOf = async (who: { accessToken: string }) => {
      const reply = await mcpClient(who.accessToken).callTool("show_dashboard", { panels: [{ show: "my_draft" }] });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      return dashboardSchema.parse(reply.result.structuredContent);
    };
    const admins = await draftOf(alpha);
    const theirs = await draftOf(colleague);

    expect(JSON.stringify(admins.panels[0])).toContain(ALPHA_OWN.product);
    expect(theirs.panels[0]).toMatchObject({ part: "table", rows: [], empty: "You have no draft order. add_to_draft starts one." });
    expect(JSON.stringify(theirs)).not.toContain(ALPHA_OWN.product);
  });
});
