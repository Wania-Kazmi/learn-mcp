// The four tools of a sales report.
//
//   generate_sales_report  (step 14) a report of any run of whole months, up
//                          to 24. To a chat app that supports MCP Tasks it
//                          answers with a task to follow (report-tasks.ts);
//                          to any other, with the report's id at once.
//   start_sales_report     (step 13) a report of a calendar year: with
//                          get_report_status, the fallback for a chat app
//                          that does not support Tasks
//   get_report_status      where a report is: the month it is reading, or the
//                          finished report, or why it stopped
//   approve_report         for admins: approves a finished report, which the
//                          Workflow then publishes
//
// Like every tool here, they take no company and no user as input. A report's
// run, and its task, are named after the verified company (report-jobs.ts),
// so a report id of another company names a run that does not exist.

import { env } from "cloudflare:workers";
import { inSpan } from "./spans";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { TOO_MANY_REPORTS, beginReport, jobHasStopped, runIdOf, withItsJob } from "./report-jobs";
import { clientSupportsTasks, createTaskResult, currentTask } from "./report-tasks";
import { describe, reportShape, showReport } from "./report-views";
import { ADDS_ONCE, READS_ONLY, type ToolResult, errorResult, result } from "./results";
import { APPROVAL_EVENT, APPROVAL_WAIT, type Approval } from "./sales-report-workflow";
import {
  BEING_MADE_STAGES,
  CONFIRM_ABOVE_MONTHS,
  MONTH,
  MOST_MONTHS,
  RANKED,
  type ReportRow,
  monthsBetween,
  periodWords,
  reportOf,
  reportsOf,
  yearPeriod,
} from "./sales-reports";
import { type TenantContext, envelopeOf, tenantKey } from "./tenant";
import { withAudit } from "./audit";
import { confirmFirst, confirmationInput } from "./confirmations";
import { runTaskTool, runTool, runWriteTool } from "./tool-call";
import { confirmCost, giveBack } from "./plan-check";
import { REPORT_UNITS_PER_MONTH, reportUnits } from "./plans";
import type { InputRequiredResult } from "@modelcontextprotocol/server";
import { onlyTakes } from "./tool-inputs";
import { screenUri } from "./widgets";

/** The screen of the three tools that show one report (see widgets/screens/task-status.tsx). */
const ON_SCREEN = { ui: { resourceUri: screenUri("task-status") } };

/** The reports that are listed when no report is named. */
const REPORTS_LISTED = 5;

/** This month, as YYYY-MM, in UTC. */
const thisMonth = (): string => new Date().toISOString().slice(0, 7);

