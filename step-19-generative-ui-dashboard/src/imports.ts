// Bulk imports in the sales database: the import itself, and each row of it.
//
// The tables are made by db/migrations/0017_order_imports.sql. Every query
// here names the caller's company as $1, and runs inside forTenant, under
// row-level security, as every query of this server does.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import { recordThresholdEvent } from "./events";
import { type RecordOutcome, recordOrder } from "./orders";
import type { CsvRow, RowOrder } from "./csv";

/** How an import stands. "running" and "finished" are worked out from its rows; the rest is stored. */
export type ImportStatus = "queued" | "running" | "finished" | "refused" | "stalled" | "not-queued";

export type ImportSummary = {
  import_id: string;
  status: ImportStatus;
  /** True once every row has been dealt with: imported, or failed with a reason. */
  finished: boolean;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  /** Why it stopped, for an import that was refused or stalled. */
  stopped_why: string | null;
  /** When it was started, in UTC (ISO 8601). */
  started_at: string;
};

/**
 * How long an unfinished import may go without any row being dealt with
 * before it counts as stalled. Its messages were lost then, or are stuck: a
 * message that keeps failing is moved to the dead-letter queue within about
 * two minutes, and the queue hands a message to the consumer within seconds.
 */
export const QUIET_MINUTES = 10;

/** Why an import that went quiet is stalled. */
export const WENT_QUIET = `Nothing has happened to this import for ${QUIET_MINUTES} minutes, so the messages that carry its rows were probably lost. Send the same file again: rows that were imported are skipped, and the rest are sent again.`;

// ---------------------------------------------------------------------------
// The queries
// ---------------------------------------------------------------------------

/** Records a new import, unless the company has one of this file already: then nothing is written, and no row comes back. */
export const INSERT_IMPORT_SQL = `
  insert into imports (org_id, import_id, created_by, content_hash, total_rows)
  values ($1, $2::uuid, $3, $4, $5)
  on conflict (org_id, content_hash) do nothing
  returning import_id::text as import_id`;

/** The company's import of this file, found by the file's fingerprint. */
export const IMPORT_OF_FILE_SQL = `
  select import_id::text as import_id
  from imports
  where org_id = $1 and content_hash = $2`;

/**
 * Starts an import again, for the admin who sent its file again: it goes on
 * where it stopped. It is the caller's from now on.
 */
export const START_AGAIN_SQL = `
  update imports
     set created_by = $3, state = 'queued', stopped_why = null, updated_at = now()
   where org_id = $1 and import_id = $2::uuid`;

/** Marks an import whose rows could not be put on the queue. */
export const NOT_QUEUED_SQL = `
  update imports
     set state = 'not-queued', updated_at = now()
   where org_id = $1 and import_id = $2::uuid and state = 'queued'`;

/**
 * Stops an import, for good or until its file is sent again: $3 is "refused"
 * or "stalled", and $4 says why. Only the import of the person who now owns
 * it ($5) can be stopped this way: a message from before the import changed
 * hands, or one that was made up, stops nothing.
 */
export const STOP_IMPORT_SQL = `
  update imports
     set state = $3, stopped_why = $4, updated_at = now()
   where org_id = $1 and import_id = $2::uuid and state = 'queued' and created_by = $5
  returning import_id`;

/** What the background work needs to know of an import: whether it may go on, whose it is, and its file's fingerprint. */
export const IMPORT_FOR_WORK_SQL = `
  select state, created_by, content_hash
  from imports
  where org_id = $1 and import_id = $2::uuid`;

/** Whether one row of an import has been dealt with already. */
export const ROW_DEALT_WITH_SQL = `
  select outcome
  from import_rows
  where org_id = $1 and import_id = $2::uuid and row_no = $3`;

/** Notes how one row of an import ended. A row that is noted already keeps its first note, and nothing comes back. */
export const NOTE_ROW_SQL = `
  insert into import_rows (org_id, import_id, row_no, outcome, order_no, reason)
  values ($1, $2::uuid, $3, $4, $5, $6)
  on conflict (org_id, import_id, row_no) do nothing
  returning row_no`;

const SUMMARY_COLUMNS = `
         i.import_id::text as import_id,
         i.state,
         i.stopped_why,
         i.total_rows,
         to_char(i.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
         (select count(*) from import_rows r where r.org_id = i.org_id and r.import_id = i.import_id and r.outcome = 'done')::int as rows_done,
         (select count(*) from import_rows r where r.org_id = i.org_id and r.import_id = i.import_id and r.outcome = 'failed')::int as rows_failed,
         -- Whether it has gone quiet: still queued, and no row dealt with and no new start for a while.
         -- (greatest() leaves out a NULL: an import with no row dealt with yet is as old as its last start.)
         (i.state = 'queued' and greatest(
            i.updated_at,
            (select max(r.dealt_at) from import_rows r where r.org_id = i.org_id and r.import_id = i.import_id)
          ) < now() - interval '${QUIET_MINUTES} minutes')::int as quiet`;

