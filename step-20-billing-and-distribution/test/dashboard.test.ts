// show_dashboard (step 19): what it takes, how it fills each view with the
// caller's own figures, in one transaction, and what it says when a view
// has nothing to show or cannot be filled.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fillDashboard } from "../src/dashboard";
import * as forTenantModule from "../src/for-tenant";
import * as myStateModule from "../src/my-state";
import { StateUnavailable } from "../src/my-state";
import { periodRange } from "../src/periods";
import { DASHBOARD_VIEWS, type Dashboard, type DashboardView, type Panel, dashboardSchema } from "../src/widget-contract";
import { SAMPLE_REVENUE, type User, userWithSampleData } from "./companies";
import { newUser } from "./connect";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { opened, tenantFor } from "./sales-db";

/** The third quarter of 2026, by dates: the sample data has 30 orders in it. */
const Q3 = { from_date: "2026-07-01", to_date: "2026-09-30" };

let rep: User;
beforeAll(async () => {
  rep = await userWithSampleData("Dashboard Rep");
});
afterEach(() => {
  vi.restoreAllMocks();
});

const show = (args: Record<string, unknown>, who: { accessToken: string } = rep) => mcpClient(who.accessToken).callTool("show_dashboard", args);
const dashboardOf = (reply: ToolReply): Dashboard => {
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return dashboardSchema.parse(reply.result.structuredContent);
};
const panelOf = (dashboard: Dashboard, view: DashboardView): Panel => {
  const panel = dashboard.panels.find((one) => one.view === view);
  if (!panel) throw new Error(`no ${view} panel`);
  return panel;
};
const refused = (reply: ToolReply, words: string) => {
  expect(reply.result.isError, words).toBe(true);
  expect(textOf(reply)).toContain(words);
};

describe("what show_dashboard takes", () => {
  it("refuses a field it does not take, at the top and inside a panel: never a company", async () => {
    refused(await show({ panels: [{ show: "totals" }], org_id: "another" }), "show_dashboard does not take: org_id. It takes only: title, period, from_date, to_date, panels.");
    refused(await show({ panels: [{ show: "totals", company_id: "another" }] }), "A panel of show_dashboard does not take: company_id. It takes only: show, as, limit.");
  });

  it("takes one to four views, each once, and only the views of its list", async () => {
    refused(await show({ panels: [] }), "panels must hold 1 to 4 views.");
    refused(await show({ panels: [{ show: "totals" }, { show: "by_month" }, { show: "by_product" }, { show: "by_customer" }, { show: "by_city" }] }), "panels must hold 1 to 4 views.");
    refused(await show({ panels: [{ show: "totals" }, { show: "totals" }] }), "Each view may be on a dashboard once, and totals was asked for twice.");
    refused(await show({ panels: [{ show: "profit" }] }), "show must be one of:");
  });

  it("takes as only for a view that can be a chart or a table, and a limit of 1 to 12", async () => {
    refused(await show({ panels: [{ show: "totals", as: "table" }] }), '"as" works only for by_month, by_product, by_customer, by_category, by_city, forecast. totals has one form');
    refused(await show({ panels: [{ show: "by_product", limit: 13 }] }), "limit must be a whole number from 1 to 12.");
    refused(await show({ panels: [{ show: "by_product", limit: 0 }] }), "limit must be a whole number from 1 to 12.");
  });

  it("takes a title of plain text on one line only, and a period or dates, not both", async () => {
    refused(await show({ title: "<b>Q3</b>", panels: [{ show: "totals" }] }), "title may hold only plain text on one line");
    refused(await show({ period: "last_quarter", ...Q3, panels: [{ show: "totals" }] }), "Send a period or dates, not both.");
  });
});

