// The three tools of a year-end sales report.
//
//   start_sales_report   records a report of a year and starts its Workflow
//                        run, then answers at once with the report's id and
//                        the run's id
//   get_report_status    where a report is: the month it is reading, or the
//                        finished report, or why it stopped
//   approve_report       for admins: approves a finished report, which the
//                        Workflow then publishes
//
// Like every tool here, they take no company and no user as input. The run's
// id is built from the verified company and the report's id (tenantRunId),
// so a report id of another company names a run that does not exist.

import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { ADDS_ONCE, READS_ONLY, errorResult, result } from "./results";
import { APPROVAL_EVENT, APPROVAL_WAIT, type Approval, type ReportParams } from "./sales-report-workflow";
import { BEING_MADE_STAGES, RANKED, REPORT_STAGES, type ReportSummary, UNFINISHED_STAGES, recordReport, reportOf, reportsOf, stopReport } from "./sales-reports";
import { type TenantContext, envelopeOf, tenantKey, tenantRunId } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";

/** The reports that are listed when no report is named. */
const REPORTS_LISTED = 5;
/** Why a report fails when its job could not be started. */
export const NOT_STARTED = "The server could not start the job that makes this report. Ask for it again in a minute.";
/** Why an unfinished report is closed when its job has stopped without finishing it. */
export const JOB_LOST = "The job that was making this report stopped. A new report was started instead.";
/**
 * How long a report that is just recorded may be without a job. The call
 * that records a report starts its job a moment later, so until then
 * Cloudflare does not know the job, and that is no sign that it is lost.
 */
const STARTING_GRACE_MS = 60_000;

/** The id of a report's run, for the caller's company. */
const runIdOf = (tenant: TenantContext, reportId: string): string => tenantRunId(tenant, "report", reportId);

/**
 * What Cloudflare says of a run: queued, running, paused, waiting,
 * waitingForPause, errored, terminated or complete. "gone" when it has no
 * such run, and "unknown" when it could not be asked just now.
 */
export async function jobOf(workflow: Workflow, runId: string): Promise<string> {
  try {
    return (await (await workflow.get(runId)).status()).status;
  } catch (error) {
    // Only "no such instance" means the job is gone. Anything else, such as a limit or a hiccup, says nothing about it.
    return error instanceof Error && error.message.includes("instance.not_found") ? "gone" : "unknown";
  }
}

/** What a report's job can say once it does nothing more. */
const STOPPED_JOBS = ["errored", "terminated", "complete", "gone"];

/**
 * Whether an unfinished report's job has stopped, so that the report would
 * get no further. A report that was recorded a moment ago, and whose job
 * Cloudflare does not know yet, is still being started.
 */
const jobHasStopped = (summary: ReportSummary, job: string): boolean =>
  UNFINISHED_STAGES.includes(summary.stage) &&
  STOPPED_JOBS.includes(job) &&
  !(job === "gone" && summary.stage === "starting" && Date.now() - Date.parse(summary.started_at) < STARTING_GRACE_MS);

const reportShape = z.object({
  report_id: z.string().describe("The report's id. get_report_status and approve_report take it."),
  run_id: z.string().describe("The id of the report's Workflow run, as the Cloudflare dashboard shows it. The tools take report_id, not this."),
  year: z.number(),
  stage: z
    .enum(REPORT_STAGES)
    .describe(
      "starting: recorded. reading: reading the year, a month at a time (months_read). summing: ranking the products and customers. waiting-approval: finished, waiting for an admin to call approve_report. published: approved and published. refused, expired, failed: stopped, see stopped_why.",
    ),
  months_read: z.number().describe("How many of the year's 12 months have been read."),
  stopped_why: z.string().nullable().describe("Why the report stopped, when it was refused, expired or failed."),
  started_at: z.string().describe("When it was asked for, in UTC (ISO 8601)."),
  published_at: z.string().nullable().describe("When it was published, in UTC (ISO 8601)."),
  report: z
    .object({
      year: z.number(),
      totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number(), averageOrderValue: z.number() }),
      months: z.array(z.object({ month: z.string(), orders: z.number(), units: z.number(), revenue: z.number() })),
      topProducts: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
      otherProducts: z.object({ groups: z.number(), revenue: z.number() }),
      topCustomers: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
      otherCustomers: z.object({ groups: z.number(), revenue: z.number() }),
    })
    .nullable()
    .describe(
      `The finished report, from the moment it waits for approval: the year's totals, each month, and the ${RANKED} best products and customers. Revenue is in rupees. Left out (null) in a list of reports: ask for one report_id to read it.`,
    ),
});

