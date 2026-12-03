// The sales report as an MCP task (step 14): generate_sales_report, and the
// Tasks extension's methods tasks/get, tasks/update and tasks/cancel.
//
// The chat app here says in every request that it supports Tasks, as Claude
// does (mcpClient(token, { tasks: true })). What the server sends is checked
// against the extension's own package (@modelcontextprotocol/ext-tasks): it
// must be what any Tasks client can read.
//
// The Workflow runs for real, as in the step 13 tests, and introspectWorkflow
// catches every run the tools start. Each test lets its runs reach a quiet
// point (finished, or waiting) before it ends: a run thrown away in the
// middle of a step would keep the test database's one connection.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CallToolResultV2Schema, CreateTaskResultV2Schema, DetailedTaskV2Schema, InputRequestsV2Schema } from "@modelcontextprotocol/ext-tasks/core/v2";
import { describe, expect, it, vi } from "vitest";
import * as companies from "../src/companies";
import { COULD_NOT_ANSWER, DID_NOT_ANSWER } from "../src/failures";
import { TOO_MANY_REPORTS } from "../src/report-jobs";
import { CANCELLED_BY_ADMIN, CANCELLED_BY_ASKER, CONFIRM_KEY, JOB_STOPPED, POLL_INTERVAL_MS, POLL_WHILE_ASKING_MS, TASK_NOT_FOUND, WAITING_FOR_ASKER, taskOf } from "../src/report-tasks";
import { ANSWER_NOT_FROM_ASKER, ANSWER_UNREADABLE, ASKER_GONE_WHILE_WAITING, CONFIRM_EVENT, DECLINED, DISMISSED, NOBODY_CONFIRMED } from "../src/sales-report-workflow";
import * as salesReports from "../src/sales-reports";
import type { ReportContent, ReportRow } from "../src/sales-reports";
import { tenantRunId } from "../src/tenant";
import { reportScreenSchema } from "../src/widget-contract";
import { read } from "../widgets/answers";
import { memberOf, userWithSampleData } from "./companies";
import { TASKS_EXTENSION, dataOf, mcpClient, textOf } from "./mcp";
import { connect } from "./connect";
import { breakNextStatement, sql, withoutRowLevelSecurity } from "./sales-db";

type Reports = Awaited<ReturnType<typeof introspectWorkflow>>;
type Run = Awaited<ReturnType<Reports["get"]>>[number];
type Caller = { accessToken: string; orgId: string; userId: string };
type Question = { method: string; params: { mode: string; message: string; requestedSchema: Record<string, unknown> } };
type Task = {
  resultType?: string;
  taskId: string;
  status: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, Question>;
  result?: { content: { type: string; text: string }[]; structuredContent?: { report: Record<string, unknown> }; isError?: boolean };
  error?: { code: number; message: string; data?: unknown };
  /** Set when the tool answered with a plain result instead of a task. */
  content?: { type: string; text: string }[];
};

const withTasks = (user: Caller) => mcpClient(user.accessToken, { tasks: true });
const generate = (user: Caller, from: string, to: string) => withTasks(user).send<Task>("tools/call", { name: "generate_sales_report", arguments: { from_month: from, to_month: to } });
const taskGet = (user: Caller, taskId: string) => withTasks(user).send<Task>("tasks/get", { taskId });
const answer = (user: Caller, taskId: string, response: Record<string, unknown>, key = CONFIRM_KEY) =>
  withTasks(user).send<Record<string, unknown>>("tasks/update", { taskId, inputResponses: { [key]: response } });
const cancelTask = (user: Caller, taskId: string) => withTasks(user).send<Record<string, unknown>>("tasks/cancel", { taskId });
const YES = { action: "accept", content: { confirm: true } };
/** The report behind a task: its id is the last part of the task id. */
const reportIdOf = (taskId: string) => taskId.slice(-36);
const rowOf = async (orgId: string, reportId: string) =>
  (await sql("select stage, months_read, stopped_why, summary is not null as made from sales_reports where org_id = $1 and report_id = $2::uuid", [orgId, reportId]))[0];
/** An answer as it reaches the job: the envelope of the person who sent it, and yes. */
const answerFrom = (user: { orgId: string; userId: string }, answer: "yes" | "no" | "dismissed" = "yes") => ({
  type: CONFIRM_EVENT,
  payload: { envelope: { orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() }, answer },
});
/** The email of a person, as remove_member takes it. */
const emailOf = async (user: { userId: string }) => String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(user.userId).first<{ email: string }>())?.email);

/** Runs a test with every report run it starts caught, and forgets them afterwards. */
async function withReports(work: (reports: Reports) => Promise<void>): Promise<void> {
  const reports = await introspectWorkflow(env.SALES_REPORTS);
  try {
    await work(reports);
  } finally {
    await reports.dispose();
  }
}

/** Asks for a report as a task, and gives back the task handle and its run. */
async function startedTask(reports: Reports, user: Caller, from: string, to: string): Promise<{ task: Task; run: Run }> {
  const before = (await reports.get()).length;
  const reply = await generate(user, from, to);
  expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
  const runs = await reports.get();
  expect(runs.length).toBe(before + 1);
  return { task: reply.result as Task, run: runs[runs.length - 1] as Run };
}

