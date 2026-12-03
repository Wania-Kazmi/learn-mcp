// Year-end sales reports, across companies.
//
// A report is made by a Workflow that runs later, with no request behind it.
// What keeps it inside one company is the tenant envelope it is started with,
// and what each step does with it: it looks the person up again, and reads
// and writes through forTenant, under row-level security, in the company's
// own database.
//
// Alpha is on the shared tables. Bravo is an enterprise company with a
// database of its own. Each has orders only it has.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { APPROVAL_EVENT, APPROVER_NOT_ADMIN } from "../../src/sales-report-workflow";
import { tenantRunId } from "../../src/tenant";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, sql, sqlAsServer } from "../../test/sales-db";
import { ALPHA_ONLY, BRAVO_ONLY, type User, sharedAndDedicated } from "./two-companies";

type Shown = { report_id: string; stage: string; report: { totals: { revenue: number; orders: number } } | null };
type Reports = Awaited<ReturnType<typeof introspectWorkflow>>;
type Run = Awaited<ReturnType<Reports["get"]>>[number];

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
});

const status = (user: User, reportId: string) => mcpClient(user.accessToken).callTool("get_report_status", { report_id: reportId });
/** The year's revenue and orders of one company, added up by its own database. */
async function yearIn(orgId: string, database?: typeof DEDICATED) {
  const row = (
    await sql(
      `select count(distinct o.order_id)::int as orders, coalesce(round(sum(i.quantity * i.unit_price)::numeric, 2), 0)::float8 as revenue
       from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and o.ordered_on >= '2026-01-01' and o.ordered_on < '2027-01-01'`,
      [orgId],
      database,
    )
  )[0];
  return { orders: Number(row?.orders), revenue: Number(row?.revenue) };
}
const reportsIn = (orgId: string, database?: typeof DEDICATED) => sql("select report_id::text as report_id, stage from sales_reports where org_id = $1 order by created_at", [orgId], database);

async function withReports(work: (reports: Reports) => Promise<void>): Promise<void> {
  const reports = await introspectWorkflow(env.SALES_REPORTS);
  try {
    await work(reports);
  } finally {
    await reports.dispose();
  }
}

/**
 * Starts a report of a year for a company, and waits until it is made. Each test takes a year of its own: a report
 * still waiting from an earlier test would be given back, and nothing new started.
 */
async function madeReport(reports: Reports, user: User, year: number): Promise<{ reportId: string; run: Run }> {
  const before = (await reports.get()).length;
  const begun = await mcpClient(user.accessToken).callTool("start_sales_report", { year });
  expect(begun.result.isError, textOf(begun)).toBeFalsy();
  const runs = await reports.get();
  expect(runs.length).toBe(before + 1);
  const run = runs[runs.length - 1] as Run;
  await run.waitForStepResult({ name: "save the report" });
  return { reportId: dataOf<{ report: { report_id: string } }>(begun).report.report_id, run };
}

describe("a report is made of its own company's orders, in its own database", () => {
  it("adds up each company's own year, and keeps each report where the company's data lives", async () => {
    await withReports(async (reports) => {
      const alphas = await madeReport(reports, alpha, 2026);
      // One ordinary call first, so that the router has looked up where Bravo's data lives: that table is in the
      // shared database, and reading it is the router's own business. Then Bravo's report, start to finish, opens
      // Bravo's own database and no other.
      await mcpClient(bravo.accessToken).callTool("get_report_status", {});
      const openedBefore = opened.length;
      const bravos = await madeReport(reports, bravo, 2026);
      expect(new Set(opened.slice(openedBefore))).toEqual(new Set([DEDICATED]));

      const alphaShown = await status(alpha, alphas.reportId);
      const bravoShown = await status(bravo, bravos.reportId);
      const alphaReport = (dataOf<{ reports: Shown[] }>(alphaShown).reports[0] as Shown).report;
      const bravoReport = (dataOf<{ reports: Shown[] }>(bravoShown).reports[0] as Shown).report;
      expect(alphaReport?.totals).toMatchObject(await yearIn(alpha.orgId));
      expect(bravoReport?.totals).toMatchObject(await yearIn(bravo.orgId, DEDICATED));
      // Nothing of the other company in either.
      expect(JSON.stringify(alphaShown.result)).not.toMatch(BRAVO_ONLY);
      expect(JSON.stringify(bravoShown.result)).not.toMatch(ALPHA_ONLY);

      // Each report is in its company's own database, and in no other.
      expect((await reportsIn(alpha.orgId)).map((row) => row.report_id)).toContain(alphas.reportId);
      expect(await reportsIn(alpha.orgId, DEDICATED)).toEqual([]);
      expect((await reportsIn(bravo.orgId, DEDICATED)).map((row) => row.report_id)).toContain(bravos.reportId);
      expect(await reportsIn(bravo.orgId)).toEqual([]);
    });
  });
});

