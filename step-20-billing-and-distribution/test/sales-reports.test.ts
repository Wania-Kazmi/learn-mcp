// Year-end sales reports: the three tools, and the Workflow that makes each report.
//
// In the tests the Workflow runs for real, in the same Workers runtime, on the
// test database. introspectWorkflow catches every run the tools start, so a
// test can wait for a step to finish, make a step fail, send the approval
// event itself, or make the wait for approval time out at once.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import * as companies from "../src/companies";
import type { Database } from "../src/db";
import { ServerFault } from "../src/failures";
import { forTenant } from "../src/for-tenant";
import { JOB_LOST, jobOf } from "../src/report-jobs";
import { APPROVAL_EVENT, APPROVAL_UNREADABLE, APPROVER_NOT_ADMIN, ASKER_GONE, NOBODY_APPROVED, REPORT_FAILED } from "../src/sales-report-workflow";
import * as salesReports from "../src/sales-reports";
import { publishReport, rankPeriod, readMonth, recordReport, saveReport, stopReport, totalsOf, yearPeriod } from "../src/sales-reports";
import { tenantFromEnvelope, tenantRunId } from "../src/tenant";
import { routerFor } from "../src/tenant-router";
import { memberOf, userWithSampleData } from "./companies";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";

type Shown = {
  report_id: string;
  run_id: string;
  period: { from: string; to: string; months: number };
  stage: string;
  months_read: number;
  stopped_why: string | null;
  published_at: string | null;
  report: {
    totals: { orders: number; units: number; revenue: number; averageOrderValue: number };
    months: { month: string; orders: number; units: number; revenue: number }[];
    topProducts: Record<string, unknown>[];
    topCustomers: Record<string, unknown>[];
  } | null;
};
type Started = { report: Shown; started: boolean };
type Status = { reports: (Shown & { job: string })[] };
type Reports = Awaited<ReturnType<typeof introspectWorkflow>>;
type Run = Awaited<ReturnType<Reports["get"]>>[number];

type Caller = { accessToken: string };
const start = (user: Caller, year = 2026) => mcpClient(user.accessToken).callTool("start_sales_report", { year });
const status = (user: Caller, reportId?: string) => mcpClient(user.accessToken).callTool("get_report_status", reportId === undefined ? {} : { report_id: reportId });
const approve = (user: Caller, reportId: string) => mcpClient(user.accessToken).callTool("approve_report", { report_id: reportId });
const rowOf = async (orgId: string, reportId: string) =>
  (
    await sql(
      "select stage, months_read, approved_by, published_at is not null as published, stopped_why, summary is not null as has_summary from sales_reports where org_id = $1 and report_id = $2::uuid",
      [orgId, reportId],
    )
  )[0];
const makeMember = (user: { orgId: string; userId: string }) => env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(user.orgId, user.userId).run();
/** The approval event as approve_report sends it: the approver's own envelope. */
const approvalBy = (user: { orgId: string; userId: string }) => ({ type: APPROVAL_EVENT, payload: { envelope: { orgId: user.orgId, userId: user.userId, requestId: crypto.randomUUID() } } });

/**
 * Runs a test with every report run it starts caught, and forgets them afterwards. Each test lets its runs reach a
 * quiet point first (finished, or waiting for an approval): a run thrown away in the middle of a step would keep the
 * test database's one connection, and every other test would wait 20 seconds for it.
 */
async function withReports(work: (reports: Reports) => Promise<void>): Promise<void> {
  const reports = await introspectWorkflow(env.SALES_REPORTS);
  try {
    await work(reports);
  } finally {
    await reports.dispose();
  }
}

/** Starts a report through the tool, and gives back its id and its run. */
async function started(reports: Reports, user: Caller, year = 2026): Promise<{ reportId: string; run: Run; reply: ToolReply }> {
  const before = (await reports.get()).length;
  const reply = await start(user, year);
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  const runs = await reports.get();
  expect(runs.length).toBe(before + 1);
  return { reportId: dataOf<Started>(reply).report.report_id, run: runs[runs.length - 1] as Run, reply };
}

/** Waits until the report is made and waits for approval. (Locally a run that waits for an event still says "running".) */
const ready = (run: Run) => run.waitForStepResult({ name: "save the report" });

