// A sales report as an MCP task: the Tasks extension (io.modelcontextprotocol/tasks).
//
// WHAT A TASK IS. When a chat app says, in its request, that it supports
// Tasks, a slow tool may answer at once with a task handle instead of its
// result (resultType "task"). The app then asks how the task is doing with
// tasks/get, answers its questions with tasks/update, and can stop it with
// tasks/cancel. There is no tasks/list: nobody can list the tasks there are.
//
// ONE TASK IS ONE WORKFLOW RUN. A report's task id is its run's id,
// "org_<orgId>_report_<reportId>" (report-jobs.ts), so any copy of this
// stateless Worker can answer for any task. The company's members see it too,
// as the report's run_id in get_report_status. What tasks/get says comes
// from the report's row in Neon, which the Workflow's steps keep up to date,
// and from what Cloudflare says of the run:
//
//   the report's stage                          the task's status
//   starting, reading, summing                  working, with the progress
//   confirming (more than 12 months)            input_required, with a form, for
//                                               the person who asked; working
//                                               for anybody else
//   made: waits for approval, or published      completed: the report is the result
//   refused or failed before it was made, or    completed, as a tool error that
//   its job stopped                             says why
//   cancelled                                   cancelled, with the reason
//
// A task is never "failed": that status is for a JSON-RPC error, and every
// way a report can end is either a tool result or a cancellation. A task that
// is completed or cancelled stays so: its result holds only what never
// changes, and a job found stopped is written down at once.
//
// WHO MAY DO WHAT. Every call is checked against the caller of this very
// request, and a task of another company is "Task not found", in the same
// words as an id nobody has.
//
//   tasks/get      any member of the report's company: reports are the
//                  company's, as get_report_status shows
//   tasks/update   only the person who asked for the report, as the Workflow
//                  checks again when the answer reaches it
//   tasks/cancel   the person who asked for the report, or an admin
//
// A chat app that did not say it supports Tasks gets -32021 (Missing Required
// Client Capability) from these methods, as the extension requires.