/** Waits until the report is made, and waits for an admin. */
const made = (run: Run) => run.waitForStepResult({ name: "save the report" });

describe("the server and the Tasks extension", () => {
  it("says, when it is asked, that it supports Tasks", async () => {
    const admin = await userWithSampleData("Tasks Discover");
    const discovered = await withTasks(admin).ask<{ capabilities: { extensions: Record<string, unknown> } }>("server/discover");
    expect(discovered.capabilities.extensions).toMatchObject({ [TASKS_EXTENSION]: {} });
  });

  it("refuses tasks/get, tasks/update and tasks/cancel to a chat app that did not say it supports Tasks", async () => {
    const admin = await userWithSampleData("Tasks No Capability");
    const taskId = tenantRunId(admin, "report", crypto.randomUUID());
    for (const [method, params] of [
      ["tasks/get", { taskId }],
      ["tasks/update", { taskId, inputResponses: { [CONFIRM_KEY]: YES } }],
      ["tasks/cancel", { taskId }],
    ] as const) {
      const reply = await mcpClient(admin.accessToken).send(method, params);
      expect(reply.error?.code, method).toBe(-32021);
      expect(reply.error?.data, method).toEqual({ requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    }
  });

  it("answers an id that is not one of the caller's tasks with the extension's own words", async () => {
    const admin = await userWithSampleData("Tasks Not Found");
    for (const taskId of ["786512e2-9e0d-44bd-8f29-789f320fe840", tenantRunId(admin, "report", crypto.randomUUID()), `org_${admin.orgId}_report_x`]) {
      for (const method of ["tasks/get", "tasks/cancel"]) {
        const reply = await withTasks(admin).send(method, { taskId });
        expect(reply.error, `${method} ${taskId}`).toEqual({ code: -32602, message: TASK_NOT_FOUND });
      }
      expect((await answer(admin, taskId, YES)).error).toEqual({ code: -32602, message: TASK_NOT_FOUND });
    }
  });

  it("refuses tasks/update without answers, and a request whose Mcp-Name header does not name its task", async () => {
    const admin = await userWithSampleData("Tasks Bad Requests");
    const taskId = tenantRunId(admin, "report", crypto.randomUUID());
    const noAnswers = await withTasks(admin).send("tasks/update", { taskId });
    expect(noAnswers.error?.code).toBe(-32602);
    // The extension's routing rule: every request about a task names it in the Mcp-Name header too.
    const misrouted = await withTasks(admin).raw("tasks/get", { taskId }, undefined, { "Mcp-Name": "another-task" });
    expect(misrouted.status).toBe(400);
    expect(((await misrouted.json()) as { error: { code: number } }).error.code).toBe(-32020);
  });
});

describe("generate_sales_report, for a chat app that supports Tasks", () => {
  it("answers at once with a task handle, named after the company, that any Tasks client can read", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Handle");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-06");
      expect(CreateTaskResultV2Schema.safeParse(task).success, JSON.stringify(task)).toBe(true);
      expect(task).toMatchObject({ resultType: "task", status: "working", ttlMs: null, pollIntervalMs: POLL_INTERVAL_MS });
      // The task id is the Workflow run's id: the company first, then the report's random id.
      expect(task.taskId).toBe(tenantRunId(admin, "report", reportIdOf(task.taskId)));
      expect((await env.SALES_REPORTS.get(task.taskId)).id).toBe(task.taskId);
      await made(run);
    });
  });

  it("is followed with tasks/get to the end, which gives the made report as the task's result", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Follow");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-06");
      const first = await taskGet(admin, task.taskId);
      expect(first.result).toMatchObject({ taskId: task.taskId, resultType: "complete" });
      expect(["working", "completed"]).toContain(first.result?.status);
      await made(run);

      const done = (await taskGet(admin, task.taskId)).result as Task;
      expect(DetailedTaskV2Schema.safeParse(done).success, JSON.stringify(done)).toBe(true);
      expect(done).toMatchObject({ status: "completed", statusMessage: "The report is made." });
      // The result is what the tool would have returned: a tool result, as a Tasks client decodes it.
      expect(CallToolResultV2Schema.safeParse(done.result).success, JSON.stringify(done.result).slice(0, 300)).toBe(true);
      const made_ = done.result?.structuredContent?.report as { report_id: string; period: unknown; report: ReportContent };
      expect(made_).toMatchObject({ report_id: reportIdOf(task.taskId), run_id: task.taskId, period: { from: "2026-01", to: "2026-06", months: 6 } });
      expect(made_.report.months.map((month) => month.month)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
      // The same figures get_report_status shows.
      const status = await mcpClient(admin.accessToken).callTool("get_report_status", { report_id: made_.report_id });
      expect(made_.report).toEqual(dataOf<{ reports: { report: ReportContent }[] }>(status).reports[0]?.report);
      expect(done.result?.content[0]?.text).toContain(`Sales report ${made_.report_id} of 2026-01 to 2026-06 is made.`);
      expect(done.result?.content[0]?.text).toContain("In all: ");
    });
  });

  it("stays completed, with the very same result, when the report is published", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Published");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-03");
      await made(run);
      const before = (await taskGet(admin, task.taskId)).result as Task;
      const approved = await mcpClient(admin.accessToken).callTool("approve_report", { report_id: reportIdOf(task.taskId) });
      expect(approved.result.isError, textOf(approved)).toBeFalsy();
      await run.waitForStatus("complete");
      const after = (await taskGet(admin, task.taskId)).result as Task;
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "published" });
      expect(after.status).toBe("completed");
      expect(after.result).toEqual(before.result);
    });
  });

  it("gives back the same task when the same months are asked for again while their report is under way", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Twice");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-06");
      const again = await generate(admin, "2026-01", "2026-06");
      expect(again.result?.taskId).toBe(task.taskId);
      expect(await reports.get()).toHaveLength(1);
      // The same first month, but other months, is another report.
      const shorter = await startedTask(reports, admin, "2026-01", "2026-03");
      expect(shorter.task.taskId).not.toBe(task.taskId);
      await made(run);
      await made(shorter.run);
      expect((await taskGet(admin, shorter.task.taskId)).result?.result?.structuredContent?.report).toMatchObject({ period: { from: "2026-01", to: "2026-03", months: 3 } });
    });
  });

  it("takes two months in order, at most 24 apart, none of them to come, and nothing else", async () => {
    const admin = await userWithSampleData("Tasks Inputs");
    const refused = async (args: Record<string, unknown>, words: string) => {
      const reply = await mcpClient(admin.accessToken).callTool("generate_sales_report", args);
      expect(reply.result.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(reply), JSON.stringify(args)).toContain(words);
    };
    const next = new Date();
    next.setUTCMonth(next.getUTCMonth() + 1, 1);
    await refused({ from_month: "2026-06", to_month: "2026-01" }, "from_month must not come after to_month.");
    await refused({ from_month: "2024-01", to_month: "2026-01" }, "A report covers at most 24 months.");
    await refused({ from_month: "2026-01", to_month: next.toISOString().slice(0, 7) }, "to_month cannot be in the future.");
    await refused({ from_month: "2026-1", to_month: "2026-06" }, "from_month must be a month such as 2025-07");
    await refused({ from_month: "1999-12", to_month: "2000-01" }, "from_month must be a month such as 2025-07, in 2000 or later.");
    await refused({ from_month: "2026-01", to_month: "2026-06", org_id: "another" }, "generate_sales_report does not take: org_id.");
    expect(await sql("select count(*)::int as n from sales_reports where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
  });
});

