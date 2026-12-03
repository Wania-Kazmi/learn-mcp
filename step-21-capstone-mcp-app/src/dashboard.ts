// The dashboard (step 19): the views a model may ask for, and how the server
// fills each one with the caller's own figures.
//
// AN "APPROVED PARTS" SCREEN (book lesson 20.10). The model writes a short
// description: a title, a time, and one to four views from the catalog
// (DASHBOARD_VIEWS in widget-contract.ts). It never sends a figure, a query
// or a piece of a page. The server fills each view from the company's own
// data, as one of the parts the screen knows how to draw (widgets/parts/).
//
// HOW A DASHBOARD IS FILLED, with at most one database transaction:
//
//   1. Before it, the person's draft, from their own Durable Object (only
//      for my_draft), so that the transaction never waits on it.
//   2. In ONE forTenant transaction, every view that reads the sales
//      database: one connection, the company set once, every query inside
//      row-level security. The database panels succeed or fail together: a
//      failed statement ends the whole transaction, and rule 1 of
//      ARCHITECTURE.md keeps savepoints out.
//   3. After it, the newest report's job, from its Workflow (only for
//      reports).
//
// A Durable Object or a Workflow that cannot be reached turns its own panel
// into a notice; the other panels are still shown.

import type { Database } from "./db";
import { NO_LINES, priceDraft, shown as shownDraft } from "./draft-tools";
import { lineOf } from "./event-tools";
import { recentEvents } from "./events";
import { MOST_HISTORY_MONTHS, forecast, monthsAfter } from "./forecast";
import { forTenant } from "./for-tenant";
import { importInWords } from "./import-tools";
import { type ImportSummary, myImports } from "./imports";
import { withMyState } from "./my-state";
import { type DateRange, type Period, type When, addDays, completeMonthsBefore, describeRange, monthsIn, previousOf } from "./periods";
import { MOST_ROWS, answer } from "./questions";
import { withItsJob } from "./report-jobs";
import { describe as reportInWords, showReport } from "./report-views";
import { rupees } from "./results";
import { type ReportRow, reportsOf } from "./sales-reports";
import { periodTotals, summarize } from "./summary";
import type { TenantContext } from "./tenant";
import type { Draft, LastOrder } from "./user-state";
import {
  type ChartPart,
  type Dashboard,
  type DashboardView,
  type JobPart,
  MOST_ROWS_IN_A_PANEL,
  type Panel,
  type TablePart,
  VIEWS_WITH_A_CHOICE,
} from "./widget-contract";

/** One view the model asked for: which, as a chart or a table where there is a choice, and how many rows. */
export type PanelRequest = { show: DashboardView; as?: "chart" | "table"; limit?: number };
export type DashboardRequest = { title?: string; when: When; panels: PanelRequest[] };

/** Each view's heading on the screen. */
export const VIEW_TITLES: Record<DashboardView, string> = {
  totals: "Sales",
  by_month: "Revenue by month",
  by_product: "Best products",
  by_customer: "Best customers",
  by_category: "Revenue by category",
  by_city: "Revenue by city",
  forecast: "Forecast: the next 3 months",
  slow_products: "Slowest-selling products",
  recent_orders: "Newest orders",
  my_draft: "Your draft order",
  my_imports: "Your newest import",
  reports: "Newest sales report",
  recent_events: "What happened lately",
};

/** The views that read the time the dashboard was asked for. The others show how things stand now (and the forecast its own months). */
const TIME_VIEWS: ReadonlySet<DashboardView> = new Set(["totals", "by_month", "by_product", "by_customer", "by_category", "by_city", "slow_products", "recent_orders"]);

/** How many rows a view shows when the model does not say: every month of a quarter or a year, five of a list. */
const USUAL_ROWS: Partial<Record<DashboardView, number>> = { by_month: 12, by_product: 5, by_customer: 5, by_category: 5, by_city: 5, slow_products: 5, recent_orders: 5, recent_events: 5 };

