// Bulk imports, through /mcp and through the Worker's own queue() handler.
//
// In the tests nothing goes on a real queue: each message the server sends is
// kept (see test/import-queue.ts), and a test hands it to the real queue()
// handler when it wants, as often as it wants. So these tests decide exactly
// when the background work runs, deliver a message twice, and stop work half
// way, which a real queue would only do by chance.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as companies from "../src/companies";
import { IMPORT_COLUMNS, MOST_FIELDS, MOST_FIELD_CHARACTERS, MOST_IMPORT_CHARACTERS, MOST_IMPORT_ROWS, fingerprintOf, jsonBytes, readImportCsv, rowKey } from "../src/csv";
import { NO_LONGER_AN_ADMIN, NO_LONGER_A_MEMBER, STALLED, retryDelay, rowRefused } from "../src/import-consumer";
import { IMPORT_DEAD_LETTER_QUEUE, IMPORT_QUEUE, IMPORT_RETRIES, type ImportMessage, MOST_MESSAGES_IN_A_CALL, importMessageSchema } from "../src/import-queue";
import { notQueued } from "../src/import-tools";
import { WENT_QUIET } from "../src/imports";
import { type User, memberOf, userWithSampleData } from "./companies";
import { deliver, deliverDead, queueTrouble, sendCalls, takeQueued } from "./import-queue";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { breakNextStatement, loseAnswerTo, sent, slipInBefore, sql } from "./sales-db";

type Summary = { import_id: string; status: string; finished: boolean; total_rows: number; rows_done: number; rows_failed: number; stopped_why: string | null; started_at: string };
type Started = { import: Summary; sent: boolean };
type Status = { imports: (Summary & { failures: { row_no: number; reason: string }[]; more_failures: number })[] };

const HEADER = IMPORT_COLUMNS.join(",");
/** A file with these rows under the header. */
const file = (...rows: string[]) => [HEADER, ...rows].join("\n");
const start = (user: { accessToken: string }, csv: string) => mcpClient(user.accessToken).callTool("bulk_import_orders", { csv });
const status = (user: { accessToken: string }, importId?: string) => mcpClient(user.accessToken).callTool("get_import_status", importId === undefined ? {} : { import_id: importId });
const ordersIn = async (orgId: string) => Number((await sql("select count(*)::int as n from orders where org_id = $1", [orgId]))[0]?.n);
const importRows = (orgId: string, importId: string) =>
  sql("select row_no, outcome, order_no, reason from import_rows where org_id = $1 and import_id = $2::uuid order by row_no", [orgId, importId]);
const importOf = async (orgId: string, importId: string) =>
  (await sql("select state, created_by, stopped_why, total_rows from imports where org_id = $1 and import_id = $2::uuid", [orgId, importId]))[0];
/**
 * Makes an import look as if nothing has happened to it for some minutes, as
 * when its messages were lost: its last start, and every row dealt with, are
 * moved back in time. The owner's connection may do that; the server may not.
 */
async function goQuiet(orgId: string, importId: string, minutes: number): Promise<void> {
  const back = [orgId, importId, minutes];
  await sql("update imports set updated_at = updated_at - make_interval(mins => $3::int) where org_id = $1 and import_id = $2::uuid", back);
  await sql("update import_rows set dealt_at = dealt_at - make_interval(mins => $3::int) where org_id = $1 and import_id = $2::uuid", back);
}
const emailOf = async (userId: string) => String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>())?.email);
/** A different, valid row every time: a random quantity keeps two files apart. */
const goodRow = (customer = "Lahore Traders", product = "Cooking Oil 5L") => `2026-11-0${1 + Math.floor(Math.random() * 9)},${customer},${product},${1 + Math.floor(Math.random() * 900)}`;

// The tests' queue is shared by the tests of this file. A test that fails half way must not leave messages for the next.
beforeEach(() => {
  takeQueued();
});