describe("generate_sales_report, for a chat app that does not support Tasks", () => {
  it("starts a report of up to a year, and answers with its id, as start_sales_report does", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Fallback");
      const reply = await mcpClient(admin.accessToken).callTool("generate_sales_report", { from_month: "2026-01", to_month: "2026-06" });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      expect(dataOf<{ started: boolean; report: { period: unknown } }>(reply)).toMatchObject({ started: true, report: { period: { from: "2026-01", to: "2026-06", months: 6 } } });
      expect(textOf(reply)).toContain("Call get_report_status with this report_id");
      const [run] = await reports.get();
      await made(run as Run);
    });
  });

  it("refuses a report of more than a year, which needs a question it cannot ask, and records nothing", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Fallback Long");
      const reply = await mcpClient(admin.accessToken).callTool("generate_sales_report", { from_month: "2025-01", to_month: "2026-06" });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toContain("is made only for a chat app that supports MCP Tasks");
      expect(await reports.get()).toHaveLength(0);
      expect(await sql("select count(*)::int as n from sales_reports where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
    });
  });
});

describe("a report of more than a year: the task asks first", () => {
  it("asks the person who asked for it, with its size, reads nothing meanwhile, and makes it once they say yes", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Confirm");
      const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
      expect(task.status).toBe("input_required");
      const reportId = reportIdOf(task.taskId);

      const asked = (await taskGet(admin, task.taskId)).result as Task;
      expect(DetailedTaskV2Schema.safeParse(asked).success, JSON.stringify(asked)).toBe(true);
      expect(InputRequestsV2Schema.safeParse(asked.inputRequests).success).toBe(true);
      const question = asked.inputRequests?.[CONFIRM_KEY];
      const orders = (await sql("select count(*)::int as n from orders where org_id = $1 and ordered_on >= '2025-01-01' and ordered_on < '2026-07-01'", [admin.orgId]))[0]?.n;
      expect(question?.method).toBe("elicitation/create");
      expect(question?.params.mode).toBe("form");
      expect(question?.params.message).toContain(`This sales report covers 18 months, 2025-01 to 2026-06: ${Number(orders).toLocaleString("en-US")} orders to read.`);
      expect(question?.params.requestedSchema).toMatchObject({ type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "confirming", months_read: 0 });

      const ack = await answer(admin, task.taskId, YES);
      expect(ack.error).toBeUndefined();
      expect(ack.result).toMatchObject({ resultType: "complete" });
      await made(run);
      const done = (await taskGet(admin, task.taskId)).result as Task;
      expect(done.status).toBe("completed");
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "waiting-approval", months_read: 18, made: true });
    });
  });

  it("cancels it when they say no, in either way, or close the form, and reads nothing", async () => {
    for (const [no, why] of [
      [{ action: "decline" }, DECLINED],
      [{ action: "accept", content: { confirm: false } }, DECLINED],
      [{ action: "cancel" }, DISMISSED],
    ] as const) {
      await withReports(async (reports) => {
        const admin = await userWithSampleData("Tasks Declined");
        const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
        expect((await answer(admin, task.taskId, no)).error).toBeUndefined();
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "cancelled" });
        expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: why, months_read: 0 });
        expect((await taskGet(admin, task.taskId)).result).toMatchObject({ status: "cancelled", statusMessage: why });
      });
    }
  });

  it("reads the report again when its job has just finished, so a report cancelled a moment ago is not taken for a dead job", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Race");
      const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
      expect((await answer(admin, task.taskId, { action: "decline" })).error).toBeUndefined();
      await run.waitForStatus("complete");
      // The first read of the report is from just before the job's last step: it still waits for its answer. Then
      // Cloudflare says the job is complete. A failed task would be final, and wrong: the report was cancelled.
      const real = salesReports.reportOf;
      const reads = vi.spyOn(salesReports, "reportOf").mockImplementationOnce(async (...args) => {
        const row = await real(...args);
        return row && { ...row, stage: "confirming", stopped_why: null };
      });
      try {
        expect((await taskGet(admin, task.taskId)).result).toMatchObject({ status: "cancelled", statusMessage: DECLINED });
        expect(reads).toHaveBeenCalledTimes(2);
      } finally {
        reads.mockRestore();
      }
    });
  });

  it("gives back the same task, still asking, when the same long months are asked for again", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Twice Long");
      const { task } = await startedTask(reports, admin, "2025-01", "2026-06");
      const again = await generate(admin, "2025-01", "2026-06");
      expect(again.result).toMatchObject({ taskId: task.taskId, status: "input_required" });
      expect(await reports.get()).toHaveLength(1);
    });
  });

  it("takes the answer only from the person who asked: another member of the company is refused", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Other Answer");
      const member = await memberOf(admin, "Tasks Other Answer");
      const { task } = await startedTask(reports, admin, "2025-01", "2026-06");
      // The member may follow the company's report, but is not shown its question: they could not answer it.
      const seen = (await taskGet(member, task.taskId)).result as Task;
      expect(seen).toMatchObject({ status: "working", statusMessage: WAITING_FOR_ASKER, pollIntervalMs: POLL_WHILE_ASKING_MS });
      expect(seen.inputRequests).toBeUndefined();
      expect((await taskGet(admin, task.taskId)).result?.status).toBe("input_required");
      // Asking for the same months, they get the report in words, and no task with a question for somebody else.
      const theirs = await generate(member, "2025-01", "2026-06");
      expect(theirs.result?.resultType).not.toBe("task");
      expect(theirs.result?.content?.[0]?.text).toContain("was asked for by another member of your company, and waits for them to confirm it. Nothing new was started.");
      expect(await reports.get()).toHaveLength(1);
      const refused = await answer(member, task.taskId, YES);
      expect(refused.error).toEqual({ code: -32602, message: "Only the person who asked for this report can answer its question." });
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "confirming" });
    });
  });

  it("ignores an answer to a question it did not ask", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Wrong Key");
      const { task } = await startedTask(reports, admin, "2025-01", "2026-06");
      expect((await answer(admin, task.taskId, YES, "some-other-question")).error).toBeUndefined();
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "confirming" });
      expect((await taskGet(admin, task.taskId)).result?.status).toBe("input_required");
    });
  });

  it("ignores an answer to a question already answered, and sends the run nothing", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Answered Twice");
      const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
      expect((await answer(admin, task.taskId, YES)).error).toBeUndefined();
      await made(run);
      const runsLookedUp = vi.spyOn(env.SALES_REPORTS, "get");
      try {
        for (const late of [YES, { action: "decline" }]) expect((await answer(admin, task.taskId, late)).error).toBeUndefined();
        expect(runsLookedUp).not.toHaveBeenCalled();
      } finally {
        runsLookedUp.mockRestore();
      }
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "waiting-approval", made: true });
    });
  });

  it("is cancelled when nobody answers in time", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.forceEventTimeout({ name: "wait for the asker to confirm" });
      });
      const admin = await userWithSampleData("Tasks Nobody Answers");
      const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
      await run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: NOBODY_CONFIRMED, months_read: 0 });
    });
  });

  it("is cancelled by an answer that reaches the job from anybody but the person who asked, or that cannot be read", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Forged Answer");
      const member = await memberOf(admin, "Tasks Forged Answer");
      const forged = await startedTask(reports, admin, "2025-01", "2026-06");
      await forged.run.modify(async (m) => {
        await m.mockEvent(answerFrom({ orgId: admin.orgId, userId: member.userId }));
      });
      await forged.run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportIdOf(forged.task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ANSWER_NOT_FROM_ASKER, months_read: 0 });

      const garbled = await startedTask(reports, admin, "2024-07", "2025-12");
      await garbled.run.modify(async (m) => {
        await m.mockEvent({ type: CONFIRM_EVENT, payload: { confirmed: "yes please" } });
      });
      await garbled.run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportIdOf(garbled.task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ANSWER_UNREADABLE, months_read: 0 });

      // From the person who asked, in the right shape, but an answer the run does not know: not a yes.
      const unknown = await startedTask(reports, admin, "2023-07", "2024-12");
      await unknown.run.modify(async (m) => {
        await m.mockEvent({ type: CONFIRM_EVENT, payload: { ...answerFrom(admin).payload, answer: "maybe" } });
      });
      await unknown.run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportIdOf(unknown.task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ANSWER_UNREADABLE, months_read: 0 });
    });
  });
});