/** A period's name, in the words of the screen. */
const PERIOD_WORDS: Record<Period, string> = {
  all_time: "all time",
  this_month: "this month so far",
  last_month: "last month",
  last_3_months: "the last 3 months",
  this_year: "this year so far",
  last_year: "last year",
  this_quarter: "this quarter so far",
  last_quarter: "last quarter",
};

/** The period a change compares with, in words. */
const BEFORE_WORDS: Record<Period, string> = {
  all_time: "",
  this_month: "the same days of last month",
  last_month: "the month before",
  last_3_months: "the 3 months before",
  this_year: "the same days of last year",
  last_year: "the year before",
  this_quarter: "the same days of last quarter",
  last_quarter: "the quarter before",
};

/**
 * What the shape of a request cannot say: each view at most once, and "as"
 * only for a view that has two forms. Null when the request is fine.
 */
export function problemWith(panels: readonly PanelRequest[]): string | null {
  const seen = new Set<DashboardView>();
  for (const panel of panels) {
    if (seen.has(panel.show)) return `Each view may be on a dashboard once, and ${panel.show} was asked for twice. Send it once.`;
    seen.add(panel.show);
    if (panel.as !== undefined && !(VIEWS_WITH_A_CHOICE as readonly DashboardView[]).includes(panel.show)) {
      return `"as" works only for ${VIEWS_WITH_A_CHOICE.join(", ")}. ${panel.show} has one form: leave "as" out for it.`;
    }
  }
  return null;
}

/** The dates a screen shows for a range: the first day, and the last day counted. */
const shownDates = (range: DateRange) => ({ from_date: range.from, to_date: range.to ? addDays(range.to, -1) : null });

/** Rupees in the words of a line. */
const money = (value: number) => rupees(value);
/** A number in the words of a line. */
const number = (value: number) => value.toLocaleString("en-US");
/** A change in percent, in whole numbers, or null when there is nothing to divide by. */
const changeIn = (value: number, before: number | null): number | null => (before === null || before === 0 ? null : Math.round(((value - before) / before) * 100));

/** What fills one panel: the panel for the screen, and its line for the model. */
type Filled = { panel: Panel; line: string };

/** A panel the server could not fill, and why. */
const notice = (view: DashboardView, words: string): Filled => ({ panel: { part: "notice", view, title: VIEW_TITLES[view], words }, line: `${VIEW_TITLES[view]}: ${words}` });

/** What a dashboard is filled from, besides the database. */
type Context = {
  tenant: TenantContext;
  range: DateRange;
  before: DateRange | null;
  beforeWords: string;
  today: Date;
  draft: DraftRead | null;
};

/** The person's draft, as their Durable Object gave it, or why it could not. */
type DraftRead = { draft: Draft | null; lastOrder: LastOrder | null } | { unavailable: string };

// ---------------------------------------------------------------------------
// The views, each filled inside the one transaction
// ---------------------------------------------------------------------------

async function totals(db: Database, context: Context): Promise<Filled> {
  const { tenant, range, before, beforeWords } = context;
  const now = await periodTotals(db, tenant.orgId, range);
  const then = before ? await periodTotals(db, tenant.orgId, before) : null;
  const figure = (label: string, value: number, unit: "rupees" | "orders" | "units", was: number | null) => ({ label, value, unit, before: was, change: changeIn(value, was) });
  const figures = [
    figure("Revenue", now.revenue, "rupees", then?.revenue ?? null),
    figure("Orders", now.orders, "orders", then?.orders ?? null),
    figure("Units", now.units, "units", then?.units ?? null),
    figure("Average order", now.averageOrderValue, "rupees", then?.averageOrderValue ?? null),
  ];
  const changes = then
    ? figures.map((item) => `${item.label.toLowerCase()} ${item.change === null ? (item.before === 0 && item.value > 0 ? "none before" : "no change") : `${item.change > 0 ? "up" : item.change < 0 ? "down" : "no change"}${item.change !== 0 ? ` ${Math.abs(item.change)}%` : ""}`}`).join(", ")
    : null;
  return {
    panel: { part: "kpis", view: "totals", title: VIEW_TITLES.totals, ...(then ? { note: `Each change compares with ${beforeWords}.` } : {}), figures },
    line: `Sales: ${money(now.revenue)} in ${number(now.orders)} orders (${number(now.units)} units), an average order of ${money(now.averageOrderValue)}.${changes ? ` Against ${beforeWords}: ${changes}.` : ""}`,
  };
}

