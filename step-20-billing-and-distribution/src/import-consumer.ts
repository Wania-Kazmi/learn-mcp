// The background work of a bulk import: taking its messages off the queue.
//
// Cloudflare hands this Worker's queue() handler (see index.ts) a batch of
// messages. Each message holds up to 50 rows of one import, and the tenant
// envelope of the request that started it (see import-queue.ts).
//
// FOR EACH MESSAGE:
//
//   1. Is it one of ours, in full? If not, it is set aside: nothing in it is
//      acted on.
//   2. Who sent it, as things stand NOW? The envelope names a company and a
//      person. The person's membership and role are read again from the
//      sign-in database (tenantFromEnvelope). A person who was removed, or
//      made a member, since the import started may not import any more: the
//      import is stopped, with the reason, and nothing more is written.
//   3. Is the import that company's, and still going? It is looked up in that
//      company only, under row-level security. An import of another company
//      is "not found", and nothing is written anywhere.
//   4. Each row: the person's role is read once more, right before the row is
//      written. Then the row is checked, and recorded as an order, or noted
//      as failed with the reason. The order and the note are written in one
//      transaction. All the rows of a message share one connection
//      (forTenantOneByOne), and each has a transaction of its own.
//
// WHAT ONE INVOCATION MAY DO. On the Free plan, one invocation of the
// consumer has 10 ms of CPU time, 50 subrequests and 50 D1 queries. A message
// holds 10 rows, and the consumer takes one message at a time (wrangler.jsonc):
// one D1 query for the envelope, and one for each row's role.
//
// SAFE TO REPEAT. A message can come twice, and a message that failed half
// way comes again whole. A row that was dealt with is skipped, and the
// order a row becomes has a key made from the file and the row, so the
// database keeps one order for it (migration 0016).
//
// WHICH FAILURES ARE TRIED AGAIN:
//
//   tried again    the database did not answer, was too slow, or the answer
//                  to a save was lost: the next try may well work, and is safe
//   not again      a message that is not ours, an import that is not the
//                  company's, a person who may no longer import, a bad row,
//                  a row the database refuses: trying again would give the
//                  same answer, so the row is noted as failed and the others
//                  go on
//
// A message that fails four times in a row goes to the dead-letter queue.
// There the import is marked as stalled, with the reason, so that its status
// says what happened. Sending the same file again starts it again: the rows
// that were imported are skipped, and the rest are tried once more.
//
// WHOSE WORK IT IS. An import belongs to the person who started it, or who
// started it again by sending the same file. A message is acted on only for
// that person. A message from before the import changed hands, or one that
// was made up, writes nothing and stops nothing.

import { env } from "cloudflare:workers";
import { currentRole } from "./companies";
import { type CsvRow, type RowOrder, checkRow, rowKey } from "./csv";
import { SaveNotConfirmed, didNotAnswer, safeToLog } from "./failures";
import { type InTurn, forTenant, forTenantOneByOne } from "./for-tenant";
import { handOut } from "./event-queue";
import { IMPORT_RETRIES, type ImportMessage, importMessageSchema } from "./import-queue";
import { type RowEnd, importForWork, importRow, noteRowFailed, stopImport } from "./imports";
import { type TenantContext, type TenantEnvelope, tenantFromEnvelope, tenantKey } from "./tenant";
import { routerFor } from "./tenant-router";
import { planAllowsBackgroundWork } from "./plan-check";

/** Why an import stops when the person who started it was removed. */
export const NO_LONGER_A_MEMBER =
  "The person who started this import is no longer a member of the company. The rows that were not imported by then were not imported. An admin can send the same file again: rows that were imported are skipped.";
/** Why an import stops when the person who started it was made a member. */
export const NO_LONGER_AN_ADMIN =
  "The person who started this import is no longer an admin of the company, and only an admin may import orders. The rows that were not imported by then were not imported. An admin can send the same file again: rows that were imported are skipped.";
/** Why an import stops when the company's plan no longer includes imports (step 20): it was cancelled, or ended, since. */
export const PLAN_NO_LONGER_INCLUDES =
  "The company's plan no longer includes bulk imports: it changed after this import was started. The rows that were not imported by then were not imported. Once the company is on a plan with imports again, an admin can send the same file again: rows that were imported are skipped.";
/** Why an import stalls when one of its messages kept failing. */
export const STALLED = `Some rows could not be imported: the server failed ${IMPORT_RETRIES + 1} times in a row on them. Send the same file again: rows that were imported are skipped, and the rest are tried again.`;

