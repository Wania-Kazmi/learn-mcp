// The year-end sales report, as a Cloudflare Workflow: generate_sales_report.
//
// A WORKFLOW runs one job as a list of named steps. Cloudflare saves what
// each step returns. When the Worker is restarted, or a step fails and is
// tried again, the job starts over from the top, and every step that has
// already finished hands back its saved result at once, without running
// again. So the job picks up where it left off. While it waits, for a time or
// for an event, it uses no CPU at all.
//
// THIS JOB, one run for each report:
//
//   read 2026-01 ... read 2026-12   twelve steps, a month each: the month's
//                                   orders, units and revenue, added up by
//                                   the database (a month is one "page")
//   rank the year                   the year's best products and customers
//   save the report                 the report waits for an admin now
//   wait for an admin's approval    waitForEvent, for at most 7 days
//   publish the report              after a last check of both people's rights
//
// WHO IT RUNS FOR. The run is started with the tenant envelope of the request
// that asked for it (the company, the person, the request), and nothing else
// about anybody. Every step builds its context again from that envelope, as
// things stand right then: the person must still be a member, and the
// company's data is read where it lives today, under row-level security.
//
// SAFE TO RUN TWICE. A step may run again: after a failure, or when its
// result was not saved in time. Reading a month twice gives the same numbers,
// and the writes only move a report forward: a report that is saved already,
// published already or stopped already is left as it is.
//
// NOTHING LEFT HALF WAY. When a step keeps failing, the job catches it and
// notes why the report stopped, in a step of its own with many more tries.
// And if a job dies anyway, start_sales_report notices, and starts the year
// again.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, env } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { currentRole } from "./companies";
import { ServerFault } from "./failures";
import { forTenant } from "./for-tenant";
import {
  type MonthTotals,
  type ReportContent,
  type ReportStage,
  type StopStage,
  type YearRanking,
  monthsOf,
  publishReport,
  rankYear,
  readMonth,
  saveReport,
  stageOf,
  stopReport,
  totalsOf,
} from "./sales-reports";
import { type TenantContext, type TenantEnvelope, tenantEnvelopeSchema, tenantFromEnvelope, tenantKey } from "./tenant";
import { routerFor } from "./tenant-router";

/** The event that approve_report sends, and that the job waits for. */
export const APPROVAL_EVENT = "report-approval";
/** How long a finished report waits for an admin before it expires. */
export const APPROVAL_WAIT = "7 days";

/** What a run is started with. A run started with anything else is not acted on. */
export const reportParamsSchema = z.strictObject({
  envelope: tenantEnvelopeSchema,
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

/** What approve_report sends: the tenant envelope of the approver's own request, as every event of this server carries. */
export const approvalSchema = z.strictObject({ envelope: tenantEnvelopeSchema });
export type Approval = z.infer<typeof approvalSchema>;

/** How a run ended: where its report is now, or why the run did nothing. */
export type ReportOutcome = { outcome: ReportStage | "not-found" | "not-ours" };

/** Why a report stops when the person who asked for it is no longer a member. */
export const ASKER_GONE = "The person who asked for this report is no longer a member of the company, so it was not finished. A member can ask for it again.";
/** Why a report is not published when the approver is no longer an admin. */
export const APPROVER_NOT_ADMIN =
  "The admin who approved this report is no longer an admin of the company, so it was not published. Ask for the report again, and have an admin approve it.";
/** Why a report expires. */
export const NOBODY_APPROVED = `Nobody approved this report within ${APPROVAL_WAIT}, so it was not published. Ask for it again, and have an admin approve it.`;
/** Why a report fails when a step kept failing. */
export const REPORT_FAILED = "The server could not finish this report: a step of it kept failing. Ask for it again in a few minutes.";
/** Why a report fails when its approval could not be read. */
export const APPROVAL_UNREADABLE = "The approval of this report could not be read, so it was not published. Ask for the report again, and have an admin approve it.";

/**
 * Each step that reads or writes the database: tried again three times,
 * waiting 10 seconds, then 20, then 40, and given up after two minutes a try.
 * A database that is down for a moment gets time to come back.
 */
const DATABASE_STEP = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;
/**
 * A step that notes why a report stopped. It must land, or the report would
 * stay half way: tried again eight times, from 30 seconds apart to about an
 * hour apart, over about two hours. Tries again do not count against the
 * steps a day that the Free plan allows.
 */
const NOTE_STEP = { retries: { limit: 8, delay: "30 seconds", backoff: "exponential" }, timeout: "2 minutes" } as const;

/** The identity under which the server notes that a report stopped, when nobody's authority stands behind the note. */
const BOOKKEEPING = "report-bookkeeping";

/** A step's way of saying that the report is not being made any more: the job ends, where the report is (null: no such report). */
type Stopped = { stopped: ReportStage | null };

/**
 * Runs the work of a step, with one rule added. A fault in this server's own
 * code fails the same way on every try, so it is not tried again
 * (NonRetryableError): the job goes straight to noting that the report
 * failed. Anything else, such as a database that did not answer, is tried
 * again as the step's settings say.
 */
async function faultsAreFinal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ServerFault) throw new NonRetryableError(error.message);
    throw error;
  }
}