/** The company's year, added up by the database itself: what the report must say. */
async function yearInTheDatabase(orgId: string, year: number) {
  const range = [orgId, `${year}-01-01`, `${year + 1}-01-01`];
  const months = await sql(
    `select to_char(o.ordered_on, 'YYYY-MM') as month, count(distinct o.order_id)::int as orders, sum(i.quantity)::int as units,
            round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 as revenue
     from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
     where o.org_id = $1 and o.ordered_on >= $2::date and o.ordered_on < $3::date
     group by 1 order by 1`,
    range,
  );
  const products = await sql(
    `select p.name as product, round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 as revenue
     from order_items i join orders o on o.org_id = i.org_id and o.order_id = i.order_id join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and o.ordered_on >= $2::date and o.ordered_on < $3::date
     group by p.name order by revenue desc, product limit 3`,
    range,
  );
  return { months, products };
}

describe("starting a report", () => {
  it("records it and answers at once, with the id of its run, named after the company", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Start");
      const { reportId, reply, run } = await started(reports, admin);

      expect(dataOf<Started>(reply)).toMatchObject({ started: true, report: { period: { from: "2026-01", to: "2026-12", months: 12 }, stage: "starting", months_read: 0, report: null } });
      expect(textOf(reply)).toContain(`Started report ${reportId} of 2026.`);
      expect(textOf(reply)).toContain("Call get_report_status with this report_id");
      // The run's id: the company first, and the report's id. Cloudflare knows it by that name, and the tool gives it.
      const runId = tenantRunId({ orgId: admin.orgId }, "report", reportId);
      expect(runId).toBe(`org_${admin.orgId}_report_${reportId}`);
      expect(dataOf<Started>(reply).report.run_id).toBe(runId);
      expect(textOf(reply)).toContain(`Its Workflow run is ${runId}.`);
      expect(["queued", "running"]).toContain((await (await env.SALES_REPORTS.get(runId)).status()).status);
      await ready(run);
    });
  });

  it("starts nothing new when the same year is asked for again while its report is made or waits", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Twice");
      const { reportId, run } = await started(reports, admin);
      await ready(run);

      const again = await start(admin);
      expect(again.result.isError, textOf(again)).toBeFalsy();
      expect(dataOf<Started>(again)).toMatchObject({ started: false, report: { report_id: reportId, stage: "waiting-approval" } });
      expect(textOf(again)).toContain("The report of 2026 is being made already. Nothing new was started.");
      expect(await reports.get()).toHaveLength(1);
      // Another year is another report.
      const other = await started(reports, admin, 2025);
      expect(dataOf<Started>(other.reply)).toMatchObject({ started: true, report: { period: { from: "2025-01", months: 12 } } });
      await ready(other.run);
    });
  });

  it("takes a whole year, not a year to come, and nothing but the year", async () => {
    const admin = await userWithSampleData("Report Inputs");
    const refused = async (input: Record<string, unknown>, words: string) => {
      const reply = await mcpClient(admin.accessToken).callTool("start_sales_report", input);
      expect(reply.result.isError, JSON.stringify(input)).toBe(true);
      expect(textOf(reply)).toContain(words);
    };
    await refused({ year: new Date().getUTCFullYear() + 1 }, "year cannot be in the future.");
    await refused({ year: 1999 }, "year must be 2000 or later.");
    await refused({ year: 2025.5 }, "year must be a whole number");
    // It also takes a confirmation, for a year that is a large share of the plan's month (step 20).
    await refused({ year: 2026, org_id: "another" }, "start_sales_report does not take: org_id. It takes only: year, confirmation.");
  });

  it("closes a report whose job is gone, and starts a new one", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Lost Job");
      // A report that was being made, whose job is gone.
      const lost = crypto.randomUUID();
      await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage) values ($1, $2::uuid, '2026-01-01', 12, $3, 'reading')", [admin.orgId, lost, admin.userId]);

      const { reportId, run } = await started(reports, admin);
      expect(reportId).not.toBe(lost);
      expect(await rowOf(admin.orgId, lost)).toMatchObject({ stage: "failed", stopped_why: JOB_LOST });
      await ready(run);
    });
  });

  it("keeps a report recorded a moment ago whose job is still being started, and closes it once that has taken too long", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Being Started");
      // Another call recorded this report a moment ago, and is about to start its job: Cloudflare does not know it yet.
      const starting = crypto.randomUUID();
      await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by) values ($1, $2::uuid, '2026-01-01', 12, $3)", [admin.orgId, starting, admin.userId]);
      const again = await start(admin);
      expect(dataOf<Started>(again)).toMatchObject({ started: false, report: { report_id: starting, stage: "starting" } });
      expect(await reports.get()).toHaveLength(0);
      expect(await rowOf(admin.orgId, starting)).toMatchObject({ stage: "starting" });
      expect(textOf(await status(admin, starting))).toContain("Ask again in a little while to see more.");

      // Two minutes on, still no job: it was lost. Asking again closes it, and starts a new one.
      await sql("update sales_reports set created_at = now() - interval '2 minutes' where org_id = $1 and report_id = $2::uuid", [admin.orgId, starting]);
      const { reportId, run } = await started(reports, admin);
      expect(reportId).not.toBe(starting);
      expect(await rowOf(admin.orgId, starting)).toMatchObject({ stage: "failed", stopped_why: JOB_LOST });
      await ready(run);
    });
  });

  it("gives back the report that another call has just started, when both found the same lost one", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Closed Twice");
      const lost = crypto.randomUUID();
      await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage) values ($1, $2::uuid, '2026-01-01', 12, $3, 'reading')", [admin.orgId, lost, admin.userId]);
      // Another call gets there first: between this call's finding the lost report and closing it, the other call
      // closes it and records a report of its own.
      const theirs = crypto.randomUUID();
      const real = salesReports.stopReport;
      const stops = vi.spyOn(salesReports, "stopReport").mockImplementationOnce(async (db, orgId, reportId, how, why) => {
        await real(db, orgId, reportId, how, why);
        await db("insert into sales_reports (org_id, report_id, first_month, month_count, created_by) values ($1, $2::uuid, '2026-01-01', 12, $3)", [orgId, theirs, admin.userId]);
        return false;
      });
      try {
        const reply = await start(admin);
        expect(reply.result.isError, textOf(reply)).toBeFalsy();
        // That report is the year's report now: this call gives it back, and starts no second run for it.
        expect(dataOf<Started>(reply)).toMatchObject({ started: false, report: { report_id: theirs } });
        expect(await reports.get()).toHaveLength(0);
      } finally {
        stops.mockRestore();
      }
    });
  });
});