/** A breakdown as a chart or a table: the rows the database gave, cut to the limit, with what was left out. */
function breakdown(
  view: DashboardView,
  as: "chart" | "table",
  rows: readonly Record<string, unknown>[],
  label: string,
  columns: TablePart["columns"],
  more: { groups: number; value: number },
  empty: string,
): Filled {
  const title = VIEW_TITLES[view];
  const bars = rows.map((row) => ({ label: String(row[label] ?? ""), value: Number(row.revenue ?? 0), estimate: false }));
  const listed = bars.map((bar) => `${bar.label} ${money(bar.value)}`).join("; ");
  const line = rows.length === 0 ? `${title}: ${empty}` : `${title}: ${listed}${more.groups > 0 ? `; and ${number(more.groups)} more, worth ${money(more.value)} together` : ""}.`;
  if (as === "chart") {
    const panel: ChartPart = { part: "chart", view, title, unit: "rupees", bars, more: more.groups > 0 ? more : null, empty };
    return { panel, line };
  }
  const panel: TablePart = { part: "table", view, title, columns, rows: rows.map((row) => cellsOf(row, columns)), more: more.groups, empty };
  return { panel, line };
}

/** A row cut to the table's columns, each cell a string, a number or empty. */
function cellsOf(row: Record<string, unknown>, columns: TablePart["columns"]): Record<string, string | number | null> {
  return Object.fromEntries(columns.map((column) => [column.key, typeof row[column.key] === "number" || typeof row[column.key] === "string" ? (row[column.key] as string | number) : null]));
}

async function byMonth(db: Database, context: Context, limit: number, as: "chart" | "table"): Promise<Filled> {
  const { tenant, range } = context;
  const sold = await answer(db, tenant.orgId, "monthly_revenue", range, MOST_ROWS);
  const found = new Map(sold.rows.map((row) => [String(row.month), row]));
  // Every month of the time asked for, a month without sales as 0. For a time open at one end, the months from the first sale to the last.
  const all = await periodTotals(db, tenant.orgId, range);
  // No sales at all: no row of empty months, but the words that say so.
  const months = all.orders === 0 ? [] : (monthsIn(range, 600) ?? spanOf([...found.keys()]));
  const shown = months.slice(-limit);
  const rows = shown.map((month) => ({ month, orders: Number(found.get(month)?.orders ?? 0), revenue: Number(found.get(month)?.revenue ?? 0) }));
  const shownRevenue = rows.reduce((sum, row) => sum + row.revenue, 0);
  const more = { groups: months.length - shown.length, value: Math.max(0, Math.round((all.exactRevenue - shownRevenue) * 100) / 100) };
  const columns: TablePart["columns"] = [
    { key: "month", label: "Month", kind: "month" },
    { key: "orders", label: "Orders", kind: "number" },
    { key: "revenue", label: "Revenue", kind: "rupees" },
  ];
  return breakdown("by_month", as, rows, "month", columns, more, "No sales in this time.");
}

/** The months from the first to the last of a list, with none missing between them. */
function spanOf(months: readonly string[]): string[] {
  if (months.length === 0) return [];
  const sorted = [...months].sort();
  const first = sorted[0] as string;
  const last = sorted[sorted.length - 1] as string;
  return monthsIn({ from: `${first}-01`, to: `${monthsAfter(last, 1)[0]}-01` }, 600) ?? [];
}

async function byGroup(db: Database, context: Context, view: "by_product" | "by_customer", limit: number, as: "chart" | "table"): Promise<Filled> {
  const { tenant, range } = context;
  const grouping = view === "by_product" ? "product" : "customer";
  const summary = await summarize(db, tenant.orgId, grouping, range, limit);
  const columns: TablePart["columns"] =
    view === "by_product"
      ? [
          { key: "product", label: "Product", kind: "text" },
          { key: "category", label: "Category", kind: "text" },
          { key: "units_sold", label: "Units", kind: "number" },
          { key: "revenue", label: "Revenue", kind: "rupees" },
        ]
      : [
          { key: "customer", label: "Customer", kind: "text" },
          { key: "city", label: "City", kind: "text" },
          { key: "orders", label: "Orders", kind: "number" },
          { key: "revenue", label: "Revenue", kind: "rupees" },
        ];
  return breakdown(view, as, summary.groups.rows, grouping, columns, { groups: summary.notShown.groups, value: summary.notShown.revenue }, "No sales in this time.");
}

