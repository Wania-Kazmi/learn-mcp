// show_dashboard: the model names views from a fixed catalog, and the server
// fills each one with the company's own figures, in one transaction.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Dashboard, type Panel, dashboardSchema } from "../src/widget-contract";
import type { User } from "./companies";
import { newUser } from "./connect";
import { mcpClient, textOf, type ToolReply } from "./mcp";
import { DISTRIBUTOR } from "./sample";
import { opened, seedCompany } from "./sales-db";

const AS_OF = "2026-11-15";
let manager: User;

const show = (panels: unknown[], more: Record<string, unknown> = {}) => mcpClient(manager.accessToken).callTool("show_dashboard", { panels, ...more });
const dashboardOf = (reply: ToolReply): Dashboard => dashboardSchema.parse(reply.result.structuredContent);
const panelOf = <Part extends Panel["part"]>(reply: ToolReply, part: Part, at = 0) => {
  const panel = dashboardOf(reply).panels[at];
  if (panel?.part !== part) throw new Error(`Panel ${at} is a ${panel?.part}, not a ${part}.`);
  return panel as Extract<Panel, { part: Part }>;
};
const isRefused = (reply: ToolReply, words: string) => {
  expect(reply.result.isError, textOf(reply)).toBe(true);
  expect(textOf(reply)).toContain(words);
};

beforeAll(async () => {
  manager = await newUser("Dashboard Manager");
  await seedCompany(manager.orgId, { asOf: AS_OF, manager: manager.userId });
  // Today is the last day of the sample's history, so that "this month" and "30 days ago" are known days.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${AS_OF}T12:00:00Z`));
});

afterAll(() => {
  vi.useRealTimers();
});

