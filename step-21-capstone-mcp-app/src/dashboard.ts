// The dashboard: the views a model may ask for, and how the server fills
// each one with the caller's own figures.
//
// AN "APPROVED PARTS" SCREEN (book lesson 20.10). The model writes a short
// description: a title, and one to four views from the catalog
// (DASHBOARD_VIEWS in widget-contract.ts). It never sends a figure, a query
// or a piece of a page. The server fills each view from the company's own
// data, as one of the parts the screen knows how to draw (widgets/parts/).
//
// HOW A DASHBOARD IS FILLED: in ONE forTenant transaction. One connection,
// the company set once, every query inside row-level security, and every
// panel showing the same moment: a read is one picture of the database from
// its first statement to its last (see BEGIN_READ in for-tenant.ts). The
// panels succeed or fail together: a failed statement ends the whole
// transaction.
//
// A STOCKROOM IS LOOKED AT AS IT STANDS. So a dashboard takes no period: it
// shows today. Two views look back by themselves: the totals compare with 30
// days ago, and the movements go back by months.
//
// The three rules of stock.ts hold in every query here: $1 is the caller's
// company, every join also matches org_id, and results are text or numbers.

import type { Database } from "./db";
import { forTenant } from "./for-tenant";
import { addDays, asDay, monthsIn } from "./periods";
import { listPurchaseOrders, poName } from "./purchase-orders";
import type { Cell } from "./results";
import { type Settings, money, settingsFromDatabase } from "./settings";
import { STOCK_FIGURES, listStock } from "./stock";
import type { TenantContext } from "./tenant";
import { type ChartPart, type Dashboard, type DashboardView, MOST_BARS, MOST_ROWS_IN_A_PANEL, type Panel, type TablePart, VIEWS_WITH_A_CHOICE } from "./widget-contract";

/** One view the model asked for: which, as a chart or a table where there is a choice, and how many rows. */
export type PanelRequest = { show: DashboardView; as?: "chart" | "table"; limit?: number };
export type DashboardRequest = { title?: string; panels: PanelRequest[] };

/** Each view's heading on the screen. */
export const VIEW_TITLES: Record<DashboardView, string> = {
  stock_totals: "Stock",
  low_stock: "Low stock",
  stock_by_category: "Stock by category",
  movements_by_month: "Goods out by month",
  open_orders: "Purchase orders that are not finished",
  slow_stock: "Slow-moving stock",
};

/** How many days back the totals compare with. */
export const COMPARED_DAYS = 30;
/** Stock is slow-moving when none of it went out for this many days. */
export const SLOW_DAYS = 60;
/** How many rows a view shows when the model does not say: half a year of months, five of a list. */
const USUAL_ROWS: Partial<Record<DashboardView, number>> = { low_stock: 8, stock_by_category: 8, movements_by_month: 6, open_orders: 5, slow_stock: 5 };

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

/** A number in the words of a line. */
const number = (value: number) => value.toLocaleString("en-US");
/** A change in percent, in whole numbers, or null when there is nothing to divide by. */
const changeIn = (value: number, before: number | null): number | null => (before === null || before === 0 ? null : Math.round(((value - before) / before) * 100));

/** What fills one panel: the panel for the screen, and its line for the model. */
type Filled = { panel: Panel; line: string };

/** What every view is filled with: the caller, today, and the company's currency. */
type Context = { tenant: TenantContext; today: string; settings: Settings | null };

/** A row cut to the table's columns, each cell a string, a number or empty. */
function cellsOf(row: Record<string, unknown>, columns: TablePart["columns"]): Record<string, string | number | null> {
  return Object.fromEntries(columns.map((column) => [column.key, typeof row[column.key] === "number" || typeof row[column.key] === "string" ? (row[column.key] as string | number) : null]));
}

// ---------------------------------------------------------------------------
// The views, each filled inside the one transaction
// ---------------------------------------------------------------------------

/**
 * The stock added up, now and as it stood at the start of an earlier day
 * ($2): the units that had come in and gone out by then, at today's costs.
 */
