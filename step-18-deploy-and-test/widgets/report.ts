// The task status screen's own logic: which report to show, how far it has
// got, whether to ask again, and its months as bars.
//
// Nothing here touches the page, so the tests can check it without a browser.

import { REPORT_BEING_MADE, REPORT_POLL_MS, REPORT_POLL_WHILE_WAITING_MS, type ReportFigures, type ReportOnScreen, type ReportScreenData } from "../src/widget-contract";
import { month, rupees } from "./format";

/** The one report to show: the report of a start or of a task, or the newest of a list. Null for an empty list. */
export function reportOfAnswer(data: ReportScreenData): ReportOnScreen | null {
  return "report" in data ? data.report : (data.reports[0] ?? null);
}

/** How many more reports a list holds than the one shown. */
export const moreInList = (data: ReportScreenData): number => ("reports" in data ? Math.max(0, data.reports.length - 1) : 0);

/**
 * Whether the report is still being made, so that the screen asks again. A
 * made report, and an MCP task's result, which has no stage, is not.
 */
export function stillBeingMade(report: ReportOnScreen): boolean {
  if (report.report) return false;
  return report.stage !== undefined && (REPORT_BEING_MADE as readonly string[]).includes(report.stage);
}

/** How long the screen waits before it asks again: longer while the report waits for its asker's answer, which can take a day. */
export const nextLookIn = (report: ReportOnScreen): number => (report.stage === "confirming" ? REPORT_POLL_WHILE_WAITING_MS : REPORT_POLL_MS);

/** The months a report covers, in words: "2026" for a calendar year, otherwise "Jul 2025 to Dec 2026". */
export function periodInWords(period: ReportOnScreen["period"]): string {
  if (period.months === 12 && period.from.endsWith("-01")) return period.from.slice(0, 4);
  return period.from === period.to ? month(period.from) : `${month(period.from)} to ${month(period.to)}`;
}

/** How far a report being made has got: the months read, of how many, as a whole percent. */
export function progressOf(report: ReportOnScreen): { read: number; of: number; percent: number } {
  const of = Math.max(1, report.period.months);
  const read = Math.min(of, Math.max(0, report.months_read ?? 0));
  return { read, of, percent: Math.round((read / of) * 100) };
}

/** What the report is doing, or where it ended, in a few words. */
export function stageInWords(report: ReportOnScreen): string {
  const { read, of } = progressOf(report);
  switch (report.stage) {
    case undefined:
      return report.report ? "Made. An admin publishes it." : "";
    case "starting":
      return "Starting…";
    case "confirming":
      return `It covers ${of} months, and waits for the person who asked for it to confirm it in the chat.`;
    case "reading":
      return `Reading the orders: ${read} of ${of} months.`;
    case "summing":
      return "Every month is read. Ranking the products and customers…";
    case "waiting-approval":
      return "Made. It waits for an admin to approve it.";
    case "published":
      return "Approved and published.";
    default:
      return report.stopped_why ?? `It stopped: ${report.stage}.`;
  }
}

/** One bar for each month, the longest for the best month, with its amount in words. */
export function monthBars(figures: ReportFigures): { label: string; percent: number; revenueText: string; orders: number }[] {
  const best = Math.max(0, ...figures.months.map((one) => one.revenue));
  return figures.months.map((one) => ({
    label: month(one.month),
    percent: best > 0 ? Math.round((one.revenue / best) * 100) : 0,
    revenueText: rupees(one.revenue),
    orders: one.orders,
  }));
}

/** The three best of a ranking, by the name in the given column, with what each is worth. */
export function bestThree(rows: ReportFigures["topProducts"], name: "product" | "customer"): { name: string; revenueText: string }[] {
  return rows.slice(0, 3).map((row) => ({ name: String(row[name] ?? ""), revenueText: rupees(Number(row.revenue ?? 0)) }));
}