async function byPlace(db: Database, context: Context, view: "by_category" | "by_city", limit: number, as: "chart" | "table"): Promise<Filled> {
  const { tenant, range } = context;
  const all = await answer(db, tenant.orgId, view === "by_category" ? "revenue_by_category" : "revenue_by_city", range, MOST_ROWS);
  const rows = all.rows.slice(0, limit);
  const rest = all.rows.slice(limit);
  const more = { groups: rest.length, value: Math.round(rest.reduce((sum, row) => sum + Number(row.revenue ?? 0), 0) * 100) / 100 };
  const columns: TablePart["columns"] =
    view === "by_category"
      ? [
          { key: "category", label: "Category", kind: "text" },
          { key: "units_sold", label: "Units", kind: "number" },
          { key: "revenue", label: "Revenue", kind: "rupees" },
          { key: "percent_of_revenue", label: "Share (%)", kind: "number" },
        ]
      : [
          { key: "city", label: "City", kind: "text" },
          { key: "customers", label: "Customers", kind: "number" },
          { key: "orders", label: "Orders", kind: "number" },
          { key: "revenue", label: "Revenue", kind: "rupees" },
        ];
  return breakdown(view, as, rows, view === "by_category" ? "category" : "city", columns, more, "No sales in this time.");
}

async function forecastView(db: Database, context: Context, as: "chart" | "table"): Promise<Filled> {
  const { tenant, today } = context;
  // Always the complete months before this one, whatever time the dashboard shows: the newest history makes the best line.
  const history = completeMonthsBefore(today, MOST_HISTORY_MONTHS);
  const sold = await answer(db, tenant.orgId, "monthly_revenue", history, MOST_ROWS);
  const result = forecast(sold.rows, monthsIn(history, MOST_HISTORY_MONTHS) ?? []);
  const title = VIEW_TITLES.forecast;
  if ("notEnough" in result) {
    const empty = result.notEnough;
    const panel: Panel = as === "chart" ? { part: "chart", view: "forecast", title, unit: "rupees", bars: [], more: null, empty } : { part: "table", view: "forecast", title, columns: FORECAST_COLUMNS, rows: [], more: 0, empty };
    return { panel, line: `${title}: ${empty}` };
  }
  const bars = [...result.history.map((month) => ({ label: month.month, value: month.revenue, estimate: false })), ...result.estimates.map((month) => ({ label: month.month, value: month.revenue, estimate: true }))];
  const line = `${title}, an estimate and not a promise: ${result.estimates.map((month) => `${month.month} about ${money(month.revenue)}`).join(", ")}. ${result.method}`;
  const panel: Panel =
    as === "chart"
      ? { part: "chart", view: "forecast", title, note: result.method, unit: "rupees", bars, more: null, empty: "" }
      : {
          part: "table",
          view: "forecast",
          title,
          note: result.method,
          columns: FORECAST_COLUMNS,
          rows: bars.map((bar) => ({ month: bar.label, revenue: bar.value, kind: bar.estimate ? "estimate" : "sold" })),
          more: 0,
          empty: "",
        };
  return { panel, line };
}

const FORECAST_COLUMNS: TablePart["columns"] = [
  { key: "month", label: "Month", kind: "month" },
  { key: "revenue", label: "Revenue", kind: "rupees" },
  { key: "kind", label: "Sold or estimate", kind: "text" },
];

