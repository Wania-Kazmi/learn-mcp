// Year-end sales reports in the sales database: the report itself, and what
// the steps of its Workflow read and write.
//
// The table is made by db/migrations/0019_sales_reports.sql. Every query here
// names the caller's company as $1, and runs inside forTenant, under
// row-level security, as every query of this server does.
//
// THE NUMBERS. A month's totals come from the same query as get_sales_summary
// (TOTALS_SQL), and the year's best products and customers from the same
// questions as answer_business_question. So a report never disagrees with
// what the other tools say about the same days.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { Cell } from "./results";
import { TOTALS_SQL, summarize } from "./summary";

/** Where a report can be, in order. See the migration for what each stage means. */
export const REPORT_STAGES = ["starting", "reading", "summing", "waiting-approval", "published", "refused", "expired", "failed"] as const;
export type ReportStage = (typeof REPORT_STAGES)[number];
/** The stages of a report that is still being made. */
export const BEING_MADE_STAGES: readonly ReportStage[] = ["starting", "reading", "summing"];
/** The stages of a report that is still being made, or still waits for an admin. */
export const UNFINISHED_STAGES: readonly ReportStage[] = [...BEING_MADE_STAGES, "waiting-approval"];
/** How a report can stop before it is published. */
export type StopStage = "refused" | "expired" | "failed";

/** The best products and customers that a report lists. */
export const RANKED = 10;

/** One month of the year, added up. */
export type MonthTotals = { month: string; orders: number; units: number; revenue: number };

/** The year's best products and customers. */
export type YearRanking = {
  topProducts: Record<string, Cell>[];
  otherProducts: { groups: number; revenue: number };
  topCustomers: Record<string, Cell>[];
  otherCustomers: { groups: number; revenue: number };
};

/** The year's totals. */
export type YearTotals = { orders: number; units: number; revenue: number; averageOrderValue: number };

/** The finished report, as it is saved and shown. */
export type ReportContent = YearRanking & { year: number; totals: YearTotals; months: MonthTotals[] };

/** A report, as the tools show it. */
export type ReportSummary = {
  report_id: string;
  year: number;
  stage: ReportStage;
  months_read: number;
  stopped_why: string | null;
  started_at: string;
  published_at: string | null;
  /** The finished report, from the moment it waits for approval. */
  report: ReportContent | null;
};

// ---------------------------------------------------------------------------
// The queries
// ---------------------------------------------------------------------------

const UNFINISHED_LIST = UNFINISHED_STAGES.map((stage) => `'${stage}'`).join(", ");

/** Records a report, unless the company has an unfinished one of that year: then nothing is written, and no row comes back. */
export const INSERT_REPORT_SQL = `
  insert into sales_reports (org_id, report_id, year, created_by)
  values ($1, $2::uuid, $3, $4)
  on conflict do nothing
  returning report_id::text as report_id`;

/** The company's unfinished report of a year. */
export const UNFINISHED_REPORT_SQL = `
  select report_id::text as report_id
  from sales_reports
  where org_id = $1 and year = $2 and stage in (${UNFINISHED_LIST})`;

/** A month was read: the report is reading, and has read at least that many months. No row comes back when the report is not being made. */
export const MONTH_READ_SQL = `
  update sales_reports
     set stage = 'reading', months_read = greatest(months_read, $3), updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in ('starting', 'reading')
  returning report_id`;

/** Every month was read: the report ranks the products and customers. */
export const SUMMING_SQL = `
  update sales_reports
     set stage = 'summing', updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in ('starting', 'reading')`;

/** The report is finished, and waits for an admin. */
export const SAVE_REPORT_SQL = `
  update sales_reports
     set summary = $3::jsonb, stage = 'waiting-approval', updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in ('starting', 'reading', 'summing')`;

/** Publishes a report that waits for approval, as approved by $3. */
export const PUBLISH_SQL = `
  update sales_reports
     set stage = 'published', approved_by = $3, published_at = now(), updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage = 'waiting-approval'
  returning report_id`;

/** Stops a report that is not finished: $3 is "refused", "expired" or "failed", and $4 says why. */
export const STOP_REPORT_SQL = `
  update sales_reports
     set stage = $3, stopped_why = $4, updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in (${UNFINISHED_LIST})
  returning report_id`;

const REPORT_COLUMNS = `
         report_id::text as report_id,
         year,
         stage,
         months_read,
         stopped_why,
         to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
         to_char(published_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as published_at,
         summary::text as summary`;

/** One report of the company. */
export const REPORT_SQL = `
  select ${REPORT_COLUMNS}
  from sales_reports
  where org_id = $1 and report_id = $2::uuid`;

/** The company's newest reports. */
export const REPORTS_SQL = `
  select ${REPORT_COLUMNS}
  from sales_reports
  where org_id = $1
  order by created_at desc, report_id
  limit $2`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const REPORT_QUERIES = {
  INSERT_REPORT_SQL,
  UNFINISHED_REPORT_SQL,
  MONTH_READ_SQL,
  SUMMING_SQL,
  SAVE_REPORT_SQL,
  PUBLISH_SQL,
  STOP_REPORT_SQL,
  REPORT_SQL,
  REPORTS_SQL,
};

// ---------------------------------------------------------------------------
// Recording a report, and reading it back
// ---------------------------------------------------------------------------

/** The twelve months of a year, as YYYY-MM. */
export const monthsOf = (year: number): string[] => Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);

/** The first day of a month, and the first day of the next: the dates a query of that month takes. */
export function monthRange(month: string): { from: string; to: string } {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return { from: `${month}-01`, to: number === 12 ? `${year + 1}-01-01` : `${year}-${String(number + 1).padStart(2, "0")}-01` };
}