/**
 * One line in the log for each report that ends: the company first, as in
 * every log line, and never a figure of the report. `changed` says whether
 * this very write ended it, or found it ended already.
 */
function logEnd(envelope: TenantEnvelope, reportId: string, outcome: string, actor: string, changed: boolean): void {
  console.log(JSON.stringify({ event: "report_done", tenant: tenantKey({ orgId: envelope.orgId }), user: envelope.userId, report: reportId, request: envelope.requestId, outcome, actor, changed }));
}

/**
 * Stops a report that is not finished, under the bookkeeping identity: the
 * envelope's company only, and nobody's authority. Returns where the report
 * is afterwards: one that was published or stopped meanwhile stays as it was,
 * and the log line says that this note changed nothing.
 */
async function noteStop(envelope: TenantEnvelope, reportId: string, how: StopStage, why: string): Promise<ReportStage | null> {
  const route = await routerFor(env)(envelope.orgId);
  // The bookkeeping context: the envelope's company and its database, and no person's authority.
  const tenant: TenantContext = { ...envelope, ...route, role: "member", app: BOOKKEEPING };
  const { changed, stage } = await forTenant(
    tenant,
    async (db) => {
      const changed = await stopReport(db, tenant.orgId, reportId, how, why);
      return { changed, stage: await stageOf(db, tenant.orgId, reportId) };
    },
    "write",
  );
  logEnd(envelope, reportId, stage ?? "not-found", BOOKKEEPING, changed);
  return stage;
}

