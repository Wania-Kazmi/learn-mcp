// How the parts write their figures (step 19): a figure as text, its change
// against the period before, the four totals the sales chart and a made
// report share, the bars of a chart, and the cells of a table.
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { FIGURE_UNITS } from "../src/widget-contract";
import { day, month, rupees, whole } from "./format";

export type Unit = (typeof FIGURE_UNITS)[number];

/** A figure's change against the period before, in words, and which way it went. */
export type Change = { text: string; way: "up" | "down" | "same" };

/** One KPI card: what it counts, the figure written out, and its change when there is one. */
export type Figure = { label: string; text: string; change?: Change };

/** One bar of a chart. */
export type ChartBar = {
  label: string;
  /** A second line under the label: a category, how many orders, or "estimate". */
  detail?: string;
  /** How long the bar is, from 0 to 100, where the biggest is 100. */
  percent: number;
  /** The amount, written beside the bar. */
  amount: string;
  /** An estimated bar, such as a forecast's month: drawn differently, and named so in its detail. */
  estimate?: boolean;
};

/** A figure written for its unit: rupees as money, anything else as a whole number. */
export const figureText = (value: number, unit: Unit): string => (unit === "rupees" ? rupees(value) : whole(value));

/**
 * A figure's change against the period before, in words a screen reader says
 * well: "up 25%", "down 10%", "no change", or "none before" when there was
 * nothing then and is something now. Nothing when there is no period before.
 */
export function changeOf(value: number, before: number | null, change: number | null): Change | undefined {
  if (before === null) return undefined;
  if (before === 0) return value === 0 ? { text: "no change", way: "same" } : { text: "none before", way: "up" };
  if (change === null || change === 0) return { text: "no change", way: "same" };
  return change > 0 ? { text: `up ${change}%`, way: "up" } : { text: `down ${-change}%`, way: "down" };
}

/** The four totals the sales chart and a made report show. */
export function totalsFigures(totals: { orders: number; units: number; revenue: number; averageOrderValue: number }): Figure[] {
  return [
    { label: "Revenue", text: rupees(totals.revenue) },
    { label: "Orders", text: whole(totals.orders) },
    { label: "Units", text: whole(totals.units) },
    { label: "Average order", text: rupees(totals.averageOrderValue) },
  ];
}

/** The bars of a chart from the amounts the server sent. A month is written "Jul 2026"; a bar that stands for something is never drawn as nothing. */
export function barsFrom(bars: readonly { label: string; value: number; estimate: boolean }[], unit: Unit): ChartBar[] {
  const most = Math.max(0, ...bars.map((bar) => bar.value));
  return bars.map((bar) => ({
    label: month(bar.label) || "(no name)",
    ...(bar.estimate ? { detail: "estimate", estimate: true } : {}),
    percent: most > 0 && bar.value > 0 ? Math.max(1, Math.round((bar.value / most) * 100)) : 0,
    amount: figureText(bar.value, unit),
  }));
}

/** One cell of a table, written for its column. An empty cell is left empty. */
export function cellText(value: string | number | null | undefined, kind: "text" | "rupees" | "number" | "day" | "month"): string {
  if (value === null || value === undefined) return "";
  if (kind === "rupees" && typeof value === "number") return rupees(value);
  if (kind === "number" && typeof value === "number") return whole(value);
  if (kind === "day" && typeof value === "string") return day(value);
  if (kind === "month" && typeof value === "string") return month(value);
  return String(value);
}
