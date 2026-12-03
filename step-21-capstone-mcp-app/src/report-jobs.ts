// A report's job: its run of the generate_sales_report Workflow.
//
// This file names a run, asks Cloudflare how it is doing, and starts a report
// and its run. The tools (report-tools.ts) and the MCP Tasks methods
// (report-tasks.ts) both use it.
//
// A RUN'S ID IS ALSO THE REPORT'S MCP TASK ID. It is built from the verified
// company and the report's id (tenantRunId): "org_<orgId>_report_<reportId>".
// The report's id is a random UUID, so a run's id cannot be guessed, and a
// report id of another company names a run that does not exist.

import { env } from "cloudflare:workers";
import { inSpan } from "./spans";
import { currentRole } from "./companies";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { ASKER_GONE_WHILE_WAITING, type ReportParams } from "./sales-report-workflow";
import { MOST_REPORTS_A_DAY, type Period, type ReportRow, type ReportSummary, UNFINISHED_STAGES, cancelReport, cancelReportsWaitingFor, recordReport, reportOf, stopReport } from "./sales-reports";
import { type TenantContext, envelopeOf, tenantKey, tenantRunId } from "./tenant";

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

/** The id of a report's run, which is also its MCP task id, for the caller's company. */
export const runIdOf = (tenant: Pick<TenantContext, "orgId">, reportId: string): string => tenantRunId(tenant, "report", reportId);

/**
 * What Cloudflare says of a run: queued, running, paused, waiting,
 * waitingForPause, errored, terminated or complete. "gone" when it has no
 * such run, and "unknown" when it could not be asked just now.
 */
export async function jobOf(workflow: Workflow, runId: string, company: string): Promise<string> {
  try {
    // Each call to the Workflow is a span (step 17): Cloudflare's traces do not show Workflow calls by themselves.
    return await inSpan("workflow status", { "stockroom.tenant": company }, async (span) => {
      let job: string;
      try {
        job = (await (await workflow.get(runId)).status()).status;
      } catch (error) {
        // Only "no such instance" means the job is gone: an answer, not a failure, so the span is not marked as one.
        if (!(error instanceof Error && error.message.includes("instance.not_found"))) throw error;
        job = "gone";
      }
      span.setAttribute("stockroom.job", job);
      return job;
    });
  } catch {
    // Anything else, such as a limit or a hiccup, says nothing about the job.
    return "unknown";
  }
}

/** What Cloudflare says of a report's job. A finished report's job is not asked: it has nothing more to do. */
export const jobFor = (tenant: TenantContext, summary: ReportSummary): Promise<string> =>
  UNFINISHED_STAGES.includes(summary.stage) ? jobOf(env.SALES_REPORTS, runIdOf(tenant, summary.report_id), tenantKey(tenant)) : Promise.resolve("done");

/** What a report's job can say once it does nothing more. */
const STOPPED_JOBS = ["errored", "terminated", "complete", "gone"];

/**
 * Whether an unfinished report's job has stopped, so that the report would
 * get no further. A report that was recorded a moment ago, and whose job
 * Cloudflare does not know yet, is still being started.
 */
export const jobHasStopped = (summary: ReportSummary, job: string): boolean =>
  UNFINISHED_STAGES.includes(summary.stage) &&
  STOPPED_JOBS.includes(job) &&
  !(
    job === "gone" &&
    (summary.stage === "starting" || summary.stage === "confirming") &&
    Date.now() - Date.parse(summary.started_at) < STARTING_GRACE_MS
  );

/**
 * A report with what Cloudflare says of its job, read so that the two agree.
 * The report is read first and the job second, so a job can finish in
 * between: its last step moves the report on (to cancelled, say), and only
 * then does the job end. A report that still says "being made" next to a job
 * that has stopped is then read once more, and that second read is what the
 * job left. Without it, a report that was just cancelled would look like one
 * whose job died.
 */
export async function withItsJob(tenant: TenantContext, row: ReportRow): Promise<{ row: ReportRow; job: string }> {
  const job = await jobFor(tenant, row);
  if (!jobHasStopped(row, job)) return { row, job };
  const again = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, row.report_id));
  if (!again) return { row, job };
  return { row: again, job: await jobFor(tenant, again) };
}

/**
 * One line in the log for a report cancelled outside its run, as its run
 * writes one for every report that ends: the company first, the person who
 * asked for it, and who cancelled it, or the bookkeeping identity when nobody
 * decided it.
 */
export function logCancelled(tenant: TenantContext, reportId: string, askedBy: string, actor: string): void {
  console.log(JSON.stringify({ event: "report_done", tenant: tenantKey(tenant), user: askedBy, report: reportId, request: tenant.requestId, outcome: "cancelled", actor, changed: true }));
}