describe("the job that makes a report", () => {
  it("reads the year a month at a time, ranks it, saves it, and waits for an admin", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Figures");
      const { reportId, run } = await started(reports, admin);
      await ready(run);

      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "waiting-approval", months_read: 12, has_summary: true, published: false });
      const shown = await status(admin, reportId);
      const { report } = dataOf<Status>(shown).reports[0] as Shown;
      const truth = await yearInTheDatabase(admin.orgId, 2026);

      // Every month of the year, and each one's figures as the database adds them up.
      expect(report?.months.map((month) => month.month)).toEqual(Array.from({ length: 12 }, (_, index) => `2026-${String(index + 1).padStart(2, "0")}`));
      for (const month of truth.months) {
        expect(report?.months.find((shownMonth) => shownMonth.month === month.month), String(month.month)).toEqual(month);
      }
      // The year's totals are its months added up.
      expect(report?.totals.orders).toBe(truth.months.reduce((sum, month) => sum + Number(month.orders), 0));
      expect(report?.totals.units).toBe(truth.months.reduce((sum, month) => sum + Number(month.units), 0));
      expect(report?.totals.revenue).toBeCloseTo(truth.months.reduce((sum, month) => sum + Number(month.revenue), 0), 2);
      expect(report?.topProducts.slice(0, 3).map((row) => [row.product, row.revenue])).toEqual(truth.products.map((row) => [row.product, row.revenue]));
      expect(report?.topCustomers.length).toBeGreaterThan(0);

      const text = textOf(shown);
      expect(text).toContain("finished, and waiting for an admin to approve it with approve_report");
      expect(text).toContain(`In all: ${report?.totals.orders} orders`);
      expect(text).toContain(`Best products: ${String(truth.products[0]?.product)}`);
    });
  });

  it("tries a step that fails again, and goes on", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read 2026-03" }, new Error("connect ETIMEDOUT"), 2);
      });
      const admin = await userWithSampleData("Report Retry");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "waiting-approval", months_read: 12 });
    });
  });

  it("marks the report failed when a step keeps failing, and the year can be asked for again", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "rank the period" }, new Error("connect ETIMEDOUT"));
      });
      const admin = await userWithSampleData("Report Failed");
      const { reportId, run } = await started(reports, admin);
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "failed" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: REPORT_FAILED, has_summary: false });
      const shown = textOf(await status(admin, reportId));
      expect(shown).toContain(`failed. ${REPORT_FAILED}`);
      // A failed report is finished: asking for the year again starts a new one (which fails the same way here).
      const again = await started(reports, admin);
      expect(dataOf<Started>(again.reply)).toMatchObject({ started: true });
      await again.run.waitForStatus("complete");
    });
  });

  it("tries the note that a report failed again and again, until it lands", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "rank the period" }, new Error("connect ETIMEDOUT"));
        // Five failures in a row: more than a database step's three tries again.
        await m.mockStepError({ name: "note that the report failed" }, new Error("connect ETIMEDOUT"), 5);
      });
      const admin = await userWithSampleData("Report Note Retried");
      const { reportId, run } = await started(reports, admin);
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "failed" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: REPORT_FAILED });
    });
  });

  it("stops at the next month when its report was closed meanwhile, and reads nothing more", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Closed Meanwhile");
      const real = salesReports.readMonth;
      const reads = vi.spyOn(salesReports, "readMonth").mockImplementation(async (db, orgId, reportId, month, index) => {
        // Just before February is read, the report is closed, as start_sales_report closes the report of a lost job.
        if (orgId === admin.orgId && month === "2026-02") {
          await db("update sales_reports set stage = 'failed', stopped_why = $3, updated_at = now() where org_id = $1 and report_id = $2::uuid", [orgId, reportId, JOB_LOST]);
        }
        return real(db, orgId, reportId, month, index);
      });
      const ranks = vi.spyOn(salesReports, "rankPeriod");
      try {
        const { reportId, run } = await started(reports, admin);
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "failed" });
        expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: JOB_LOST, months_read: 1 });
        expect(reads.mock.calls.filter((call) => call[1] === admin.orgId).map((call) => call[3])).toEqual(["2026-01", "2026-02"]);
        expect(ranks.mock.calls.filter((call) => call[1] === admin.orgId)).toHaveLength(0);
      } finally {
        reads.mockRestore();
        ranks.mockRestore();
      }
    });
  });

  it("does not try again a step that fails from a fault in the server's own code", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Fault");
      const real = salesReports.readMonth;
      const reads = vi.spyOn(salesReports, "readMonth").mockImplementation(async (...args) => {
        if (args[1] === admin.orgId && args[3] === "2026-02") throw new ServerFault("A fault planted by the test.");
        return real(...args);
      });
      try {
        const { reportId, run } = await started(reports, admin);
        // Were February tried again, the job would still wait 10 seconds before its second try, and this would time out.
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "failed" });
        expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: REPORT_FAILED, months_read: 1 });
        expect(reads.mock.calls.filter((call) => call[1] === admin.orgId && call[3] === "2026-02")).toHaveLength(1);
      } finally {
        reads.mockRestore();
      }
    });
  });

  it("refuses a run that this server did not start, and acts on nothing", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Not Ours");
      const reportId = crypto.randomUUID();
      const envelope = { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() };
      // A role in the envelope, and a field too many: not the shape this server starts a run with.
      for (const params of [
        { envelope: { ...envelope, role: "admin" }, reportId, firstMonth: "2026-01", monthCount: 12 },
        { envelope, reportId, firstMonth: "2026-01", monthCount: 12, extra: true },
      ]) {
        await env.SALES_REPORTS.create({ id: tenantRunId(admin, "report", crypto.randomUUID()), params: params as never });
      }
      for (const run of await reports.get()) {
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "not-ours" });
      }
      expect(await sql("select count(*)::int as n from sales_reports where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
    });
  });

  it("logs one line when a report ends, with the company first, and no figure of the report", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Log");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      const log = vi.spyOn(console, "log");
      try {
        await approve(admin, reportId);
        await run.waitForStatus("complete");
        const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"report_done"'));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(new RegExp(`^\\{"event":"report_done","tenant":"org:${admin.orgId}","user":"${admin.userId}","report":"${reportId}"`));
        expect(lines[0]).toContain(`"outcome":"published","actor":"${admin.userId}","changed":true`);
        expect(lines[0]).not.toMatch(/revenue|Lahore|Cooking/);
      } finally {
        log.mockRestore();
      }
    });
  });
});