const rupees = (amount: number): string => `Rs ${Math.round(amount).toLocaleString("en-US")}`;

/** A report, in words: short, with the figures a person asks about first. */
function describe(summary: ReportSummary): string {
  const lines: string[] = [];
  const head = `Sales report ${summary.report_id} of ${summary.year}, asked for ${summary.started_at.slice(0, 16).replace("T", " ")} UTC`;
  switch (summary.stage) {
    case "starting":
      lines.push(`${head}: starting.`);
      break;
    case "reading":
      lines.push(`${head}: reading the orders, ${summary.months_read} of 12 months read.`);
      break;
    case "summing":
      lines.push(`${head}: every month is read; ranking the products and customers.`);
      break;
    case "waiting-approval":
      lines.push(`${head}: finished, and waiting for an admin to approve it with approve_report. It expires if nobody approves it within ${APPROVAL_WAIT}.`);
      break;
    case "published":
      lines.push(`${head}: approved and published at ${String(summary.published_at).slice(0, 16).replace("T", " ")} UTC.`);
      break;
    default:
      lines.push(`${head}: ${summary.stage}. ${summary.stopped_why ?? ""}`.trim());
  }
  const report = summary.report;
  if (report) {
    const best = [...report.months].sort((one, other) => other.revenue - one.revenue)[0];
    lines.push(`The year: ${report.totals.orders} orders, ${report.totals.units} units, ${rupees(report.totals.revenue)}.`);
    if (best && best.revenue > 0) lines.push(`Best month: ${best.month}, ${rupees(best.revenue)} in ${best.orders} orders.`);
    const top = (rows: Record<string, unknown>[], name: string) =>
      rows
        .slice(0, 3)
        .map((row) => `${String(row[name])} (${rupees(Number(row.revenue))})`)
        .join(", ");
    if (report.topProducts.length > 0) lines.push(`Best products: ${top(report.topProducts, "product")}.`);
    if (report.topCustomers.length > 0) lines.push(`Best customers: ${top(report.topCustomers, "customer")}.`);
  }
  return lines.join("\n");
}