describe("the views, filled with the caller's own figures", () => {
  it("fills every view of the list with the part it names", async () => {
    const parts: Record<DashboardView, Panel["part"][]> = {
      totals: ["kpis"],
      by_month: ["chart"],
      by_product: ["chart"],
      by_customer: ["chart"],
      by_category: ["chart"],
      by_city: ["chart"],
      forecast: ["chart"],
      slow_products: ["table"],
      recent_orders: ["table"],
      my_draft: ["table"],
      my_imports: ["report"],
      reports: ["report"],
      recent_events: ["table"],
    };
    for (let start = 0; start < DASHBOARD_VIEWS.length; start += 4) {
      const views = DASHBOARD_VIEWS.slice(start, start + 4);
      const dashboard = dashboardOf(await show({ ...Q3, panels: views.map((view) => ({ show: view })) }));
      expect(dashboard.panels.map((panel) => panel.view)).toEqual(views);
      for (const view of views) expect(parts[view], view).toContain(panelOf(dashboard, view).part);
    }
  });

  it("adds up the time exactly as get_sales_summary does, and the time before it", async () => {
    const dashboard = dashboardOf(await show({ ...Q3, panels: [{ show: "totals" }] }));
    const summary = dataOf<{ totals: { revenue: number; orders: number; units: number } }>(await mcpClient(rep.accessToken).callTool("get_sales_summary", { group_by: "month", ...Q3 }));
    // Two dates compare with the same number of days just before them: 92 days, from 31 March.
    expect(dashboard.window).toMatchObject({ from_date: "2026-07-01", to_date: "2026-09-30", before: { from_date: "2026-03-31", to_date: "2026-06-30" } });
    const before = dataOf<{ totals: { revenue: number; orders: number } }>(await mcpClient(rep.accessToken).callTool("get_sales_summary", { group_by: "month", from_date: "2026-03-31", to_date: "2026-06-30" }));
    const totals = panelOf(dashboard, "totals");
    if (totals.part !== "kpis") throw new Error("totals is not KPI cards");
    expect(totals.figures.map((figure) => [figure.label, figure.value, figure.before])).toEqual([
      ["Revenue", summary.totals.revenue, before.totals.revenue],
      ["Orders", summary.totals.orders, before.totals.orders],
      ["Units", summary.totals.units, expect.any(Number)],
      ["Average order", expect.any(Number), expect.any(Number)],
    ]);
    expect(summary.totals.orders).toBe(30);
    const revenue = totals.figures[0];
    expect(revenue?.change).toBe(Math.round(((summary.totals.revenue - before.totals.revenue) / before.totals.revenue) * 100));
  });

  it("names the period before for a period by name", async () => {
    const dashboard = dashboardOf(await show({ period: "last_quarter", panels: [{ show: "totals" }] }));
    expect(dashboard.window.words).toBe("last quarter");
    expect(dashboard.window.before?.words).toBe("the quarter before");
    const window = periodRange("last_quarter", new Date());
    expect(dashboard.window.from_date).toBe(window.from);
    // The quarter before ends the day before this one starts.
    expect(dashboard.window.before?.to_date && new Date(`${dashboard.window.before.to_date}T00:00:00Z`).getTime() + 86_400_000).toBe(new Date(`${window.from}T00:00:00Z`).getTime());
    expect(dashboardOf(await show({ panels: [{ show: "totals" }] })).window.before).toBeNull();
  });

  it("shows every month of the time, as a chart or as a table, and what a list leaves out", async () => {
    const dashboard = dashboardOf(await show({ ...Q3, panels: [{ show: "by_month" }, { show: "by_customer", as: "table", limit: 3 }, { show: "totals" }] }));
    const months = panelOf(dashboard, "by_month");
    const customers = panelOf(dashboard, "by_customer");
    const totals = panelOf(dashboard, "totals");
    if (months.part !== "chart" || customers.part !== "table" || totals.part !== "kpis") throw new Error("not the parts asked for");
    expect(months.bars.map((bar) => bar.label)).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(Math.round(months.bars.reduce((sum, bar) => sum + bar.value, 0))).toBe(Math.round(totals.figures[0]?.value ?? -1));
    expect(customers.rows).toHaveLength(3);
    expect(customers.columns.map((column) => column.key)).toEqual(["customer", "city", "orders", "revenue"]);
    expect(customers.more).toBeGreaterThan(0);
  });

  it("shows a month without a single order as 0, instead of leaving it out", async () => {
    // The sample data ends on 27 November 2026: December and January have no orders.
    const dashboard = dashboardOf(await show({ from_date: "2026-11-01", to_date: "2027-01-31", panels: [{ show: "by_month", as: "table" }] }));
    const months = panelOf(dashboard, "by_month");
    if (months.part !== "table") throw new Error("by_month is not a table");
    expect(months.rows.map((row) => [row.month, row.orders])).toEqual([
      ["2026-11", 8],
      ["2026-12", 0],
      ["2027-01", 0],
    ]);
  });

  it("writes one line of text for each panel, under a heading line, for the model and for apps without screens", async () => {
    const reply = await show({ title: "Q3 at a glance", ...Q3, panels: [{ show: "totals" }, { show: "by_category" }, { show: "slow_products" }] });
    const lines = textOf(reply).split("\n");
    expect(lines[0]).toMatch(/^Dashboard "Q3 at a glance", the dates asked for \(from 2026-07-01 to 2026-09-30\), compared with the same number of days before/);
    expect(lines.slice(1).map((line) => line.split(":")[0])).toEqual(["- Sales", "- Revenue by category", "- Slowest-selling products, fewest units first"]);
    expect(lines).toHaveLength(4);
  });

  it("asks the database once, in one transaction, for every panel it reads from there", async () => {
    // A transaction opened inside another would wait for ever for the test database's one connection, which the
    // first still holds. So the real forTenant is watched: it may run once, and never while one is already open.
    const real = forTenantModule.forTenant;
    let open = 0;
    let calls = 0;
    vi.spyOn(forTenantModule, "forTenant").mockImplementation(async (tenant, work, access) => {
      calls += 1;
      if (open > 0) throw new Error("a second transaction was opened inside the first");
      open += 1;
      try {
        return await real(tenant, work, access);
      } finally {
        open -= 1;
      }
    });
    const before = opened.length;
    dashboardOf(await show({ ...Q3, panels: [{ show: "totals" }, { show: "by_month" }, { show: "by_customer" }, { show: "slow_products" }] }));
    expect(calls).toBe(1);
    expect(opened.length - before).toBe(1);
  });
});

