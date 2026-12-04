// Drafts and counts, across companies and across people.
//
// A draft purchase order and a count of calls live in a Durable Object. What keeps
// one person's object from another's is its NAME: "org:<orgId>:user:<userId>",
// built from the verified ids by one helper. So the questions here are about
// names: can any call reach an object under another name, and does an object
// under one name ever show what belongs to another?
//
// Alpha and Bravo are two companies in the same tables. Each has a supplier
// and a product that only it has.

import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callerOf, myState } from "../../src/my-state";
import { tenantObjectName } from "../../src/tenant";
import type { Draft, UserState } from "../../src/user-state";
import { memberOf } from "../../test/companies";
import type { Connection } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { opened, sql, tenantFor } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, BRAVO_ONLY, BRAVO_OWN, type User, alphaAndBravo } from "./two-companies";

type Who = { accessToken: string; orgId: string; userId: string };
type Viewed = { draft: { supplier: string; lines: { sku: string; name: string; quantity: number }[] } | null };
type Submitted = { order: { po_number: string; supplier: string }; recordedBefore: boolean };

/** What only Bravo has, without the three things this file itself sends as a product. */
const BRAVO_ONLY_BUT_WHAT_WAS_SENT = /Only In Bravo Stores|Turbat|PO-9500|bravoonly/i;
const add = (who: Who, input: Record<string, unknown>) => mcpClient(who.accessToken).callTool("add_to_po_draft", input);
const view = (who: Who) => mcpClient(who.accessToken).callTool("view_po_draft");
const inTheObject = (who: { orgId: string; userId: string }) =>
  runInDurableObject(env.USER_STATE.getByName(tenantObjectName(who)), (_instance: UserState, state) => state.storage.kv.get<Draft>("draft") ?? null);
const idOf = (who: { orgId: string; userId: string }) => env.USER_STATE.idFromName(tenantObjectName(who)).toString();
const draftOrders = (orgId: string) => sql("select 'PO-' || po_number as po_number, requested_by from purchase_orders where org_id = $1 and submission_key is not null order by po_number", [orgId]);

/**
 * The message of what a call to the object threw, or a note that it threw nothing.
 *
 * A stub's answer is a promise of a special kind: looking at one of its
 * properties starts another call to the object. So it is awaited plainly
 * here, and never handed to expect(...).rejects, which looks at it more
 * closely and leaves such calls behind, unanswered.
 */
async function refusal(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "it was not refused";
}

let alpha: User;
let bravo: User;
/** A plain member of Alpha: a colleague of Alpha's admin. */
let colleague: Connection;

beforeAll(async () => {
  ({ alpha, bravo } = await alphaAndBravo());
  colleague = await memberOf(alpha, "Alpha Admin");
  // Each admin has a draft of their own, made of what only their company has.
  for (const [who, own] of [[alpha, ALPHA_OWN], [bravo, BRAVO_OWN]] as const) {
    const reply = await add(who, { lines: [{ product: own.sku, quantity: 3 }] });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
  }
});

// ---------------------------------------------------------------------------
// Each person's own
// ---------------------------------------------------------------------------