/** Registers the report tools on a server, for the caller a request was verified for. */
export function registerReportTools(server: McpServer, tenant: TenantContext): void {
  /** A report as the tools show it: with the id of its run. */
  const shown = (summary: ReportSummary) => ({ ...summary, run_id: runIdOf(tenant, summary.report_id) });
  /** What Cloudflare says of a report's job. A finished report's job is not asked: it has nothing more to do. */
  const jobFor = (summary: ReportSummary): Promise<string> =>
    UNFINISHED_STAGES.includes(summary.stage) ? jobOf(env.SALES_REPORTS, runIdOf(tenant, summary.report_id)) : Promise.resolve("done");

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description: `Start a sales report of one whole year for the signed-in user's company: its totals, each month, and the ${RANKED} best products and customers. The report is made in the background, by a job that reads the year a month at a time, and it takes from a few seconds to a few minutes. This tool answers at once with a report_id. Then call get_report_status with it to see how far it has got, and to read the report when it is finished. A finished report waits for an admin of the company to approve it with approve_report, and is published once approved; if nobody approves it within ${APPROVAL_WAIT}, it expires. Asking again for the same year while its report is still being made, or still waits for approval, gives back that report and starts nothing new.`,
      inputSchema: z.strictObject(
        {
          year: z
            .number({ error: "year must be a whole number, such as 2026." })
            .int("year must be a whole number, such as 2026.")
            .min(2000, "year must be 2000 or later.")
            .refine((year) => year <= new Date().getUTCFullYear(), "year cannot be in the future.")
            .describe("The year to report on, such as 2026. The current year is reported as far as it has gone."),
        },
        { error: onlyTakes("start_sales_report", ["year"], "The company and the person who asks always come from the signed-in user.") },
      ),
      outputSchema: z.object({
        report: reportShape,
        started: z.boolean().describe("True when this call started a new report. False when the year's report was being made already."),
      }),
      annotations: ADDS_ONCE,
    },
    (input) =>
      runWriteTool("start_sales_report", tenant, async () => {
        const year = input.year;
        const underWay = (summary: ReportSummary, note?: string) =>
          result(
            [`The ${year} report is being made already. Nothing new was started.`, describe(summary), ...(note ? [note] : []), "Call get_report_status with this report_id to follow it."].join("\n"),
            { report: shown(summary), started: false },
          );
        let found = await forTenant(tenant, (db) => recordReport(db, tenant.orgId, tenant.userId, crypto.randomUUID(), year), "write");

        // The year's report is under way already. Unless its job has stopped: then that report is closed, and a new one starts.
        if (found.how === "under-way") {
          const job = await jobFor(found.summary);
          if (!jobHasStopped(found.summary, job)) return underWay(found.summary, job === "unknown" ? "Its job could not be checked just now." : undefined);
          const lost = found.summary.report_id;
          found = await forTenant(
            tenant,
            async (db) => {
              await stopReport(db, tenant.orgId, lost, "failed", JOB_LOST);
              return recordReport(db, tenant.orgId, tenant.userId, crypto.randomUUID(), year);
            },
            "write",
          );
          // Someone else closed it a moment earlier, and their new report is under way: that one is the year's report.
          if (found.how === "under-way") return underWay(found.summary);
        }

        const { summary } = found;
        const params: ReportParams = { envelope: envelopeOf(tenant), reportId: summary.report_id, year };
        try {
          await env.SALES_REPORTS.create({ id: runIdOf(tenant, summary.report_id), params });
        } catch (error) {
          // The run's id is new, so a run with that id can only be this very one, started after all.
          if (!(error instanceof Error && error.message.includes("instance.already_exists"))) {
            console.error(JSON.stringify({ event: "report_not_started", tenant: tenantKey(tenant), user: tenant.userId, report: summary.report_id, request: tenant.requestId, ...safeToLog(error) }));
            const noted = await forTenant(tenant, (db) => stopReport(db, tenant.orgId, summary.report_id, "failed", NOT_STARTED), "write").catch(() => false);
            return errorResult(`${NOT_STARTED} Report ${summary.report_id} was recorded${noted ? ", and is marked as failed" : ""}.`);
          }
        }
        return result(
          [
            `Started report ${summary.report_id} of ${year}. It is made in the background, usually within a few minutes. Its Workflow run is ${runIdOf(tenant, summary.report_id)}.`,
            "Call get_report_status with this report_id to see how far it has got, and to read it when it is finished.",
          ].join("\n"),
          { report: shown(summary), started: true },
        );
      }),
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get the status of a sales report",
      description: `See how far one of the company's sales reports has got: the month it is reading, or the finished report with its figures, whether it waits for approval or was published, or why it stopped. Send report_id, as start_sales_report returned it. Without report_id, it lists the company's ${REPORTS_LISTED} newest reports, in short. A report that is still being made is worth asking about again a little later. It only ever shows reports of the company the user connected as.`,
      inputSchema: z.strictObject(
        {
          report_id: z
            .uuid({ error: "report_id must be the id that start_sales_report returned, such as 0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f." })
            .optional()
            .describe("The report's id, as start_sales_report returned it. Leave it out to list the newest reports."),
        },
        { error: onlyTakes("get_report_status", ["report_id"], "The reports shown are always the signed-in user's company's.") },
      ),
      outputSchema: z.object({
        reports: z.array(
          reportShape.extend({
            job: z
              .string()
              .describe(
                "What Cloudflare says of the report's job while the report is unfinished: queued, running, paused, waiting, waitingForPause, errored, terminated or complete; gone when it has no such job; unknown when it could not be asked just now. done when the report is finished, and its job is not asked.",
              ),
          }),
        ),
      }),
      annotations: READS_ONLY,
    },
    (input) =>
      runTool("get_report_status", tenant, async () => {
        const reportId = input.report_id;
        if (reportId === undefined) {
          const reports = await forTenant(tenant, (db) => reportsOf(db, tenant.orgId, REPORTS_LISTED));
          if (reports.length === 0) return result("Your company has no sales reports yet. start_sales_report starts one.", { reports: [] });
          // A list is kept short: the words give each report's main figures, and the full figures are left out.
          const listed = await Promise.all(reports.map(async (summary) => ({ ...shown(summary), report: null, job: await jobFor(summary) })));
          return result(
            [`Your company's ${reports.length} newest report${reports.length === 1 ? "" : "s"}:`, ...reports.map(describe), "Call get_report_status with one report_id to read all its figures."].join("\n"),
            { reports: listed },
          );
        }

        const summary = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, reportId));
        if (!summary) {
          return errorResult(`Your company has no report ${reportId}. Call get_report_status with no report_id to list your company's reports.`);
        }
        const job = await jobFor(summary);
        const text = [describe(summary)];
        if (jobHasStopped(summary, job)) {
          text.push("Its job has stopped, so it will not get further. Ask for it again with start_sales_report: that starts a new report.");
        } else if (BEING_MADE_STAGES.includes(summary.stage)) {
          text.push("Ask again in a little while to see more.");
        }
        return result(text.join("\n"), { reports: [{ ...shown(summary), job }] });
      }),
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description: `Approve a finished sales report of the signed-in user's company, so that it is published. Only an admin of the company may use it, and only for a report that waits for approval (see get_report_status). Send report_id, as start_sales_report returned it. The report is published a moment later, after a last check that the approver is still an admin and the person who asked for it still a member; call get_report_status to see it published.`,
      inputSchema: z.strictObject(
        {
          report_id: z
            .uuid({ error: "report_id must be the id that start_sales_report returned, such as 0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f." })
            .describe("The report's id, as start_sales_report returned it."),
        },
        { error: onlyTakes("approve_report", ["report_id"], "The approver is always the signed-in user.") },
      ),
      outputSchema: z.object({ report: reportShape, approved: z.boolean().describe("True when the approval was handed to the report's job.") }),
      annotations: ADDS_ONCE,
    },
    (input) =>
      runWriteTool("approve_report", tenant, async () => {
        const refusal = refusalUnlessAdmin(tenant, "approve a report");
        if (refusal) return refusal;

        const summary = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, input.report_id));
        if (!summary) {
          return errorResult(`Your company has no report ${input.report_id}. Call get_report_status with no report_id to list your company's reports.`);
        }
        if (summary.stage !== "waiting-approval") {
          const why =
            summary.stage === "published"
              ? "It is published already."
              : BEING_MADE_STAGES.includes(summary.stage)
                ? "It is still being made: approve it once get_report_status says it waits for approval."
                : `It stopped: ${summary.stopped_why ?? summary.stage}`;
          return errorResult(`Report ${summary.report_id} cannot be approved now. ${why}`);
        }
        // A job that has stopped would never publish it: say so, rather than send an approval nobody reads.
        if (jobHasStopped(summary, await jobFor(summary))) {
          return errorResult(
            `Report ${summary.report_id} cannot be approved: the job that made it has stopped, so it would never be published. Ask for the ${summary.year} report again with start_sales_report: that starts a new report.`,
          );
        }

        // The approver's own envelope (the company, the person, this request), as every event of this server carries.
        const approval: Approval = { envelope: envelopeOf(tenant) };
        try {
          await (await env.SALES_REPORTS.get(runIdOf(tenant, summary.report_id))).sendEvent({ type: APPROVAL_EVENT, payload: approval });
        } catch (error) {
          console.error(JSON.stringify({ event: "approval_not_sent", tenant: tenantKey(tenant), user: tenant.userId, report: summary.report_id, request: tenant.requestId, ...safeToLog(error) }));
          return errorResult(
            `The approval of report ${summary.report_id} could not be handed to its job just now, so nothing changed. Call get_report_status with this report_id, and approve it again if it still waits for approval.`,
          );
        }
        return result(
          [
            `Approved report ${summary.report_id} of ${summary.year}. It is published in a moment, after a last check that you are still an admin and that the person who asked for it is still a member.`,
            "Call get_report_status with this report_id to see it published.",
          ].join("\n"),
          { report: shown(summary), approved: true },
        );
      }),
  );
}