async function slowProducts(db: Database, context: Context, limit: number): Promise<Filled> {
  const { tenant, range } = context;
  const all = await answer(db, tenant.orgId, "slow_products", range, MOST_ROWS);
  const rows = all.rows.slice(0, limit);
  const columns: TablePart["columns"] = [
    { key: "product", label: "Product", kind: "text" },
    { key: "category", label: "Category", kind: "text" },
    { key: "units_sold", label: "Units sold", kind: "number" },
    { key: "last_sold_on", label: "Last sold", kind: "day" },
  ];
  const title = VIEW_TITLES.slow_products;
  const listed = rows.map((row) => `${String(row.product)} ${number(Number(row.units_sold ?? 0))} units${row.last_sold_on ? ` (last sold ${String(row.last_sold_on)})` : " (never sold)"}`).join("; ");
  return {
    panel: { part: "table", view: "slow_products", title, note: "Fewest units first, products that sold nothing too.", columns, rows: rows.map((row) => cellsOf(row, columns)), more: all.rows.length - rows.length, empty: "The company has no products." },
    line: rows.length === 0 ? `${title}: the company has no products.` : `${title}, fewest units first: ${listed}.`,
  };
}

async function recentOrders(db: Database, context: Context, limit: number): Promise<Filled> {
  const { tenant, range } = context;
  const newest = await answer(db, tenant.orgId, "recent_orders", range, limit);
  const all = await periodTotals(db, tenant.orgId, range);
  const columns: TablePart["columns"] = [
    { key: "order_no", label: "Order", kind: "text" },
    { key: "ordered_on", label: "Day", kind: "day" },
    { key: "customer", label: "Customer", kind: "text" },
    { key: "products", label: "Products", kind: "number" },
    { key: "total", label: "Total", kind: "rupees" },
  ];
  const title = VIEW_TITLES.recent_orders;
  const listed = newest.rows.map((row) => `${String(row.order_no)} on ${String(row.ordered_on)} for ${String(row.customer)}, ${money(Number(row.total ?? 0))}`).join("; ");
  return {
    panel: { part: "table", view: "recent_orders", title, columns, rows: newest.rows.map((row) => cellsOf(row, columns)), more: Math.max(0, all.orders - newest.rows.length), empty: "No orders in this time." },
    line: newest.rows.length === 0 ? `${title}: no orders in this time.` : `${title}: ${listed}${all.orders > newest.rows.length ? `; and ${number(all.orders - newest.rows.length)} more in this time` : ""}.`,
  };
}

async function myDraft(db: Database, context: Context): Promise<Filled> {
  const read = context.draft;
  if (!read || "unavailable" in read) return notice("my_draft", read && "unavailable" in read ? read.unavailable : "Your draft could not be read just now.");
  const title = VIEW_TITLES.my_draft;
  const columns: TablePart["columns"] = [
    { key: "product", label: "Product", kind: "text" },
    { key: "quantity", label: "Quantity", kind: "number" },
    { key: "unit_price", label: "Price today", kind: "rupees" },
    { key: "line_total", label: "Comes to", kind: "rupees" },
  ];
  const { draft } = read;
  if (!draft || draft.lines.length === 0) {
    const empty = draft ? `Your draft ${draft.customer ? `for ${draft.customer.name} ` : ""}has no products yet. add_to_draft adds them.` : "You have no draft order. add_to_draft starts one.";
    return { panel: { part: "table", view: "my_draft", title, columns, rows: [], more: 0, empty }, line: `${title}: ${empty}` };
  }
  const priced = draft.lines.length === 0 ? NO_LINES : await priceDraft(db, context.tenant.orgId, draft);
  const shown = shownDraft(draft);
  const forWhom = draft.customer ? `For ${draft.customer.name} (${draft.customer.city}).` : "No customer yet.";
  const total = priced.total === null ? "A product on it can no longer be priced." : `${money(priced.total)} at today's prices.`;
  const state = shown.beingSubmitted ? "It was sent to be recorded: view_draft says how that went." : "It is not an order yet: submit_draft records it.";
  const rows = priced.lines.slice(0, MOST_ROWS_IN_A_PANEL);
  return {
    panel: { part: "table", view: "my_draft", title, note: `${forWhom} ${total} ${state}`, columns, rows: rows.map((line) => cellsOf(line, columns)), more: priced.lines.length - rows.length, empty: "" },
    line: `${title}: ${forWhom} ${priced.lines.length} product${priced.lines.length === 1 ? "" : "s"}, ${total} ${state}`,
  };
}