/** Why a row fails when the database refuses it: a fault that trying again would not mend. */
export const rowRefused = (code: string | undefined): string =>
  `The database refused this row${code ? ` (code ${code})` : ""}, and would refuse it again. Check its values, and send it again in a new file of its own.`;

/**
 * Whether a failure may pass by itself, so that the message is worth trying
 * again: the database did not answer or was too slow (didNotAnswer), the
 * answer to a save was lost (the next try finds out whether it was saved), or
 * two transactions got in each other's way (Postgres codes that start with 40).
 * Anything else, such as the database refusing a value, would happen again.
 */
export function mayPassByItself(error: unknown): boolean {
  if (error instanceof SaveNotConfirmed) return true;
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code.startsWith("40")) return true;
  return didNotAnswer(error);
}

/** How long a failed message waits before it is tried again: longer each time, and never more than a minute. */
export const retryDelay = (attempts: number): number => Math.min(60, 10 * attempts);

/** How one message ended, for the log. */
type Handled =
  | { outcome: "imported"; counts: { done: number; failed: number; before: number } }
  | { outcome: "refused"; counts: { done: number; failed: number; before: number } }
  | { outcome: "not-ours" | "not-found" | "handed-over" | "stopped" };

/**
 * The identity under which the server notes the state of an import when no
 * person's authority stands behind the note: when the person who started it
 * was removed or made a member, and when a message kept failing. It writes
 * nothing but that note, in the envelope's company only, and every log line
 * of such a note names it, so that nobody mistakes it for the person.
 */
const BOOKKEEPING = "import-bookkeeping";

/** The context of that identity: the envelope's company and its database, and no person's authority. */
async function bookkeepingFor(envelope: TenantEnvelope): Promise<TenantContext> {
  const route = await routerFor(env)(envelope.orgId);
  return { ...envelope, ...route, role: "member", app: BOOKKEEPING };
}

/** The log line of a note that the bookkeeping identity wrote. */
function logBookkeeping(envelope: TenantEnvelope, importId: string, outcome: string, changed: boolean): void {
  logLine({ event: "import_noted", tenant: tenantKey({ orgId: envelope.orgId }), user: envelope.userId, import: importId, request: envelope.requestId, actor: BOOKKEEPING, outcome, changed }, true);
}

/** The person who started an import is not a member any more, or the company's plan no longer includes imports: it is stopped, with the reason. */
async function refuseForNonMember(envelope: TenantEnvelope, importId: string, why: string = NO_LONGER_A_MEMBER): Promise<void> {
  const tenant = await bookkeepingFor(envelope);
  const changed = await forTenant(tenant, (db) => stopImport(db, tenant.orgId, importId, envelope.userId, "refused", why), "write");
  logBookkeeping(envelope, importId, "refused", changed);
}

/** Does the work of one message. Throws only for a failure that may go away when it is tried again. */
async function handle(message: ImportMessage): Promise<Handled> {
  const { envelope, importId, rows } = message;
  const counts = { done: 0, failed: 0, before: 0 };

  const tenant = await tenantFromEnvelope(env.DB, envelope, routerFor(env));
  if (!tenant) {
    await refuseForNonMember(envelope, importId);
    return { outcome: "refused", counts };
  }
  // The company's plan, as it stands now (step 20): a cancellation since the import was started stops it here, at its
  // next message, instead of letting it finish on a plan the company no longer has. Asked before the message's
  // connection is opened, once for each message of up to 10 rows.
  if (!(await planAllowsBackgroundWork(tenant.orgId))) {
    await refuseForNonMember(envelope, importId, PLAN_NO_LONGER_INCLUDES);
    return { outcome: "refused", counts };
  }
  // One connection for the whole message, and a transaction of its own for each row.
  let reached = false;
  const handled = await forTenantOneByOne(tenant, async (inTurn): Promise<Handled> => {
    const work = await inTurn((db) => importForWork(db, tenant.orgId, importId));
    if (!work) return { outcome: "not-found" };
    // Since this message was sent, the same file was sent again by somebody else. Their messages carry the same rows.
    if (work.owner !== envelope.userId) return { outcome: "handed-over" };
    if (work.state === "refused") return { outcome: "stopped" };

    const today = new Date();
    for (const row of [...rows].sort((one, other) => one.rowNo - other.rowNo)) {
      // The right to import, as things stand right now: the person may have been removed or made a member since the last row.
      const role = await currentRole(env.DB, tenant.orgId, tenant.userId);
      if (role !== "admin") {
        // The person's authority is gone, so the note is the bookkeeping identity's (see the log line).
        const why = role === null ? NO_LONGER_A_MEMBER : NO_LONGER_AN_ADMIN;
        const changed = await inTurn((db) => stopImport(db, tenant.orgId, importId, envelope.userId, "refused", why), "write");
        logBookkeeping(envelope, importId, "refused", changed);
        return { outcome: "refused", counts };
      }
      const end = await importOneRow(inTurn, tenant, importId, row, checkRow(row, today), await rowKey(work.fingerprint, row.rowNo));
      if (end === "done-target-reached") reached = true;
      counts[end === "dealt-with-before" ? "before" : end === "done-target-reached" ? "done" : end] += 1;
    }
    return { outcome: "imported", counts };
  });
  // A row took its month to the target: webhook subscribers hear of it, as after create_order (step 15).
  if (reached) await handOut(envelope);
  return handled;
}