export const STOCK_TOTALS_SQL = `
  with ${STOCK_FIGURES},
  earlier as (
    select l.org_id, l.product_id, sum(l.quantity) as units
    from stock_movement_lines l
    join stock_movements m on m.org_id = l.org_id and m.movement_id = l.movement_id
    where l.org_id = $1 and m.moved_on < $2::date
    group by l.org_id, l.product_id
  )
  select (count(*) filter (where p.active))::int                                               as products,
         coalesce(sum(coalesce(h.units, 0)), 0)::float8                                        as units,
         coalesce(sum(coalesce(h.units, 0) * p.unit_cost), 0)::float8                          as value,
         coalesce(sum(coalesce(e.units, 0)), 0)::float8                                        as units_before,
         coalesce(sum(coalesce(e.units, 0) * p.unit_cost), 0)::float8                          as value_before,
         (count(*) filter (where p.active and coalesce(h.units, 0) <= p.reorder_level))::int   as low
  from products p
  left join on_hand h on h.org_id = p.org_id and h.product_id = p.product_id
  left join earlier e on e.org_id = p.org_id and e.product_id = p.product_id
  where p.org_id = $1`;

async function stockTotals(db: Database, context: Context): Promise<Filled> {
  const { tenant, today, settings } = context;
  const then = addDays(today, -COMPARED_DAYS);
  const row = (await db(STOCK_TOTALS_SQL, [tenant.orgId, then])).rows[0];
  const open = (await listPurchaseOrders(db, tenant.orgId, { status: "open", supplier: null, range: { from: null, to: null } }, null, 1)).matching;
  const [value, units, low] = [Number(row?.value ?? 0), Number(row?.units ?? 0), Number(row?.low ?? 0)];
  const [valueBefore, unitsBefore] = [Number(row?.value_before ?? 0), Number(row?.units_before ?? 0)];
  const figures = [
    { label: "Stock value", value, unit: "money" as const, before: valueBefore, change: changeIn(value, valueBefore) },
    { label: "Units on hand", value: units, unit: "units" as const, before: unitsBefore, change: changeIn(units, unitsBefore) },
    { label: "Products low", value: low, unit: "count" as const, before: null, change: null },
    { label: "Orders not finished", value: open.orders, unit: "orders" as const, before: null, change: null },
  ];
  /** A figure against what it was, in words. */
  const against = (now: number, was: number): string => {
    const change = changeIn(now, was);
    if (change === null) return now === 0 ? "as it was" : "there was none then";
    return change === 0 ? "as it was" : `${change > 0 ? "up" : "down"} ${Math.abs(change)}%`;
  };
  return {
    panel: { part: "kpis", view: "stock_totals", title: VIEW_TITLES.stock_totals, note: `Each change compares with ${COMPARED_DAYS} days ago (${then}), at today's costs.`, figures },
    line: `Stock: ${number(units)} units on hand in ${number(Number(row?.products ?? 0))} products, worth ${money(value, settings)} at cost. Against ${COMPARED_DAYS} days ago: value ${against(value, valueBefore)}, units ${against(units, unitsBefore)}. ${number(low)} product${low === 1 ? " is" : "s are"} at or below ${low === 1 ? "its" : "their"} reorder level. ${number(open.orders)} purchase order${open.orders === 1 ? " is" : "s are"} not finished, ${number(open.waiting)} of them waiting for a manager.`,
  };
}

async function lowStock(db: Database, context: Context, limit: number): Promise<Filled> {
  const { tenant } = context;
  const stock = await listStock(db, tenant.orgId, { search: null, category: null, supplier: null, onlyLow: true, includeInactive: false }, null, limit);
  const columns: TablePart["columns"] = [
    { key: "name", label: "Product", kind: "text" },
    { key: "sku", label: "Code", kind: "text" },
    { key: "on_hand", label: "On hand", kind: "number" },
    { key: "reorder_level", label: "Reorder level", kind: "number" },
    { key: "on_order", label: "On order", kind: "number" },
    { key: "supplier", label: "Supplier", kind: "text" },
  ];
  const title = VIEW_TITLES.low_stock;
  const empty = "No product is at or below its reorder level.";
  const listed = stock.products.map((product) => `${product.name} ${number(product.on_hand)} on hand (level ${number(product.reorder_level)}${product.on_order > 0 ? `, ${number(product.on_order)} on order` : ", none on order"})`).join("; ");
  const more = stock.matching.products - stock.products.length;
  return {
    panel: { part: "table", view: "low_stock", title, note: "At or below the reorder level. open_reorder_form shows what to order.", columns, rows: stock.products.map((product) => cellsOf(product, columns)), more, empty },
    line: stock.products.length === 0 ? `${title}: ${empty}` : `${title}: ${listed}${more > 0 ? `; and ${number(more)} more` : ""}.`,
  };
}