describe("the work of each step, run twice", () => {
  it("gives the same and leaves the report as one run would, as a retry needs", async () => {
    const admin = await userWithSampleData("Report Steps Twice");
    const tenant = await tenantFromEnvelope(env.DB, { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() }, routerFor(env));
    if (!tenant) throw new Error("The admin has no context.");
    const reportId = crypto.randomUUID();
    await forTenant(tenant, (db) => recordReport(db, tenant.orgId, tenant.userId, reportId, yearPeriod(2026)), "write");
    /** Runs the work of a step twice, as a retry would, and checks that the second time gives and leaves the same. */
    const twice = async <T>(work: (db: Database) => Promise<T>): Promise<T> => {
      const first = await forTenant(tenant, work, "write");
      const after = await rowOf(admin.orgId, reportId);
      expect(await forTenant(tenant, work, "write")).toEqual(first);
      expect(await rowOf(admin.orgId, reportId)).toEqual(after);
      return first;
    };

    const march = await twice((db) => readMonth(db, tenant.orgId, reportId, "2026-03", 2));
    expect(march).toMatchObject({ month: "2026-03" });
    expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "reading", months_read: 3 });
    // An earlier month, read again late, never moves the count back.
    await twice((db) => readMonth(db, tenant.orgId, reportId, "2026-01", 0));
    expect(await rowOf(admin.orgId, reportId)).toMatchObject({ months_read: 3 });

    const ranking = await twice((db) => rankPeriod(db, tenant.orgId, reportId, yearPeriod(2026)));
    expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "summing" });
    if (!march) throw new Error("March was not read.");
    const content = { totals: totalsOf([march]), months: [march], ...ranking };
    expect(await twice((db) => saveReport(db, tenant.orgId, reportId, content))).toBe("waiting-approval");

    // Publishing twice: the second time changes nothing, not even the time it was published.
    const publishedAt = async () => (await sql("select published_at::text as at from sales_reports where org_id = $1 and report_id = $2::uuid", [admin.orgId, reportId]))[0]?.at;
    expect(await forTenant(tenant, (db) => publishReport(db, tenant.orgId, reportId, tenant.userId), "write")).toEqual({ changed: true, stage: "published" });
    const at = await publishedAt();
    expect(await forTenant(tenant, (db) => publishReport(db, tenant.orgId, reportId, tenant.userId), "write")).toEqual({ changed: false, stage: "published" });
    expect(await publishedAt()).toBe(at);
    // And a note that it stopped, written late, changes nothing of a published report.
    expect(await forTenant(tenant, (db) => stopReport(db, tenant.orgId, reportId, "failed", "late"), "write")).toBe(false);
    expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "published", stopped_why: null, approved_by: admin.userId });
  });
});