/** Stops a report's run, when there is one to stop. A run that is gone or finished has nothing left to stop. */
export async function stopRun(tenant: TenantContext, reportId: string): Promise<void> {
  try {
    await inSpan("workflow terminate", { "stockroom.tenant": tenantKey(tenant) }, async () => (await env.SALES_REPORTS.get(runIdOf(tenant, reportId))).terminate());
  } catch (error) {
    console.error(JSON.stringify({ event: "run_not_terminated", tenant: tenantKey(tenant), user: tenant.userId, report: reportId, request: tenant.requestId, ...safeToLog(error) }));
  }
}

/**
 * Cancels the reports that wait for one person to confirm them, and stops
 * their runs: the person has just been removed from the company (see
 * remove_member), and can never answer now. Returns how many there were.
 */
export async function cancelReportsOfRemoved(tenant: TenantContext, userId: string): Promise<number> {
  const cancelled = await forTenant(tenant, (db) => cancelReportsWaitingFor(db, tenant.orgId, userId, ASKER_GONE_WHILE_WAITING), "write");
  for (const reportId of cancelled) {
    // The admin who removed the person is who cancelled them.
    logCancelled(tenant, reportId, userId, tenant.userId);
    await stopRun(tenant, reportId);
  }
  return cancelled.length;
}

/** Why a company gets no new report: it asked for MOST_REPORTS_A_DAY in the last day. */
export const TOO_MANY_REPORTS = `Your company asked for ${MOST_REPORTS_A_DAY} sales reports in the last day, which is the most a day. Nothing new was started. Follow the reports you have with get_report_status, and ask again tomorrow.`;

/** How asking for a report went. */
export type Begun =
  /** Recorded, and its job started. */
  | { how: "new"; row: ReportRow }
  /** The period's report was being made already, or waits for approval: nothing new was started. */
  | { how: "under-way"; row: ReportRow; unchecked: boolean }
  /** The company asked for the most reports a day already: nothing was recorded. */
  | { how: "too-many" }
  /** Recorded, but its job could not be started. */
  | { how: "not-started"; message: string };

/**
 * Records a report of a period for the caller and starts its run, or gives
 * back the company's unfinished report of that period. A report that can get
 * no further is closed, and a new one starts in its place: one whose job has
 * stopped, and one that waits for the answer of a person who is no longer a
 * member. Used by start_sales_report and generate_sales_report alike.
 */
export async function beginReport(tenant: TenantContext, period: Period): Promise<Begun> {
  let found = await forTenant(tenant, (db) => recordReport(db, tenant.orgId, tenant.userId, crypto.randomUUID(), period), "write");

  if (found.how === "under-way") {
    const { row: now, job } = await withItsJob(tenant, found.row);
    const stuck = now.stage === "confirming" && now.created_by !== tenant.userId && (await currentRole(env.DB, tenant.orgId, now.created_by)) === null;
    // Under way, and able to get further: it is the period's report. (Finished a moment ago, it is not: a new one is recorded below.)
    if (!jobHasStopped(now, job) && !stuck && UNFINISHED_STAGES.includes(now.stage)) return { how: "under-way", row: now, unchecked: job === "unknown" };
    const closing = now.report_id;
    let cancelled = false;
    found = await forTenant(
      tenant,
      async (db) => {
        if (stuck) cancelled = await cancelReport(db, tenant.orgId, closing, ASKER_GONE_WHILE_WAITING);
        else await stopReport(db, tenant.orgId, closing, "failed", JOB_LOST);
        return recordReport(db, tenant.orgId, tenant.userId, crypto.randomUUID(), period);
      },
      "write",
    );
    if (cancelled) {
      // Nobody decided this: the person who asked can no longer answer.
      logCancelled(tenant, closing, now.created_by, "report-bookkeeping");
      await stopRun(tenant, closing);
    }
    // Someone else closed it a moment earlier, and their new report is under way: that one is the period's report.
    if (found.how === "under-way") return { how: "under-way", row: found.row, unchecked: false };
  }
  if (found.how === "too-many") return { how: "too-many" };

  const { row } = found;
  const params: ReportParams = { envelope: envelopeOf(tenant), reportId: row.report_id, firstMonth: period.firstMonth, monthCount: period.monthCount };
  try {
    await inSpan("workflow create", { "stockroom.tenant": tenantKey(tenant), "stockroom.months": period.monthCount }, () => env.SALES_REPORTS.create({ id: runIdOf(tenant, row.report_id), params }));
  } catch (error) {
    // The run's id is new, so a run with that id can only be this very one, started after all.
    if (!(error instanceof Error && error.message.includes("instance.already_exists"))) {
      console.error(JSON.stringify({ event: "report_not_started", tenant: tenantKey(tenant), user: tenant.userId, report: row.report_id, request: tenant.requestId, ...safeToLog(error) }));
      const noted = await forTenant(tenant, (db) => stopReport(db, tenant.orgId, row.report_id, "failed", NOT_STARTED), "write").catch(() => false);
      return { how: "not-started", message: `${NOT_STARTED} Report ${row.report_id} was recorded${noted ? ", and is marked as failed" : ""}.` };
    }
  }
  return { how: "new", row };
}