describe("the right to answer, as things stand when the answer arrives", () => {
  it("cancels the task, instead of going on, when the person who asked was removed while it waited", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Asker Removed");
      const member = await memberOf(admin, "Tasks Asker Removed");
      const { task, run } = await startedTask(reports, member, "2025-01", "2026-06");
      expect((await taskGet(member, task.taskId)).result?.status).toBe("input_required");

      // The member said yes, and was removed from the company before their answer reached the job.
      await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(member.userId, member.orgId).run();
      // From now on they cannot even send an answer: the door refuses a person who is no longer a member.
      const lockedOut = await withTasks(member).raw("tasks/update", { taskId: task.taskId, inputResponses: { [CONFIRM_KEY]: YES } });
      expect(lockedOut.status).toBe(401);
      await run.modify(async (m) => {
        await m.mockEvent(answerFrom(member));
      });
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "cancelled" });
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ASKER_GONE_WHILE_WAITING, months_read: 0, made: false });
      // The company's admin sees why.
      expect((await taskGet(admin, task.taskId)).result).toMatchObject({ status: "cancelled", statusMessage: ASKER_GONE_WHILE_WAITING });
    });
  });
});

describe("a person removed while their report waits for their answer", () => {
  it("has the report cancelled at once by remove_member, with the reason, and its run stopped", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Removed At Once");
      const member = await memberOf(admin, "Tasks Removed At Once");
      // Their report of three months is made, and waits for an admin: it asks them nothing, and stays.
      const short = await startedTask(reports, member, "2026-01", "2026-03");
      await made(short.run);
      const { task, run } = await startedTask(reports, member, "2025-01", "2026-06");
      expect((await taskGet(member, task.taskId)).result?.status).toBe("input_required");

      const removed = await mcpClient(admin.accessToken).callTool("remove_member", { email: await emailOf(member) });
      expect(removed.result.isError, textOf(removed)).toBeFalsy();
      expect(dataOf<{ reportsCancelled: number }>(removed).reportsCancelled).toBe(1);
      expect(textOf(removed)).toContain("1 sales report that waited for them to confirm it was cancelled.");

      await run.waitForStatus("terminated");
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ASKER_GONE_WHILE_WAITING, months_read: 0, made: false });
      expect((await taskGet(admin, task.taskId)).result).toMatchObject({ status: "cancelled", statusMessage: ASKER_GONE_WHILE_WAITING });
      expect(await rowOf(admin.orgId, reportIdOf(short.task.taskId))).toMatchObject({ stage: "waiting-approval", made: true });
    });
  });

  it("cancels only the reports of the company that removed them, for a person in two companies, even with row-level security out of the way", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Two Homes");
      // A person with a company of their own, who also joins the admin's company as a member.
      const person = await userWithSampleData("Tasks Own Home");
      await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
        .bind(crypto.randomUUID().replace(/-/g, ""), admin.orgId, person.userId, new Date().toISOString())
        .run();
      const asMember = await connect(person.browser, { company: "Tasks Two Homes's company" });
      // A report of 18 months waits for their answer in each company.
      const atHome = await startedTask(reports, person, "2025-01", "2026-06");
      const atWork = await startedTask(reports, asMember, "2025-01", "2026-06");
      expect(atWork.task.taskId.startsWith(`org_${admin.orgId}_`)).toBe(true);

      // Here the server connects as the database's owner, who skips row-level security: the query itself must keep to the company.
      const email = await emailOf(person);
      const removed = await withoutRowLevelSecurity(() => mcpClient(admin.accessToken).callTool("remove_member", { email }));
      expect(dataOf<{ reportsCancelled: number }>(removed).reportsCancelled, textOf(removed)).toBe(1);
      await atWork.run.waitForStatus("terminated");
      expect(await rowOf(admin.orgId, reportIdOf(atWork.task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ASKER_GONE_WHILE_WAITING });
      // Their own company's report still waits for them, and they can still answer it there.
      expect(await rowOf(person.orgId, reportIdOf(atHome.task.taskId))).toMatchObject({ stage: "confirming" });
      expect((await answer(person, atHome.task.taskId, YES)).error).toBeUndefined();
      await made(atHome.run);
    });
  });

  it("names that reason, not 'nobody answered', when the wait runs out after they were removed some other way", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.forceEventTimeout({ name: "wait for the asker to confirm" });
      });
      const admin = await userWithSampleData("Tasks Removed Timeout");
      const member = await memberOf(admin, "Tasks Removed Timeout");
      // Removed outside remove_member, and so with the report left waiting: the run finds out when its wait runs out.
      // The sign-in database answers the front door as it is (the person asks for the report), and then, once the
      // test lets it, that the person is no longer a member: the run's own check after its wait.
      let asked = 0;
      let removed!: () => void;
      const gone = new Promise<void>((resolve) => (removed = resolve));
      const real = companies.currentRole;
      const roles = vi.spyOn(companies, "currentRole").mockImplementation(async (...args) => {
        if (args[1] !== member.orgId || args[2] !== member.userId) return real(...args);
        asked += 1;
        if (asked === 1) return real(...args);
        await gone;
        return null;
      });
      try {
        const begun = await generate(member, "2025-01", "2026-06");
        removed();
        const [run] = await reports.get();
        await (run as Run).waitForStatus("complete");
        expect(await rowOf(admin.orgId, reportIdOf(String(begun.result?.taskId)))).toMatchObject({ stage: "cancelled", stopped_why: ASKER_GONE_WHILE_WAITING });
      } finally {
        roles.mockRestore();
      }
    });
  });

  it("does not block the months: a colleague who asks for them closes the waiting report, and gets a new one", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Removed Blocking");
      const member = await memberOf(admin, "Tasks Removed Blocking");
      const first = await startedTask(reports, member, "2025-01", "2026-06");
      // Removed outside remove_member: the report still waits for them.
      await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(member.userId, member.orgId).run();
      const second = await startedTask(reports, admin, "2025-01", "2026-06");
      expect(second.task.taskId).not.toBe(first.task.taskId);
      expect(second.task.status).toBe("input_required");
      await first.run.waitForStatus("terminated");
      expect(await rowOf(admin.orgId, reportIdOf(first.task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: ASKER_GONE_WHILE_WAITING });
    });
  });
});