/** One import of the company, whoever started it. For the server's own use: a tool shows a person their own imports only. */
export const IMPORT_SUMMARY_SQL = `
  select ${SUMMARY_COLUMNS}
  from imports i
  where i.org_id = $1 and i.import_id = $2::uuid`;

/** One import of the caller's own. Another person's import, in this company or any other, is not found. */
export const MY_IMPORT_SQL = `
  select ${SUMMARY_COLUMNS}
  from imports i
  where i.org_id = $1 and i.import_id = $2::uuid and i.created_by = $3`;

/** The caller's own imports, newest first. */
export const MY_IMPORTS_SQL = `
  select ${SUMMARY_COLUMNS}
  from imports i
  where i.org_id = $1 and i.created_by = $2
  order by i.created_at desc, i.import_id
  limit $3`;

/** The rows of an import that failed, in the order of the file. */
export const FAILED_ROWS_SQL = `
  select row_no, reason
  from import_rows
  where org_id = $1 and import_id = $2::uuid and outcome = 'failed'
  order by row_no
  limit $3`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const IMPORT_QUERIES = {
  INSERT_IMPORT_SQL,
  IMPORT_OF_FILE_SQL,
  START_AGAIN_SQL,
  NOT_QUEUED_SQL,
  STOP_IMPORT_SQL,
  IMPORT_FOR_WORK_SQL,
  ROW_DEALT_WITH_SQL,
  NOTE_ROW_SQL,
  IMPORT_SUMMARY_SQL,
  MY_IMPORT_SQL,
  MY_IMPORTS_SQL,
  FAILED_ROWS_SQL,
};

// ---------------------------------------------------------------------------
// Starting an import
// ---------------------------------------------------------------------------

/** What startImport found, and what the tool must do. */
export type Started =
  /** There was no import of this file: it is recorded, and its rows must be sent. */
  | { how: "new"; summary: ImportSummary }
  /**
   * There was one that stalled (a message kept failing, or it went quiet),
   * was refused, or could not be queued: it is the caller's now, and its rows
   * must be sent again. Those that were imported are skipped when they come
   * back.
   */
  | { how: "again"; summary: ImportSummary }
  /**
   * There was one that is still going: the messages that carry its rows are
   * on the queue already, so nothing is sent. `yours` says whether the caller
   * started it, or another admin of the company did.
   */
  | { how: "under-way"; summary: ImportSummary; yours: boolean }
  /** There was one, and every row of it has been dealt with: nothing is sent. `yours` as above. */
  | { how: "finished"; summary: ImportSummary; yours: boolean };

/**
 * Records an import of these rows for the caller, or finds the company's
 * import of the same file. Must run in a write transaction.
 */
export async function startImport(db: Database, orgId: string, userId: string, fingerprint: string, totalRows: number): Promise<Started> {
  const inserted = (await db(INSERT_IMPORT_SQL, [orgId, crypto.randomUUID(), userId, fingerprint, totalRows])).rows[0];
  const importId = inserted ? String(inserted.import_id) : String((await db(IMPORT_OF_FILE_SQL, [orgId, fingerprint])).rows[0]?.import_id ?? "");
  if (!importId) throw new ServerFault("An import was neither recorded nor found.");

  if (!inserted) {
    // The rows count as dealt with by whoever dealt with them, so the summary is read before the import changes hands.
    const before = await importSummary(db, orgId, importId, null);
    if (!before) throw new ServerFault("An import of this file was found, and then could not be read.");
    const yours = (await importForWork(db, orgId, importId))?.owner === userId;
    if (before.finished) return { how: "finished", summary: before, yours };
    // Queued or running: its messages are on their way. Sending them again would only do the work twice.
    // (One that went quiet for QUIET_MINUTES counts as stalled, and is sent again.)
    if (before.status === "queued" || before.status === "running") return { how: "under-way", summary: before, yours };
    await db(START_AGAIN_SQL, [orgId, importId, userId]);
  }
  const summary = await importSummary(db, orgId, importId, userId);
  if (!summary) throw new ServerFault("An import that was just recorded could not be read.");
  return { how: inserted ? "new" : "again", summary };
}


/** Marks an import whose rows could not be put on the queue. Must run in a write transaction. */
export async function markNotQueued(db: Database, orgId: string, importId: string): Promise<void> {
  await db(NOT_QUEUED_SQL, [orgId, importId]);
}

// ---------------------------------------------------------------------------
// How far an import has got
// ---------------------------------------------------------------------------

function summaryOf(row: Record<string, unknown>): ImportSummary {
  const total = Number(row.total_rows);
  const done = Number(row.rows_done);
  const failed = Number(row.rows_failed);
  const finished = done + failed >= total;
  const state = String(row.state);
  // Every row dealt with is finished, whatever happened on the way. Otherwise a stop says so, then
  // a long silence, and otherwise the rows tell how far it is. (quiet is 1 or 0: see Cell in results.ts.)
  let status: ImportStatus;
  let stoppedWhy: string | null = null;
  if (finished) status = "finished";
  else if (state === "refused" || state === "stalled") [status, stoppedWhy] = [state, String(row.stopped_why ?? "")];
  else if (state === "not-queued") status = state;
  else if (Number(row.quiet) === 1) [status, stoppedWhy] = ["stalled", WENT_QUIET];
  else status = done + failed > 0 ? "running" : "queued";
  return {
    import_id: String(row.import_id),
    status,
    finished,
    total_rows: total,
    rows_done: done,
    rows_failed: failed,
    stopped_why: stoppedWhy,
    started_at: String(row.started_at),
  };
}