describe("approval and publishing", () => {
  it("publishes the report once an admin approves it", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Approve");
      const { reportId, run } = await started(reports, admin);
      await ready(run);

      const approved = await approve(admin, reportId);
      expect(approved.result.isError, textOf(approved)).toBeFalsy();
      expect(dataOf<{ approved: boolean }>(approved).approved).toBe(true);
      expect(textOf(approved)).toContain(`Approved report ${reportId} of 2026. It is published in a moment`);
      expect(textOf(approved)).toContain("that you are still an admin and that the person who asked for it is still a member");
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "published" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "published", approved_by: admin.userId, published: true });
      expect(textOf(await status(admin, reportId))).toContain("approved and published at");
      // Approving it again changes nothing, and says why.
      const again = await approve(admin, reportId);
      expect(again.result.isError).toBe(true);
      expect(textOf(again)).toContain("It is published already.");
    });
  });

  it("lets a member ask for a report and follow it, but only an admin approve it", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Member");
      const member = await memberOf(admin, "Report Member");
      const { reportId, run } = await started(reports, member);
      await ready(run);
      expect(dataOf<Status>(await status(member, reportId)).reports[0]?.stage).toBe("waiting-approval");

      const refused = await approve(member, reportId);
      expect(refused.result.isError).toBe(true);
      expect(textOf(refused)).toContain("Not allowed (403 Forbidden): only an admin of your company can approve a report");
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "waiting-approval" });

      await approve(admin, reportId);
      await run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "published", approved_by: admin.userId });
    });
  });

  it("refuses to approve a report that is not finished yet, or stopped, or whose job has stopped", async () => {
    const admin = await userWithSampleData("Report Not Ready");
    const reading = crypto.randomUUID();
    const refusedOne = crypto.randomUUID();
    const orphan = crypto.randomUUID();
    await sql(
      `insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read, stopped_why, summary)
       values ($1, $2::uuid, '2024-01-01', 12, $3, 'reading', 4, null, null), ($1, $4::uuid, '2023-01-01', 12, $3, 'refused', 0, 'for the test', null),
              ($1, $5::uuid, '2022-01-01', 12, $3, 'waiting-approval', 12, null, '{}'::jsonb)`,
      [admin.orgId, reading, admin.userId, refusedOne, orphan],
    );

    const early = await approve(admin, reading);
    expect(textOf(early)).toContain("It is still being made: approve it once get_report_status says it waits for approval.");
    const stopped = await approve(admin, refusedOne);
    expect(textOf(stopped)).toContain("It stopped: for the test");
    expect(textOf(await approve(admin, crypto.randomUUID()))).toContain("Your company has no report");
    // Finished, but its job is gone: an approval would never be read, so none is sent, and the words say what to do.
    const orphaned = await approve(admin, orphan);
    expect(orphaned.result.isError).toBe(true);
    expect(textOf(orphaned)).toContain(`Report ${orphan} cannot be approved: the job that made it has stopped, so it would never be published. Ask for the report of 2022 again`);
    expect(await rowOf(admin.orgId, orphan)).toMatchObject({ stage: "waiting-approval" });
  });

  it("expires a report that nobody approves in time", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.forceEventTimeout({ name: "wait for an admin's approval" });
      });
      const admin = await userWithSampleData("Report Expired");
      const log = vi.spyOn(console, "log");
      try {
        const { reportId, run } = await started(reports, admin);
        await run.waitForStatus("complete");

        expect(await run.getOutput()).toEqual({ outcome: "expired" });
        expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "expired", stopped_why: NOBODY_APPROVED, has_summary: true, published: false });
        // Nobody's authority stands behind this note: the log names the bookkeeping identity, not the person.
        const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"report_done"') && line.includes(reportId));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('"outcome":"expired","actor":"report-bookkeeping","changed":true');
      } finally {
        log.mockRestore();
      }
    });
  });

  it("marks the report failed when publishing keeps failing, rather than leave it waiting for good", async () => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "publish the report" }, new Error("connect ETIMEDOUT"));
      });
      const admin = await userWithSampleData("Report Publish Fails");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      await approve(admin, reportId);
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "failed" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: REPORT_FAILED, published: false });
    });
  });

  it("marks the report failed, with that reason, when the approval cannot be read", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Bad Approval");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      // Not the shape approve_report sends: only someone with the Cloudflare account could send it.
      await run.modify(async (m) => {
        await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: admin.userId } });
      });
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "failed" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "failed", stopped_why: APPROVAL_UNREADABLE, published: false });
    });
  });
});