describe("tasks/cancel", () => {
  it("cancels a report that waits for its question, and terminates its Workflow run", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Cancel");
      const { task, run } = await startedTask(reports, admin, "2025-01", "2026-06");
      const ack = await cancelTask(admin, task.taskId);
      expect(ack.error).toBeUndefined();
      expect(ack.result).toMatchObject({ resultType: "complete" });
      await run.waitForStatus("terminated");
      expect((await (await env.SALES_REPORTS.get(task.taskId)).status()).status).toBe("terminated");
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: CANCELLED_BY_ASKER, months_read: 0 });
      expect((await taskGet(admin, task.taskId)).result).toMatchObject({ status: "cancelled", statusMessage: CANCELLED_BY_ASKER });
    });
  });

  it("cancels a report while it is being read, and nothing more is read", async () => {
    await withReports(async (reports) => {
      // The second month fails once, and is tried again ten seconds later: the report is cancelled in between.
      await reports.modifyAll(async (m) => {
        await m.mockStepError({ name: "read 2026-02" }, new Error("connect ETIMEDOUT"), 1);
      });
      const admin = await userWithSampleData("Tasks Cancel Reading");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-06");
      await run.waitForStepResult({ name: "read 2026-01" });
      expect((await cancelTask(admin, task.taskId)).error).toBeUndefined();
      await run.waitForStatus("terminated");
      const row = await rowOf(admin.orgId, reportIdOf(task.taskId));
      expect(row).toMatchObject({ stage: "cancelled", stopped_why: CANCELLED_BY_ASKER, made: false });
      expect(Number(row?.months_read)).toBeLessThan(6);
    });
  });

  it("lets only the person who asked, or an admin, cancel a report", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Who Cancels");
      const asker = await memberOf(admin, "Tasks Who Cancels");
      const other = await memberOf(admin, "Tasks Who Cancels");
      const { task, run } = await startedTask(reports, asker, "2025-01", "2026-06");
      expect((await cancelTask(other, task.taskId)).error).toEqual({ code: -32602, message: "Only the person who asked for this report, or an admin of the company, can cancel it." });
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "confirming" });
      expect((await cancelTask(admin, task.taskId)).error).toBeUndefined();
      await run.waitForStatus("terminated");
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "cancelled", stopped_why: CANCELLED_BY_ADMIN });
    });
  });

  it("does not cancel a report that was made between its read and its cancelling", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Cancel Race");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-03");
      await made(run);
      // The cancel read the report a moment before its last step saved it.
      const real = salesReports.reportOf;
      const reads = vi.spyOn(salesReports, "reportOf").mockImplementationOnce(async (...args) => {
        const row = await real(...args);
        return row && { ...row, stage: "summing", report: null };
      });
      try {
        expect((await cancelTask(admin, task.taskId)).error).toBeUndefined();
      } finally {
        reads.mockRestore();
      }
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "waiting-approval", made: true });
      expect((await (await env.SALES_REPORTS.get(task.taskId)).status()).status).not.toBe("terminated");
      expect((await taskGet(admin, task.taskId)).result?.status).toBe("completed");
    });
  });

  it("leaves a made report's task completed, and its run waiting for an admin", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Cancel Late");
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-03");
      await made(run);
      expect((await cancelTask(admin, task.taskId)).error).toBeUndefined();
      expect(await rowOf(admin.orgId, reportIdOf(task.taskId))).toMatchObject({ stage: "waiting-approval" });
      expect((await taskGet(admin, task.taskId)).result?.status).toBe("completed");
      expect((await (await env.SALES_REPORTS.get(task.taskId)).status()).status).not.toBe("terminated");
    });
  });
});

