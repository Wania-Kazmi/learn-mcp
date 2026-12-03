// Sales reports in the sales database: the report itself, and what the steps
// of its Workflow read and write.
//
// The table is made by db/migrations/0019_sales_reports.sql, and from step 14
// a report covers a run of whole months: from first_month, for month_count
// months (db/migrations/0020_report_periods.sql). Every query here names the
// caller's company as $1, and runs inside forTenant, under row-level
// security, as every query of this server does.
//
// THE NUMBERS. A month's totals come from the same query as get_sales_summary
// (TOTALS_SQL), and the period's best products and customers from the same
// questions as answer_business_question. So a report never disagrees with
// what the other tools say about the same days.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { Cell } from "./results";
import { TOTALS_SQL, summarize } from "./summary";

/** Where a report can be, in order. See the migrations for what each stage means. */
export const REPORT_STAGES = ["starting", "confirming", "reading", "summing", "waiting-approval", "published", "refused", "expired", "failed", "cancelled"] as const;
export type ReportStage = (typeof REPORT_STAGES)[number];
/** The stages of a report that is still being made, including waiting for the person who asked for it to confirm it. */
export const BEING_MADE_STAGES: readonly ReportStage[] = ["starting", "confirming", "reading", "summing"];
/** The stages of a report that is still being made, or still waits for an admin. */
export const UNFINISHED_STAGES: readonly ReportStage[] = [...BEING_MADE_STAGES, "waiting-approval"];
/** How a report can stop before it is published. */
export type StopStage = "refused" | "expired" | "failed" | "cancelled";

/** The longest period a report covers, in months. */
export const MOST_MONTHS = 24;
/** A report of more months than this waits for the person who asked for it to confirm it. */
export const CONFIRM_ABOVE_MONTHS = 12;
/** The best products and customers that a report lists. */
export const RANKED = 10;
/**
 * The most reports a company may ask for in a day. Every report is a
 * Workflow run of up to about 30 steps, and the Free plan allows 3,000 steps
 * a day for the whole Cloudflare account, every company together: so one
 * company, or one runaway loop, can use at most half of them. Limits that fit
 * each company's plan come with billing (step 20).
 */
export const MOST_REPORTS_A_DAY = 50;

/** A run of whole months: the first one, as YYYY-MM, and how many. */
export type Period = { firstMonth: string; monthCount: number };

/** One month of the period, added up. */
export type MonthTotals = { month: string; orders: number; units: number; revenue: number };

/** The period's best products and customers. */
export type PeriodRanking = {
  topProducts: Record<string, Cell>[];
  otherProducts: { groups: number; revenue: number };
  topCustomers: Record<string, Cell>[];
  otherCustomers: { groups: number; revenue: number };
};

/** The period's totals. */
export type Totals = { orders: number; units: number; revenue: number; averageOrderValue: number };

/** The finished report, as it is saved and shown. Its period is in the report's row. */
export type ReportContent = PeriodRanking & { totals: Totals; months: MonthTotals[] };

/** A report, as the tools show it. */
export type ReportSummary = {
  report_id: string;
  /** The months it covers: the first, the last, and how many. */
  period: { from: string; to: string; months: number };
  stage: ReportStage;
  months_read: number;
  stopped_why: string | null;
  started_at: string;
  updated_at: string;
  published_at: string | null;
  /** The finished report, from the moment it waits for approval. */
  report: ReportContent | null;
};

/** A report, with who asked for it: for the server's own checks, and never shown. */
export type ReportRow = ReportSummary & { created_by: string };

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

/** YYYY-MM, a month of the year 2000 or later. */
export const MONTH = /^(20\d\d|2100)-(0[1-9]|1[0-2])$/;

