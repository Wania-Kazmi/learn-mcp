// Bulk imports, across companies.
//
// An import's rows travel on a queue, and are written later, by background
// work that no request is waiting for. What keeps that work inside one
// company is the TENANT ENVELOPE each message carries, and what the work
// does with it: it looks the person up again, finds the import in that
// company only, and writes through forTenant, under row-level security.
//
// Alpha is on the shared tables. Bravo is an enterprise company with a
// database of its own. Each has a customer and a product only it has.

import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { IMPORT_COLUMNS } from "../../src/csv";
import { NO_LONGER_A_MEMBER } from "../../src/import-consumer";
import type { ImportMessage } from "../../src/import-queue";
import { memberOf } from "../../test/companies";
import { deliver, deliverDead, takeQueued } from "../../test/import-queue";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, sql, sqlAsServer, withoutRowLevelSecurity } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, BRAVO_ONLY, BRAVO_OWN, type User, sharedAndDedicated } from "./two-companies";

type Started = { import: { import_id: string } };
const file = (...rows: string[]) => [IMPORT_COLUMNS.join(","), ...rows].join("\n");
const start = (user: { accessToken: string }, csv: string) => mcpClient(user.accessToken).callTool("bulk_import_orders", { csv });
const status = (user: { accessToken: string }, importId: string) => mcpClient(user.accessToken).callTool("get_import_status", { import_id: importId });
const ordersIn = async (orgId: string, database?: typeof DEDICATED) => Number((await sql("select count(*)::int as n from orders where org_id = $1", [orgId], database))[0]?.n);
/**
 * The imports of this file's two companies in one database. Other test files make imports at the same moment, in
 * companies of their own, so a comparison of the whole table before and after would fail for nothing.
 */
const importsIn = (database?: typeof DEDICATED) =>
  sql("select org_id, import_id::text as import_id, state, created_by from imports where org_id = any($1::text[]) order by org_id, import_id", [[alpha.orgId, bravo.orgId]], database);
const emailOf = async (userId: string) => String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>())?.email);
const quantity = () => 1 + Math.floor(Math.random() * 900);

let alpha: User;
let bravo: User;

async function begin(user: User, csv: string): Promise<{ importId: string; messages: ImportMessage[] }> {
  const reply = await start(user, csv);
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return { importId: dataOf<Started>(reply).import.import_id, messages: takeQueued() };
}

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
});

// The tests' queue is shared by the tests of this file. A test that fails half way must not leave messages for the next.
beforeEach(() => {
  takeQueued();
});

describe("an import writes into its own company only", () => {
  it("records each company's rows in that company, in that company's own database", async () => {
    const alphaBefore = { shared: await ordersIn(alpha.orgId), dedicated: await ordersIn(alpha.orgId, DEDICATED) };
    const bravoBefore = { shared: await ordersIn(bravo.orgId), dedicated: await ordersIn(bravo.orgId, DEDICATED) };
    const alphaFile = await begin(alpha, file(`2026-11-02,${ALPHA_OWN.customer},${ALPHA_OWN.product},${quantity()}`, `2026-11-02,${BRAVO_OWN.customer},${ALPHA_OWN.product},1`, `2026-11-02,${ALPHA_OWN.customer},${BRAVO_OWN.product},1`));
    const bravoFile = await begin(bravo, file(`2026-11-02,${BRAVO_OWN.customer},${BRAVO_OWN.product},${quantity()}`, `2026-11-02,${ALPHA_OWN.email},${BRAVO_OWN.product},1`));

    // Each company's route is known from its own call above. Bravo's work then opens Bravo's database and no other.
    const openedBefore = opened.length;
    await deliver(bravoFile.messages);
    expect(new Set(opened.slice(openedBefore))).toEqual(new Set([DEDICATED]));
    await deliver(alphaFile.messages);

    // Alpha's order is in the shared database, Bravo's in Bravo's own, and neither in the other.
    expect(await ordersIn(alpha.orgId)).toBe(alphaBefore.shared + 1);
    expect(await ordersIn(alpha.orgId, DEDICATED)).toBe(alphaBefore.dedicated);
    expect(await ordersIn(bravo.orgId, DEDICATED)).toBe(bravoBefore.dedicated + 1);
    expect(await ordersIn(bravo.orgId)).toBe(bravoBefore.shared);

    // A customer or product of the other company is "not found", in the same words as a name nobody has.
    const alphaShown = textOf(await status(alpha, alphaFile.importId));
    expect(alphaShown).toContain(`row 2: No customer "${BRAVO_OWN.customer}" was found.`);
    expect(alphaShown).toContain(`row 3: No product "${BRAVO_OWN.product}" was found.`);
    expect(textOf(await status(bravo, bravoFile.importId))).toContain(`row 2: No customer "${ALPHA_OWN.email}" was found.`);
    // Nothing of the other company comes back, apart from the names the file itself held.
    const own = (text: string, ...names: string[]) => names.reduce((left, name) => left.split(name).join(""), text);
    expect(own(alphaShown, BRAVO_OWN.customer, BRAVO_OWN.product)).not.toMatch(BRAVO_ONLY);
    expect(own(textOf(await status(bravo, bravoFile.importId)), ALPHA_OWN.email)).not.toMatch(ALPHA_ONLY);
  });

  it("keeps each import in its company's own database", async () => {
    const shared = await importsIn();
    const dedicated = await importsIn(DEDICATED);
    expect(shared.some((row) => row.org_id === alpha.orgId)).toBe(true);
    expect(shared.some((row) => row.org_id === bravo.orgId)).toBe(false);
    expect(dedicated.some((row) => row.org_id === bravo.orgId)).toBe(true);
    expect(dedicated.some((row) => row.org_id === alpha.orgId)).toBe(false);
  });
});