/** The log lines of one kind that the server wrote while `run` ran. */
async function logged(event: string, run: () => Promise<unknown>): Promise<string[]> {
  const out = vi.spyOn(console, "log");
  const err = vi.spyOn(console, "error");
  try {
    await run();
    return [...out.mock.calls, ...err.mock.calls].map((call) => String(call[0])).filter((line) => line.includes(`"event":"${event}"`));
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

function expectRefusal(reply: ToolReply, words: string): void {
  expect(reply.result.isError, textOf(reply)).toBe(true);
  expect(textOf(reply)).toContain(words);
  expect(reply.result.structuredContent).toBeUndefined();
}
async function started(user: User, csv: string): Promise<{ importId: string; messages: ImportMessage[] }> {
  const reply = await start(user, csv);
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return { importId: dataOf<Started>(reply).import.import_id, messages: takeQueued() };
}

// ---------------------------------------------------------------------------
// Starting an import
// ---------------------------------------------------------------------------

describe("starting an import", () => {
  it("records it, sends its rows in messages of ten with the tenant envelope, and answers at once", async () => {
    const admin = await userWithSampleData("Import Starter");
    const before = await ordersIn(admin.orgId);
    const rows = Array.from({ length: 120 }, () => goodRow());

    const reply = await start(admin, file(...rows));
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const { import: summary, sent: wasSent } = dataOf<Started>(reply);
    expect(wasSent).toBe(true);
    expect(summary).toMatchObject({ status: "queued", finished: false, total_rows: 120, rows_done: 0, rows_failed: 0, stopped_why: null });
    expect(summary.import_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(textOf(reply)).toContain(`Started import ${summary.import_id}: 120 rows, sent in 12 messages of up to 10 rows.`);
    expect(textOf(reply)).toContain("Call get_import_status with this import_id");

    const messages = takeQueued();
    expect(messages.map((message) => message.rows.length)).toEqual(Array.from({ length: 12 }, () => 10));
    for (const message of messages) {
      // The envelope: the company, the person and the request. No role: it is looked up again when the work runs.
      expect(Object.keys(message.envelope).sort()).toEqual(["orgId", "requestId", "userId"]);
      expect(message.envelope).toMatchObject({ orgId: admin.orgId, userId: admin.userId });
      expect(message.importId).toBe(summary.import_id);
    }
    expect(messages.flatMap((message) => message.rows.map((row) => row.rowNo))).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
    // Recorded, and nothing imported yet: that is the background's work.
    expect(await importOf(admin.orgId, summary.import_id)).toEqual({ state: "queued", created_by: admin.userId, stopped_why: null, total_rows: 120 });
    expect(await ordersIn(admin.orgId)).toBe(before);
  });

  it("refuses a file that is not right as a whole, and records and sends nothing", async () => {
    const admin = await userWithSampleData("Import Bad Files");
    await status(admin);
    const cases: [string, string][] = [
      ["date,customer,product,quantity\n2026-11-02,A,B,1", "The first line must name the columns, exactly"],
      [HEADER, "The file has a header and no rows under it."],
      [file(...Array.from({ length: MOST_IMPORT_ROWS + 1 }, () => "2026-11-02,A,B,1")), `and one import may hold at most ${MOST_IMPORT_ROWS}`],
      [file('"2026-11-02,A,B,1'), "A quote that is opened on line 2 is never closed."],
      [file('2026-11-02,"Lahore"Traders,Sugar 5kg,1'), "Line 2 has text after the closing quote of a field."],
      [file(goodRow(), "2026-11-02,Lahore\u0000 Traders,Sugar 5kg,1"), "Line 3 holds a control character (U+0000), which a file of orders never has."],
      [file(goodRow(), Array.from({ length: MOST_FIELDS + 1 }, () => "x").join(",")), `Row 2 under the header has ${MOST_FIELDS + 1} fields, and a row may have at most ${MOST_FIELDS}.`],
      [file(`2026-11-02,${"y".repeat(MOST_FIELD_CHARACTERS + 1)},Sugar 5kg,1`), "Row 1 under the header has a field of 1,001 characters, and a field may hold at most 1,000."],
    ];
    for (const [csv, words] of cases) {
      const begin = sent.length;
      const reply = await start(admin, csv);
      expectRefusal(reply, words);
      expect(textOf(reply)).toContain("Nothing was imported.");
      expect(sent.slice(begin), words).toEqual([]);
    }
    expect(takeQueued()).toEqual([]);
    expect(await sql("select count(*)::int as n from imports where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
  });

  it("is for admins only, and takes the file and nothing else", async () => {
    const admin = await userWithSampleData("Import Admins Only");
    const member = await memberOf(admin, "Import Admins Only");
    // One ordinary call first, so that the front door has looked up where this company's data lives.
    await status(member);
    const begin = sent.length;

    expectRefusal(await start(member, file(goodRow())), "Not allowed (403 Forbidden): only an admin of your company can import orders");
    expect(sent.slice(begin)).toEqual([]);
    expectRefusal(await mcpClient(admin.accessToken).callTool("bulk_import_orders", { csv: file(goodRow()), org_id: "another" }), "bulk_import_orders does not take: org_id. It takes only: csv, confirmation.");
    expectRefusal(await mcpClient(admin.accessToken).callTool("get_import_status", { import_id: "not-an-id" }), "import_id must be the id that bulk_import_orders returned");
    expect(takeQueued()).toEqual([]);
  });

  it("says nothing was imported when the rows cannot be put on the queue, and starts again when the same file is sent again", async () => {
    const admin = await userWithSampleData("Import Queue Down");
    const csv = file(goodRow(), goodRow());

    queueTrouble.failNext = true;
    const failed = await start(admin, csv);
    const importId = String((await sql("select import_id::text as id from imports where org_id = $1", [admin.orgId]))[0]?.id);
    expectRefusal(failed, notQueued(importId));
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "not-queued" });
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "not-queued", finished: false });
    expect(takeQueued()).toEqual([]);

    const again = await start(admin, csv);
    expect(again.result.isError, textOf(again)).toBeFalsy();
    expect(dataOf<Started>(again)).toMatchObject({ sent: true, import: { import_id: importId, status: "queued" } });
    expect(textOf(again)).toContain(`This file was sent before, as import ${importId}, and had not finished. It goes on now where it stopped`);
    expect(takeQueued()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The background work
// ---------------------------------------------------------------------------

describe("the background work", () => {
  it("imports the good rows as orders, and notes each bad row with its number and the reason", async () => {
    const admin = await userWithSampleData("Import Mixed");
    const before = await ordersIn(admin.orgId);
    const { importId, messages } = await started(
      admin,
      file(
        "2026-11-02,Lahore Traders,Cooking Oil 5L,12",
        "2026-11-03,Nobody Traders,Cooking Oil 5L,1",
        "2026-11-03,Lahore Traders,Cooking Oil,1",
        "02/11/2026,Lahore Traders,Sugar 5kg,1",
        "2026-11-04,Lahore Traders,Sugar 5kg,0",
        "2026-11-04,Lahore Traders,Sugar 5kg",
        '2026-11-05,"accounts@lahoretraders.example",Sugar 5kg,40',
      ),
    );

    expect(await deliver(messages)).toEqual({ acked: 1, retried: 0, delays: [] });

    expect(await ordersIn(admin.orgId)).toBe(before + 2);
    const rows = await importRows(admin.orgId, importId);
    expect(rows.map((row) => [row.row_no, row.outcome])).toEqual([
      [1, "done"],
      [2, "failed"],
      [3, "failed"],
      [4, "failed"],
      [5, "failed"],
      [6, "failed"],
      [7, "done"],
    ]);
    // The orders are the company's own, made by the admin, on the file's days, at the catalogue's price.
    const made = await sql(
      "select o.order_no, to_char(o.ordered_on, 'YYYY-MM-DD') as day, o.created_by, p.name as product, i.quantity, i.unit_price::float8 = p.list_price::float8 as at_list_price from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id join products p on p.org_id = i.org_id and p.product_id = i.product_id where o.org_id = $1 and o.order_no = any($2::text[]) order by day",
      [admin.orgId, rows.filter((row) => row.outcome === "done").map((row) => String(row.order_no))],
    );
    expect(made).toEqual([
      { order_no: expect.stringMatching(/^SO-\d+$/), day: "2026-11-02", created_by: admin.userId, product: "Cooking Oil 5L", quantity: 12, at_list_price: true },
      { order_no: expect.stringMatching(/^SO-\d+$/), day: "2026-11-05", created_by: admin.userId, product: "Sugar 5kg", quantity: 40, at_list_price: true },
    ]);

    const shown = await status(admin, importId);
    expect(dataOf<Status>(shown).imports[0]).toMatchObject({ status: "finished", finished: true, total_rows: 7, rows_done: 2, rows_failed: 5, more_failures: 0 });
    const text = textOf(shown);
    expect(text).toContain("finished.");
    expect(text).toContain("2 of 7 rows imported as orders, 5 failed.");
    expect(text).toContain('row 2: No customer "Nobody Traders" was found.');
    expect(text).toContain('row 3: No product "Cooking Oil" was found.');
    expect(text).toContain('row 4: ordered_on must be a real day written as YYYY-MM-DD');
    expect(text).toContain('row 5: quantity must be a whole number from 1 to 100000. It is "0".');
    expect(text).toContain("row 6: It has 3 fields, not 4");
    // What to do about them: send only those rows. A whole file again would import its good rows a second time.
    expect(text).toContain("To import the failed rows, put them right and send only those rows, in a new file.");
  });

  it("never imports a row twice: not when a message comes twice, and not when the same file is sent again", async () => {
    const admin = await userWithSampleData("Import Twice");
    const before = await ordersIn(admin.orgId);
    const csv = file(goodRow(), goodRow(), goodRow());
    const { importId, messages } = await started(admin, csv);

    await deliver(messages);
    await deliver(messages);
    expect(await ordersIn(admin.orgId)).toBe(before + 3);

    const again = await start(admin, csv);
    expect(again.result.isError, textOf(again)).toBeFalsy();
    expect(dataOf<Started>(again)).toMatchObject({ sent: false, import: { import_id: importId, status: "finished" } });
    expect(textOf(again)).toContain(`This file was imported already, as import ${importId}. Nothing was imported again.`);
    expect(takeQueued()).toEqual([]);
    // The same rows with other spaces and line endings are the same file.
    const respaced = `${HEADER.toUpperCase()}\r\n${csv.split("\n").slice(1).map((line) => line.replaceAll(",", " , ")).join("\r\n")}\r\n`;
    expect(dataOf<Started>(await start(admin, respaced))).toMatchObject({ sent: false, import: { import_id: importId } });
    expect(await ordersIn(admin.orgId)).toBe(before + 3);
  });

  it("goes on where it stopped when a message fails half way, and skips what was written", async () => {
    const admin = await userWithSampleData("Import Half Way");
    const before = await ordersIn(admin.orgId);
    const { importId, messages } = await started(admin, file(goodRow(), goodRow(), goodRow(), goodRow()));
    const message = messages[0] as ImportMessage;

    // The first two rows are written: a part of the message, delivered on its own.
    await deliver([{ ...message, rows: message.rows.slice(0, 2) }]);
    expect(await ordersIn(admin.orgId)).toBe(before + 2);
    // Half of its rows are dealt with: it is running, not finished.
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "running", finished: false, rows_done: 2, rows_failed: 0 });

    // The whole message comes. Rows one and two are skipped, and at row three the database stops answering.
    breakNextStatement(/insert into orders/, new Error("connect ETIMEDOUT"));
    expect(await deliver([message])).toEqual({ acked: 0, retried: 1, delays: [retryDelay(1)] });
    expect(await ordersIn(admin.orgId)).toBe(before + 2);

    // Tried again: rows one and two are skipped, three and four are written. Each row once.
    expect(await deliver([message], { attempts: 2 })).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(admin.orgId)).toBe(before + 4);
    expect((await importRows(admin.orgId, importId)).map((row) => row.outcome)).toEqual(["done", "done", "done", "done"]);

    // A save whose answer is lost: the row IS written. The message is tried again, and the row is then skipped.
    const second = await started(admin, file(goodRow(), goodRow()));
    loseAnswerTo(/^commit$/, { onlyInWrites: true });
    expect(await deliver(second.messages)).toMatchObject({ acked: 0, retried: 1 });
    expect(await ordersIn(admin.orgId)).toBe(before + 5);
    expect(await deliver(second.messages, { attempts: 2 })).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(admin.orgId)).toBe(before + 6);
    expect((await importRows(admin.orgId, second.importId)).map((row) => row.outcome)).toEqual(["done", "done"]);
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 4 });
  });

  it("leaves a row as it was dealt with when its message comes again, even if the row would now go through", async () => {
    const admin = await userWithSampleData("Import Dealt With");
    const newcomer = `Gujranwala Mart ${crypto.randomUUID().slice(0, 8)}`;
    const { importId, messages } = await started(admin, file(`2026-11-02,${newcomer},Sugar 5kg,3`));
    await deliver(messages);
    expect((await importRows(admin.orgId, importId)).map((row) => row.outcome)).toEqual(["failed"]);

    // The customer is added afterwards, and the same message comes again.
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 9301, $2, 'shop@gujranwala.example', 'Gujranwala')", [admin.orgId, newcomer]);
    const before = await ordersIn(admin.orgId);
    expect(await deliver(messages)).toMatchObject({ acked: 1, retried: 0 });

    // The row stays as it was dealt with: no order, and the same reason. To import it, the user sends it in a new file.
    expect(await ordersIn(admin.orgId)).toBe(before);
    expect((await importRows(admin.orgId, importId))[0]).toMatchObject({ outcome: "failed", reason: expect.stringContaining(`No customer "${newcomer}"`) });
  });

  it("makes one order of a row that two deliveries import at the same moment", async () => {
    const admin = await userWithSampleData("Import Same Moment");
    const csv = file("2026-11-02,Lahore Traders,Cooking Oil 5L,4");
    const { importId, messages } = await started(admin, csv);
    const read = readImportCsv(csv);
    if ("problem" in read) throw new Error(read.problem);
    const key = await rowKey(await fingerprintOf(read.rows), 1);
    const before = await ordersIn(admin.orgId);

    // This delivery finds the row not dealt with, and no order with its key. Before it gets the company's order
    // numbers to itself, the other delivery records the row: its order and its line, as recordOrder writes them.
    slipInBefore(
      /pg_advisory_xact_lock/,
      `with o as (
         insert into orders (org_id, order_no, customer_id, ordered_on, submission_key)
         select $1, 'SO-77002', customer_id, '2026-11-02', $2 from customers where org_id = $1 and name = 'Lahore Traders'
         returning org_id, order_id
       )
       insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select o.org_id, o.order_id, p.product_id, 4, p.list_price from o join products p on p.org_id = o.org_id and p.name = 'Cooking Oil 5L'`,
      [admin.orgId, key],
    );
    expect(await deliver(messages)).toMatchObject({ acked: 1, retried: 0 });

    // This delivery finds the other's order once it holds the lock, and notes the row with it. One order.
    expect(await ordersIn(admin.orgId)).toBe(before + 1);
    expect(await importRows(admin.orgId, importId)).toEqual([{ row_no: 1, outcome: "done", order_no: "SO-77002", reason: null }]);
  });

  it("notes a row that the database refuses as failed, with the reason, and goes on with the others", async () => {
    const admin = await userWithSampleData("Import Refused Row");
    const before = await ordersIn(admin.orgId);
    const { importId, messages } = await started(admin, file(goodRow(), goodRow(), goodRow()));

    // The database refuses the second row's order, as it would every time (invalid text, for example).
    const lines = await logged("import_row_refused", async () => {
      breakNextStatement(/insert into orders/, Object.assign(new Error("invalid byte sequence"), { code: "22021" }));
      expect(await deliver(messages)).toEqual({ acked: 1, retried: 0, delays: [] });
    });
    expect(await ordersIn(admin.orgId)).toBe(before + 2);
    const rows = await importRows(admin.orgId, importId);
    expect(rows.map((row) => row.outcome)).toEqual(["failed", "done", "done"]);
    expect(rows[0]?.reason).toBe(rowRefused("22021"));
    // The log says which row, and why, with the company first and nothing of the row's content.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^\\{"event":"import_row_refused","tenant":"org:${admin.orgId}","user":"${admin.userId}","import":"${importId}","row":1,`));
    expect(lines[0]).toContain('"code":"22021"');
    expect(lines[0]).not.toMatch(/Lahore|Cooking|2026-11/);
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 2, rows_failed: 1 });
  });

  it("reports a row with a NUL character that reached the queue anyway, without storing the character", async () => {
    const admin = await userWithSampleData("Import NUL Row");
    const { importId, messages } = await started(admin, file(goodRow()));
    // The file is checked for such characters when it arrives. This message is made by hand, as an older or a broken sender might.
    const message = messages[0] as ImportMessage;
    const withNul = { ...message, rows: [{ rowNo: 1, fields: ["2026-11-02\u0000", "Lahore Traders", "Sugar 5kg", "1"] }] };
    expect(await deliver([withNul])).toMatchObject({ acked: 1, retried: 0 });

    const rows = await importRows(admin.orgId, importId);
    expect(rows[0]).toMatchObject({ outcome: "failed", reason: expect.stringContaining("ordered_on must be a real day written as YYYY-MM-DD") });
    expect(String(rows[0]?.reason)).not.toContain("\u0000");
  });

  it("tries a message again when its failure may pass by itself", async () => {
    const admin = await userWithSampleData("Import Passing Failures");
    // Too slow, a connection that broke, two transactions in each other's way, and no answer at all.
    for (const code of ["57014", "08006", "40P01", undefined]) {
      const { importId, messages } = await started(admin, file(goodRow()));
      breakNextStatement(/insert into orders/, Object.assign(new Error("for the test"), code === undefined ? {} : { code }));
      expect(await deliver(messages), String(code)).toMatchObject({ acked: 0, retried: 1 });
      expect(await importRows(admin.orgId, importId), String(code)).toEqual([]);
      expect(await deliver(messages, { attempts: 2 }), String(code)).toMatchObject({ acked: 1, retried: 0 });
      expect((await importRows(admin.orgId, importId)).map((row) => row.outcome), String(code)).toEqual(["done"]);
    }
  });

  it("waits longer before each retry, and never more than a minute", () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([10, 20, 30, 40, 50, 60]);
    expect(IMPORT_RETRIES).toBe(3);
  });

  it("sets aside a message that is not one of ours, and writes nothing", async () => {
    const admin = await userWithSampleData("Import Not Ours");
    const { messages } = await started(admin, file(goodRow()));
    const real = messages[0] as ImportMessage;
    const before = await ordersIn(admin.orgId);
    const begin = sent.length;

    const notOurs = [
      "just text",
      { ...real, envelope: undefined },
      { ...real, importId: "not-a-uuid" },
      { ...real, extra: true },
      { ...real, envelope: { ...real.envelope, role: "admin" } },
      { ...real, rows: [] },
      { ...real, rows: Array.from({ length: 51 }, (_, index) => ({ rowNo: index + 1, fields: [] })) },
      { ...real, rows: [{ rowNo: 1, fields: ["2026-11-02", "A", "B", "1"], price: 1 }] },
    ];
    expect(await deliver(notOurs)).toEqual({ acked: notOurs.length, retried: 0, delays: [] });
    expect(sent.slice(begin)).toEqual([]);
    expect(await ordersIn(admin.orgId)).toBe(before);
  });

  it("writes nothing for an import that the envelope's company does not have", async () => {
    const admin = await userWithSampleData("Import Unknown");
    const { messages } = await started(admin, file(goodRow()));
    const before = await ordersIn(admin.orgId);

    expect(await deliver([{ ...messages[0], importId: crypto.randomUUID() }])).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(admin.orgId)).toBe(before);
  });

  it("does not send an import's rows again while it is still going, and sends them again once it has gone quiet", async () => {
    const admin = await userWithSampleData("Import Under Way");
    const other = await memberOf(admin, "Import Under Way");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, other.userId).run();
    const before = await ordersIn(admin.orgId);
    const csv = file(...Array.from({ length: 60 }, () => goodRow()));
    const { importId, messages } = await started(admin, csv);
    expect(messages).toHaveLength(6);
    // The first message is dealt with. The other five are still on the queue.
    await deliver([messages[0] as ImportMessage]);

    // The same file, from the same admin and from another: nothing is sent, and the import stays the first admin's.
    const again = await start(admin, csv);
    expect(again.result.isError, textOf(again)).toBeFalsy();
    expect(dataOf<Started>(again)).toMatchObject({ sent: false, import: { import_id: importId, status: "running", rows_done: 10 } });
    expect(textOf(again)).toContain(`This file is being imported already, as import ${importId}. Nothing was sent again.`);
    expect(textOf(again)).toContain("Call get_import_status with this import_id");
    const theirs = await start(other, csv);
    expect(theirs.result.isError, textOf(theirs)).toBeFalsy();
    expect(dataOf<Started>(theirs)).toMatchObject({ sent: false, import: { import_id: importId } });
    expect(textOf(theirs)).toContain("which another admin of your company started. Nothing was sent again.");
    expect(takeQueued()).toEqual([]);
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "queued", created_by: admin.userId });

    // Nine quiet minutes are not enough: its messages may still be waiting their turn.
    await goQuiet(admin.orgId, importId, 9);
    expect(dataOf<Started>(await start(admin, csv))).toMatchObject({ sent: false });
    expect(takeQueued()).toEqual([]);

    // Eleven are: the other messages were lost. The status says so, and what to do.
    await goQuiet(admin.orgId, importId, 2);
    const quiet = await status(admin, importId);
    expect(dataOf<Status>(quiet).imports[0]).toMatchObject({ status: "stalled", finished: false, rows_done: 10, stopped_why: WENT_QUIET });
    expect(textOf(quiet)).toContain("stalled. Nothing has happened to this import for 10 minutes");
    expect(textOf(quiet)).not.toContain("Ask again");
    // The same file, sent again, sends every row again, and only the lost ones are written.
    const resent = await start(admin, csv);
    expect(dataOf<Started>(resent)).toMatchObject({ sent: true, import: { import_id: importId } });
    expect(textOf(resent)).toContain(`This file was sent before, as import ${importId}, and had not finished. It goes on now where it stopped`);
    const all = takeQueued();
    expect(all.flatMap((message) => message.rows.map((row) => row.rowNo))).toEqual(Array.from({ length: 60 }, (_, index) => index + 1));
    await deliver(all);
    expect(await ordersIn(admin.orgId)).toBe(before + 60);
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 60, rows_failed: 0 });
  });

  it("counts an import's quiet minutes from the last row dealt with, not from when it started", async () => {
    const admin = await userWithSampleData("Import Long Running");
    const csv = file(...Array.from({ length: 60 }, () => goodRow()));
    const { importId, messages } = await started(admin, csv);

    // Started eleven minutes ago, and its first message has only just been dealt with: it is still going.
    await sql("update imports set updated_at = updated_at - interval '11 minutes' where org_id = $1 and import_id = $2::uuid", [admin.orgId, importId]);
    await deliver([messages[0] as ImportMessage]);
    expect(dataOf<Started>(await start(admin, csv))).toMatchObject({ sent: false, import: { status: "running", rows_done: 10 } });
    expect(takeQueued()).toEqual([]);
  });

  it("marks an import as stalled when a message kept failing, and goes on when the same file is sent again", async () => {
    const admin = await userWithSampleData("Import Stalled");
    const before = await ordersIn(admin.orgId);
    const csv = file(goodRow(), goodRow(), goodRow());
    const { importId, messages } = await started(admin, csv);

    // The message failed four times, and Cloudflare moved it to the dead-letter queue. The note is the bookkeeping identity's.
    const lines = await logged("import_dead_letter", async () => {
      expect(await deliverDead(messages)).toMatchObject({ acked: 1, retried: 0 });
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^\\{"event":"import_dead_letter","tenant":"org:${admin.orgId}","user":"${admin.userId}","import":"${importId}"`));
    expect(lines[0]).toContain('"actor":"import-bookkeeping","outcome":"stalled"');
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "stalled", stopped_why: STALLED });
    const shown = await status(admin, importId);
    expect(dataOf<Status>(shown).imports[0]).toMatchObject({ status: "stalled", finished: false, rows_done: 0, stopped_why: STALLED });
    expect(textOf(shown)).toContain("stalled. Some rows could not be imported");

    // If the dead-letter queue's consumer cannot reach the database, it tries again a minute later.
    breakNextStatement(/^begin/, new Error("connect ETIMEDOUT"));
    expect(await deliverDead(messages)).toEqual({ acked: 0, retried: 1, delays: [60] });
    // Sending the same file again starts it again, and this time the work goes through.
    const again = await start(admin, csv);
    expect(dataOf<Started>(again)).toMatchObject({ sent: true, import: { import_id: importId, status: "queued" } });
    await deliver(takeQueued());
    expect(dataOf<Status>(await status(admin, importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 3 });
    expect(await ordersIn(admin.orgId)).toBe(before + 3);
  });
});

// ---------------------------------------------------------------------------
// Authority at run time
// ---------------------------------------------------------------------------

describe("the right to import, as things stand when the work runs", () => {
  it("stops the import, with the reason, when the person who started it was removed, and writes nothing", async () => {
    const admin = await userWithSampleData("Import Removed");
    const other = await memberOf(admin, "Import Removed");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, other.userId).run();
    const before = await ordersIn(admin.orgId);
    const { importId, messages } = await started(admin, file(goodRow(), goodRow()));

    // Another admin removes the one who started it, before the work runs.
    const removed = await mcpClient(other.accessToken).callTool("remove_member", { email: await emailOf(admin.userId) });
    expect(removed.result.isError, textOf(removed)).toBeFalsy();

    expect(await deliver(messages)).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(admin.orgId)).toBe(before);
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "refused", stopped_why: NO_LONGER_A_MEMBER });
    expect(await importRows(admin.orgId, importId)).toEqual([]);
  });

  it("checks the right again before every row: made a member half way through a message, the rest of it is not written", async () => {
    const admin = await userWithSampleData("Import Demoted");
    const before = await ordersIn(admin.orgId);
    const { importId, messages } = await started(admin, file(goodRow(), goodRow(), goodRow(), goodRow(), goodRow()));

    // The role as the sign-in database gives it: admin for the envelope's check and the first two rows, then member.
    const real = companies.currentRole;
    let asked = 0;
    const roles = vi.spyOn(companies, "currentRole").mockImplementation(async (...args) => {
      asked += 1;
      return asked <= 3 ? real(...args) : "member";
    });
    let noted: string[] = [];
    try {
      noted = await logged("import_noted", async () => {
        expect(await deliver(messages)).toMatchObject({ acked: 1, retried: 0 });
      });
    } finally {
      roles.mockRestore();
    }
    expect(await ordersIn(admin.orgId)).toBe(before + 2);
    expect((await importRows(admin.orgId, importId)).map((row) => row.row_no)).toEqual([1, 2]);
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "refused", stopped_why: NO_LONGER_AN_ADMIN });
    // The refusal was written by the bookkeeping identity, and the log says so.
    expect(noted).toHaveLength(1);
    expect(noted[0]).toMatch(new RegExp(`^\\{"event":"import_noted","tenant":"org:${admin.orgId}","user":"${admin.userId}","import":"${importId}"`));
    expect(noted[0]).toContain('"actor":"import-bookkeeping","outcome":"refused","changed":true');
    const shown = await status(admin, importId);
    expect(dataOf<Status>(shown).imports[0]).toMatchObject({ status: "refused", finished: false, rows_done: 2, stopped_why: NO_LONGER_AN_ADMIN });
    expect(textOf(shown)).toContain("2 of 5 rows imported as orders, 0 failed.");

    // A later message of the same import writes nothing, even now that the role is admin again.
    expect(await deliver(messages)).toMatchObject({ acked: 1 });
    expect(await ordersIn(admin.orgId)).toBe(before + 2);
  });

  it("goes on with a refused import when another admin sends its file again, as theirs", async () => {
    const admin = await userWithSampleData("Import Taken Over");
    const other = await memberOf(admin, "Import Taken Over");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, other.userId).run();
    const before = await ordersIn(admin.orgId);
    const csv = file(goodRow(), goodRow(), goodRow());
    const { importId, messages } = await started(admin, csv);

    // The first admin is made a member before the work runs: the import is refused, and nothing is written.
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, admin.userId).run();
    await deliver(messages);
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "refused", created_by: admin.userId });

    // The other admin sends the same file: it is theirs now, and it goes through.
    const again = await start(other, csv);
    expect(dataOf<Started>(again)).toMatchObject({ sent: true, import: { import_id: importId, status: "queued", stopped_why: null } });
    await deliver(takeQueued());
    expect(await ordersIn(admin.orgId)).toBe(before + 3);
    expect(await importOf(admin.orgId, importId)).toMatchObject({ state: "queued", created_by: other.userId });
    expect(dataOf<Status>(await status(other, importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 3 });
  });

  it("writes nothing for a message from before the import changed hands, and stops nothing with it", async () => {
    const admin = await userWithSampleData("Import Handed Over");
    const other = await memberOf(admin, "Import Handed Over");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, other.userId).run();
    const before = await ordersIn(admin.orgId);
    const csv = file(goodRow(), goodRow());
    const first = await started(admin, csv);

    // The first admin's messages went quiet, and the second admin sends the same file. The import is theirs now, and their messages carry the same rows.
    await goQuiet(admin.orgId, first.importId, 11);
    const theirs = await start(other, csv);
    expect(dataOf<Started>(theirs).import.import_id).toBe(first.importId);
    const theirMessages = takeQueued();
    expect(theirMessages[0]?.envelope.userId).toBe(other.userId);
    expect(await importOf(admin.orgId, first.importId)).toMatchObject({ created_by: other.userId });

    // The first admin's message arrives late, while that admin may still import: nothing is written. The import is not theirs any more.
    expect(await deliver(first.messages)).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(admin.orgId)).toBe(before);

    // Nor after that admin is removed: nothing is written, and the import is not stopped.
    await mcpClient(other.accessToken).callTool("remove_member", { email: await emailOf(admin.userId) });
    expect(await deliver(first.messages)).toMatchObject({ acked: 1 });
    expect(await deliverDead(first.messages)).toMatchObject({ acked: 1 });
    expect(await importOf(admin.orgId, first.importId)).toMatchObject({ state: "queued", stopped_why: null });
    expect(await ordersIn(admin.orgId)).toBe(before);

    await deliver(theirMessages);
    expect(await ordersIn(admin.orgId)).toBe(before + 2);
    expect(dataOf<Status>(await status(other, first.importId)).imports[0]).toMatchObject({ status: "finished", rows_done: 2 });
  });
});

// ---------------------------------------------------------------------------
// The status
// ---------------------------------------------------------------------------

describe("the status of an import", () => {
  it("is shown to the person who started it only", async () => {
    const admin = await userWithSampleData("Import Own Only");
    const other = await memberOf(admin, "Import Own Only");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, other.userId).run();
    const csv = file(goodRow());
    const { importId, messages } = await started(admin, csv);

    expectRefusal(await status(other, importId), `You have no import ${importId}.`);
    // The import finishes. The other admin then sends the same file: they are told that it was imported, and by whom.
    await deliver(messages);
    const same = await start(other, csv);
    expect(same.result.isError, textOf(same)).toBeFalsy();
    expect(dataOf<Started>(same)).toMatchObject({ sent: false, import: { import_id: importId, status: "finished" } });
    expect(textOf(same)).toContain(`This file was imported already, as import ${importId}, which another admin of your company started. Nothing was imported again.`);
    expect(takeQueued()).toEqual([]);
    // It stays the first admin's.
    expect(dataOf<Status>(await status(other))).toEqual({ imports: [] });
    expect(textOf(await status(other))).toBe("You have started no imports. bulk_import_orders starts one.");
    expect(dataOf<Status>(await status(admin)).imports.map((summary) => summary.import_id)).toEqual([importId]);
  });

  it("keeps a long list of failures short, and lists the newest five imports", async () => {
    const admin = await userWithSampleData("Import Many Failures");
    const { importId, messages } = await started(admin, file(...Array.from({ length: 30 }, (_, index) => `2026-11-02,Nobody ${index},Sugar 5kg,1`)));
    await deliver(messages);

    const shown = await status(admin, importId);
    const one = dataOf<Status>(shown).imports[0];
    expect(one).toMatchObject({ rows_failed: 30, more_failures: 10 });
    expect(one?.failures).toHaveLength(20);
    expect(one?.failures[0]).toEqual({ row_no: 1, reason: expect.stringContaining('No customer "Nobody 0" was found.') });
    // In the order of the file, so that the user can go down it.
    expect(one?.failures.map((failure) => failure.row_no)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(textOf(shown)).toContain("... and 10 more failed rows.");

    for (let more = 0; more < 6; more += 1) await started(admin, file(goodRow()));
    const listed = dataOf<Status>(await status(admin)).imports;
    expect(listed).toHaveLength(5);
    expect(listed.every((summary) => summary.failures.length === 0)).toBe(true);
    expect(listed.map((summary) => summary.import_id)).not.toContain(importId);
  });
});

// ---------------------------------------------------------------------------
// The queues
// ---------------------------------------------------------------------------

describe("the queues", () => {
  it("are the ones in wrangler.jsonc, named after this step's Worker", async () => {
    const config = (await import("../wrangler.jsonc?raw")).default as string;
    const worker = /"name":\s*"([^"]+)"/.exec(config)?.[1];
    expect(worker).toBe("learn-mcp-step-19");
    expect(IMPORT_QUEUE).toBe(`${worker}-order-imports`);
    expect(IMPORT_DEAD_LETTER_QUEUE).toBe(`${worker}-order-imports-dlq`);
    expect(config).toContain(`"queue": "${IMPORT_QUEUE}",\n        "binding": "ORDER_IMPORTS"`);
    expect(config).toContain(`"dead_letter_queue": "${IMPORT_DEAD_LETTER_QUEUE}"`);
    expect(config).toContain(`"max_retries": ${IMPORT_RETRIES},`);
    // One message for each invocation, and at most two at once: what the Free plan allows (see src/csv.ts).
    expect(config).toContain(`"queue": "${IMPORT_QUEUE}",\n        // One message (10 rows) for each invocation.`);
    expect(config).toMatch(/"queue": "learn-mcp-step-19-order-imports",[^}]*"max_batch_size": 1,[^}]*"max_concurrency": 2,/);
  });

  it("are given only messages the consumer reads, inside the queue's limits, even for a file of the biggest rows", async () => {
    const admin = await userWithSampleData("Import Biggest Rows");
    // Two rows as big as a row may be, in the characters that take the most room in JSON (half of a pair of
    // UTF-16 characters, on its own, is written as six), and a hundred rows of letters that take three bytes each.
    const biggest = Array.from({ length: MOST_FIELDS }, () => "\ud800".repeat(MOST_FIELD_CHARACTERS)).join(",");
    const wide = `2026-11-02,${"€".repeat(120)},Sugar 5kg,1`;
    const csv = file(biggest, biggest, ...Array.from({ length: 100 }, () => wide), goodRow());
    expect(csv.length).toBeLessThanOrEqual(MOST_IMPORT_CHARACTERS);

    const callsBefore = sendCalls.length;
    const { importId, messages } = await started(admin, csv);
    const calls = sendCalls.slice(callsBefore);
    // A queue takes at most 128 KB in one message, and 100 messages or 256 KB in one call.
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call.length).toBeLessThanOrEqual(MOST_MESSAGES_IN_A_CALL);
      expect(jsonBytes(call)).toBeLessThanOrEqual(256_000);
    }
    expect(messages.length).toBeGreaterThan(3);
    for (const message of messages) {
      expect(jsonBytes(message)).toBeLessThanOrEqual(128_000);
      expect(importMessageSchema.safeParse(message).success).toBe(true);
    }

    // And the consumer reads every one of them: each row is dealt with, the biggest as bad rows.
    expect(await deliver(messages)).toMatchObject({ acked: messages.length, retried: 0 });
    const shown = dataOf<Status>(await status(admin, importId)).imports[0];
    expect(shown).toMatchObject({ status: "finished", total_rows: 103, rows_done: 1, rows_failed: 102 });
    expect(shown?.failures[0]).toEqual({ row_no: 1, reason: expect.stringContaining(`It has ${MOST_FIELDS} fields, not 4`) });
    expect(shown?.failures[2]?.reason).toContain("No customer");
  });

  it("leave a batch from a queue this Worker does not know to be tried again, and say so in the log", async () => {
    const log = vi.spyOn(console, "error");
    try {
      expect(await deliver([{ anything: 1 }, { anything: 2 }], { queue: "some-other-queue" })).toEqual({ acked: 0, retried: 2, delays: [] });
      expect(log.mock.calls.map((call) => String(call[0]))).toContain('{"event":"queue_unknown","queue":"some-other-queue","messages":2}');
    } finally {
      log.mockRestore();
    }
  });

  it("log one line for each message, with the company first, and nothing of the file", async () => {
    const admin = await userWithSampleData("Import Log");
    const { messages } = await started(admin, file("2026-11-02,Lahore Traders,Cooking Oil 5L,7", "2026-11-02,Secret Customer Name,Sugar 5kg,1"));
    const log = vi.spyOn(console, "log");
    try {
      await deliver(messages);
      const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"import_batch"'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(new RegExp(`^\\{"event":"import_batch","tenant":"org:${admin.orgId}","user":"${admin.userId}"`));
      expect(lines[0]).toContain('"outcome":"imported","done":1,"failed":1,"before":0');
      expect(lines[0]).not.toMatch(/Lahore|Cooking Oil|Secret Customer|Sugar/);
    } finally {
      log.mockRestore();
    }
  });
});
