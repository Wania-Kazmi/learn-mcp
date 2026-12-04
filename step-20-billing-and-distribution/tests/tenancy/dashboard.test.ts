// The dashboard (step 19), across companies: can any view of one company's
// dashboard ever show anything of another company, on the shared tables or
// in a company's own database, or of another person in the same company?
//
// Two companies: Alpha on the shared tables, and Bravo, an enterprise company
// with a database of its own. The shared database also holds a stale copy of
// Bravo's rows (a trap: a wrong route would read it). The dashboard takes no
// company: every view is filled inside the caller's own transaction.

import { beforeAll, describe, expect, it } from "vitest";
import { DASHBOARD_VIEWS, type Dashboard, dashboardSchema } from "../../src/widget-contract";
import { memberOf } from "../../test/companies";
import { mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, withoutRowLevelSecurity } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, ALPHA_REVENUE, BRAVO_ONLY, BRAVO_REVENUE, type User, WRONG_DATABASE, sharedAndDedicated } from "./two-companies";

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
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
    // Nor the rows of a database the company does not use.
    expect(alphaSaw).not.toMatch(WRONG_DATABASE);
    expect(bravoSaw).not.toMatch(WRONG_DATABASE);
    // And each its own sales, to the rupee: Bravo's from its own database, never the stale copy in the shared one.
    expect(revenueOf(ofAlpha.dashboards)).toBe(ALPHA_REVENUE);
    expect(revenueOf(ofBravo.dashboards)).toBe(BRAVO_REVENUE);
  });

  it("reads an enterprise company's dashboard from its own database only, once for each call", async () => {
    const start = opened.length;
    await everyView(bravo);
    expect(opened.slice(start)).toEqual([DEDICATED, DEDICATED, DEDICATED, DEDICATED]);
  });

  it("keeps to the caller's company with row-level security out of the way", async () => {
    // As the owner, the database hides nothing: only the queries' own "where org_id = $1" keeps Bravo's stale copy out.
    const { dashboards, text } = await withoutRowLevelSecurity(() => everyView(alpha));
    const saw = JSON.stringify(dashboards) + text;
    expect(saw).not.toMatch(BRAVO_ONLY);
    expect(saw).not.toMatch(WRONG_DATABASE);
    expect(revenueOf(dashboards)).toBe(ALPHA_REVENUE);
  });
});

describe("a person's own work, inside one company", () => {
  it("shows each person their own draft, never a colleague's", async () => {
    await mcpClient(alpha.accessToken).callTool("add_to_draft", { customer: ALPHA_OWN.email, items: [{ product: ALPHA_OWN.product, quantity: 3 }] });
    const colleague = await memberOf(alpha, "Alpha Admin");

    const draftOf = async (who: { accessToken: string }) => {
      const reply = await mcpClient(who.accessToken).callTool("show_dashboard", { panels: [{ show: "my_draft" }, { show: "my_imports" }] });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      return dashboardSchema.parse(reply.result.structuredContent);
    };
    const admins = await draftOf(alpha);
    const theirs = await draftOf(colleague);

    expect(JSON.stringify(admins.panels[0])).toContain(ALPHA_OWN.product);
    expect(theirs.panels[0]).toMatchObject({ part: "table", rows: [], empty: "You have no draft order. add_to_draft starts one." });
    expect(JSON.stringify(theirs)).not.toContain(ALPHA_OWN.product);
    expect(theirs.panels[1]).toMatchObject({ part: "report", state: "none" });
  });
});