describe("a message that does not fit together", () => {
  it("writes nothing when its envelope names one company and its import is another's", async () => {
    const alphaFile = await begin(alpha, file(`2026-11-03,${ALPHA_OWN.customer},${ALPHA_OWN.product},${quantity()}`));
    const bravoFile = await begin(bravo, file(`2026-11-03,${BRAVO_OWN.customer},${BRAVO_OWN.product},${quantity()}`));
    const before = { alpha: await ordersIn(alpha.orgId), bravo: await ordersIn(bravo.orgId, DEDICATED), shared: await importsIn(), dedicated: await importsIn(DEDICATED) };

    const swapped = [
      { ...alphaFile.messages[0], importId: bravoFile.importId },
      { ...bravoFile.messages[0], importId: alphaFile.importId },
    ];
    expect(await deliver(swapped)).toMatchObject({ acked: 2, retried: 0 });
    expect(await deliverDead(swapped)).toMatchObject({ acked: 2 });

    expect(await ordersIn(alpha.orgId)).toBe(before.alpha);
    expect(await ordersIn(bravo.orgId, DEDICATED)).toBe(before.bravo);
    // Nobody's import was stopped either.
    expect(await importsIn()).toEqual(before.shared);
    expect(await importsIn(DEDICATED)).toEqual(before.dedicated);
  });

  it("refuses an envelope whose person is not a member of its company, and stops nobody else's import with it", async () => {
    const bravoFile = await begin(bravo, file(`2026-11-04,${BRAVO_OWN.customer},${BRAVO_OWN.product},${quantity()}`));
    const before = await ordersIn(bravo.orgId, DEDICATED);

    // Bravo's company and import, with Alpha's admin as the person: Alpha's admin is not a member of Bravo.
    const forged = { ...bravoFile.messages[0], envelope: { ...bravoFile.messages[0]?.envelope, userId: alpha.userId } };
    expect(await deliver([forged])).toMatchObject({ acked: 1, retried: 0 });
    expect(await ordersIn(bravo.orgId, DEDICATED)).toBe(before);
    // The import is Bravo's admin's: a message naming somebody else cannot stop it.
    expect((await importsIn(DEDICATED)).find((row) => row.import_id === bravoFile.importId)).toMatchObject({ state: "queued", created_by: bravo.userId });

    // Bravo's own message then goes through.
    await deliver(bravoFile.messages);
    expect(await ordersIn(bravo.orgId, DEDICATED)).toBe(before + 1);
  });

  it("takes no role, and nothing else, in the envelope", async () => {
    const alphaFile = await begin(alpha, file(`2026-11-05,${ALPHA_OWN.customer},${ALPHA_OWN.product},${quantity()}`));
    const before = await ordersIn(alpha.orgId);
    const message = alphaFile.messages[0] as ImportMessage;
    for (const envelope of [{ ...message.envelope, role: "admin" }, { ...message.envelope, orgId: "org:another" }, { orgId: message.envelope.orgId, userId: message.envelope.userId }]) {
      expect(await deliver([{ ...message, envelope }])).toMatchObject({ acked: 1, retried: 0 });
    }
    expect(await ordersIn(alpha.orgId)).toBe(before);
  });
});