/** The stock of each category: how many products it holds, their units, and what they are worth. */
export const STOCK_BY_CATEGORY_SQL = `
  with ${STOCK_FIGURES}
  select c.name                                                          as category,
         count(*)::int                                                   as products,
         coalesce(sum(coalesce(h.units, 0)), 0)::float8                  as units,
         coalesce(sum(coalesce(h.units, 0) * p.unit_cost), 0)::float8    as value
  from products p
  join categories c on c.org_id = p.org_id and c.category_id = p.category_id
  left join on_hand h on h.org_id = p.org_id and h.product_id = p.product_id
  where p.org_id = $1 and p.active
  group by c.name
  order by 4 desc, lower(c.name)`;

async function stockByCategory(db: Database, context: Context, limit: number, as: "chart" | "table"): Promise<Filled> {
  const { tenant, settings } = context;
  const all = (await db(STOCK_BY_CATEGORY_SQL, [tenant.orgId])).rows;
  const rows = all.slice(0, limit);
  const rest = all.slice(limit);
  const more = { groups: rest.length, value: Math.round(rest.reduce((sum, row) => sum + Number(row.value ?? 0), 0) * 100) / 100 };
  const title = VIEW_TITLES.stock_by_category;
  const empty = "The company has no products yet.";
  const line = rows.length === 0 ? `${title}: ${empty}` : `${title}, at cost: ${rows.map((row) => `${String(row.category)} ${money(Number(row.value ?? 0), settings)}`).join("; ")}${more.groups > 0 ? `; and ${number(more.groups)} more, worth ${money(more.value, settings)} together` : ""}.`;
  if (as === "chart") {
    const panel: ChartPart = { part: "chart", view: "stock_by_category", title, note: "What is on hand, at each product's cost.", unit: "money", bars: rows.map((row) => ({ label: String(row.category ?? ""), value: Number(row.value ?? 0), estimate: false })), more: more.groups > 0 ? more : null, empty };
    return { panel, line };
  }
  const columns: TablePart["columns"] = [
    { key: "category", label: "Category", kind: "text" },
    { key: "products", label: "Products", kind: "number" },
    { key: "units", label: "Units", kind: "number" },
    { key: "value", label: "Worth", kind: "money" },
  ];
  return { panel: { part: "table", view: "stock_by_category", title, columns, rows: rows.map((row) => cellsOf(row, columns)), more: more.groups, empty }, line };
}

/**
 * What moved in each month from $2 until before $3: the units that
 * deliveries brought, the units that went out, and what counts and
 * corrections changed.
 */
export const MOVEMENTS_BY_MONTH_SQL = `
  select to_char(m.moved_on, 'YYYY-MM')                                                             as month,
         coalesce(sum(l.quantity) filter (where m.kind = 'delivery'), 0)::float8                    as delivered,
         coalesce(-sum(l.quantity) filter (where m.kind = 'goods_out'), 0)::float8                  as went_out,
         coalesce(sum(l.quantity) filter (where m.kind in ('correction', 'count')), 0)::float8      as corrected
  from stock_movements m
  join stock_movement_lines l on l.org_id = m.org_id and l.movement_id = m.movement_id
  where m.org_id = $1 and m.moved_on >= $2::date and m.moved_on < $3::date
  group by 1
  order by 1`;

