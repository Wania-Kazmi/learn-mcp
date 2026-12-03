// How a sales report is shown: the shape of a report in a tool's result, the
// words that describe it, and the report as the tools and MCP tasks show it.

import { z } from "zod";
import { runIdOf } from "./report-jobs";
import { APPROVAL_WAIT } from "./sales-report-workflow";
import { CONFIRM_ABOVE_MONTHS, RANKED, REPORT_STAGES, type ReportContent, type ReportRow, type ReportSummary, periodWords, summaryOf } from "./sales-reports";
import type { TenantContext } from "./tenant";
import { reportFiguresSchema } from "./widget-contract";

/** A report as a tool's result shows it. */
export const reportShape = z.object({
  report_id: z.string().describe("The report's id. get_report_status and approve_report take it."),
  run_id: z
    .string()
    .describe("The id of the report's Workflow run, as the Cloudflare dashboard shows it. It is also the report's MCP task id, for a chat app that supports MCP Tasks. The tools take report_id, not this."),
  period: z
    .object({ from: z.string(), to: z.string(), months: z.number() })
    .describe("The months the report covers: the first and the last (YYYY-MM), and how many."),
  stage: z
    .enum(REPORT_STAGES)
    .describe(
      `starting: recorded. confirming: it covers more than ${CONFIRM_ABOVE_MONTHS} months, and waits for the person who asked for it to confirm it. reading: reading the period, a month at a time (months_read). summing: ranking the products and customers. waiting-approval: finished, waiting for an admin to call approve_report. published: approved and published. refused, expired, failed, cancelled: stopped, see stopped_why.`,
    ),
  months_read: z.number().describe("How many of the period's months have been read."),
  stopped_why: z.string().nullable().describe("Why the report stopped, when it was refused, expired, failed or was cancelled."),
  started_at: z.string().describe("When it was asked for, in UTC (ISO 8601)."),
  updated_at: z.string().describe("When it last changed, in UTC (ISO 8601)."),
  published_at: z.string().nullable().describe("When it was published, in UTC (ISO 8601)."),
  // The figures' shape is the screen's too (widget-contract.ts), written once.
  report: reportFiguresSchema
    .nullable()
    .describe(
      `The finished report, from the moment it waits for approval: the period's totals, each month, and the ${RANKED} best products and customers. Revenue is in rupees. Left out (null) in a list of reports: ask for one report_id to read it.`,
    ),
});
export type ShownReport = z.infer<typeof reportShape>;

/** A report as the tools and the MCP tasks show it: with the id of its run, and without who asked for it. */
export const showReport = (tenant: Pick<TenantContext, "orgId">, row: ReportRow | ReportSummary): ShownReport => {
  const summary = "created_by" in row ? summaryOf(row) : row;
  return { ...summary, run_id: runIdOf(tenant, summary.report_id) };
};

const rupees = (amount: number): string => `Rs ${Math.round(amount).toLocaleString("en-US")}`;
const minute = (at: string): string => at.slice(0, 16).replace("T", " ");

/** A made report's figures, in words: the totals, the best month, and the three best products and customers. */
export function figureLines(report: ReportContent): string[] {
  const lines: string[] = [];
  const best = [...report.months].sort((one, other) => other.revenue - one.revenue)[0];
  lines.push(`In all: ${report.totals.orders} orders, ${report.totals.units} units, ${rupees(report.totals.revenue)}.`);
  if (best && best.revenue > 0) lines.push(`Best month: ${best.month}, ${rupees(best.revenue)} in ${best.orders} orders.`);
  const top = (rows: Record<string, unknown>[], name: string) =>
    rows
      .slice(0, 3)
      .map((row) => `${String(row[name])} (${rupees(Number(row.revenue))})`)
      .join(", ");
  if (report.topProducts.length > 0) lines.push(`Best products: ${top(report.topProducts, "product")}.`);
  if (report.topCustomers.length > 0) lines.push(`Best customers: ${top(report.topCustomers, "customer")}.`);
  return lines;
}

/** A report, in words: short, with the figures a person asks about first. */
export function describe(summary: ReportSummary): string {
  const lines: string[] = [];
  const head = `Sales report ${summary.report_id} of ${periodWords(summary.period)}, asked for ${minute(summary.started_at)} UTC`;
  switch (summary.stage) {
    case "starting":
      lines.push(`${head}: starting.`);
      break;
    case "confirming":
      lines.push(`${head}: it covers ${summary.period.months} months, and waits for the person who asked for it to confirm it.`);
      break;
    case "reading":
      lines.push(`${head}: reading the orders, ${summary.months_read} of ${summary.period.months} months read.`);
      break;
    case "summing":
      lines.push(`${head}: every month is read; ranking the products and customers.`);
      break;
    case "waiting-approval":
      lines.push(`${head}: finished, and waiting for an admin to approve it with approve_report. It expires if nobody approves it within ${APPROVAL_WAIT}.`);
      break;
    case "published":
      lines.push(`${head}: approved and published at ${minute(String(summary.published_at))} UTC.`);
      break;
    default:
      lines.push(`${head}: ${summary.stage}. ${summary.stopped_why ?? ""}`.trim());
  }
  if (summary.report) lines.push(...figureLines(summary.report));
  return lines.join("\n");
}