/** The context of the person who asked for the report, as things stand now, or null when they are no longer a member. */
const askerOf = (envelope: TenantEnvelope): Promise<TenantContext | null> => tenantFromEnvelope(env.DB, envelope, routerFor(env));

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<ReportOutcome> {
    // Only a run that this server started is acted on. Nothing else can start one, but if anything ever did, it would
    // have to look exactly like one of ours.
    const params = reportParamsSchema.safeParse(event.payload);
    if (!params.success) return { outcome: "not-ours" };
    const { envelope, reportId, year } = params.data;

    /** Notes why the report stopped, in a step of its own, and ends the run where the report is. */
    const endAs = async (name: string, how: StopStage, why: string): Promise<ReportOutcome> => ({
      outcome: (await step.do(name, NOTE_STEP, () => noteStop(envelope, reportId, how, why))) ?? "not-found",
    });

    // 1. Make the report: read the year a month at a time, rank it, save it.
    let made: ReportContent | Stopped;
    try {
      made = await this.make(envelope, reportId, year, step);
    } catch {
      // A step failed after all its tries. The report says so, and can be asked for again.
      return endAs("note that the report failed", "failed", REPORT_FAILED);
    }
    if ("stopped" in made) return { outcome: made.stopped ?? "not-found" };

    // 2. Wait for an admin. The run sleeps, using no CPU, until approve_report sends the event or the time is up.
    let payload: unknown;
    try {
      payload = (await step.waitForEvent<Approval>("wait for an admin's approval", { type: APPROVAL_EVENT, timeout: APPROVAL_WAIT })).payload;
    } catch {
      return endAs("note that nobody approved it in time", "expired", NOBODY_APPROVED);
    }
    // The payload is checked, not trusted: only approve_report sends this event, but the run reads it as data.
    const approval = approvalSchema.safeParse(payload);
    if (!approval.success) return endAs("note that the approval could not be read", "failed", APPROVAL_UNREADABLE);

    // 3. Publish, if both people still have the right to.
    try {
      const stage = await step.do("publish the report", DATABASE_STEP, () => faultsAreFinal(() => this.publish(envelope, reportId, approval.data)));
      return { outcome: stage ?? "not-found" };
    } catch {
      return endAs("note that publishing failed", "failed", REPORT_FAILED);
    }
  }

  /** The steps that make the report. Returns the report, or says where it stopped. */
  private async make(envelope: TenantEnvelope, reportId: string, year: number, step: WorkflowStep): Promise<ReportContent | Stopped> {
    const months: MonthTotals[] = [];
    for (const month of monthsOf(year)) {
      const read = await step.do(`read ${month}`, DATABASE_STEP, () =>
        faultsAreFinal(async (): Promise<MonthTotals | Stopped> => {
          // The person who asked, as things stand now: the context every query of the step runs in.
          const tenant = await askerOf(envelope);
          if (!tenant) return { stopped: await noteStop(envelope, reportId, "refused", ASKER_GONE) };
          // Null when the report is not being made any more (it was stopped): then nothing more is read for it.
          return forTenant(tenant, async (db) => (await readMonth(db, tenant.orgId, reportId, month)) ?? { stopped: await stageOf(db, tenant.orgId, reportId) }, "write");
        }),
      );
      if ("stopped" in read) return read;
      months.push(read);
    }

    const ranking = await step.do("rank the year", DATABASE_STEP, () =>
      faultsAreFinal(async (): Promise<YearRanking | Stopped> => {
        const tenant = await askerOf(envelope);
        if (!tenant) return { stopped: await noteStop(envelope, reportId, "refused", ASKER_GONE) };
        return forTenant(tenant, (db) => rankYear(db, tenant.orgId, reportId, year), "write");
      }),
    );
    if ("stopped" in ranking) return ranking;

    // The year's totals are its twelve months added up, so that they always agree with them.
    const content: ReportContent = { year, totals: totalsOf(months), months, ...ranking };
    const saved = await step.do("save the report", DATABASE_STEP, () =>
      faultsAreFinal(async (): Promise<{ saved: true } | Stopped> => {
        const tenant = await askerOf(envelope);
        if (!tenant) return { stopped: await noteStop(envelope, reportId, "refused", ASKER_GONE) };
        const stage = await forTenant(tenant, (db) => saveReport(db, tenant.orgId, reportId, content), "write");
        // Stopped meanwhile, or no such report in this company: the job ends, where the report is.
        return stage === "waiting-approval" ? { saved: true } : { stopped: stage };
      }),
    );
    if ("stopped" in saved) return saved;
    return content;
  }

  /**
   * Publishes the report for the admin who approved it, after a last check,
   * as things stand right now: the approval must come from this company, the
   * approver must still be an admin of it, and the person who asked for the
   * report still a member. Otherwise the report is refused, with the reason,
   * and not published. Returns where the report is afterwards.
   */
  private async publish(envelope: TenantEnvelope, reportId: string, approval: Approval): Promise<ReportStage | null> {
    // The approver's context, from their own request's envelope, with their role read again: the context the
    // publishing runs in. Null when they are no longer a member. An approval from another company counts as none.
    const tenant = approval.envelope.orgId === envelope.orgId ? await tenantFromEnvelope(env.DB, approval.envelope, routerFor(env)) : null;
    const askerRole = await currentRole(env.DB, envelope.orgId, envelope.userId);
    if (askerRole === null) return noteStop(envelope, reportId, "refused", ASKER_GONE);
    if (tenant?.role !== "admin") return noteStop(envelope, reportId, "refused", APPROVER_NOT_ADMIN);

    // The write is the approver's: their right, checked a moment ago.
    const { changed, stage } = await forTenant(tenant, (db) => publishReport(db, tenant.orgId, reportId, tenant.userId), "write");
    if (stage === "published") logEnd(envelope, reportId, "published", tenant.userId, changed);
    return stage;
  }
}