describe("show_dashboard", () => {
  it("shows the stock's totals, with each change against 30 days ago", async () => {
    const reply = await show([{ show: "stock_totals" }], { title: "The stockroom this morning" });

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const dashboard = dashboardOf(reply);
    expect(dashboard).toMatchObject({ title: "The stockroom this morning", as_of: { day: AS_OF, compared_with: "2026-10-16" }, currency: "PKR" });
    const { figures, note } = panelOf(reply, "kpis");
    expect(figures.map((figure) => [figure.label, figure.value, figure.unit])).toEqual([
      ["Stock value", DISTRIBUTOR.value, "money"],
      ["Units on hand", DISTRIBUTOR.units, "units"],
      ["Products low", DISTRIBUTOR.low.length, "count"],
      ["Orders not finished", 3, "orders"],
    ]);
    // The two that compare were worked out by the database for the earlier day, and the change follows from them.
    for (const figure of figures.slice(0, 2)) {
      expect(figure.before).toBeGreaterThan(0);
      expect(figure.change).toBe(Math.round(((figure.value - (figure.before ?? 0)) / (figure.before ?? 1)) * 100));
    }
    expect(figures.slice(2).map((figure) => [figure.before, figure.change])).toEqual([[null, null], [null, null]]);
    expect(note).toBe("Each change compares with 30 days ago (2026-10-16), at today's costs.");
    expect(textOf(reply)).toContain('Dashboard "The stockroom this morning", as the stock stands on 2026-11-15:');
    expect(textOf(reply)).toContain("- Stock: 1,427 units on hand in 15 products, worth PKR 1,519,425 at cost.");
    expect(textOf(reply)).toContain("2 products are at or below their reorder level. 3 purchase orders are not finished, 1 of them waiting for a manager.");
  });

  it("lists what is low and what does not sell", async () => {
    const reply = await show([{ show: "low_stock" }, { show: "slow_stock" }]);

    const low = panelOf(reply, "table", 0);
    expect(low.rows.map((row) => [row.sku, row.on_hand, row.reorder_level, row.on_order])).toEqual([["MAS-BIR-12", 27, 30, 0], ["CHILLI-400", 20, 50, 120]]);
    expect(low.more).toBe(0);
    const slow = panelOf(reply, "table", 1);
    // Matchboxes stopped selling in the sample's sixth week: 103 packs sit on the shelf.
    expect(slow.rows).toEqual([{ name: "Matchboxes x10", sku: "MATCH-10", on_hand: 103, value: 103 * 125, last_out_on: expect.stringMatching(/^2026-06-\d\d$/) }]);
    expect(slow.note).toBe("Stock on the shelf of which none went out for 60 days or more, the most money first.");
    expect(textOf(reply)).toContain("- Low stock: Biryani Masala x12 27 on hand (level 30, none on order); Red Chilli Powder 400g 20 on hand (level 50, 120 on order).");
    expect(textOf(reply)).toContain("- Slow-moving stock (none went out for 60 days or more): Matchboxes x10: 103 on hand worth PKR 12,875, last went out on 2026-06-");
    // Nothing compares on this dashboard.
    expect(dashboardOf(reply).as_of).toEqual({ day: AS_OF, compared_with: null });
  });

  it("shows stock by category as a chart or as a table, the most money first, and the parts add up to the whole", async () => {
    const chart = panelOf(await show([{ show: "stock_by_category" }]), "chart");
    expect(chart.unit).toBe("money");
    // Staples 695,720; Oil & Ghee 441,600; Tea & Drinks 196,280; Household 125,205; Spices 60,620.
    expect(chart.bars.map((bar) => [bar.label, bar.value])).toEqual([["Staples", 695_720], ["Oil & Ghee", 441_600], ["Tea & Drinks", 196_280], ["Household", 125_205], ["Spices", 60_620]]);
    expect(chart.bars.reduce((sum, bar) => sum + bar.value, 0)).toBe(DISTRIBUTOR.value);
    const values = chart.bars.map((bar) => bar.value);
    expect(values).toEqual([...values].sort((a, b) => b - a));

    const table = panelOf(await show([{ show: "stock_by_category", as: "table", limit: 2 }]), "table");
    expect(table.rows.map((row) => [row.category, row.products])).toEqual([["Staples", 4], ["Oil & Ghee", 2]]);
    expect(table.more).toBe(3);
  });

  it("shows what went out each month, with this month so far as the last, and every month there even when nothing moved", async () => {
    const chart = panelOf(await show([{ show: "movements_by_month" }]), "chart");
    expect(chart.bars.map((bar) => bar.label)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    for (const bar of chart.bars) expect(bar.value).toBeGreaterThan(0);

    const table = panelOf(await show([{ show: "movements_by_month", as: "table", limit: 12 }]), "table");
    expect(table.columns.map((column) => column.key)).toEqual(["month", "went_out", "delivered", "corrected"]);
    expect(table.rows).toHaveLength(12);
    // The sample began on 17 May: the months before it hold nothing, and May holds the opening stock.
    expect(table.rows[0]).toEqual({ month: "2025-12", went_out: 0, delivered: 0, corrected: 0 });
    expect(Number(table.rows.find((row) => row.month === "2026-05")?.corrected)).toBeGreaterThan(1900);
  });

  it("lists the purchase orders that are not finished", async () => {
    const reply = await show([{ show: "open_orders" }]);
    const table = panelOf(reply, "table");
    expect(table.rows.map((row) => [row.po_number, row.status])).toEqual([["PO-1044", "waiting"], ["PO-1043", "ordered"], ["PO-1040", "part received"]]);
    expect(table.note).toBe("1 of them waits for a manager's approval.");
    expect(textOf(reply)).toContain("- Purchase orders that are not finished, newest first: PO-1044 for Ravi Rice Mills, waiting, PKR 412,000;");
  });

  it("fills up to four views on one connection, in one transaction", async () => {
    const start = opened.length;
    const reply = await show([{ show: "stock_totals" }, { show: "low_stock" }, { show: "open_orders" }, { show: "slow_stock" }]);
    expect(dashboardOf(reply).panels.map((panel) => panel.view)).toEqual(["stock_totals", "low_stock", "open_orders", "slow_stock"]);
    expect(opened.slice(start)).toHaveLength(1);
  });

  it("says so, in each view, for a company that has nothing yet", async () => {
    const fresh = await newUser("Empty Dashboard");
    const reply = await mcpClient(fresh.accessToken).callTool("show_dashboard", { panels: [{ show: "stock_totals" }, { show: "low_stock" }, { show: "movements_by_month" }, { show: "open_orders" }] });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const dashboard = dashboardOf(reply);
    expect(dashboard.currency).toBeNull();
    expect(textOf(reply)).toContain("- Stock: 0 units on hand in 0 products, worth 0 at cost.");
    expect(textOf(reply)).toContain("- Low stock: No product is at or below its reorder level.");
    expect(textOf(reply)).toContain("- Goods out by month: Nothing moved in these months.");
    expect(textOf(reply)).toContain("- Purchase orders that are not finished: Every purchase order is finished: nothing waits, and nothing is still to come.");
  });

  it("takes only views from its catalog, each once, and nothing that is not a view", async () => {
    isRefused(await show([{ show: "low_stock" }, { show: "low_stock" }]), "Each view may be on a dashboard once, and low_stock was asked for twice. Send it once.");
    isRefused(await show([{ show: "low_stock", as: "chart" }]), '"as" works only for stock_by_category, movements_by_month. low_stock has one form: leave "as" out for it.');
    isRefused(await show([{ show: "revenue" }]), "show must be one of: stock_totals, low_stock, stock_by_category, movements_by_month, open_orders, slow_stock.");
    isRefused(await show([]), "panels must hold 1 to 4 views.");
    isRefused(await show(Array.from({ length: 5 }, () => ({ show: "low_stock" }))), "panels must hold 1 to 4 views.");
    isRefused(await show([{ show: "low_stock", sql: "select 1" }]), "A panel of show_dashboard does not take: sql.");
    isRefused(await show([{ show: "low_stock" }], { period: "last_month" }), "show_dashboard does not take: period.");
    isRefused(await show([{ show: "low_stock" }], { org_id: "x" }), "show_dashboard does not take: org_id.");
    isRefused(await show([{ show: "low_stock" }], { title: "<script>alert(1)</script>" }), "title may hold only plain text on one line");
  });
});