/** How an import's status reads on the report part. */
const IMPORT_STATE: Record<ImportSummary["status"], JobPart["state"]> = { queued: "working", running: "working", finished: "done", refused: "stopped", stalled: "stopped", "not-queued": "stopped" };

async function myImport(db: Database, context: Context): Promise<Filled> {
  const { tenant } = context;
  const [newest] = await myImports(db, tenant.orgId, tenant.userId, 1);
  const title = VIEW_TITLES.my_imports;
  if (!newest) {
    const words = "You have not imported any orders. bulk_import_orders imports them from a CSV file.";
    return { panel: { part: "report", view: "my_imports", title, state: "none", words, progress: null, figures: [] }, line: `${title}: ${words}` };
  }
  const words = importInWords(newest).replace("\n", " ");
  return {
    panel: {
      part: "report",
      view: "my_imports",
      title,
      state: IMPORT_STATE[newest.status],
      words,
      progress: { done: newest.rows_done + newest.rows_failed, of: newest.total_rows, counts: "rows dealt with" },
      figures: [
        { label: "Rows imported", value: newest.rows_done, unit: "count" },
        { label: "Rows failed", value: newest.rows_failed, unit: "count" },
      ],
    },
    line: `${title}: ${words}`,
  };
}

/** How a report's stage reads on the report part. */
function reportState(stage: string): JobPart["state"] {
  if (stage === "published") return "done";
  if (stage === "confirming" || stage === "waiting-approval") return "waiting";
  if (stage === "starting" || stage === "reading" || stage === "summing") return "working";
  return "stopped";
}

/** The newest report's panel, from its row and, when the Workflow answered, its job's own word. */
function reportPanel(context: Context, row: ReportRow | null, jobUnavailable: boolean): Filled {
  const title = VIEW_TITLES.reports;
  if (!row) {
    const words = "Your company has no sales reports yet. start_sales_report makes one for a year, generate_sales_report for any months.";
    return { panel: { part: "report", view: "reports", title, state: "none", words, progress: null, figures: [] }, line: `${title}: ${words}` };
  }
  const shown = showReport(context.tenant, row);
  const words = reportInWords(row).replace(/\n/g, " ");
  const totals = shown.report?.totals;
  return {
    panel: {
      part: "report",
      view: "reports",
      title,
      ...(jobUnavailable ? { note: "Its Workflow could not be asked just now: this is how the report stood when it last changed." } : {}),
      state: reportState(shown.stage),
      words,
      progress: { done: shown.months_read, of: shown.period.months, counts: "months read" },
      figures: totals
        ? [
            { label: "Revenue", value: totals.revenue, unit: "rupees" },
            { label: "Orders", value: totals.orders, unit: "orders" },
            { label: "Units", value: totals.units, unit: "units" },
            { label: "Average order", value: totals.averageOrderValue, unit: "rupees" },
          ]
        : [],
    },
    line: `${title}: ${words}`,
  };
}

async function events(db: Database, context: Context, limit: number): Promise<Filled> {
  const found = await recentEvents(db, context.tenant.orgId, null, limit);
  const title = VIEW_TITLES.recent_events;
  const columns: TablePart["columns"] = [
    { key: "when", label: "When", kind: "text" },
    { key: "what", label: "What happened", kind: "text" },
  ];
  const rows = found.map((event) => {
    const line = lineOf(event);
    return { when: `${event.timestamp.slice(0, 10)} ${event.timestamp.slice(11, 16)} UTC`, what: line.replace(/^- [^:]+ UTC: /, "") };
  });
  return {
    panel: { part: "table", view: "recent_events", title, columns, rows, more: 0, empty: "Nothing happened in the last 7 days." },
    line: rows.length === 0 ? `${title}: nothing in the last 7 days.` : `${title}: ${rows.map((row) => `${row.when}, ${row.what}`).join(" ")}`,
  };
}

