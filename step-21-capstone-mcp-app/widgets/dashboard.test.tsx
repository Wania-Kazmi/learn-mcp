// The dashboard screen (step 19), drawn to HTML without a browser: that it
// draws each approved part, writes everything it was sent as text, names an
// estimate, and draws the panels it can read when one it cannot is among
// them.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Dashboard as DashboardData, Panel } from "../src/widget-contract";
import { Dashboard } from "./screens/dashboard";

const draw = (dashboard: { title: string; window: DashboardData["window"]; panels: unknown[] }): string => renderToStaticMarkup(<Dashboard dashboard={dashboard as never} />);

const lastQuarter: DashboardData["window"] = {
  from_date: "2026-07-01",
  to_date: "2026-09-30",
  words: "last quarter",
  before: { from_date: "2026-04-01", to_date: "2026-06-30", words: "the quarter before" },
};

const totals: Panel = {
  part: "kpis",
  view: "totals",
  title: "Sales",
  figures: [
    { label: "Revenue", value: 1_250_000, unit: "rupees", before: 1_000_000, change: 25 },
    { label: "Orders", value: 27, unit: "orders", before: 30, change: -10 },
    { label: "Units", value: 900, unit: "units", before: 900, change: 0 },
  ],
};

const forecast: Panel = {
  part: "chart",
  view: "forecast",
  title: "Revenue, and a forecast",
  note: "An estimate, not a promise: a straight line through 12 complete months.",
  unit: "rupees",
  bars: [
    { label: "2026-11", value: 400_000, estimate: false },
    { label: "2026-12", value: 420_000, estimate: true },
  ],
  more: null,
  empty: "No sales to draw.",
};

const customers: Panel = {
  part: "table",
  view: "by_customer",
  title: "Best customers",
  columns: [
    { key: "customer", label: "Customer", kind: "text" },
    { key: "revenue", label: "Revenue", kind: "rupees" },
    { key: "last", label: "Last order", kind: "day" },
  ],
  rows: [
    { customer: 'Lahore Traders <img src=x onerror="alert(1)">', revenue: 500_000, last: "2026-09-28" },
    { customer: "Quetta Stores", revenue: 300_000, last: null },
  ],
  more: 4,
  empty: "No customers bought anything.",
};

const report: Panel = {
  part: "report",
  view: "reports",
  title: "Newest sales report",
  state: "working",
  words: "The 2026 report is being made: 7 of 12 months read.",
  progress: { done: 7, of: 12, counts: "months read" },
  figures: [],
};

describe("the dashboard screen", () => {
  it("shows the model's title and the time with its days, and the period the changes compare with, as text", () => {
    const html = draw({ title: "Q3 <b>at a glance</b>", window: lastQuarter, panels: [totals] });
    expect(html).toContain("<h1>Q3 &lt;b&gt;at a glance&lt;/b&gt;</h1>");
    expect(html).toContain('<p class="sub">last quarter, 1 Jul 2026 to 30 Sep 2026, compared with the quarter before, 1 Apr 2026 to 30 Jun 2026</p>');
  });

  it("draws KPI cards with each change in words, and its way as a class", () => {
    const html = draw({ title: "Sales", window: lastQuarter, panels: [totals] });
    expect(html).toContain('<section class="panel"><h2>Sales</h2><dl class="stats">');
    expect(html).toContain('<dt>Revenue</dt><dd>Rs 1,250,000<small class="change up">up 25%</small></dd>');
    expect(html).toContain('<small class="change down">down 10%</small>');
    expect(html).toContain('<small class="change same">no change</small>');
  });

  it("draws a forecast's estimated month apart, and says it is an estimate", () => {
    const html = draw({ title: "Forecast", window: lastQuarter, panels: [forecast] });
    expect(html).toContain('<ol class="bars" aria-label="Revenue, and a forecast">');
    expect(html).toContain('<li class="estimate"><span class="who">Dec 2026<small>estimate</small></span>');
    expect(html).toContain('<li><span class="who">Nov 2026</span>');
    expect(html).toContain('<p class="note">An estimate, not a promise: a straight line through 12 complete months.</p>');
  });

  it("draws a table with its cells written for their columns, a name as the characters it is, and what it leaves out", () => {
    const html = draw({ title: "Customers", window: lastQuarter, panels: [customers] });
    expect(html).toContain("Lahore Traders &lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain('<td class="num">Rs 500,000</td><td>28 Sep 2026</td>');
    expect(html).toContain('<caption class="unseen">Best customers</caption>');
    expect(html).toContain('<p class="note">And 4 more rows, not shown.</p>');
  });

  it("draws a background job's stage and how far it got", () => {
    const html = draw({ title: "My work", window: lastQuarter, panels: [report] });
    expect(html).toContain('<p class="job working">The 2026 report is being made: 7 of 12 months read.</p>');
    expect(html).toContain('role="progressbar" aria-valuemin="0" aria-valuemax="12" aria-valuenow="7" aria-label="7 of 12 months read"');
  });

  it("says why when a panel has nothing to draw, or was a notice from the server", () => {
    const emptyChart: Panel = { ...forecast, bars: [] } as Panel;
    const notice: Panel = { part: "notice", view: "my_draft", title: "Your draft", words: "Your draft could not be read just now." };
    const html = draw({ title: "Mine", window: lastQuarter, panels: [emptyChart, notice] });
    expect(html).toContain('<h2>Revenue, and a forecast</h2><p class="notice hint" role="status">No sales to draw.</p>');
    expect(html).toContain('<h2>Your draft</h2><p class="notice hint" role="status">Your draft could not be read just now.</p>');
  });

  it("draws the panels it can read when one it cannot is among them", () => {
    const html = draw({ title: "Mixed", window: lastQuarter, panels: [{ part: "gauge", view: "totals" }, totals] });
    expect(html).toContain('<p class="notice problem" role="alert">This panel could not be read. Ask for the dashboard again in the chat.</p>');
    expect(html).toContain("<h2>Sales</h2>");
  });

  it("draws only the approved parts: nothing it was sent becomes markup or a script", () => {
    const html = draw({ title: "<script>alert(1)</script>", window: { ...lastQuarter, words: "<img src=x>" }, panels: [totals, forecast, customers, report] });
    // A name may hold the letters onerror=, written as text with its quote escaped; never as an attribute with a real quote.
    expect(html).not.toMatch(/<script|<img|onerror="/);
  });
});
