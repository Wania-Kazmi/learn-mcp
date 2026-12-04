// How the parts write their figures: a figure as text, its change against
// an earlier day, the bars of a chart, and the cells of a table.
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { FIGURE_UNITS } from "../src/widget-contract";
import { day, money, month, whole } from "./format";

export type Unit = (typeof FIGURE_UNITS)[number];

/** A figure's change against an earlier day, in words, and which way it went. */
export type Change = { text: string; way: "up" | "down" | "same" };

/** One KPI card: what it counts, the figure written out, and its change when there is one. */
export type Figure = { label: string; text: string; change?: Change };

/** One bar of a chart. */
export type ChartBar = {
  label: string;
  /** A second line under the label: a category, how many products, or "estimate". */
  detail?: string;
  /** How long the bar is, from 0 to 100, where the biggest is 100. */
  percent: number;
  /** The amount, written beside the bar. */
  amount: string;
  /** An estimated bar: drawn differently, and named so in its detail. */
  estimate?: boolean;
};

/** A figure written for its unit: money in the company's currency, anything else as a whole number. */
export const figureText = (value: number, unit: Unit, currency: string | null): string => (unit === "money" ? money(value, currency) : whole(value));

/**
 * A figure's change against an earlier day, in words a screen reader says
 * well: "up 25%", "down 10%", "no change", or "none before" when there was
 * nothing then and is something now. Nothing when there is no earlier figure.
 */
export function changeOf(value: number, before: number | null, change: number | null): Change | undefined {
  if (before === null) return undefined;
  if (before === 0) return value === 0 ? { text: "no change", way: "same" } : { text: "none before", way: "up" };
  if (change === null || change === 0) return { text: "no change", way: "same" };
  return change > 0 ? { text: `up ${change}%`, way: "up" } : { text: `down ${-change}%`, way: "down" };
}

/** The bars of a chart from the amounts the server sent. A month is written "Jul 2026"; a bar that stands for something is never drawn as nothing. */
export function barsFrom(bars: readonly { label: string; value: number; estimate: boolean }[], unit: Unit, currency: string | null): ChartBar[] {
  const most = Math.max(0, ...bars.map((bar) => bar.value));
  return bars.map((bar) => ({
    label: month(bar.label) || "(no name)",
    ...(bar.estimate ? { detail: "estimate", estimate: true } : {}),
    percent: most > 0 && bar.value > 0 ? Math.max(1, Math.round((bar.value / most) * 100)) : 0,
    amount: figureText(bar.value, unit, currency),
  }));
}

/** One cell of a table, written for its column. An empty cell is left empty. */
export function cellText(value: string | number | null | undefined, kind: "text" | "money" | "number" | "day" | "month", currency: string | null): string {
  if (value === null || value === undefined) return "";
  if (kind === "money" && typeof value === "number") return money(value, currency);
  if (kind === "number" && typeof value === "number") return whole(value);
  if (kind === "day" && typeof value === "string") return day(value);
  if (kind === "month" && typeof value === "string") return month(value);
  return String(value);
}