async function movementsByMonth(db: Database, context: Context, limit: number, as: "chart" | "table"): Promise<Filled> {
  const { tenant, today } = context;
  // The months up to and with this one: this month so far is the last bar.
  const firstOfThis = `${today.slice(0, 7)}-01`;
  const start = new Date(`${firstOfThis}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - (limit - 1));
  const range = { from: asDay(start), to: addDays(today, 1) };
  const found = new Map((await db(MOVEMENTS_BY_MONTH_SQL, [tenant.orgId, range.from, range.to])).rows.map((row) => [String(row.month), row]));
  // Every month of that time, a month in which nothing moved as 0.
  const months = monthsIn(range, MOST_BARS) ?? [];
  const rows = months.map((month) => ({ month, delivered: Number(found.get(month)?.delivered ?? 0), went_out: Number(found.get(month)?.went_out ?? 0), corrected: Number(found.get(month)?.corrected ?? 0) }));
  const title = VIEW_TITLES.movements_by_month;
  const nothing = rows.every((row) => row.delivered === 0 && row.went_out === 0 && row.corrected === 0);
  const empty = "Nothing moved in these months.";
  const line = nothing ? `${title}: ${empty}` : `${title}, in units (this month so far is the last): ${rows.map((row) => `${row.month} ${number(row.went_out)} out, ${number(row.delivered)} delivered`).join("; ")}.`;
  if (as === "chart") {
    const panel: ChartPart = { part: "chart", view: "movements_by_month", title, note: "Units that went out. The last month is this month so far.", unit: "units", bars: nothing ? [] : rows.map((row) => ({ label: row.month, value: row.went_out, estimate: false })), more: null, empty };
    return { panel, line };
  }
  const columns: TablePart["columns"] = [
    { key: "month", label: "Month", kind: "month" },
    { key: "went_out", label: "Went out", kind: "number" },
    { key: "delivered", label: "Delivered", kind: "number" },
    { key: "corrected", label: "Counts and corrections", kind: "number" },
  ];
  return { panel: { part: "table", view: "movements_by_month", title: "Stock movements by month", note: "In units. Counts and corrections hold opening stock too. The last month is this month so far.", columns, rows: nothing ? [] : rows.map((row) => cellsOf(row, columns)), more: 0, empty }, line };
}

async function openOrders(db: Database, context: Context, limit: number): Promise<Filled> {
  const { tenant, settings } = context;
  const listed = await listPurchaseOrders(db, tenant.orgId, { status: "open", supplier: null, range: { from: null, to: null } }, null, limit);
  const columns: TablePart["columns"] = [
    { key: "po_number", label: "Order", kind: "text" },
    { key: "supplier", label: "Supplier", kind: "text" },
    { key: "ordered_on", label: "Asked for", kind: "day" },
    { key: "status", label: "Status", kind: "text" },
    { key: "arrived", label: "Arrived", kind: "number" },
    { key: "units", label: "Ordered", kind: "number" },
    { key: "worth", label: "Worth", kind: "money" },
  ];
  const rows = listed.orders.map((order) => ({ ...order, po_number: poName(order.po_number), status: order.status.replace("_", " ") }));
  const title = VIEW_TITLES.open_orders;
  const empty = "Every purchase order is finished: nothing waits, and nothing is still to come.";
  const more = Math.max(0, listed.matching.orders - rows.length);
  return {
    panel: { part: "table", view: "open_orders", title, note: listed.matching.waiting > 0 ? `${number(listed.matching.waiting)} of them wait${listed.matching.waiting === 1 ? "s" : ""} for a manager's approval.` : undefined, columns, rows: rows.map((row) => cellsOf(row, columns)), more, empty },
    line: rows.length === 0 ? `${title}: ${empty}` : `${title}, newest first: ${rows.map((row) => `${row.po_number} for ${row.supplier}, ${row.status}, ${money(row.worth, settings)}`).join("; ")}${more > 0 ? `; and ${number(more)} more` : ""}.`,
  };
}

/**
 * Products with stock on the shelf of which none went out since $2: the
 * ones that tie up the most money first. $3 is how many to return, and each
 * row says how many there are in all.
 */
export const SLOW_STOCK_SQL = `
  with ${STOCK_FIGURES},
  last_out as (
    select l.org_id, l.product_id, max(m.moved_on) as day
    from stock_movement_lines l
    join stock_movements m on m.org_id = l.org_id and m.movement_id = l.movement_id
    where l.org_id = $1 and m.kind = 'goods_out'
    group by l.org_id, l.product_id
  )
  select p.sku                                          as sku,
         p.name                                         as name,
         h.units::int                                   as on_hand,
         (h.units * p.unit_cost)::float8                as value,
         to_char(lo.day, 'YYYY-MM-DD')                  as last_out_on,
         (count(*) over ())::int                        as in_all
  from products p
  join on_hand h on h.org_id = p.org_id and h.product_id = p.product_id
  left join last_out lo on lo.org_id = p.org_id and lo.product_id = p.product_id
  where p.org_id = $1 and h.units > 0 and (lo.day is null or lo.day < $2::date)
  order by 4 desc, lower(p.name)
  limit $3`;

