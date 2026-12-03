// Sales totals for any dates, grouped by month, product or customer.
//
// A company with thousands of orders cannot hand them all to the model: they
// would not fit, and the model would add them up badly. So the database adds
// them up, and the tool returns the totals and the biggest groups only.
//
// The groups reuse three of the fixed queries behind answer_business_question
// (see questions.ts). This file adds the grand totals, and says how much was
// left out of the list, so the numbers the model sees always add up.

import type { Database } from "./db";
import type { DateRange } from "./periods";
import { IN_PERIOD, LINE_TOTAL, type QuestionName, answer } from "./questions";
import type { Table } from "./results";

export const GROUPINGS = ["month", "product", "customer"] as const;
export type Grouping = (typeof GROUPINGS)[number];

/** The question that lists the groups, and the column of the totals query that counts them. */
const GROUPED_BY: Record<Grouping, { question: QuestionName; counted: "months" | "products" | "customers" }> = {
  month: { question: "monthly_revenue", counted: "months" },
  product: { question: "top_products", counted: "products" },
  customer: { question: "best_customers", counted: "customers" },
};

/** Everything in the period, added up, and how many months, products and customers it spans. */
export const TOTALS_SQL = `
  select count(distinct o.order_id)::int                         as orders,
         coalesce(sum(i.quantity), 0)::int                       as units,
         coalesce(sum(${LINE_TOTAL}), 0)::float8                 as revenue,
         count(distinct to_char(o.ordered_on, 'YYYY-MM'))::int   as months,
         count(distinct i.product_id)::int                       as products,
         count(distinct o.customer_id)::int                      as customers
  from orders o
  join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
  where o.org_id = $1 ${IN_PERIOD}`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const SUMMARY_QUERIES = { TOTALS_SQL };

export type Summary = {
  totals: { orders: number; units: number; revenue: number; averageOrderValue: number };
  /** The groups that are shown: the biggest ones, or the latest months. */
  groups: Table;
  /** What the list leaves out, so that shown plus not shown equals the totals. */
  notShown: { groups: number; revenue: number };
};

/** Rupees with at most two decimals. Adding prices as plain numbers can leave a stray 0.0000001. */
const money = (amount: number): number => Math.round(amount * 100) / 100;

/** A period's four figures, and how many months, products and customers it spans. */
export type PeriodTotals = Summary["totals"] & { months: number; products: number; customers: number };

/**
 * Everything in a period, added up (step 19 made it a function of its own, so
 * that the dashboard can add up a period and the period before it, too).
 * `exactRevenue` is the sum before rounding, so that what a list leaves out
 * is worked out from the same number as before.
 */
export async function periodTotals(db: Database, orgId: string, range: DateRange): Promise<PeriodTotals & { exactRevenue: number }> {
  const totals = (await db(TOTALS_SQL, [orgId, range.from, range.to])).rows[0];
  const orders = Number(totals?.orders ?? 0);
  const revenue = Number(totals?.revenue ?? 0);
  return {
    orders,
    units: Number(totals?.units ?? 0),
    revenue: money(revenue),
    averageOrderValue: orders > 0 ? money(revenue / orders) : 0,
    months: Number(totals?.months ?? 0),
    products: Number(totals?.products ?? 0),
    customers: Number(totals?.customers ?? 0),
    exactRevenue: revenue,
  };
}

/** Adds up a company's sales in a period, and lists the top groups. */
export async function summarize(
  db: Database,
  orgId: string,
  grouping: Grouping,
  range: DateRange,
  limit: number,
): Promise<Summary> {
  const { question, counted } = GROUPED_BY[grouping];

  const totals = await periodTotals(db, orgId, range);
  const all = await answer(db, orgId, question, range, limit);

  // Products and customers come back biggest first, already cut to the limit.
  // Months come back oldest first, the newest fifty of them, so keep the latest ones.
  const rows = grouping === "month" ? all.rows.slice(-limit) : all.rows;

  const shownRevenue = rows.reduce((sum, row) => sum + Number(row.revenue), 0);

  return {
    totals: {
      orders: totals.orders,
      units: totals.units,
      revenue: totals.revenue,
      averageOrderValue: totals.averageOrderValue,
    },
    groups: { columns: all.columns, rows },
    notShown: {
      groups: Math.max(0, totals[counted] - rows.length),
      revenue: Math.max(0, money(totals.exactRevenue - shownRevenue)),
    },
  };
}