/** The months of a period, as YYYY-MM, in order. */
export function monthsOf(period: Period): string[] {
  const [year, month] = period.firstMonth.split("-").map(Number) as [number, number];
  return Array.from({ length: period.monthCount }, (_, index) => {
    const at = month - 1 + index;
    return `${year + Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
  });
}

/** The number of months from one month to another, both included. */
export function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number) as [number, number];
  const [toYear, toMonth] = to.split("-").map(Number) as [number, number];
  return (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1;
}

/** A calendar year, as a period: January to December. */
export const yearPeriod = (year: number): Period => ({ firstMonth: `${year}-01`, monthCount: 12 });

/** A period, in words: "2026" for a calendar year, otherwise "2025-07 to 2026-12". */
export function periodWords(period: ReportSummary["period"]): string {
  return period.months === 12 && period.from.endsWith("-01") ? period.from.slice(0, 4) : `${period.from} to ${period.to}`;
}

/** The first day of a month, and the first day of the next: the dates a query of that month takes. */
export function monthRange(month: string): { from: string; to: string } {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return { from: `${month}-01`, to: number === 12 ? `${year + 1}-01-01` : `${year}-${String(number + 1).padStart(2, "0")}-01` };
}

/** The first day of a period, and the first day after it. */
export function periodRange(period: Period): { from: string; to: string } {
  const months = monthsOf(period);
  return { from: monthRange(months[0] as string).from, to: monthRange(months[months.length - 1] as string).to };
}

// ---------------------------------------------------------------------------
// The queries
// ---------------------------------------------------------------------------

const UNFINISHED_LIST = UNFINISHED_STAGES.map((stage) => `'${stage}'`).join(", ");

/** Records a report, unless the company has an unfinished one of that period: then nothing is written, and no row comes back. */
export const INSERT_REPORT_SQL = `
  insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage)
  values ($1, $2::uuid, $3::date, $4, $5, $6)
  on conflict do nothing
  returning report_id::text as report_id`;

/** How many reports the company asked for in the last day. */
export const REPORTS_TODAY_SQL = `
  select count(*)::int as reports
  from sales_reports
  where org_id = $1 and created_at > now() - interval '1 day'`;

/** The company's unfinished report of a period. */
export const UNFINISHED_REPORT_SQL = `
  select report_id::text as report_id
  from sales_reports
  where org_id = $1 and first_month = $2::date and month_count = $3 and stage in (${UNFINISHED_LIST})`;

/** The number of the company's orders in a period: what a report of it would read. */
export const ORDERS_IN_PERIOD_SQL = `
  select count(*)::int as orders
  from orders
  where org_id = $1 and ordered_on >= $2::date and ordered_on < $3::date`;

/** The person who asked confirmed a long report: it may be made now. No row comes back when it was not waiting for them. */
export const CONFIRMED_SQL = `
  update sales_reports
     set stage = 'starting', updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage = 'confirming'
  returning report_id`;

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

/**
 * Cancels a report that is still being made, and only such a report: one that
 * was made a moment ago stays as it is. No row comes back when nothing was
 * cancelled. $3 says why.
 */
export const CANCEL_REPORT_SQL = `
  update sales_reports
     set stage = 'cancelled', stopped_why = $3, updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in ('starting', 'confirming', 'reading', 'summing')
  returning report_id`;

/** Cancels every report that waits for one person to confirm it ($2), with the reason ($3). */
export const CANCEL_WAITING_FOR_SQL = `
  update sales_reports
     set stage = 'cancelled', stopped_why = $3, updated_at = now()
   where org_id = $1 and created_by = $2 and stage = 'confirming'
  returning report_id::text as report_id`;

/** Stops a report that is not finished: $3 is "refused", "expired", "failed" or "cancelled", and $4 says why. */
export const STOP_REPORT_SQL = `
  update sales_reports
     set stage = $3, stopped_why = $4, updated_at = now()
   where org_id = $1 and report_id = $2::uuid and stage in (${UNFINISHED_LIST})
  returning report_id`;

const REPORT_COLUMNS = `
         report_id::text as report_id,
         to_char(first_month, 'YYYY-MM') as first_month,
         month_count,
         stage,
         months_read,
         created_by,
         stopped_why,
         to_char(created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
         to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at,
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
  REPORTS_TODAY_SQL,
  UNFINISHED_REPORT_SQL,
  ORDERS_IN_PERIOD_SQL,
  CONFIRMED_SQL,
  MONTH_READ_SQL,
  SUMMING_SQL,
  SAVE_REPORT_SQL,
  PUBLISH_SQL,
  CANCEL_REPORT_SQL,
  CANCEL_WAITING_FOR_SQL,
  STOP_REPORT_SQL,
  REPORT_SQL,
  REPORTS_SQL,
};

// ---------------------------------------------------------------------------
// Recording a report, and reading it back
// ---------------------------------------------------------------------------

function rowOf(row: Record<string, Cell>): ReportRow {
  const from = String(row.first_month);
  const months = Number(row.month_count);
  return {
    report_id: String(row.report_id),
    period: { from, to: monthsOf({ firstMonth: from, monthCount: months }).at(-1) as string, months },
    stage: String(row.stage) as ReportStage,
    months_read: Number(row.months_read),
    created_by: String(row.created_by),
    stopped_why: row.stopped_why === null ? null : String(row.stopped_why),
    started_at: String(row.started_at),
    updated_at: String(row.updated_at),
    published_at: row.published_at === null ? null : String(row.published_at),
    // Kept as JSON in the database, and read back as text: a row of this server holds text and numbers only.
    report: row.summary === null ? null : (JSON.parse(String(row.summary)) as ReportContent),
  };
}

/** A report as the tools show it: without who asked for it. */
export function summaryOf(row: ReportRow): ReportSummary {
  const { created_by: _askedBy, ...summary } = row;
  return summary;
}

/**
 * Records a report of a period for the caller, or finds the company's
 * unfinished one of that period. A report of more than CONFIRM_ABOVE_MONTHS
 * months starts by waiting for the caller to confirm it. A company that asked
 * for MOST_REPORTS_A_DAY reports in the last day gets no new one. Must run
 * in a write transaction.
 */
export async function recordReport(
  db: Database,
  orgId: string,
  userId: string,
  reportId: string,
  period: Period,
): Promise<{ how: "new" | "under-way"; row: ReportRow } | { how: "too-many" }> {
  const first = `${period.firstMonth}-01`;
  const found = async (id: string) => {
    const row = await reportOf(db, orgId, id);
    if (!row) throw new ServerFault("A report that was just recorded or found could not be read.");
    return row;
  };
  // The period's report under way already is given back, whatever the day's count.
  const underWay = (await db(UNFINISHED_REPORT_SQL, [orgId, first, period.monthCount])).rows[0];
  if (underWay) return { how: "under-way", row: await found(String(underWay.report_id)) };
  if (Number((await db(REPORTS_TODAY_SQL, [orgId])).rows[0]?.reports ?? 0) >= MOST_REPORTS_A_DAY) return { how: "too-many" };

  const stage: ReportStage = period.monthCount > CONFIRM_ABOVE_MONTHS ? "confirming" : "starting";
  const inserted = (await db(INSERT_REPORT_SQL, [orgId, reportId, first, period.monthCount, userId, stage])).rows[0];
  if (inserted) return { how: "new", row: await found(String(inserted.report_id)) };
  // Another call recorded the period's report a moment ago: that one is the period's report.
  const theirs = (await db(UNFINISHED_REPORT_SQL, [orgId, first, period.monthCount])).rows[0];
  if (!theirs) throw new ServerFault("A report was neither recorded nor found.");
  return { how: "under-way", row: await found(String(theirs.report_id)) };
}

/** One report of the company, or null. */
export async function reportOf(db: Database, orgId: string, reportId: string): Promise<ReportRow | null> {
  const row = (await db(REPORT_SQL, [orgId, reportId])).rows[0];
  return row ? rowOf(row) : null;
}

/** The company's newest reports. */
export async function reportsOf(db: Database, orgId: string, most: number): Promise<ReportRow[]> {
  return (await db(REPORTS_SQL, [orgId, most])).rows.map(rowOf);
}

/** How many of the company's orders a report of the period would read. */
export async function ordersIn(db: Database, orgId: string, period: Period): Promise<number> {
  const { from, to } = periodRange(period);
  return Number((await db(ORDERS_IN_PERIOD_SQL, [orgId, from, to])).rows[0]?.orders ?? 0);
}

/** Cancels a report that is still being made, with the reason. Says whether it did. Must run in a write transaction. */
export async function cancelReport(db: Database, orgId: string, reportId: string, why: string): Promise<boolean> {
  return (await db(CANCEL_REPORT_SQL, [orgId, reportId, why.slice(0, 300)])).rows.length > 0;
}

/** Cancels every report that waits for one person to confirm it, with the reason. Returns their ids. Must run in a write transaction. */
export async function cancelReportsWaitingFor(db: Database, orgId: string, userId: string, why: string): Promise<string[]> {
  return (await db(CANCEL_WAITING_FOR_SQL, [orgId, userId, why.slice(0, 300)])).rows.map((row) => String(row.report_id));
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

/** The report was confirmed: it may be made now. Says where the report is afterwards. Must run in a write transaction. Safe to run twice. */
export async function confirmReport(db: Database, orgId: string, reportId: string): Promise<ReportStage | null> {
  await db(CONFIRMED_SQL, [orgId, reportId]);
  return stageOf(db, orgId, reportId);
}

/**
 * Adds up one month, and notes that it was read. Must run in a write
 * transaction. Safe to run twice. Returns null when the report is not being
 * made any more (it was stopped): then nothing more is read for it.
 */
export async function readMonth(db: Database, orgId: string, reportId: string, month: string, index: number): Promise<MonthTotals | null> {
  // greatest(): a month read again, after a retry, never moves the count back.
  if ((await db(MONTH_READ_SQL, [orgId, reportId, index + 1])).rows.length === 0) return null;
  const { from, to } = monthRange(month);
  const totals = (await db(TOTALS_SQL, [orgId, from, to])).rows[0];
  return { month, orders: Number(totals?.orders ?? 0), units: Number(totals?.units ?? 0), revenue: money(Number(totals?.revenue ?? 0)) };
}

/** The period's totals: its months added up, so that the report's totals always agree with its months. */
export function totalsOf(months: MonthTotals[]): Totals {
  const orders = months.reduce((sum, month) => sum + month.orders, 0);
  const revenue = money(months.reduce((sum, month) => sum + month.revenue, 0));
  return { orders, units: months.reduce((sum, month) => sum + month.units, 0), revenue, averageOrderValue: orders > 0 ? money(revenue / orders) : 0 };
}

/** Ranks the period's products and customers. Must run in a write transaction. Safe to run twice. */
export async function rankPeriod(db: Database, orgId: string, reportId: string, period: Period): Promise<PeriodRanking> {
  await db(SUMMING_SQL, [orgId, reportId]);
  const range = periodRange(period);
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