describe("the right to ask and to approve, as things stand when the job runs", () => {
  it("does not publish when the admin approves with approve_report, and is made a member before the job publishes", async () => {
    await withReports(async (reports) => {
      // The publishing step's first try fails, as it would when the database does not answer, so the job publishes
      // on its second try, 10 seconds later. The admin is made a member in between.
      await reports.modifyAll(async (m) => {
        await m.mockStepError({ name: "publish the report" }, new Error("connect ETIMEDOUT"), 1);
      });
      const admin = await userWithSampleData("Report Demoted After Approving");
      const asker = await memberOf(admin, "Report Demoted After Approving");
      const { reportId, run } = await started(reports, asker);
      await ready(run);

      const approved = await approve(admin, reportId);
      expect(approved.result.isError, textOf(approved)).toBeFalsy();
      await makeMember(admin);
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "refused" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "refused", stopped_why: APPROVER_NOT_ADMIN, published: false, approved_by: null });
    });
  }, 60_000);

  it("does not publish when the approval reaches the job only after the approver was made a member", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Demoted");
      const asker = await memberOf(admin, "Report Demoted");
      const { reportId, run } = await started(reports, asker);
      await ready(run);

      await makeMember(admin);
      await run.modify(async (m) => {
        await m.mockEvent(approvalBy(admin));
      });
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "refused" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "refused", stopped_why: APPROVER_NOT_ADMIN, published: false, approved_by: null });
    });
  });

  it("does not publish when the person who asked for it was removed before it was approved", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Asker Removed");
      const asker = await memberOf(admin, "Report Asker Removed");
      const { reportId, run } = await started(reports, asker);
      await ready(run);

      const removed = await mcpClient(admin.accessToken).callTool("remove_member", {
        email: String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(asker.userId).first<{ email: string }>())?.email),
      });
      expect(removed.result.isError, textOf(removed)).toBeFalsy();
      await approve(admin, reportId);
      await run.waitForStatus("complete");

      expect(await run.getOutput()).toEqual({ outcome: "refused" });
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "refused", stopped_why: ASKER_GONE, published: false });
    });
  });

  it.each([
    ["after March is read", "2026-03", 3, 0],
    ["after the last month is read, before the ranking", "2026-12", 12, 0],
    ["after the ranking, before saving", "ranked", 12, 1],
  ])("stops making the report at the next step when the person who asked for it is removed %s", async (_when, removedAfter, monthsRead, rankings) => {
    await withReports(async (reports) => {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
      });
      const admin = await userWithSampleData(`Report Removed ${removedAfter}`);
      // The role as the sign-in database gives it: a member until the moment of the test, then no longer a member.
      let removed = false;
      const realRole = companies.currentRole;
      const roles = vi.spyOn(companies, "currentRole").mockImplementation(async (...args) => (removed && args[1] === admin.orgId ? null : realRole(...args)));
      const realRead = salesReports.readMonth;
      const reads = vi.spyOn(salesReports, "readMonth").mockImplementation(async (...args) => {
        const read = await realRead(...args);
        if (args[1] === admin.orgId && args[3] === removedAfter) removed = true;
        return read;
      });
      const realRank = salesReports.rankPeriod;
      const ranks = vi.spyOn(salesReports, "rankPeriod").mockImplementation(async (...args) => {
        const ranked = await realRank(...args);
        if (args[1] === admin.orgId && removedAfter === "ranked") removed = true;
        return ranked;
      });
      try {
        const { reportId, run } = await started(reports, admin);
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "refused" });
        expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "refused", stopped_why: ASKER_GONE, has_summary: false, months_read: monthsRead });
        expect(ranks.mock.calls.filter((call) => call[1] === admin.orgId)).toHaveLength(rankings);
      } finally {
        roles.mockRestore();
        reads.mockRestore();
        ranks.mockRestore();
      }
    });
  });

  it("does not publish for an approver who is an admin of another company", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report Approver Elsewhere");
      const elsewhere = await userWithSampleData("Report Other Company");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      // An admin of ANOTHER company as the approver, in their own company's envelope or in this one's: neither is an
      // admin of this company, so nothing is published.
      await run.modify(async (m) => {
        await m.mockEvent(approvalBy(elsewhere));
      });
      await run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, reportId)).toMatchObject({ stage: "refused", stopped_why: APPROVER_NOT_ADMIN });

      const second = await started(reports, admin, 2025);
      await ready(second.run);
      await second.run.modify(async (m) => {
        await m.mockEvent(approvalBy({ orgId: admin.orgId, userId: elsewhere.userId }));
      });
      await second.run.waitForStatus("complete");
      expect(await rowOf(admin.orgId, second.reportId)).toMatchObject({ stage: "refused", stopped_why: APPROVER_NOT_ADMIN });
    });
  });
});

