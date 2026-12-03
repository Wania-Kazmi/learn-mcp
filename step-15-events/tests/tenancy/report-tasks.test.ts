// Sales report tasks (step 14), across companies.
//
// A task id is the id of a Workflow run, "org_<orgId>_report_<reportId>",
// and the MCP Tasks extension has no tasks/list: an id is only ever known to
// the chat app that got it. What keeps a task inside its company is that
// every tasks/get, tasks/update and tasks/cancel looks the id up in the
// caller's own company only, and answers anything else with the extension's
// "Task not found", in the same words as an id nobody has.
//
// Alpha is on the shared tables. Bravo is an enterprise company with a
// database of its own.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { CONFIRM_KEY, TASK_NOT_FOUND } from "../../src/report-tasks";
import { tenantRunId } from "../../src/tenant";
import { mcpClient } from "../../test/mcp";
import { DEDICATED, opened, sql } from "../../test/sales-db";
import { ALPHA_ONLY, BRAVO_ONLY, type User, sharedAndDedicated } from "./two-companies";

type Reports = Awaited<ReturnType<typeof introspectWorkflow>>;
type Run = Awaited<ReturnType<Reports["get"]>>[number];
type Task = { taskId: string; status: string; result?: unknown; inputRequests?: unknown };

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
});

const withTasks = (user: User) => mcpClient(user.accessToken, { tasks: true });
const YES = { action: "accept", content: { confirm: true } };
const stageIn = async (orgId: string, reportId: string, database?: typeof DEDICATED) =>
  (await sql("select stage, months_read from sales_reports where org_id = $1 and report_id = $2::uuid", [orgId, reportId], database))[0];

async function withReports(work: (reports: Reports) => Promise<void>): Promise<void> {
  const reports = await introspectWorkflow(env.SALES_REPORTS);
  try {
    await work(reports);
  } finally {
    await reports.dispose();
  }
}

/** Asks for a report as a task. Each test takes months of its own, so that no report of another test is given back. */
async function startedTask(reports: Reports, user: User, from: string, to: string): Promise<{ task: Task; run: Run }> {
  const before = (await reports.get()).length;
  const reply = await withTasks(user).send<Task>("tools/call", { name: "generate_sales_report", arguments: { from_month: from, to_month: to } });
  expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
  const runs = await reports.get();
  expect(runs.length).toBe(before + 1);
  return { task: reply.result as Task, run: runs[runs.length - 1] as Run };
}

describe("a task of another company", () => {
  it("is not found by tasks/get, tasks/update or tasks/cancel, in the same words as a task nobody has, and is left as it was", async () => {
    await withReports(async (reports) => {
      // Bravo's report of 18 months waits for Bravo's admin to confirm it.
      const { task } = await startedTask(reports, bravo, "2025-01", "2026-06");
      const reportId = task.taskId.slice(-36);
      const nobodys = tenantRunId(bravo, "report", crypto.randomUUID());

      for (const [method, params] of [
        ["tasks/get", (taskId: string) => ({ taskId })],
        ["tasks/update", (taskId: string) => ({ taskId, inputResponses: { [CONFIRM_KEY]: YES } })],
        ["tasks/cancel", (taskId: string) => ({ taskId })],
      ] as const) {
        const theirs = await withTasks(alpha).send(method, params(task.taskId));
        const none = await withTasks(alpha).send(method, params(nobodys));
        expect(theirs.error, method).toEqual({ code: -32602, message: TASK_NOT_FOUND });
        expect(none.error, method).toEqual(theirs.error);
        expect(JSON.stringify(theirs), method).not.toMatch(BRAVO_ONLY);
      }
      // Nothing of Bravo's moved: its report still waits for Bravo's own answer, in Bravo's own database, and its run waits too.
      expect(await stageIn(bravo.orgId, reportId, DEDICATED)).toEqual({ stage: "confirming", months_read: 0 });
      expect((await withTasks(bravo).send<Task>("tasks/get", { taskId: task.taskId })).result?.status).toBe("input_required");
      expect((await (await env.SALES_REPORTS.get(task.taskId)).status()).status).not.toBe("terminated");
    });
  });

  it("is not found under an id that puts the caller's company before the other company's report", async () => {
    await withReports(async (reports) => {
      const { task, run } = await startedTask(reports, bravo, "2026-01", "2026-03");
      await run.waitForStepResult({ name: "save the report" });
      // Bravo's report id, with Alpha's company in front: a run that does not exist, and a report that is not Alpha's.
      const disguised = tenantRunId(alpha, "report", task.taskId.slice(-36));
      for (const method of ["tasks/get", "tasks/cancel"]) {
        expect((await withTasks(alpha).send(method, { taskId: disguised })).error, method).toEqual({ code: -32602, message: TASK_NOT_FOUND });
      }
      // Alpha's own report under Bravo's prefix is no id of Alpha's either: only the exact id is looked at.
      const { task: alphas, run: alphaRun } = await startedTask(reports, alpha, "2026-01", "2026-03");
      await alphaRun.waitForStepResult({ name: "save the report" });
      const borrowed = tenantRunId(bravo, "report", alphas.taskId.slice(-36));
      expect((await withTasks(alpha).send("tasks/get", { taskId: borrowed })).error).toEqual({ code: -32602, message: TASK_NOT_FOUND });
      expect((await withTasks(alpha).send<Task>("tasks/get", { taskId: alphas.taskId })).result?.status).toBe("completed");
      // And under Bravo's own id, Alpha is still refused, while Bravo reads its made report.
      expect((await withTasks(alpha).send("tasks/get", { taskId: task.taskId })).error).toEqual({ code: -32602, message: TASK_NOT_FOUND });
      const bravos = (await withTasks(bravo).send<Task>("tasks/get", { taskId: task.taskId })).result;
      expect(bravos?.status).toBe("completed");
      expect(JSON.stringify(bravos)).not.toMatch(ALPHA_ONLY);
    });
  });
});

describe("a task of the enterprise company", () => {
  it("is followed and confirmed in the company's own database, and in no other", async () => {
    await withReports(async (reports) => {
      // One ordinary call first, so that the router has looked up where Bravo's data lives: that table is in the shared
      // database, and reading it is the router's own business.
      await withTasks(bravo).callTool("get_report_status", {});
      const openedBefore = opened.length;
      const { task, run } = await startedTask(reports, bravo, "2024-07", "2025-12");
      expect((await withTasks(bravo).send<Task>("tasks/get", { taskId: task.taskId })).result?.status).toBe("input_required");
      expect((await withTasks(bravo).send("tasks/update", { taskId: task.taskId, inputResponses: { [CONFIRM_KEY]: YES } })).error).toBeUndefined();
      await run.waitForStepResult({ name: "save the report" });
      expect((await withTasks(bravo).send<Task>("tasks/get", { taskId: task.taskId })).result?.status).toBe("completed");

      expect(new Set(opened.slice(openedBefore))).toEqual(new Set([DEDICATED]));
      const reportId = task.taskId.slice(-36);
      expect(await stageIn(bravo.orgId, reportId, DEDICATED)).toEqual({ stage: "waiting-approval", months_read: 18 });
      expect(await sql("select count(*)::int as n from sales_reports where report_id = $1::uuid", [reportId])).toEqual([{ n: 0 }]);
    });
  });
});