/**
 * One import, as far as it has got. With `userId`, only if that person
 * started it; with null, whoever did (for the server's own use only).
 */
export async function importSummary(db: Database, orgId: string, importId: string, userId: string | null): Promise<ImportSummary | null> {
  const row = (await (userId === null ? db(IMPORT_SUMMARY_SQL, [orgId, importId]) : db(MY_IMPORT_SQL, [orgId, importId, userId]))).rows[0];
  return row ? summaryOf(row) : null;
}

/** The caller's own newest imports. */
export async function myImports(db: Database, orgId: string, userId: string, most: number): Promise<ImportSummary[]> {
  return (await db(MY_IMPORTS_SQL, [orgId, userId, most])).rows.map(summaryOf);
}

/** The first rows of an import that failed, with their reasons. */
export async function failedRows(db: Database, orgId: string, importId: string, most: number): Promise<{ row_no: number; reason: string }[]> {
  return (await db(FAILED_ROWS_SQL, [orgId, importId, most])).rows.map((row) => ({ row_no: Number(row.row_no), reason: String(row.reason) }));
}

// ---------------------------------------------------------------------------
// Doing the work of one row
// ---------------------------------------------------------------------------

/** What the background work needs to know of an import, or null when the company has no such import. */
export async function importForWork(db: Database, orgId: string, importId: string): Promise<{ state: string; owner: string; fingerprint: string } | null> {
  const row = (await db(IMPORT_FOR_WORK_SQL, [orgId, importId])).rows[0];
  return row ? { state: String(row.state), owner: String(row.created_by), fingerprint: String(row.content_hash) } : null;
}

/** Stops an import of this person's, with the reason. Says whether it did: one that was stopped already, or changed hands, is left as it is. Must run in a write transaction. */
export async function stopImport(db: Database, orgId: string, importId: string, owner: string, how: "refused" | "stalled", why: string): Promise<boolean> {
  return (await db(STOP_IMPORT_SQL, [orgId, importId, how, why.slice(0, 300), owner])).rows.length > 0;
}

/**
 * The words a row is noted with. Postgres cannot store a NUL character in
 * text, and a reason may quote a field of the file; the file is checked for
 * such characters when it arrives, and they are taken out here as well.
 */
const asReason = (reason: string): string => reason.replaceAll("\u0000", "").slice(0, 600);

/** Notes a row as failed, with the reason, unless it was noted before. Must run in a write transaction. */
export async function noteRowFailed(db: Database, orgId: string, importId: string, rowNo: number, reason: string): Promise<RowEnd> {
  return (await db(NOTE_ROW_SQL, [orgId, importId, rowNo, "failed", null, asReason(reason)])).rows.length > 0 ? "failed" : "dealt-with-before";
}

/** How one row ended. */
/** How one row ended. "done-target-reached": its order took its month to the company's monthly sales target (step 15). */
export type RowEnd = "done" | "done-target-reached" | "failed" | "dealt-with-before";

/**
 * Imports one row as an order, or notes why it cannot be one. Must run in a
 * write transaction, and does all of its writing in it: the order and the
 * note of the row are saved together, or neither is.
 *
 * A row that was dealt with before, by an earlier delivery of the same
 * message, is left as it is. That is what makes a message safe to deliver
 * twice. The order's key (made from the file and the row) makes the same
 * thing true of the order itself.
 */
export async function importRow(
  db: Database,
  orgId: string,
  userId: string,
  importId: string,
  row: CsvRow,
  order: RowOrder | { problem: string },
  key: string,
): Promise<RowEnd> {
  if ((await db(ROW_DEALT_WITH_SQL, [orgId, importId, row.rowNo])).rows.length > 0) return "dealt-with-before";

  const note = (outcome: "done" | "failed", orderNo: string | null, reason: string | null) => db(NOTE_ROW_SQL, [orgId, importId, row.rowNo, outcome, orderNo, reason === null ? null : asReason(reason)]);
  if ("problem" in order) {
    await note("failed", null, order.problem);
    return "failed";
  }
  const recorded: RecordOutcome = await recordOrder(db, orgId, userId, { customer: order.customer, items: [{ product: order.product, quantity: order.quantity }], orderedOn: order.orderedOn }, key);
  if ("problem" in recorded) {
    await note("failed", null, recorded.problem);
    return "failed";
  }
  await note("done", recorded.order.order_no, null);
  // An imported order records no order.created (one import can add hundreds), but the month's target is checked as
  // for every order (step 15), in the same transaction: otherwise an import that took the month past it would leave
  // the month with no sales.threshold_reached at all. An order recorded by an earlier try was checked then.
  if (!recorded.recordedBefore && (await recordThresholdEvent(db, orgId, recorded.order))) return "done-target-reached";
  return "done";
}