describe("the task status screen", () => {
  it("can read every answer about a report: two starts, a status, a list, and a task's result, made or stopped", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Screen");
      const plain = mcpClient(admin.accessToken);
      const generated = await plain.callTool("generate_sales_report", { from_month: "2026-01", to_month: "2026-03" });
      const yearly = await plain.callTool("start_sales_report", { year: 2025 });
      const { task } = await startedTask(reports, admin, "2024-01", "2024-06");
      const declined = await startedTask(reports, admin, "2023-01", "2024-06");
      await answer(admin, declined.task.taskId, { action: "decline" });
      for (const each of await reports.get()) {
        if (each === declined.run) await each.waitForStatus("complete");
        else await made(each);
      }
      const reportId = dataOf<{ report: { report_id: string } }>(generated).report.report_id;
      const answers = {
        generated: generated.result,
        yearly: yearly.result,
        status: (await plain.callTool("get_report_status", { report_id: reportId })).result,
        list: (await plain.callTool("get_report_status", {})).result,
        made: ((await taskGet(admin, task.taskId)).result as Task).result,
        stopped: ((await taskGet(admin, declined.task.taskId)).result as Task),
      };
      for (const [name, answer_] of Object.entries(answers)) {
        if (name === "stopped") continue;
        expect(read(answer_ as never, reportScreenSchema).kind, name).toBe("data");
      }
      // A cancelled task has no result: the chat app shows its status message, and opens no screen.
      expect(answers.stopped).toMatchObject({ status: "cancelled", statusMessage: DECLINED });
    });
  });
});