describe("the Workflow", () => {
  it("is the one in wrangler.jsonc, named after this step's Worker", async () => {
    // A Workflow's name is unique in the Cloudflare account, like a queue's: the next step's copy must not take this one over.
    const config = (await import("../wrangler.jsonc?raw")).default as string;
    const worker = /"name":\s*"([^"]+)"/.exec(config)?.[1];
    expect(worker).toBe("learn-mcp-step-20");
    expect(config).toContain(`"name": "${worker}-generate-sales-report",\n      "binding": "SALES_REPORTS",\n      "class_name": "GenerateSalesReport"`);
  });
});

describe("the name of a run", () => {
  it("is built only from a real company id, a kind of small letters and a UUID, in at most 100 characters", () => {
    const id = crypto.randomUUID();
    expect(tenantRunId({ orgId: "SomeCompany" }, "report", id)).toBe(`org_SomeCompany_report_${id}`);
    for (const [orgId, kind, reportId] of [
      ["", "report", id],
      ["a:b", "report", id],
      ["SomeCompany", "Report", id],
      ["SomeCompany", "report", "not-a-uuid"],
      ["x".repeat(64), "report", id],
    ] as const) {
      expect(() => tenantRunId({ orgId }, kind, reportId), `${orgId.slice(0, 10)} ${kind} ${reportId.slice(0, 10)}`).toThrow(ServerFault);
    }
  });
});