describe("what the person has on the go", () => {
  it("shows the person's own draft, priced today, and their newest import and report, or that there is none", async () => {
    const person = await userWithSampleData("Dashboard Drafter");
    await mcpClient(person.accessToken).callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 2 }] });
    const dashboard = dashboardOf(await show({ panels: [{ show: "my_draft" }, { show: "my_imports" }, { show: "reports" }] }, person));
    const draft = panelOf(dashboard, "my_draft");
    if (draft.part !== "table") throw new Error("the draft is not a table");
    expect(draft.rows).toEqual([{ product: "Cooking Oil 5L", quantity: 2, unit_price: expect.any(Number), line_total: expect.any(Number) }]);
    expect(draft.note).toMatch(/^For Lahore Traders \(.+\)\. [\d,.]+ rupees at today's prices\. It is not an order yet: submit_draft records it\.$/);
    expect(panelOf(dashboard, "my_imports")).toMatchObject({ part: "report", state: "none" });
    // Work in progress reads no time, so the dashboard names none, and compares with nothing.
    expect(dashboard.window).toMatchObject({ words: "as it stands now", before: null });
    expect(panelOf(dashboard, "reports")).toMatchObject({ part: "report", state: "none" });
  });

  it("lists an order recorded a moment ago among what happened lately", async () => {
    const person = await userWithSampleData("Dashboard Recorder");
    const recorded = dataOf<{ order: { order_no: string } }>(await mcpClient(person.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] }));
    const events = panelOf(dashboardOf(await show({ panels: [{ show: "recent_events" }] }, person)), "recent_events");
    if (events.part !== "table") throw new Error("the events are not a table");
    expect(JSON.stringify(events.rows)).toContain(recorded.order.order_no);
  });

  it("turns a draft that cannot be read into a notice, and still shows the rest", async () => {
    vi.spyOn(myStateModule, "withMyState").mockRejectedValue(new StateUnavailable());
    const dashboard = dashboardOf(await show({ ...Q3, panels: [{ show: "my_draft" }, { show: "totals" }] }));
    expect(panelOf(dashboard, "my_draft")).toMatchObject({ part: "notice", words: "Your draft could not be read just now. view_draft tries again." });
    expect(panelOf(dashboard, "totals").part).toBe("kpis");
  });
});

describe("a company with nothing yet", () => {
  it("says what each panel would show, instead of an empty frame", async () => {
    const empty = await newUser("Dashboard Newcomer");
    const first = dashboardOf(await show({ ...Q3, panels: [{ show: "totals" }, { show: "by_month" }, { show: "slow_products" }, { show: "recent_orders" }] }, empty));
    const totals = panelOf(first, "totals");
    if (totals.part !== "kpis") throw new Error("totals is not KPI cards");
    expect(totals.figures.map((figure) => [figure.value, figure.change])).toEqual([
      [0, null],
      [0, null],
      [0, null],
      [0, null],
    ]);
    expect(panelOf(first, "by_month")).toMatchObject({ part: "chart", bars: [], empty: "No sales in this time." });
    expect(panelOf(first, "slow_products")).toMatchObject({ part: "table", rows: [], empty: "The company has no products." });
    expect(panelOf(first, "recent_orders")).toMatchObject({ part: "table", rows: [], empty: "No orders in this time." });
    const second = dashboardOf(await show({ panels: [{ show: "forecast" }, { show: "my_draft" }, { show: "recent_events" }] }, empty));
    expect(panelOf(second, "forecast")).toMatchObject({ part: "chart", bars: [] });
    expect(panelOf(second, "my_draft")).toMatchObject({ part: "table", rows: [], empty: "You have no draft order. add_to_draft starts one." });
    expect(panelOf(second, "recent_events")).toMatchObject({ part: "table", rows: [], empty: "Nothing happened in the last 7 days." });
  });
});

describe("the forecast", () => {
  it("draws the 12 complete months before today and estimates the next 3, saying it is an estimate", async () => {
    // Today pinned to 3 December 2026: the sample data's 12 months, December 2025 to November 2026, are the history.
    const today = new Date("2026-12-03T12:00:00Z");
    const { dashboard, text } = await fillDashboard(tenantFor(rep.orgId), { when: {}, panels: [{ show: "forecast" }] }, { from: null, to: null }, today);
    const panel = panelOf(dashboard, "forecast");
    if (panel.part !== "chart") throw new Error("the forecast is not a chart");
    expect(panel.bars.filter((bar) => !bar.estimate).map((bar) => bar.label)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(panel.bars.filter((bar) => bar.estimate).map((bar) => bar.label)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(Math.round(panel.bars.filter((bar) => !bar.estimate).reduce((sum, bar) => sum + bar.value, 0))).toBe(SAMPLE_REVENUE);
    for (const bar of panel.bars) expect(bar.value).toBeGreaterThanOrEqual(0);
    expect(panel.note).toMatch(/^An estimate, not a promise: a straight line through the revenue of the 12 complete months from 2025-12 to 2026-11/);
    expect(text).toContain("an estimate and not a promise");
  });
});