describe("a task whose job stopped before the report was made", () => {
  it("is completed as a tool error that says what to do, written down there and then, and never changes after", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Job Stopped");
      const reportId = crypto.randomUUID();
      await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read) values ($1, $2::uuid, '2026-01-01', 6, $3, 'reading', 2)", [
        admin.orgId,
        reportId,
        admin.userId,
      ]);
      const taskId = tenantRunId(admin, "report", reportId);
      const first = (await taskGet(admin, taskId)).result as Task;
      expect(DetailedTaskV2Schema.safeParse(first).success, JSON.stringify(first)).toBe(true);
      expect(first).toMatchObject({ status: "completed", statusMessage: JOB_STOPPED, result: { isError: true } });
      expect(CallToolResultV2Schema.safeParse(first.result).success).toBe(true);
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: JOB_STOPPED });
      // A cancel, and a new report of the same months, change nothing of it.
      expect((await cancelTask(admin, taskId)).error).toBeUndefined();
      const again = await startedTask(reports, admin, "2026-01", "2026-06");
      expect(again.task.taskId).not.toBe(taskId);
      expect((await taskGet(admin, taskId)).result).toMatchObject({ status: first.status, statusMessage: first.statusMessage, result: first.result });
      await made(again.run);
    });
  });
});

describe("what a company may ask for, and what a failure says", () => {
  it("gives a company no more than 50 new reports a day, and still gives back one under way", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Tasks Daily Cap");
      // 50 reports asked for today: one made and waiting for an admin, and 49 published.
      const { task, run } = await startedTask(reports, admin, "2026-01", "2026-03");
      await made(run);
      await sql(
        `insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read, summary, approved_by, published_at)
         select $1, gen_random_uuid(), make_date(2000 + n / 12, 1 + n % 12, 1), 1, $2, 'published', 1, '{}'::jsonb, $2, now() from generate_series(0, 48) as n`,
        [admin.orgId, admin.userId],
      );
      for (const [tool, args] of [
        ["generate_sales_report", { from_month: "2026-04", to_month: "2026-06" }],
        ["start_sales_report", { year: 2025 }],
      ] as const) {
        const refused = await mcpClient(admin.accessToken).callTool(tool, args);
        expect(refused.result.isError, tool).toBe(true);
        expect(textOf(refused), tool).toBe(TOO_MANY_REPORTS);
      }
      // The months of the report under way are given back as before: that is no new report.
      expect((await generate(admin, "2026-01", "2026-03")).result?.taskId).toBe(task.taskId);
      expect(await reports.get()).toHaveLength(1);
      // Another company is not counted with this one, even with row-level security out of the way.
      const other = await userWithSampleData("Tasks Daily Cap Other");
      const theirs = await withoutRowLevelSecurity(() => mcpClient(other.accessToken).callTool("start_sales_report", { year: 2025 }));
      expect(theirs.result.isError, textOf(theirs)).toBeFalsy();
      const runs = await reports.get();
      expect(runs).toHaveLength(2);
      await made(runs[1] as Run);
    });
  });

  it("keeps one unfinished report of a period per company in the table itself, one that waits for its question too", async () => {
    const admin = await userWithSampleData("Tasks One Unfinished");
    const insert = (stage: string) =>
      sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read) values ($1, gen_random_uuid(), '2024-01-01', 18, $2, $3, 0)", [
        admin.orgId,
        admin.userId,
        stage,
      ]);
    await insert("confirming");
    await expect(insert("confirming")).rejects.toThrow(/sales_reports_one_unfinished/);
    await expect(insert("starting")).rejects.toThrow(/sales_reports_one_unfinished/);
  });

  it("answers a failure of the database in fixed words, never with what the database said", async () => {
    const admin = await userWithSampleData("Tasks Database Down");
    breakNextStatement(/from sales_reports/, Object.assign(new Error("relation secret_table does not exist near 'Lahore Traders'"), { code: "42P01" }));
    const reply = await taskGet(admin, tenantRunId(admin, "report", crypto.randomUUID()));
    expect(reply.error?.code).toBe(-32603);
    expect([DID_NOT_ANSWER, COULD_NOT_ANSWER]).toContain(reply.error?.message);
    expect(JSON.stringify(reply)).not.toMatch(/secret_table|Lahore/);
  });
});