// ---------------------------------------------------------------------------
// Filling a dashboard
// ---------------------------------------------------------------------------

/**
 * Fills a dashboard for the caller: the time, the period before, and every
 * panel, in the order asked for. `range` is the time already worked out from
 * the request (rangeOf in periods.ts).
 */
export async function fillDashboard(tenant: TenantContext, request: DashboardRequest, range: DateRange, today: Date): Promise<{ dashboard: Dashboard; text: string }> {
  // A dashboard of the person's work in progress (the draft, imports, reports, events, the forecast) reads no time: it has no period before either.
  const usesTime = request.panels.some((panel) => TIME_VIEWS.has(panel.show));
  const before = usesTime ? previousOf(request.when, range, today) : null;
  const period = request.when.from_date !== undefined || request.when.to_date !== undefined ? null : (request.when.period ?? "all_time");
  const beforeWords = before === null ? "" : period ? BEFORE_WORDS[period] : "the same number of days before";
  const wants = (view: DashboardView) => request.panels.some((panel) => panel.show === view);

  // 1. The draft, before the transaction.
  let draft: DraftRead | null = null;
  if (wants("my_draft")) {
    try {
      draft = await withMyState<{ draft: Draft | null; lastOrder: LastOrder | null }>(tenant, async (state, caller) => await state.view(caller));
    } catch {
      draft = { unavailable: "Your draft could not be read just now. view_draft tries again." };
    }
  }
  const context: Context = { tenant, range, before, beforeWords, today, draft };

  // 2. Every database view, in one transaction.
  let newestReport: ReportRow | null = null;
  const filled = await forTenant(tenant, async (db) => {
    const out: (Filled | "reports")[] = [];
    for (const panel of request.panels) {
      const limit = Math.min(panel.limit ?? USUAL_ROWS[panel.show] ?? MOST_ROWS_IN_A_PANEL, MOST_ROWS_IN_A_PANEL);
      const as = panel.as ?? "chart";
      switch (panel.show) {
        case "totals":
          out.push(await totals(db, context));
          break;
        case "by_month":
          out.push(await byMonth(db, context, limit, as));
          break;
        case "by_product":
        case "by_customer":
          out.push(await byGroup(db, context, panel.show, limit, as));
          break;
        case "by_category":
        case "by_city":
          out.push(await byPlace(db, context, panel.show, limit, as));
          break;
        case "forecast":
          out.push(await forecastView(db, context, as));
          break;
        case "slow_products":
          out.push(await slowProducts(db, context, limit));
          break;
        case "recent_orders":
          out.push(await recentOrders(db, context, limit));
          break;
        case "my_draft":
          out.push(await myDraft(db, context));
          break;
        case "my_imports":
          out.push(await myImport(db, context));
          break;
        case "reports":
          newestReport = (await reportsOf(db, tenant.orgId, 1))[0] ?? null;
          out.push("reports");
          break;
        case "recent_events":
          out.push(await events(db, context, limit));
          break;
      }
    }
    return out;
  });

  // 3. The newest report's job, after the transaction.
  let reportFilled: Filled | null = null;
  if (filled.includes("reports")) {
    let row: ReportRow | null = newestReport;
    let jobUnavailable = false;
    if (row) {
      try {
        row = (await withItsJob(tenant, row)).row;
      } catch {
        jobUnavailable = true;
      }
    }
    reportFilled = reportPanel(context, row, jobUnavailable);
  }
  const panels = filled.map((item) => (item === "reports" ? (reportFilled as Filled) : item));

  const window = {
    ...shownDates(range),
    words: !usesTime ? "as it stands now" : period ? PERIOD_WORDS[period] : "the dates asked for",
    before: before ? { ...shownDates(before), words: beforeWords } : null,
  };
  const title = request.title ?? `Dashboard, ${window.words}`;
  const text = [
    `Dashboard "${title}", ${window.words} (${describeRange(range)})${before ? `, compared with ${beforeWords} (${describeRange(before)})` : ""}:`,
    ...panels.map((item) => `- ${item.line}`),
  ].join("\n");
  return { dashboard: { title, window, panels: panels.map((item) => item.panel) }, text };
}