import { ElicitResultV2Schema, TASKS_EXTENSION_ID_V2, hasTaskClientCapabilityV2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import { inSpan } from "./spans";
import { type McpServer, ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { recordAudit } from "./audit";
import { COULD_NOT_ANSWER, DID_NOT_ANSWER, didNotAnswer, safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { jobHasStopped, logCancelled, runIdOf, stopRun, withItsJob } from "./report-jobs";
import { describe, figureLines } from "./report-views";
import { CONFIRM_EVENT, CONFIRM_WAIT, type Confirmation } from "./sales-report-workflow";
import { BEING_MADE_STAGES, CONFIRM_ABOVE_MONTHS, type ReportRow, cancelReport, ordersIn, periodWords, reportOf, stopReport } from "./sales-reports";
import { type TenantContext, envelopeOf, tenantKey } from "./tenant";

/** The extension's name, as a chat app and this server say it in their capabilities. */
export const TASKS_EXTENSION = TASKS_EXTENSION_ID_V2;
/** How often a chat app is asked to look at a task, in milliseconds. A report takes seconds to a few minutes. */
export const POLL_INTERVAL_MS = 5_000;
/** How often while the task waits for a person to answer, which can take up to a day: less often. */
export const POLL_WHILE_ASKING_MS = 30_000;
/** The key of the one question a report's task can ask: whether to make a report of more than a year. */
export const CONFIRM_KEY = "confirm-period";
/** The answer to an id that is not one of the caller's tasks: the extension's own words. */
export const TASK_NOT_FOUND = "Failed to retrieve task: Task not found";
/** Why a report stopped when its job stopped before the report was made. */
export const JOB_STOPPED = "The job that was making this report stopped before it was finished. Ask for the report again.";
/** Why a report is cancelled by tasks/cancel. */
export const CANCELLED_BY_ASKER = "The person who asked for this report cancelled it.";
export const CANCELLED_BY_ADMIN = "An admin of the company cancelled this report.";
/** What a task that waits for somebody else's answer says to everybody but them. */
export const WAITING_FOR_ASKER = "Waiting for the person who asked for this report to confirm it.";

/** A task, as tasks/get gives it: one of the extension's shapes. */
export type DetailedTask = {
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, { method: "elicitation/create"; params: Record<string, unknown> }>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

/** Whether the chat app said, in this very request, that it supports MCP Tasks. There is no handshake: every request says it again. */
export function clientSupportsTasks(ctx: ServerContext | undefined): boolean {
  return hasTaskClientCapabilityV2({ _meta: ctx?.mcpReq.envelope });
}

/** The form that asks whether to make a report of more than a year. */
function confirmationForm(row: ReportRow, orders: number) {
  return {
    method: "elicitation/create" as const,
    params: {
      mode: "form",
      message: `This sales report covers ${row.period.months} months, ${periodWords(row.period)}: ${orders.toLocaleString("en-US")} orders to read. A report of more than ${CONFIRM_ABOVE_MONTHS} months takes longer. Make it? If nobody answers within ${CONFIRM_WAIT}, it is cancelled.`,
      requestedSchema: {
        type: "object",
        properties: {
          confirm: {
            type: "boolean",
            title: "Make this report",
            description: `Yes reads all ${row.period.months} months. No cancels the report.`,
            default: false,
          },
        },
        required: ["confirm"],
      },
    },
  };
}

/**
 * A report as an MCP task, for one viewer. `job` is what Cloudflare says of
 * its run, and `orders` the size of a report that waits to be confirmed. Only
 * the person who asked for a report is shown its question: anybody else could
 * not answer it.
 */
export function taskOf(tenant: Pick<TenantContext, "orgId">, row: ReportRow, job: string, viewer: string, orders = 0): DetailedTask {
  const taskId = runIdOf(tenant, row.report_id);
  const base = { taskId, createdAt: row.started_at, lastUpdatedAt: row.updated_at, ttlMs: null, pollIntervalMs: POLL_INTERVAL_MS };
  const ids = { report_id: row.report_id, run_id: taskId, period: row.period };
  // Made: the report is the task's result, a tool result as the 2026 protocol sends it (resultType "complete"). It
  // holds only what never changes once the report is made, its figures, so that the completed task stays as it is
  // while the report goes on to be published, or expires waiting for an admin.
  if (row.report) {
    const text = [
      `Sales report ${row.report_id} of ${periodWords(row.period)} is made. An admin publishes it with approve_report; get_report_status shows whether it is published.`,
      ...figureLines(row.report),
    ].join("\n");
    return {
      ...base,
      status: "completed",
      statusMessage: "The report is made.",
      result: { resultType: "complete", content: [{ type: "text", text }], structuredContent: { report: { ...ids, report: row.report } } },
    };
  }
  if (row.stage === "cancelled") return { ...base, status: "cancelled", statusMessage: row.stopped_why ?? "Cancelled." };
  // Stopped before it was made, or its job stopped: the tool ran, and says why. A stop is final, and a stopped job
  // is written down the first time it is seen (currentTask), so the words do not change either.
  const stoppedWhy = !BEING_MADE_STAGES.includes(row.stage) ? (row.stopped_why ?? row.stage) : jobHasStopped(row, job) ? JOB_STOPPED : null;
  if (stoppedWhy !== null) {
    const text = BEING_MADE_STAGES.includes(row.stage) ? `${describe(row)}\n${JOB_STOPPED}` : describe(row);
    return {
      ...base,
      status: "completed",
      statusMessage: stoppedWhy,
      result: { resultType: "complete", content: [{ type: "text", text }], structuredContent: { report: { ...ids, stage: row.stage, stopped_why: stoppedWhy } }, isError: true },
    };
  }
  if (row.stage === "confirming") {
    if (viewer !== row.created_by) return { ...base, status: "working", statusMessage: WAITING_FOR_ASKER, pollIntervalMs: POLL_WHILE_ASKING_MS };
    return {
      ...base,
      status: "input_required",
      statusMessage: "Waiting for you to confirm this report.",
      pollIntervalMs: POLL_WHILE_ASKING_MS,
      inputRequests: { [CONFIRM_KEY]: confirmationForm(row, orders) },
    };
  }
  return { ...base, status: "working", statusMessage: describe(row) };
}

/** The answer of tools/call when it makes a task: the task as it starts, without a result. */
export function createTaskResult(task: DetailedTask) {
  const { inputRequests: _questions, result: _result, error: _error, ...created } = task;
  return { resultType: "task" as const, ...created };
}

/** The caller's report behind a task id, or "Task not found" for anything else. */
async function taskReport(tenant: TenantContext, taskId: string): Promise<ReportRow> {
  // A task id of the caller's company has exactly this form. Any other id, of another company or of nothing, is not found.
  const reportId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.exec(taskId.slice(`org_${tenant.orgId}_report_`.length))?.[0];
  if (!reportId || taskId !== runIdOf(tenant, reportId)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, TASK_NOT_FOUND);
  const row = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, reportId));
  if (!row) throw new ProtocolError(ProtocolErrorCode.InvalidParams, TASK_NOT_FOUND);
  return row;
}

/**
 * The task as tasks/get gives it, as things stand now, for the caller. A
 * report whose job is found stopped is marked failed there and then, so that
 * the task's answer, once given, never changes.
 */
export async function currentTask(tenant: TenantContext, found: ReportRow): Promise<DetailedTask> {
  // A made report's task is its result, and a report that stopped before it was made has ended: what its run is doing
  // now does not matter, so Cloudflare is not asked.
  if (found.report || !BEING_MADE_STAGES.includes(found.stage)) return taskOf(tenant, found, "done", tenant.userId);
  let { row, job } = await withItsJob(tenant, found);
  if (jobHasStopped(row, job)) {
    const marked = await forTenant(
      tenant,
      async (db) => {
        await stopReport(db, tenant.orgId, row.report_id, "failed", JOB_STOPPED);
        return reportOf(db, tenant.orgId, row.report_id);
      },
      "write",
    );
    if (marked) ({ row, job } = { row: marked, job: "done" });
  }
  const orders =
    row.stage === "confirming" && row.created_by === tenant.userId
      ? await forTenant(tenant, (db) => ordersIn(db, tenant.orgId, { firstMonth: row.period.from, monthCount: row.period.months }))
      : 0;
  return taskOf(tenant, row, job, tenant.userId, orders);
}

/**
 * Runs one tasks/* method for the caller: refuses a chat app that did not say
 * it supports Tasks, turns a failure of the server's own into fixed words (an
 * error's own message can quote what the database holds), and writes one log
 * line, the company first.
 */
async function taskMethod<T>(method: string, tenant: TenantContext, ctx: ServerContext, work: (noted: { target?: string }) => Promise<T>): Promise<T> {
  const started = Date.now();
  let outcome: "ok" | "refused" | "failed" = "ok";
  let failure: Record<string, string> = {};
  // What the method acted on, for its audit row: the work notes it once it knows.
  const noted: { target?: string } = {};
  try {
    if (!clientSupportsTasks(ctx)) {
      outcome = "refused";
      throw new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability, "Missing required client capability", { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    }
    return await work(noted);
  } catch (error) {
    if (error instanceof ProtocolError) {
      if (outcome === "ok") outcome = "refused";
      failure = { message: error.message };
      throw error;
    }
    outcome = "failed";
    failure = safeToLog(error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, didNotAnswer(error) ? DID_NOT_ANSWER : COULD_NOT_ANSWER);
  } finally {
    console.log(JSON.stringify({ event: "task_call", tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, method, request: tenant.requestId, outcome, ms: Date.now() - started, ...failure }));
    // Answering a report's question and cancelling a report change what it does: each gets a row in the audit log
    // (step 16). Looking at a task does not.
    if (method !== "tasks/get") await recordAudit(tenant, { action: method, outcome, target: noted.target ?? null });
  }
}

const taskIdParams = z.object({ taskId: z.string().min(1).max(200) });

/** What an answer to the task's question says: yes, no, or the form closed without an answer. */
function answerOf(response: z.infer<typeof ElicitResultV2Schema>): Confirmation["answer"] {
  if (response.action === "cancel") return "dismissed";
  return response.action === "accept" && response.content?.confirm === true ? "yes" : "no";
}

/** Registers tasks/get, tasks/update and tasks/cancel on a server, for the caller a request was verified for. */
export function registerReportTasks(server: McpServer, tenant: TenantContext): void {
  server.server.setRequestHandler("tasks/get", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/get", tenant, ctx, async () => currentTask(tenant, await taskReport(tenant, params.taskId))),
  );

  server.server.setRequestHandler("tasks/update", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/update", tenant, ctx, async (noted) => {
      // The answers arrive in params.inputResponses. The SDK lifts that field out of the params of every request (the
      // 2026 protocol's multi-round-trip requests use the same name) and hands it over here instead, unchecked.
      const responses: unknown = ctx.mcpReq.inputResponses;
      if (responses === null || typeof responses !== "object" || Array.isArray(responses)) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid params for tasks/update: inputResponses must map each question's key to its answer.");
      }
      const row = await taskReport(tenant, params.taskId);
      noted.target = `report ${row.report_id}`;
      if (row.created_by !== tenant.userId) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who asked for this report can answer its question.");
      }
      // Only the one question this task can ask, and only while it waits for it. Anything else is ignored, as the
      // extension says: an answer to a question already answered, or never asked.
      const ours = (responses as Record<string, unknown>)[CONFIRM_KEY];
      if (row.stage !== "confirming" || ours === undefined) return {};
      const response = ElicitResultV2Schema.safeParse(ours);
      if (!response.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Invalid params for tasks/update: the answer to ${CONFIRM_KEY} is not a form's answer.`);
      const confirmation: Confirmation = { envelope: envelopeOf(tenant), answer: answerOf(response.data) };
      try {
        await inSpan("workflow send event", { "stockroom.tenant": tenantKey(tenant), "stockroom.event": CONFIRM_EVENT }, async () =>
          (await env.SALES_REPORTS.get(runIdOf(tenant, row.report_id))).sendEvent({ type: CONFIRM_EVENT, payload: confirmation }),
        );
      } catch (error) {
        console.error(JSON.stringify({ event: "answer_not_sent", tenant: tenantKey(tenant), user: tenant.userId, report: row.report_id, request: tenant.requestId, ...safeToLog(error) }));
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer could not be handed to the report's job just now. Try again in a moment.");
      }
      return {};
    }),
  );

  server.server.setRequestHandler("tasks/cancel", { params: taskIdParams }, (params, ctx) =>
    taskMethod("tasks/cancel", tenant, ctx, async (noted) => {
      const row = await taskReport(tenant, params.taskId);
      noted.target = `report ${row.report_id}`;
      const askedForIt = row.created_by === tenant.userId;
      if (!askedForIt && tenant.role !== "admin") {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who asked for this report, or an admin of the company, can cancel it.");
      }
      // Only a report still being made is cancelled, in one update that checks its stage: a report made a moment ago
      // stays as it is, its task stays completed, and its run, waiting for an admin, is not stopped.
      const cancelled = await forTenant(tenant, (db) => cancelReport(db, tenant.orgId, row.report_id, askedForIt ? CANCELLED_BY_ASKER : CANCELLED_BY_ADMIN), "write");
      if (cancelled) {
        logCancelled(tenant, row.report_id, row.created_by, tenant.userId);
        // The report first, then its run: a step that runs in between finds the report cancelled, and stops by itself.
        await stopRun(tenant, row.report_id);
      }
      return {};
    }),
  );
}