describe("what a report's stage makes of its task", () => {
  const content: ReportContent = {
    totals: { orders: 3, units: 30, revenue: 3000, averageOrderValue: 1000 },
    months: [{ month: "2026-01", orders: 3, units: 30, revenue: 3000 }],
    topProducts: [{ product: "Sugar 5kg", revenue: 3000 }],
    otherProducts: { groups: 0, revenue: 0 },
    topCustomers: [{ customer: "Lahore Traders", revenue: 3000 }],
    otherCustomers: { groups: 0, revenue: 0 },
  };
  const row = (changes: Partial<ReportRow>): ReportRow => ({
    report_id: "0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f",
    period: { from: "2026-01", to: "2026-03", months: 3 },
    stage: "starting",
    months_read: 0,
    created_by: "someone",
    stopped_why: null,
    started_at: "2020-01-01T00:00:00Z",
    updated_at: "2020-01-01T00:00:01Z",
    published_at: null,
    report: null,
    ...changes,
  });
  const tenant = { orgId: "SomeCompany" };

  it("is working, with the progress in words, while the report is being made", () => {
    const task = taskOf(tenant, row({ stage: "reading", months_read: 2 }), "running", "someone");
    expect(task).toMatchObject({ status: "working", taskId: `org_SomeCompany_report_${row({}).report_id}`, createdAt: "2020-01-01T00:00:00Z", lastUpdatedAt: "2020-01-01T00:00:01Z" });
    expect(task.statusMessage).toContain("reading the orders, 2 of 3 months read.");
    expect(DetailedTaskV2Schema.safeParse(task).success).toBe(true);
  });

  it("is completed with the same result whatever the report's stage once it is made", () => {
    const results = (["waiting-approval", "published", "expired", "refused"] as const).map((stage) => taskOf(tenant, row({ stage, report: content, stopped_why: stage === "expired" || stage === "refused" ? "why" : null }), "complete", "someone"));
    for (const task of results) {
      expect(task.status).toBe("completed");
      expect(task.result).toEqual(results[0]?.result);
      expect(DetailedTaskV2Schema.safeParse(task).success).toBe(true);
      expect(CallToolResultV2Schema.safeParse(task.result).success).toBe(true);
    }
  });

  it("is completed as a tool error when the report stopped before it was made, and cancelled when it was cancelled", () => {
    for (const stage of ["refused", "failed"] as const) {
      const task = taskOf(tenant, row({ stage, stopped_why: `why ${stage}` }), "complete", "someone");
      expect(task).toMatchObject({ status: "completed", statusMessage: `why ${stage}`, result: { isError: true } });
      expect(DetailedTaskV2Schema.safeParse(task).success).toBe(true);
      expect(CallToolResultV2Schema.safeParse(task.result).success).toBe(true);
    }
    expect(taskOf(tenant, row({ stage: "cancelled", stopped_why: "why cancelled" }), "terminated", "someone")).toMatchObject({ status: "cancelled", statusMessage: "why cancelled" });
  });

  it("asks its question of the person who asked for it, and of nobody else, less often", () => {
    const waiting = row({ stage: "confirming", period: { from: "2025-01", to: "2026-06", months: 18 } });
    const asking = taskOf(tenant, waiting, "waiting", "someone", 1234);
    expect(asking).toMatchObject({ status: "input_required", pollIntervalMs: POLL_WHILE_ASKING_MS });
    expect(asking.inputRequests?.[CONFIRM_KEY]?.params.message).toContain("covers 18 months, 2025-01 to 2026-06: 1,234 orders to read.");
    expect(DetailedTaskV2Schema.safeParse(asking).success).toBe(true);
    const toOthers = taskOf(tenant, waiting, "waiting", "somebody-else", 1234);
    expect(toOthers).toMatchObject({ status: "working", statusMessage: WAITING_FOR_ASKER });
    expect(toOthers.inputRequests).toBeUndefined();
  });

  it("is completed as a tool error when the job stopped, and never failed", () => {
    // Recorded long ago, and Cloudflare knows no run: the job stopped.
    for (const job of ["gone", "errored", "terminated", "complete"]) {
      const task = taskOf(tenant, row({ stage: "reading" }), job, "someone");
      expect(task, job).toMatchObject({ status: "completed", statusMessage: JOB_STOPPED, result: { isError: true } });
      expect(CallToolResultV2Schema.safeParse(task.result).success).toBe(true);
    }
  });
});