async function slowStock(db: Database, context: Context, limit: number): Promise<Filled> {
  const { tenant, today, settings } = context;
  const rows = (await db(SLOW_STOCK_SQL, [tenant.orgId, addDays(today, -SLOW_DAYS), limit])).rows;
  const columns: TablePart["columns"] = [
    { key: "name", label: "Product", kind: "text" },
    { key: "sku", label: "Code", kind: "text" },
    { key: "on_hand", label: "On hand", kind: "number" },
    { key: "value", label: "Worth", kind: "money" },
    { key: "last_out_on", label: "Last went out", kind: "day" },
  ];
  const title = VIEW_TITLES.slow_stock;
  const empty = `Every product with stock on the shelf had goods out in the last ${SLOW_DAYS} days.`;
  const listed = rows.map((row) => `${String(row.name)}: ${number(Number(row.on_hand))} on hand worth ${money(Number(row.value), settings)}, ${row.last_out_on ? `last went out on ${String(row.last_out_on)}` : "never went out"}`).join("; ");
  const more = Math.max(0, Number(rows[0]?.in_all ?? 0) - rows.length);
  return {
    panel: { part: "table", view: "slow_stock", title, note: `Stock on the shelf of which none went out for ${SLOW_DAYS} days or more, the most money first.`, columns, rows: rows.map((row: Record<string, Cell>) => cellsOf(row, columns)), more, empty },
    line: rows.length === 0 ? `${title}: ${empty}` : `${title} (none went out for ${SLOW_DAYS} days or more): ${listed}${more > 0 ? `; and ${number(more)} more` : ""}.`,
  };
}

// ---------------------------------------------------------------------------
// Filling a dashboard
// ---------------------------------------------------------------------------

/** Fills a dashboard for the caller: every panel, in the order asked for, in one transaction. */
export async function fillDashboard(tenant: TenantContext, request: DashboardRequest, now: Date): Promise<{ dashboard: Dashboard; text: string }> {
  const today = asDay(now);
  const { panels, settings } = await forTenant(tenant, async (db) => {
    const context: Context = { tenant, today, settings: await settingsFromDatabase(db, tenant.orgId) };
    const out: Filled[] = [];
    for (const panel of request.panels) {
      const limit = Math.min(panel.limit ?? USUAL_ROWS[panel.show] ?? MOST_ROWS_IN_A_PANEL, MOST_ROWS_IN_A_PANEL);
      const as = panel.as ?? "chart";
      switch (panel.show) {
        case "stock_totals":
          out.push(await stockTotals(db, context));
          break;
        case "low_stock":
          out.push(await lowStock(db, context, limit));
          break;
        case "stock_by_category":
          out.push(await stockByCategory(db, context, limit, as));
          break;
        case "movements_by_month":
          out.push(await movementsByMonth(db, context, limit, as));
          break;
        case "open_orders":
          out.push(await openOrders(db, context, limit));
          break;
        case "slow_stock":
          out.push(await slowStock(db, context, limit));
          break;
      }
    }
    return { panels: out, settings: context.settings };
  });

  const compares = request.panels.some((panel) => panel.show === "stock_totals");
  const title = request.title ?? "The stockroom today";
  const text = [`Dashboard "${title}", as the stock stands on ${today}:`, ...panels.map((item) => `- ${item.line}`)].join("\n");
  return {
    dashboard: { title, as_of: { day: today, compared_with: compares ? addDays(today, -COMPARED_DAYS) : null }, currency: settings?.currency ?? null, panels: panels.map((item) => item.panel) },
    text,
  };
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const DASHBOARD_QUERIES = { STOCK_TOTALS_SQL, STOCK_BY_CATEGORY_SQL, MOVEMENTS_BY_MONTH_SQL, SLOW_STOCK_SQL };
