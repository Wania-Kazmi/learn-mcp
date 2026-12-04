// The dashboard screen, drawn to HTML without a browser: that it draws each
// approved part, writes everything it was sent as text, writes money in the
// company's own currency, and draws the panels it can read when one it
// cannot is among them.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Dashboard as DashboardData, Panel } from "../src/widget-contract";
import { Dashboard } from "./screens/dashboard";

const TODAY: DashboardData["as_of"] = { day: "2026-12-04", compared_with: "2026-11-04" };
const draw = (dashboard: { title: string; panels: unknown[]; as_of?: DashboardData["as_of"]; currency?: string | null }): string =>
  renderToStaticMarkup(<Dashboard dashboard={{ as_of: TODAY, currency: "PKR", ...dashboard } as never} />);

const totals: Panel = {
  part: "kpis",
  view: "stock_totals",
  title: "Stock",
  figures: [
    { label: "Stock value", value: 1_519_425, unit: "money", before: 1_215_540, change: 25 },
    { label: "Units on hand", value: 1427, unit: "units", before: 1586, change: -10 },
    { label: "Products low", value: 2, unit: "count", before: null, change: null },
    { label: "Orders not finished", value: 3, unit: "orders", before: 3, change: 0 },
  ],
};

const byMonth: Panel = {
  part: "chart",
  view: "movements_by_month",
  title: "Goods out by month",
  note: "Units that went out. The last month is this month so far.",
  unit: "units",
  bars: [
    { label: "2026-11", value: 1480, estimate: false },
    { label: "2026-12", value: 190, estimate: false },
  ],
  more: null,
  empty: "Nothing moved in these months.",
};

const slow: Panel = {
  part: "table",
  view: "slow_stock",
  title: "Slow-moving stock",
  columns: [
    { key: "name", label: "Product", kind: "text" },
    { key: "value", label: "Worth", kind: "money" },
    { key: "last_out_on", label: "Last went out", kind: "day" },
  ],
  rows: [
    { name: 'Matchboxes x10 <img src=x onerror="alert(1)">', value: 12_875, last_out_on: "2026-09-28" },
    { name: "Candles x6", value: 3_000.5, last_out_on: null },
  ],
  more: 4,
  empty: "Every product with stock on the shelf had goods out in the last 60 days.",
};

describe("the dashboard screen", () => {
  it("shows the model's title as text, the day the stock is shown for, and the day the changes compare with", () => {
    const html = draw({ title: "The stockroom <b>at a glance</b>", panels: [totals] });
    expect(html).toContain("<h1>The stockroom &lt;b&gt;at a glance&lt;/b&gt;</h1>");
    expect(html).toContain('<p class="sub">As the stock stands on 4 Dec 2026, with changes against 4 Nov 2026</p>');
    expect(draw({ title: "Low", panels: [slow], as_of: { day: "2026-12-04", compared_with: null } })).toContain('<p class="sub">As the stock stands on 4 Dec 2026</p>');
  });

  it("draws KPI cards with money in the company's currency, each change in words, and its way as a class", () => {
    const html = draw({ title: "Stock", panels: [totals] });
    expect(html).toContain('<section class="panel"><h2>Stock</h2><dl class="stats">');
    expect(html).toContain('<dt>Stock value</dt><dd>PKR 1,519,425<small class="change up">up 25%</small></dd>');
    expect(html).toContain('<small class="change down">down 10%</small>');
    expect(html).toContain('<small class="change same">no change</small>');
    // A figure with nothing to compare with has no change at all.
    expect(html).toContain("<dt>Products low</dt><dd>2</dd>");
  });

  it("writes money as the figure alone for a company that has set no currency", () => {
    const html = draw({ title: "Stock", panels: [totals, slow], currency: null });
    expect(html).toContain("<dt>Stock value</dt><dd>1,519,425<small");
    expect(html).toContain('<td class="num">12,875</td>');
  });

  it("draws a chart's bars with each month in words", () => {
    const html = draw({ title: "Out", panels: [byMonth] });
    expect(html).toContain('<ol class="bars" aria-label="Goods out by month">');
    expect(html).toContain('<li><span class="who">Nov 2026</span>');
    expect(html).toContain('<p class="note">Units that went out. The last month is this month so far.</p>');
  });

  it("draws a table with its cells written for their columns, a name as the characters it is, and what it leaves out", () => {
    const html = draw({ title: "Slow", panels: [slow] });
    expect(html).toContain("Matchboxes x10 &lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain('<td class="num">PKR 12,875</td><td>28 Sep 2026</td>');
    expect(html).toContain('<td class="num">PKR 3,000.50</td><td></td>');
    expect(html).toContain('<caption class="unseen">Slow-moving stock</caption>');
    expect(html).toContain('<p class="note">And 4 more rows, not shown.</p>');
  });

  it("says why when a panel has nothing to draw, or was a notice from the server", () => {
    const emptyChart: Panel = { ...byMonth, bars: [] } as Panel;
    const notice: Panel = { part: "notice", view: "open_orders", title: "Purchase orders", words: "The orders could not be read just now." };
    const html = draw({ title: "Mine", panels: [emptyChart, notice] });
    expect(html).toContain('<h2>Goods out by month</h2><p class="notice hint" role="status">Nothing moved in these months.</p>');
    expect(html).toContain('<h2>Purchase orders</h2><p class="notice hint" role="status">The orders could not be read just now.</p>');
  });

  it("draws the panels it can read when one it cannot is among them", () => {
    const html = draw({ title: "Mixed", panels: [{ part: "gauge", view: "stock_totals" }, totals] });
    expect(html).toContain('<p class="notice problem" role="alert">This panel could not be read. Ask for the dashboard again in the chat.</p>');
    expect(html).toContain("<h2>Stock</h2>");
  });

  it("draws only the approved parts: nothing it was sent becomes markup or a script", () => {
    const html = draw({ title: "<script>alert(1)</script>", panels: [totals, byMonth, slow], currency: "<img src=x>" });
    // A name may hold the letters onerror=, written as text with its quote escaped; never as an attribute with a real quote.
    expect(html).not.toMatch(/<script|<img|onerror="/);
  });
});