describe("a draft belongs to one person in one company", () => {
  it("shows each company's admin their own draft, and nothing of the other's", async () => {
    const mine = await view(alpha);
    const theirs = await view(bravo);

    expect(dataOf<Viewed>(mine).draft).toMatchObject({ supplier: ALPHA_OWN.supplier, lines: [{ sku: ALPHA_OWN.sku, name: ALPHA_OWN.product, quantity: 3 }] });
    expect(dataOf<Viewed>(theirs).draft).toMatchObject({ supplier: BRAVO_OWN.supplier, lines: [{ sku: BRAVO_OWN.sku, name: BRAVO_OWN.product, quantity: 3 }] });
    expect(JSON.stringify(mine.result)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(theirs.result)).not.toMatch(ALPHA_ONLY);
  });

  it("is not seen, changed or submitted by a colleague in the same company", async () => {
    const before = await inTheObject(alpha);

    expect(dataOf<Viewed>(await view(colleague)).draft).toBeNull();
    expect(textOf(await mcpClient(colleague.accessToken).callTool("clear_po_draft"))).toBe("You have no draft purchase order, so there was nothing to clear.");
    expect(textOf(await mcpClient(colleague.accessToken).callTool("submit_po_draft"))).toContain("You have no draft purchase order to submit.");
    // The colleague's own draft is another draft.
    await add(colleague, { lines: [{ product: "SUGAR-5", quantity: 1 }] });
    expect((await inTheObject(colleague))?.key).not.toBe(before?.key);

    expect(await inTheObject(alpha)).toEqual(before);
  });

  it("cannot hold another company's product: it is not found, in the words for a product nobody has", async () => {
    const before = await inTheObject(alpha);
    const line = (product: string) => add(alpha, { lines: [{ product, quantity: 1 }] });
    // By its code, by its name, and by the marked name of Bravo's copy of a product both companies have.
    const theirCode = await line(BRAVO_OWN.sku);
    const theirName = await line(BRAVO_OWN.product);
    const theirCopy = await line("Sugar 5kg (bravo)");
    const noCode = await line("NO-SUCH-CODE");
    const noName = await line("No Such Product Anywhere");

    for (const reply of [theirCode, theirName, theirCopy, noCode, noName]) expect(reply.result.isError).toBe(true);
    // The same sentence, whichever product it is about.
    const sentence = (text: string, name: string) => text.split(name).join("<name>");
    expect(sentence(textOf(theirCode), BRAVO_OWN.sku)).toBe(sentence(textOf(noCode), "NO-SUCH-CODE"));
    expect(sentence(textOf(theirName), BRAVO_OWN.product)).toBe(sentence(textOf(noName), "No Such Product Anywhere"));
    expect(sentence(textOf(theirCopy), "Sugar 5kg (bravo)")).toBe(sentence(textOf(noName), "No Such Product Anywhere"));
    for (const reply of [theirCode, theirName, theirCopy]) expect(textOf(reply)).not.toMatch(BRAVO_ONLY_BUT_WHAT_WAS_SENT);
    expect(await inTheObject(alpha)).toEqual(before);
  });

  it("is two drafts for one person who belongs to two companies", async () => {
    // Alpha's admin, verified for Bravo: the same person's id, another company's.
    const elsewhere = tenantFor(bravo.orgId, { userId: alpha.userId });
    expect(await myState(elsewhere).view(callerOf(elsewhere))).toEqual({ draft: null, lastOrder: null });

    const elsewhereLine = { sku: "ELSE-1", name: "Made in the other company", unit: "box", quantity: 9 };
    await myState(elsewhere).putOnDraft(callerOf(elsewhere), { supplier: { name: "A supplier in the other company" }, lines: [elsewhereLine] });

    // Three objects: the person here, the person there, and the other company's own admin.
    expect(new Set([idOf(alpha), idOf(elsewhere), idOf(bravo)]).size).toBe(3);
    expect((await inTheObject(alpha))?.lines).toEqual([{ sku: ALPHA_OWN.sku, name: ALPHA_OWN.product, unit: "crate", quantity: 3 }]);
    expect((await inTheObject(bravo))?.lines).toEqual([{ sku: BRAVO_OWN.sku, name: BRAVO_OWN.product, unit: "crate", quantity: 3 }]);
    expect((await inTheObject(elsewhere))?.lines).toEqual([elsewhereLine]);
  });

  it("is refused by the object itself when the call is made for somebody else", async () => {
    // What a mistake in the server's own code would look like: Alpha's object, asked for on Bravo's behalf.
    const alphasObject = myState(tenantFor(alpha.orgId, { userId: alpha.userId }));
    for (const stranger of [callerOf(tenantFor(bravo.orgId, { userId: bravo.userId })), callerOf(tenantFor(alpha.orgId, { userId: colleague.userId })), callerOf(tenantFor(bravo.orgId, { userId: alpha.userId }))]) {
      expect(await refusal(() => alphasObject.view(stranger))).toMatch(/does not belong/);
      expect(await refusal(() => alphasObject.takeOffDraft(stranger, null))).toMatch(/does not belong/);
      expect(await refusal(() => alphasObject.countWrite(stranger))).toMatch(/does not belong/);
    }
    expect((await inTheObject(alpha))?.lines).toEqual([{ sku: ALPHA_OWN.sku, name: ALPHA_OWN.product, unit: "crate", quantity: 3 }]);
  });
});

// ---------------------------------------------------------------------------
// Where the order goes
// ---------------------------------------------------------------------------

describe("submitting a draft", () => {
  it("records the order in the person's own company, on one connection", async () => {
    const start = opened.length;
    const theirs = await mcpClient(bravo.accessToken).callTool("submit_po_draft");
    expect(theirs.result.isError, textOf(theirs)).toBeFalsy();
    // One connection, for the one transaction that records the order.
    expect(opened.slice(start)).toHaveLength(1);
    const mine = await mcpClient(alpha.accessToken).callTool("submit_po_draft");
    expect(mine.result.isError, textOf(mine)).toBeFalsy();

    expect(dataOf<Submitted>(theirs).order.supplier).toBe(BRAVO_OWN.supplier);
    expect(dataOf<Submitted>(mine).order.supplier).toBe(ALPHA_OWN.supplier);
    // An order number is counted in each company on its own, so one company's new number can be a number the
    // other has too. Apart from its own number, neither answer holds anything of the other company.
    const apartFromItsNumber = (reply: typeof mine) => JSON.stringify(reply.result).split(dataOf<Submitted>(reply).order.po_number).join("");
    expect(apartFromItsNumber(theirs)).not.toMatch(ALPHA_ONLY);
    expect(apartFromItsNumber(mine)).not.toMatch(BRAVO_ONLY);

    // Each company's order is under its own company, recorded by its own person.
    expect(await draftOrders(bravo.orgId)).toEqual([{ po_number: dataOf<Submitted>(theirs).order.po_number, requested_by: bravo.userId }]);
    expect(await draftOrders(alpha.orgId)).toEqual([{ po_number: dataOf<Submitted>(mine).order.po_number, requested_by: alpha.userId }]);
  });
});

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