describe("the status of reports", () => {
  it("lists the company's newest reports in short, and says when a report's job has stopped", async () => {
    await withReports(async (reports) => {
      const admin = await userWithSampleData("Report List");
      expect(textOf(await status(admin))).toBe("Your company has no sales reports yet. generate_sales_report or start_sales_report starts one.");
      const { reportId, run } = await started(reports, admin);
      await ready(run);
      // The audit row of start_sales_report names the report it started (step 16).
      const audit = await mcpClient(admin.accessToken).callTool("list_audit_log", { action: "start_sales_report" });
      expect(dataOf<{ entries: { target: string | null }[] }>(audit).entries[0]?.target).toBe(`report ${reportId}`);
      const list = await status(admin);
      const listed = dataOf<Status>(list).reports;
      expect(listed.map((report) => report.report_id)).toEqual([reportId]);
      // In a list the full figures are left out; the words give the main ones.
      expect(listed[0]?.report).toBeNull();
      expect(textOf(list)).toContain("In all: ");
      expect(textOf(list)).toContain("Call get_report_status with one report_id to read all its figures.");

      // A report that says it is being made, whose job is gone.
      const lost = crypto.randomUUID();
      await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read) values ($1, $2::uuid, '2024-01-01', 12, $3, 'reading', 5)", [admin.orgId, lost, admin.userId]);
      const shown = await status(admin, lost);
      expect(dataOf<Status>(shown).reports[0]).toMatchObject({ stage: "reading", months_read: 5, job: "gone" });
      expect(textOf(shown)).toContain("Its job has stopped, so it will not get further. Ask for it again: that starts a new report.");
    });
  });

  it("calls a job gone only when Cloudflare has no such run, and unknown when it could not be asked", async () => {
    const failing = (message: string) => ({ get: async () => Promise.reject(new Error(message)) }) as unknown as Workflow;
    const runId = tenantRunId({ orgId: "SomeCompany" }, "report", crypto.randomUUID());
    expect(await jobOf(failing("instance.not_found"), runId, "org:test")).toBe("gone");
    expect(await jobOf(failing("Instance does not exist (instance.not_found)"), runId, "org:test")).toBe("gone");
    expect(await jobOf(failing("Too many requests"), runId, "org:test")).toBe("unknown");
    // And how the Workers runtime itself answers for a run that does not exist.
    expect(await jobOf(env.SALES_REPORTS, runId, "org:test")).toBe("gone");
  });
});