/**
 * Imports one row in a transaction of its own. A failure that may pass by
 * itself is thrown, and the message is tried again. Any other failure would
 * happen again on every try, so the row is noted as failed, with the reason,
 * and the other rows go on: one row must never hold up the rest for good.
 */
async function importOneRow(inTurn: InTurn, tenant: TenantContext, importId: string, row: CsvRow, order: RowOrder | { problem: string }, key: string): Promise<RowEnd> {
  try {
    return await inTurn((db) => importRow(db, tenant.orgId, tenant.userId, importId, row, order, key), "write");
  } catch (error) {
    if (mayPassByItself(error)) throw error;
    const details = safeToLog(error);
    logLine({ event: "import_row_refused", tenant: tenantKey(tenant), user: tenant.userId, import: importId, row: row.rowNo, ...details }, true);
    return inTurn((db) => noteRowFailed(db, tenant.orgId, importId, row.rowNo, rowRefused(details.code)), "write");
  }
}

/** One line in the log for each message: the company first, as in every log line, and never a row of the file. */
function logLine(fields: Record<string, unknown>, failed = false): void {
  const line = JSON.stringify(fields);
  if (failed) console.error(line);
  else console.log(line);
}

const whoOf = (body: unknown) => {
  const parsed = importMessageSchema.safeParse(body);
  return parsed.success
    ? { tenant: tenantKey({ orgId: parsed.data.envelope.orgId }), user: parsed.data.envelope.userId, import: parsed.data.importId, request: parsed.data.envelope.requestId }
    : { tenant: "unknown" };
};

/** The queue's consumer: every message of a batch, one after the other. */
export async function consumeImports(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const started = Date.now();
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      // Not one of ours. Trying again would not change that, so it is set aside.
      message.ack();
      logLine({ event: "import_batch", tenant: "unknown", outcome: "not-ours", attempt: message.attempts }, true);
      continue;
    }
    try {
      const handled = await handle(parsed.data);
      message.ack();
      logLine({ event: "import_batch", ...whoOf(message.body), outcome: handled.outcome, ...("counts" in handled ? handled.counts : {}), attempt: message.attempts, ms: Date.now() - started });
    } catch (error) {
      // The database did not answer, or the answer to a save was lost. The rows that were written are skipped next time.
      message.retry({ delaySeconds: retryDelay(message.attempts) });
      logLine({ event: "import_batch", ...whoOf(message.body), outcome: "retry", attempt: message.attempts, ms: Date.now() - started, ...safeToLog(error) }, true);
    }
  }
}

/** The dead-letter queue's consumer: the import of a message that kept failing is marked as stalled, with the reason. */
export async function consumeDeadImports(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      logLine({ event: "import_dead_letter", tenant: "unknown", outcome: "not-ours" }, true);
      continue;
    }
    const { envelope, importId, rows } = parsed.data;
    try {
      // The bookkeeping identity: marking an import as stalled is not an act of the person who started it.
      const tenant = await bookkeepingFor(envelope);
      // An import of another company is not found, and one that changed hands, was refused, or was stalled already is left as it is.
      const changed = await forTenant(tenant, (db) => stopImport(db, tenant.orgId, importId, envelope.userId, "stalled", STALLED), "write");
      message.ack();
      logLine({ event: "import_dead_letter", ...whoOf(message.body), actor: BOOKKEEPING, outcome: changed ? "stalled" : "left-as-it-was", rows: rows.length }, true);
    } catch (error) {
      message.retry({ delaySeconds: 60 });
      logLine({ event: "import_dead_letter", ...whoOf(message.body), outcome: "retry", ...safeToLog(error) }, true);
    }
  }
}