describe("the status of another company's import", () => {
  it("is 'no import of yours', in the same words as an id nobody has", async () => {
    const bravoFile = await begin(bravo, file(`2026-11-06,${BRAVO_OWN.customer},${BRAVO_OWN.product},${quantity()}`));
    const nobodys = crypto.randomUUID();

    const theirs = await status(alpha, bravoFile.importId);
    const none = await status(alpha, nobodys);
    expect(theirs.result.isError).toBe(true);
    expect(textOf(theirs).split(bravoFile.importId).join("<id>")).toBe(textOf(none).split(nobodys).join("<id>"));
    expect(JSON.stringify(theirs.result)).not.toMatch(BRAVO_ONLY);
  });

  it("is kept apart by the query alone, and by row-level security alone", async () => {
    const alphaFile = await begin(alpha, file(`2026-11-07,${ALPHA_OWN.customer},${ALPHA_OWN.product},${quantity()}`));
    // With row-level security out of the way, the query alone still finds Alpha's import for Alpha only.
    await withoutRowLevelSecurity(async () => {
      expect((await status(alpha, alphaFile.importId)).result.isError).toBeFalsy();
      expect((await status(bravo, alphaFile.importId)).result.isError).toBe(true);
    });
    // As the server's database user, with no company named in the query: only the company that is set.
    const everyImport = "select org_id from imports";
    const alphas = await sqlAsServer(alpha.orgId, everyImport);
    expect(alphas.length).toBeGreaterThan(0);
    expect(alphas.every((row) => row.org_id === alpha.orgId)).toBe(true);
    expect(await sqlAsServer(null, everyImport)).toEqual([]);
    expect((await sqlAsServer(null, "select org_id from import_rows")).length).toBe(0);
  });
});

describe("authority at run time", () => {
  it("refuses the batches that come after the person who started the import was removed, and writes none of them", async () => {
    // A second admin of Alpha's, who will remove the first.
    const second = await memberOf(alpha, "Alpha Admin");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(alpha.orgId, second.userId).run();
    // The first admin of this test is a new one, so that removing them does not spoil the other tests.
    const starter = await memberOf(alpha, "Alpha Admin");
    await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(alpha.orgId, starter.userId).run();

    const rows = Array.from({ length: 120 }, (_, index) => `2026-11-08,${ALPHA_OWN.customer},${ALPHA_OWN.product},${index + 1}`);
    const reply = await start(starter, file(...rows));
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const importId = dataOf<Started>(reply).import.import_id;
    const messages = takeQueued();
    expect(messages).toHaveLength(12);
    const before = await ordersIn(alpha.orgId);

    // The first message is imported.
    await deliver([messages[0]]);
    expect(await ordersIn(alpha.orgId)).toBe(before + 10);

    // Then the second admin removes the one who started it.
    const removed = await mcpClient(second.accessToken).callTool("remove_member", { email: await emailOf(starter.userId) });
    expect(removed.result.isError, textOf(removed)).toBeFalsy();

    // The other eleven come, are refused, and nothing of them is written.
    expect(await deliver(messages.slice(1))).toMatchObject({ acked: 11, retried: 0 });
    expect(await ordersIn(alpha.orgId)).toBe(before + 10);
    expect((await sql("select state, stopped_why from imports where org_id = $1 and import_id = $2::uuid", [alpha.orgId, importId]))[0]).toEqual({ state: "refused", stopped_why: NO_LONGER_A_MEMBER });
    expect(await sql("select count(*)::int as n from import_rows where org_id = $1 and import_id = $2::uuid", [alpha.orgId, importId])).toEqual([{ n: 10 }]);

    // The removed person cannot ask about it any more: their next call is refused at the front door.
    const after = await mcpClient(starter.accessToken).raw("tools/call", { name: "get_import_status", arguments: { import_id: importId } });
    expect(after.status).toBe(401);
  });
});