describe("how an object gets its name", () => {
  it("is from the verified company and person, for every object there is", async () => {
    // Everybody in this file who has used their object, under the only name the server builds for them.
    const elsewhere = tenantFor(bravo.orgId, { userId: alpha.userId });
    await myState(elsewhere).countWrite(callerOf(elsewhere));
    await add(colleague, { lines: [{ product: "SUGAR-5", quantity: 1 }] });
    const expected = [alpha, bravo, colleague, elsewhere].map(idOf);

    const there = (await listDurableObjectIds(env.USER_STATE)).map((id) => id.toString());
    for (const id of expected) expect(there).toContain(id);
    // And no object exists under any other name: not for a company alone, a person alone, or anything a tool was sent.
    expect(there.filter((id) => !expected.includes(id))).toEqual([]);
    for (const other of [`org:${alpha.orgId}`, `user:${alpha.userId}`, alpha.userId, alpha.orgId, ALPHA_OWN.supplier, ALPHA_OWN.sku, "SUGAR-5"]) {
      expect(there).not.toContain(env.USER_STATE.idFromName(other).toString());
    }
  });

  it("is built in one place only, and no tool takes anything that could become a name", async () => {
    const sources = import.meta.glob<string>("../../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    for (const [path, text] of Object.entries(sources)) {
      if (path.endsWith("/my-state.ts")) {
        // The one place: the signed-in person's own object, by the helper's name for the verified tenant, and the
        // company's own object, by the same helper.
        expect(code(text).match(/USER_STATE[^\n]*/g)).toEqual([
          "USER_STATE.getByName(tenantObjectName(tenant));",
          'USER_STATE.getByName(tenantObjectName(tenant, "company"));',
        ]);
        continue;
      }
      // Nowhere else is an object looked up at all, by any of the ways there are.
      expect(code(text), path).not.toMatch(/USER_STATE|getByName\(|idFromName\(|idFromString\(|newUniqueId\(/);
    }

    const tools = await mcpClient(alpha.accessToken).listTools();
    const inputsOf = (name: string) => Object.keys((tools.find((tool) => tool.name === name)?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
    // Products, and a note: text a person wrote, never a name of anything. Not even a supplier: it comes from the products.
    expect(inputsOf("add_to_po_draft")).toEqual(["lines", "note"]);
    // And a line holds a product and a quantity, nothing else: no cost, which the server copies from the product.
    const line = ((tools.find((tool) => tool.name === "add_to_po_draft")?.inputSchema as { properties: { lines: { items: { properties: Record<string, unknown> } } } }).properties.lines.items.properties);
    expect(Object.keys(line)).toEqual(["product", "quantity"]);
    expect(inputsOf("view_po_draft")).toEqual([]);
    // And the confirmation of clearing the whole draft: sealed by the server, never a name of anything.
    expect(inputsOf("clear_po_draft")).toEqual(["product", "confirmation"]);
    expect(inputsOf("submit_po_draft")).toEqual(["ordered_on"]);
  });
});

// ---------------------------------------------------------------------------
// A person who is no longer a member
// ---------------------------------------------------------------------------

describe("a person who was removed from the company", () => {
  it("cannot reach the draft they left, by any of the draft tools", async () => {
    const leaver = await memberOf(alpha, "Alpha Admin");
    await add(leaver, { lines: [{ product: "SUGAR-5", quantity: 2 }] });
    const email = (await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(leaver.userId).first<{ email: string }>())?.email;
    const removed = await mcpClient(alpha.accessToken).callTool("remove_member", { email });
    expect(removed.result.isError, textOf(removed)).toBeFalsy();

    // The front door refuses the removed person's very next call, so no tool runs for them.
    for (const [tool, input] of [["view_po_draft", {}], ["add_to_po_draft", { lines: [{ product: "SUGAR-5", quantity: 5 }] }], ["clear_po_draft", {}], ["submit_po_draft", {}]] as const) {
      const response = await mcpClient(leaver.accessToken).raw("tools/call", { name: tool, arguments: input });
      expect(response.status, tool).toBe(401);
    }
    // What they left is still in their own object, out of everybody's reach, until its alarm deletes it within a day.
    expect((await inTheObject(leaver))?.lines).toMatchObject([{ sku: "SUGAR-5", quantity: 2 }]);
    // The admin who removed them sees nothing of it.
    expect(JSON.stringify((await view(alpha)).result)).not.toMatch(/SUGAR-5|Sugar 5kg/);
  });
});
