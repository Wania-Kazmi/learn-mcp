// The numbers behind the sales chart: one bar for each group.
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { SalesSummary, SummaryGrouping } from "../src/widget-contract";
import { count, month, rupees } from "./format";

export type Bar = {
  /** The group: a month, a product or a customer. */
  label: string;
  /** A second line under it: the category, the city, how many orders. */
  detail: string;
  /** What the group sold, in rupees. */
  revenue: number;
  revenueText: string;
  /** How long the bar is, from 0 to 100, where the biggest group is 100. */
  percent: number;
};

const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const number = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** One bar for each row of a summary, in the order the tool gave them. */
export function barsOf(summary: SalesSummary): Bar[] {
  const most = Math.max(0, ...summary.rows.map((row) => number(row.revenue)));

  return summary.rows.map((row) => {
    const revenue = number(row.revenue);
    let label: string;
    let detail: string;
    if (summary.groupBy === "month") {
      label = month(text(row.month));
      detail = count(number(row.orders), "order");
    } else if (summary.groupBy === "product") {
      label = text(row.product);
      detail = [text(row.category), count(number(row.units_sold), "unit")].filter(Boolean).join(", ");
    } else {
      label = text(row.customer);
      detail = [text(row.city), count(number(row.orders), "order")].filter(Boolean).join(", ");
    }
    return {
      label: label || "(no name)",
      detail,
      revenue,
      revenueText: rupees(revenue),
      // A bar that stands for something is never drawn as nothing: at least 1.
      percent: most > 0 && revenue > 0 ? Math.max(1, Math.round((revenue / most) * 100)) : 0,
    };
  });
}

/** The heading of the chart: "Sales by month". */
export const headingOf = (summary: SalesSummary): string => `Sales by ${summary.groupBy}`;

/**
 * What to send get_sales_summary to see the same days split another way.
 * The dates of the summary on screen are sent back as they are. With neither
 * date the tool looks at all time, which is what the summary showed. The
 * number of groups is sent back too: somebody who asked for the thirty best
 * products still gets thirty after looking at the months in between.
 */
export function askAgain(summary: SalesSummary, groupBy: SummaryGrouping): { group_by: SummaryGrouping; limit: number; from_date?: string; to_date?: string } {
  const { from_date, to_date } = summary.dates;
  return { group_by: groupBy, limit: summary.limit, ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}) };
}