function summaryOf(row: Record<string, Cell>): ReportSummary {
  return {
    report_id: String(row.report_id),
    year: Number(row.year),
    stage: String(row.stage) as ReportStage,
    months_read: Number(row.months_read),
    stopped_why: row.stopped_why === null ? null : String(row.stopped_why),
    started_at: String(row.started_at),
    published_at: row.published_at === null ? null : String(row.published_at),
    // Kept as JSON in the database, and read back as text: a row of this server holds text and numbers only.
    report: row.summary === null ? null : (JSON.parse(String(row.summary)) as ReportContent),
  };
}

/**
 * Records a report of a year for the caller, or finds the company's
 * unfinished one of that year. Must run in a write transaction.
 */
export async function recordReport(
  db: Database,
  orgId: string,
  userId: string,
  reportId: string,
  year: number,
): Promise<{ how: "new" | "under-way"; summary: ReportSummary }> {
  const inserted = (await db(INSERT_REPORT_SQL, [orgId, reportId, year, userId])).rows[0];
  const id = inserted ? String(inserted.report_id) : String((await db(UNFINISHED_REPORT_SQL, [orgId, year])).rows[0]?.report_id ?? "");
  if (!id) throw new ServerFault("A report was neither recorded nor found.");
  const summary = await reportOf(db, orgId, id);
  if (!summary) throw new ServerFault("A report that was just recorded could not be read.");
  return { how: inserted ? "new" : "under-way", summary };
}

/** One report of the company, or null. */
export async function reportOf(db: Database, orgId: string, reportId: string): Promise<ReportSummary | null> {
  const row = (await db(REPORT_SQL, [orgId, reportId])).rows[0];
  return row ? summaryOf(row) : null;
}

/** The company's newest reports. */
export async function reportsOf(db: Database, orgId: string, most: number): Promise<ReportSummary[]> {
  return (await db(REPORTS_SQL, [orgId, most])).rows.map(summaryOf);
}

/** Stops a report that is not finished, with the reason. Says whether it did. Must run in a write transaction. */
export async function stopReport(db: Database, orgId: string, reportId: string, how: StopStage, why: string): Promise<boolean> {
  return (await db(STOP_REPORT_SQL, [orgId, reportId, how, why.slice(0, 300)])).rows.length > 0;
}

/** The stage a report is at, or null when the company has no such report. */
export async function stageOf(db: Database, orgId: string, reportId: string): Promise<ReportStage | null> {
  return (await reportOf(db, orgId, reportId))?.stage ?? null;
}

// ---------------------------------------------------------------------------
// What the steps of the Workflow do in the database
// ---------------------------------------------------------------------------

const money = (amount: number): number => Math.round(amount * 100) / 100;

/**
 * Adds up one month, and notes that it was read. Must run in a write
 * transaction. Safe to run twice. Returns null when the report is not being
 * made any more (it was stopped): then nothing more is read for it.
 */
export async function readMonth(db: Database, orgId: string, reportId: string, month: string): Promise<MonthTotals | null> {
  // greatest(): a month read again, after a retry, never moves the count back.
  if ((await db(MONTH_READ_SQL, [orgId, reportId, Number(month.slice(5))])).rows.length === 0) return null;
  const { from, to } = monthRange(month);
  const totals = (await db(TOTALS_SQL, [orgId, from, to])).rows[0];
  return { month, orders: Number(totals?.orders ?? 0), units: Number(totals?.units ?? 0), revenue: money(Number(totals?.revenue ?? 0)) };
}

/** The year's totals: the twelve months added up, so that the report's totals always agree with its months. */
export function totalsOf(months: MonthTotals[]): YearTotals {
  const orders = months.reduce((sum, month) => sum + month.orders, 0);
  const revenue = money(months.reduce((sum, month) => sum + month.revenue, 0));
  return { orders, units: months.reduce((sum, month) => sum + month.units, 0), revenue, averageOrderValue: orders > 0 ? money(revenue / orders) : 0 };
}

/** Ranks the year's products and customers. Must run in a write transaction. Safe to run twice. */
export async function rankYear(db: Database, orgId: string, reportId: string, year: number): Promise<YearRanking> {
  await db(SUMMING_SQL, [orgId, reportId]);
  const range = { from: `${year}-01-01`, to: `${year + 1}-01-01` };
  const products = await summarize(db, orgId, "product", range, RANKED);
  const customers = await summarize(db, orgId, "customer", range, RANKED);
  return {
    topProducts: products.groups.rows,
    otherProducts: products.notShown,
    topCustomers: customers.groups.rows,
    otherCustomers: customers.notShown,
  };
}

/**
 * Saves the finished report, which then waits for an admin. Must run in a
 * write transaction. Safe to run twice: a report that is saved already is
 * left as it is. Says where the report is afterwards.
 */
export async function saveReport(db: Database, orgId: string, reportId: string, content: ReportContent): Promise<ReportStage | null> {
  await db(SAVE_REPORT_SQL, [orgId, reportId, JSON.stringify(content)]);
  return stageOf(db, orgId, reportId);
}

/**
 * Publishes a report that waits for approval. Must run in a write
 * transaction. Safe to run twice: a report that is published already stays
 * as it was. Says whether this call published it, and where the report is
 * afterwards.
 */
export async function publishReport(db: Database, orgId: string, reportId: string, approverId: string): Promise<{ changed: boolean; stage: ReportStage | null }> {
  const changed = (await db(PUBLISH_SQL, [orgId, reportId, approverId])).rows.length > 0;
  return { changed, stage: await stageOf(db, orgId, reportId) };
}