describe("another company's report", () => {
  it("cannot be seen or approved, in the same words as a report nobody has", async () => {
    await withReports(async (reports) => {
      const bravos = await madeReport(reports, bravo, 2025);
      const nobodys = crypto.randomUUID();
      for (const tool of ["get_report_status", "approve_report"]) {
        const theirs = await mcpClient(alpha.accessToken).callTool(tool, { report_id: bravos.reportId });
        const none = await mcpClient(alpha.accessToken).callTool(tool, { report_id: nobodys });
        expect(theirs.result.isError, tool).toBe(true);
        expect(textOf(theirs).split(bravos.reportId).join("<id>"), tool).toBe(textOf(none).split(nobodys).join("<id>"));
        expect(JSON.stringify(theirs.result), tool).not.toMatch(BRAVO_ONLY);
      }
      // Bravo's report still waits for Bravo's admin.
      expect((await reportsIn(bravo.orgId, DEDICATED)).find((row) => row.report_id === bravos.reportId)).toMatchObject({ stage: "waiting-approval" });
      // The name of a run is built from the caller's company: for Alpha, Bravo's report names a run that does not exist.
      await expect(env.SALES_REPORTS.get(tenantRunId(alpha, "report", bravos.reportId))).rejects.toThrow();
    });
  });

  it("is not touched by a run whose envelope names one company and whose report is the other's", async () => {
    await withReports(async (reports) => {
      const bravos = await madeReport(reports, bravo, 2024);
      const before = await sql("select stage, summary::text as summary, months_read from sales_reports where org_id = $1 and report_id = $2::uuid", [bravo.orgId, bravos.reportId], DEDICATED);

      // A run made by hand: Alpha's envelope, Bravo's report.
      await env.SALES_REPORTS.create({
        id: tenantRunId(alpha, "report", crypto.randomUUID()),
        params: { envelope: { orgId: alpha.orgId, userId: alpha.userId, requestId: crypto.randomUUID() }, reportId: bravos.reportId, firstMonth: "2026-01", monthCount: 12 },
      });
      const runs = await reports.get();
      const handMade = runs[runs.length - 1] as Run;
      await handMade.waitForStatus("complete");
      // In Alpha's company there is no such report: the run stops at its first step, having read and written nothing.
      expect(await handMade.getOutput()).toEqual({ outcome: "not-found" });

      expect(await sql("select stage, summary::text as summary, months_read from sales_reports where org_id = $1 and report_id = $2::uuid", [bravo.orgId, bravos.reportId], DEDICATED)).toEqual(before);
      expect(await sql("select count(*)::int as n from sales_reports where report_id = $1::uuid", [bravos.reportId])).toEqual([{ n: 0 }]);
    });
  });

  it("is kept apart by row-level security alone", async () => {
    const everyReport = "select org_id from sales_reports";
    const alphas = await sqlAsServer(alpha.orgId, everyReport);
    expect(alphas.every((row) => row.org_id === alpha.orgId)).toBe(true);
    expect(await sqlAsServer(null, everyReport)).toEqual([]);
    const bravos = await sqlAsServer(bravo.orgId, everyReport, [], DEDICATED);
    expect(bravos.every((row) => row.org_id === bravo.orgId)).toBe(true);
  });
});

describe("authority at run time, in the enterprise company's own database", () => {
  it("does not publish when the approver is made a member between approval and publishing", async () => {
    await withReports(async (reports) => {
      const bravos = await madeReport(reports, bravo, 2023);
      await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(bravo.orgId, bravo.userId).run();
      try {
        await bravos.run.modify(async (m) => {
          await m.mockEvent({ type: APPROVAL_EVENT, payload: { envelope: { orgId: bravo.orgId, userId: bravo.userId, requestId: crypto.randomUUID() } } });
        });
        await bravos.run.waitForStatus("complete");
        expect(await bravos.run.getOutput()).toEqual({ outcome: "refused" });
        expect(
          (await sql("select stage, stopped_why, published_at from sales_reports where org_id = $1 and report_id = $2::uuid", [bravo.orgId, bravos.reportId], DEDICATED))[0],
        ).toEqual({ stage: "refused", stopped_why: APPROVER_NOT_ADMIN, published_at: null });
      } finally {
        // Bravo's admin is shared by the tests of this file.
        await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(bravo.orgId, bravo.userId).run();
      }
    });
  });
});