/** Registers the report tools on a server, for the caller a request was verified for. */
export function registerReportTools(server: McpServer, tenant: TenantContext): void {
  const shown = (row: ReportRow) => showReport(tenant, row);
  /** The answer when the period's report was under way already: that report, and nothing new started. */
  const underWay = (row: ReportRow, unchecked: boolean) =>
    result(
      [
        `The report of ${periodWords(row.period)} is being made already. Nothing new was started.`,
        describe(row),
        ...(unchecked ? ["Its job could not be checked just now."] : []),
        "Call get_report_status with this report_id to follow it.",
      ].join("\n"),
      { report: shown(row), started: false },
    );
  /** The answer when a new report was started. */
  const startedNow = (row: ReportRow) =>
    result(
      [
        `Started report ${row.report_id} of ${periodWords(row.period)}. It is made in the background, usually within a few minutes. Its Workflow run is ${runIdOf(tenant, row.report_id)}.`,
        "Call get_report_status with this report_id to see how far it has got, and to read it when it is finished.",
      ].join("\n"),
      { report: shown(row), started: true },
    );

  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a sales report of any months",
      description: `Make a sales report of a run of whole months, from from_month to to_month (YYYY-MM, at most ${MOST_MONTHS} months), for the signed-in user's company: its totals, each month, and the ${RANKED} best products and customers. The report is made in the background, in a few seconds to a few minutes. A chat app that supports MCP Tasks gets a task to follow, which ends with the report; a report of more than ${CONFIRM_ABOVE_MONTHS} months first asks the user to confirm it. Any other chat app gets a report_id at once: call get_report_status with it to follow the report and read it when it is finished. Without Tasks a report covers at most ${CONFIRM_ABOVE_MONTHS} months (start_sales_report makes one of a calendar year). A finished report waits for an admin to approve it with approve_report. Asking again for the same months while their report is under way gives back that report. A report uses ${REPORT_UNITS_PER_MONTH} units of the company's plan for each month it covers; when that is 5% or more of the plan's month, it first asks the user to confirm the cost. In an app that shows screens, the report appears on screen: how far it has got while it is made, then its figures.`,
      inputSchema: z
        .strictObject(
          {
            from_month: z.string().regex(MONTH, "from_month must be a month such as 2025-07, in 2000 or later.").describe("The first month of the report, such as 2025-07."),
            to_month: z
              .string()
              .regex(MONTH, "to_month must be a month such as 2026-12, in 2000 or later.")
              .describe("The last month of the report, such as 2026-12. It may be the current month, which is reported as far as it has gone."),
            confirmation: confirmationInput(),
          },
          { error: onlyTakes("generate_sales_report", ["from_month", "to_month", "confirmation"], "The company and the person who asks always come from the signed-in user.") },
        )
        .refine((input) => input.from_month <= input.to_month, "from_month must not come after to_month.")
        .refine((input) => monthsBetween(input.from_month, input.to_month) <= MOST_MONTHS, `A report covers at most ${MOST_MONTHS} months.`)
        .refine((input) => input.to_month <= thisMonth(), "to_month cannot be in the future."),
      // No outputSchema. To a chat app that supports Tasks this tool first answers with a task handle, which has no
      // structured content, and McpServer refuses a result without it for a tool that declares one. The report itself
      // comes in the shape of get_report_status's, as the task's result or as this tool's structured content.
      annotations: ADDS_ONCE,
      // The task status screen: it shows how far the report has got, and then the report.
      _meta: ON_SCREEN,
    },
    // The SDK types a tool's answer as a tool result only. A task handle is the Tasks extension's, and McpServer passes
    // it on unchanged: for tools/call it forwards any resultType the tool sets (see the tests).
    (input, ctx) =>
      runTaskTool("generate_sales_report", tenant, async () => {
        const period = { firstMonth: input.from_month, monthCount: monthsBetween(input.from_month, input.to_month) };
        const tasks = clientSupportsTasks(ctx);
        if (!tasks && period.monthCount > CONFIRM_ABOVE_MONTHS) {
          return errorResult(
            `A report of more than ${CONFIRM_ABOVE_MONTHS} months is made only for a chat app that supports MCP Tasks, which asks the user to confirm it first. Ask for at most ${CONFIRM_ABOVE_MONTHS} months, or a calendar year with start_sales_report.`,
          );
        }
        // The plan's units (step 20): a report costs its months, and a large share of the month is confirmed first.
        // The answer may be a question to the person (input_required), which McpServer passes on like a task handle.
        const cost = await confirmCost(
          ctx,
          tenant,
          {
            tool: "generate_sales_report",
            args: { from_month: input.from_month, to_month: input.to_month },
            units: reportUnits(period.monthCount),
            what: `This report covers ${period.monthCount} ${period.monthCount === 1 ? "month" : "months"}, ${input.from_month} to ${input.to_month}`,
          },
          input.confirmation,
        );
        if (!cost.go) return cost.answer as ToolResult;
        let begun: Awaited<ReturnType<typeof beginReport>>;
        try {
          begun = await beginReport(tenant, period);
        } catch (error) {
          await giveBack(tenant, cost.spent);
          throw error;
        }
        // Only a new report uses the units: the period's report under way already, or none at all, gives them back.
        if (begun.how !== "new") await giveBack(tenant, cost.spent);
        if (begun.how === "not-started") return errorResult(begun.message);
        if (begun.how === "too-many") return errorResult(TOO_MANY_REPORTS);
        // The period's report waits for somebody else of the company to confirm it. Its task would hand this person a
        // question they may not answer, so they get the report in words instead, and follow it with get_report_status.
        if (begun.how === "under-way" && begun.row.stage === "confirming" && begun.row.created_by !== tenant.userId) {
          return result(
            [
              `The report of ${periodWords(begun.row.period)} was asked for by another member of your company, and waits for them to confirm it. Nothing new was started.`,
              "Call get_report_status with this report_id to follow it. The person who asked for it, or an admin, can cancel it.",
            ].join("\n"),
            { report: shown(begun.row), started: false },
          );
        }
        // A chat app that supports Tasks follows the report as a task. A report that someone else of the company asked
        // for, and that asks nothing, is the period's report all the same: its task is given back.
        const report = { target: `report ${begun.row.report_id}`, ...(cost.confirmedWith ? { confirmedWith: cost.confirmedWith } : {}) };
        if (tasks) return withAudit(createTaskResult(await currentTask(tenant, begun.row)), report);
        return withAudit(begun.how === "new" ? startedNow(begun.row) : underWay(begun.row, begun.unchecked), report);
      }) as Promise<ToolResult>,
  );

  registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description: `Start a sales report of one whole year for the signed-in user's company: its totals, each month, and the ${RANKED} best products and customers. The report is made in the background, by a job that reads the year a month at a time, and it takes from a few seconds to a few minutes. This tool answers at once with a report_id. Then call get_report_status with it to see how far it has got, and to read the report when it is finished. A finished report waits for an admin of the company to approve it with approve_report, and is published once approved; if nobody approves it within ${APPROVAL_WAIT}, it expires. Asking again for the same year while its report is still being made, or still waits for approval, gives back that report and starts nothing new. A year's report uses ${reportUnits(12)} units of the company's plan; when that is 5% or more of the plan's month, it first asks the user to confirm the cost. In an app that shows screens, the report appears on screen: how far it has got while it is made, then its figures.`,
      inputSchema: z.strictObject(
        {
          year: z
            .number({ error: "year must be a whole number, such as 2026." })
            .int("year must be a whole number, such as 2026.")
            .min(2000, "year must be 2000 or later.")
            .refine((year) => year <= new Date().getUTCFullYear(), "year cannot be in the future.")
            .describe("The year to report on, such as 2026. The current year is reported as far as it has gone."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("start_sales_report", ["year", "confirmation"], "The company and the person who asks always come from the signed-in user.") },
      ),
      outputSchema: z.object({
        report: reportShape,
        started: z.boolean().describe("True when this call started a new report. False when the year's report was being made already."),
      }),
      annotations: ADDS_ONCE,
      _meta: ON_SCREEN,
    },
    ({ confirmation, ...input }, ctx) =>
      runWriteTool<ToolResult | InputRequiredResult>("start_sales_report", tenant, async () => {
        const period = yearPeriod(input.year);
        // The plan's units (step 20): a year's report costs its months, and a large share of the month is confirmed first.
        const cost = await confirmCost(ctx, tenant, { tool: "start_sales_report", args: input, units: reportUnits(period.monthCount), what: `This report covers the ${period.monthCount} months of ${input.year}` }, confirmation);
        if (!cost.go) return cost.answer;
        let begun: Awaited<ReturnType<typeof beginReport>>;
        try {
          begun = await beginReport(tenant, period);
        } catch (error) {
          await giveBack(tenant, cost.spent);
          throw error;
        }
        // Only a new report uses the units: the year's report under way already, or none at all, gives them back.
        if (begun.how !== "new") await giveBack(tenant, cost.spent);
        if (begun.how === "not-started") return errorResult(begun.message);
        if (begun.how === "too-many") return errorResult(TOO_MANY_REPORTS);
        return withAudit(begun.how === "new" ? startedNow(begun.row) : underWay(begun.row, begun.unchecked), {
          target: `report ${begun.row.report_id}`,
          ...(cost.confirmedWith ? { confirmedWith: cost.confirmedWith } : {}),
        });
      }),
  );

  registerAppTool(
    server,
    "get_report_status",
    {
      title: "Get the status of a sales report",
      description: `See how far one of the company's sales reports has got: the month it is reading, or the finished report with its figures, whether it waits for approval or was published, or why it stopped. Send report_id, as start_sales_report or generate_sales_report returned it. Without report_id, it lists the company's ${REPORTS_LISTED} newest reports, in short. A report that is still being made is worth asking about again a little later. It only ever shows reports of the company the user connected as. In an app that shows screens, the report appears on screen: how far it has got while it is made, then its figures.`,
      inputSchema: z.strictObject(
        {
          report_id: z
            .uuid({ error: "report_id must be the id that start_sales_report or generate_sales_report returned, such as 0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f." })
            .optional()
            .describe("The report's id, as start_sales_report or generate_sales_report returned it. Leave it out to list the newest reports."),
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
      _meta: ON_SCREEN,
    },
    (input) =>
      runTool("get_report_status", tenant, async () => {
        const reportId = input.report_id;
        if (reportId === undefined) {
          const reports = await forTenant(tenant, (db) => reportsOf(db, tenant.orgId, REPORTS_LISTED));
          if (reports.length === 0) return result("Your company has no sales reports yet. generate_sales_report or start_sales_report starts one.", { reports: [] });
          // A list is kept short: the words give each report's main figures, and the full figures are left out.
          const now = await Promise.all(reports.map((row) => withItsJob(tenant, row)));
          const listed = now.map(({ row, job }) => ({ ...shown(row), report: null, job }));
          return result(
            [`Your company's ${reports.length} newest report${reports.length === 1 ? "" : "s"}:`, ...now.map(({ row }) => describe(row)), "Call get_report_status with one report_id to read all its figures."].join("\n"),
            { reports: listed },
          );
        }

        const found = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, reportId));
        if (!found) {
          return errorResult(`Your company has no report ${reportId}. Call get_report_status with no report_id to list your company's reports.`);
        }
        const { row, job } = await withItsJob(tenant, found);
        const text = [describe(row)];
        if (jobHasStopped(row, job)) {
          text.push("Its job has stopped, so it will not get further. Ask for it again: that starts a new report.");
        } else if (row.stage === "confirming") {
          text.push("The person who asked for it confirms it in a chat app that supports MCP Tasks; until then nothing is read.");
        } else if (BEING_MADE_STAGES.includes(row.stage)) {
          text.push("Ask again in a little while to see more.");
        }
        return result(text.join("\n"), { reports: [{ ...shown(row), job }] });
      }),
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description: `Approve a finished sales report of the signed-in user's company, so that it is published. Only an admin of the company may use it, and only for a report that waits for approval (see get_report_status). Send report_id, as start_sales_report or generate_sales_report returned it. Publishing cannot be taken back, so the user is first asked to confirm by typing the word publish: in a form, in a chat app that can show one, or else by calling again with the confirmation the first answer gives, once the user has agreed. The report is published a moment later, after a last check that the approver is still an admin and the person who asked for it still a member; call get_report_status to see it published.`,
      inputSchema: z.strictObject(
        {
          report_id: z
            .uuid({ error: "report_id must be the id that start_sales_report or generate_sales_report returned, such as 0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f." })
            .describe("The report's id, as start_sales_report or generate_sales_report returned it."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("approve_report", ["report_id", "confirmation"], "The approver is always the signed-in user.") },
      ),
      outputSchema: z.object({ report: reportShape, approved: z.boolean().describe("True when the approval was handed to the report's job.") }),
      annotations: ADDS_ONCE,
    },
    ({ confirmation, ...input }, ctx) =>
      runWriteTool("approve_report", tenant, async () => {
        const refusal = refusalUnlessAdmin(tenant, "approve a report");
        if (refusal) return refusal;

        const found = await forTenant(tenant, (db) => reportOf(db, tenant.orgId, input.report_id));
        if (!found) {
          return errorResult(`Your company has no report ${input.report_id}. Call get_report_status with no report_id to list your company's reports.`);
        }
        const { row, job } = await withItsJob(tenant, found);
        if (row.stage !== "waiting-approval") {
          const why =
            row.stage === "published"
              ? "It is published already."
              : BEING_MADE_STAGES.includes(row.stage)
                ? "It is still being made: approve it once get_report_status says it waits for approval."
                : `It stopped: ${row.stopped_why ?? row.stage}`;
          return errorResult(`Report ${row.report_id} cannot be approved now. ${why}`);
        }
        // A job that has stopped would never publish it: say so, rather than send an approval nobody reads.
        if (jobHasStopped(row, job)) {
          return errorResult(
            `Report ${row.report_id} cannot be approved: the job that made it has stopped, so it would never be published. Ask for the report of ${periodWords(row.period)} again: that starts a new report.`,
          );
        }

        // The person confirms first (step 16): a published report cannot be taken back.
        const decision = await confirmFirst(
          ctx,
          tenant,
          {
            tool: "approve_report",
            args: input,
            whatHappens: `This publishes the sales report of ${periodWords(row.period)} (${row.report_id}) to everybody in your company. A published report cannot be taken back.`,
            word: "publish",
            wordIs: "the word publish",
          },
          confirmation,
        );
        if (!decision.go) return decision.answer;

        // The approver's own envelope (the company, the person, this request), as every event of this server carries.
        const approval: Approval = { envelope: envelopeOf(tenant) };
        try {
          await inSpan("workflow send event", { "stockroom.tenant": tenantKey(tenant), "stockroom.event": APPROVAL_EVENT }, async () =>
            (await env.SALES_REPORTS.get(runIdOf(tenant, row.report_id))).sendEvent({ type: APPROVAL_EVENT, payload: approval }),
          );
        } catch (error) {
          console.error(JSON.stringify({ event: "approval_not_sent", tenant: tenantKey(tenant), user: tenant.userId, report: row.report_id, request: tenant.requestId, ...safeToLog(error) }));
          return errorResult(
            `The approval of report ${row.report_id} could not be handed to its job just now, so nothing changed. Call get_report_status with this report_id, and approve it again if it still waits for approval.`,
          );
        }
        return withAudit(
          result(
            [
              `Approved report ${row.report_id} of ${periodWords(row.period)}. It is published in a moment, after a last check that you are still an admin and that the person who asked for it is still a member.`,
              "Call get_report_status with this report_id to see it published.",
            ].join("\n"),
            { report: shown(row), approved: true },
          ),
          { target: `report ${row.report_id}`, confirmedWith: decision.confirmedWith },
        );
      }),
  );
}
