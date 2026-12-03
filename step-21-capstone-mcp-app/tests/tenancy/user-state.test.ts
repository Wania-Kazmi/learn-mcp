// Drafts and counts, across companies and across people.
//
// A draft order and a count of calls live in a Durable Object. What keeps
// one person's object from another's is its NAME: "org:<orgId>:user:<userId>",
// built from the verified ids by one helper. So the questions here are about
// names: can any call reach an object under another name, and does an object
// under one name ever show what belongs to another?
//
// Alpha is on the shared tables. Bravo is an enterprise company with a
// database of its own. Each has a customer and a product that only it has.

import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callerOf, myState } from "../../src/my-state";
import { tenantObjectName } from "../../src/tenant";
import type { Draft, UserState } from "../../src/user-state";
import { memberOf } from "../../test/companies";
import type { Connection } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, sql, tenantFor } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, BRAVO_ONLY, BRAVO_OWN, type User, sharedAndDedicated } from "./two-companies";

type Who = { accessToken: string; orgId: string; userId: string };
type Viewed = { draft: { customer: { name: string } | null; lines: { product: string; quantity: number }[] } | null };
type Submitted = { order: { order_no: string; customer: string }; recordedBefore: boolean };

const add = (who: Who, input: Record<string, unknown>) => mcpClient(who.accessToken).callTool("add_to_draft", input);
const view = (who: Who) => mcpClient(who.accessToken).callTool("view_draft");
const inTheObject = (who: { orgId: string; userId: string }) =>
  runInDurableObject(env.USER_STATE.getByName(tenantObjectName(who)), (_instance: UserState, state) => state.storage.kv.get<Draft>("draft") ?? null);
const idOf = (who: { orgId: string; userId: string }) => env.USER_STATE.idFromName(tenantObjectName(who)).toString();
const draftOrders = (orgId: string, database?: typeof DEDICATED) =>
  sql("select order_no, created_by from orders where org_id = $1 and submission_key is not null order by order_id", [orgId], database);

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
  ({ alpha, bravo } = await sharedAndDedicated());
  colleague = await memberOf(alpha, "Alpha Admin");
  // Each admin has a draft of their own, made of what only their company has.
  for (const [who, own] of [[alpha, ALPHA_OWN], [bravo, BRAVO_OWN]] as const) {
    const reply = await add(who, { customer: own.customer, items: [{ product: own.product, quantity: 3 }] });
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

    expect(dataOf<Viewed>(mine).draft).toMatchObject({ customer: { name: ALPHA_OWN.customer }, lines: [{ product: ALPHA_OWN.product, quantity: 3 }] });
    expect(dataOf<Viewed>(theirs).draft).toMatchObject({ customer: { name: BRAVO_OWN.customer }, lines: [{ product: BRAVO_OWN.product, quantity: 3 }] });
    expect(JSON.stringify(mine.result)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(theirs.result)).not.toMatch(ALPHA_ONLY);
  });

  it("is not seen, changed or submitted by a colleague in the same company", async () => {
    const before = await inTheObject(alpha);

    expect(dataOf<Viewed>(await view(colleague)).draft).toBeNull();
    expect(textOf(await mcpClient(colleague.accessToken).callTool("clear_draft"))).toBe("You have no draft order, so there was nothing to clear.");
    expect(textOf(await mcpClient(colleague.accessToken).callTool("submit_draft"))).toContain("You have no draft order to submit.");
    // The colleague's own draft is another draft.
    await add(colleague, { items: [{ product: "Sugar 5kg", quantity: 1 }] });
    expect((await inTheObject(colleague))?.key).not.toBe(before?.key);

    expect(await inTheObject(alpha)).toEqual(before);
  });

  it("cannot hold another company's customer or product: they are not found, in the words for a name nobody has", async () => {
    const before = await inTheObject(alpha);
    const theirCustomer = await add(alpha, { customer: BRAVO_OWN.customer });
    const theirEmail = await add(alpha, { customer: BRAVO_OWN.email });
    const theirProduct = await add(alpha, { items: [{ product: BRAVO_OWN.product, quantity: 1 }] });
    const nobody = await add(alpha, { customer: "No Such Customer Anywhere" });
    const nothing = await add(alpha, { items: [{ product: "No Such Product Anywhere", quantity: 1 }] });

    for (const reply of [theirCustomer, theirEmail, theirProduct, nobody, nothing]) expect(reply.result.isError).toBe(true);
    // The same sentence, whichever name it is about.
    const sentence = (text: string, name: string) => text.split(name).join("<name>");
    expect(sentence(textOf(theirCustomer), BRAVO_OWN.customer)).toBe(sentence(textOf(nobody), "No Such Customer Anywhere"));
    expect(sentence(textOf(theirProduct), BRAVO_OWN.product)).toBe(sentence(textOf(nothing), "No Such Product Anywhere"));
    expect(textOf(theirEmail)).toContain(`No customer "${BRAVO_OWN.email}" was found.`);
    expect(await inTheObject(alpha)).toEqual(before);
  });

  it("is two drafts for one person who belongs to two companies", async () => {
    // Alpha's admin, verified for Bravo: the same person's id, another company's.
    const elsewhere = tenantFor(bravo.orgId, { userId: alpha.userId });
    expect(await myState(elsewhere).view(callerOf(elsewhere))).toEqual({ draft: null, lastOrder: null });

    await myState(elsewhere).putOnDraft(callerOf(elsewhere), { lines: [{ product: "Made in the other company", quantity: 9 }] });

    // Three objects: the person here, the person there, and the other company's own admin.
    expect(new Set([idOf(alpha), idOf(elsewhere), idOf(bravo)]).size).toBe(3);
    expect((await inTheObject(alpha))?.lines).toEqual([{ product: ALPHA_OWN.product, quantity: 3 }]);
    expect((await inTheObject(bravo))?.lines).toEqual([{ product: BRAVO_OWN.product, quantity: 3 }]);
    expect((await inTheObject(elsewhere))?.lines).toEqual([{ product: "Made in the other company", quantity: 9 }]);
  });

  it("is refused by the object itself when the call is made for somebody else", async () => {
    // What a mistake in the server's own code would look like: Alpha's object, asked for on Bravo's behalf.
    const alphasObject = myState(tenantFor(alpha.orgId, { userId: alpha.userId }));
    for (const stranger of [callerOf(tenantFor(bravo.orgId, { userId: bravo.userId })), callerOf(tenantFor(alpha.orgId, { userId: colleague.userId })), callerOf(tenantFor(bravo.orgId, { userId: alpha.userId }))]) {
      expect(await refusal(() => alphasObject.view(stranger))).toMatch(/does not belong/);
      expect(await refusal(() => alphasObject.takeOffDraft(stranger, null))).toMatch(/does not belong/);
      expect(await refusal(() => alphasObject.countWrite(stranger))).toMatch(/does not belong/);
    }
    expect((await inTheObject(alpha))?.lines).toEqual([{ product: ALPHA_OWN.product, quantity: 3 }]);
  });
});

// ---------------------------------------------------------------------------
// Where the order goes
// ---------------------------------------------------------------------------

describe("submitting a draft", () => {
  it("records the order in the person's own company, in that company's own database", async () => {
    // One ordinary call each first, so that the front door has looked up where each company's data lives.
    await mcpClient(bravo.accessToken).callTool("get_company_settings");
    await mcpClient(alpha.accessToken).callTool("get_company_settings");

    const start = opened.length;
    const theirs = await mcpClient(bravo.accessToken).callTool("submit_draft");
    expect(theirs.result.isError, textOf(theirs)).toBeFalsy();
    // The enterprise company's order was written through its own database, and no other was opened.
    expect(opened.slice(start)).toEqual([DEDICATED]);
    const mine = await mcpClient(alpha.accessToken).callTool("submit_draft");
    expect(mine.result.isError, textOf(mine)).toBeFalsy();

    expect(dataOf<Submitted>(theirs).order.customer).toBe(BRAVO_OWN.customer);
    expect(dataOf<Submitted>(mine).order.customer).toBe(ALPHA_OWN.customer);
    // An order number is counted in each company on its own, so one company's new number can be a number the
    // other has too. Apart from its own number, neither answer holds anything of the other company.
    const apartFromItsNumber = (reply: typeof mine) => JSON.stringify(reply.result).split(dataOf<Submitted>(reply).order.order_no).join("");
    expect(apartFromItsNumber(theirs)).not.toMatch(ALPHA_ONLY);
    expect(apartFromItsNumber(mine)).not.toMatch(BRAVO_ONLY);

    // Bravo's order is in Bravo's own database only. Alpha's is in the shared one only.
    expect(await draftOrders(bravo.orgId, DEDICATED)).toEqual([{ order_no: dataOf<Submitted>(theirs).order.order_no, created_by: bravo.userId }]);
    expect(await draftOrders(bravo.orgId)).toEqual([]);
    expect(await draftOrders(alpha.orgId)).toEqual([{ order_no: dataOf<Submitted>(mine).order.order_no, created_by: alpha.userId }]);
    expect(await draftOrders(alpha.orgId, DEDICATED)).toEqual([]);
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
    await add(colleague, { items: [{ product: "Sugar 5kg", quantity: 1 }] });
    const expected = [alpha, bravo, colleague, elsewhere].map(idOf);

    const there = (await listDurableObjectIds(env.USER_STATE)).map((id) => id.toString());
    for (const id of expected) expect(there).toContain(id);
    // And no object exists under any other name: not for a company alone, a person alone, or anything a tool was sent.
    expect(there.filter((id) => !expected.includes(id))).toEqual([]);
    for (const other of [`org:${alpha.orgId}`, `user:${alpha.userId}`, alpha.userId, alpha.orgId, ALPHA_OWN.customer, "Sugar 5kg"]) {
      expect(there).not.toContain(env.USER_STATE.idFromName(other).toString());
    }
  });

  it("is built in one place only, and no tool takes anything that could become a name", async () => {
    const sources = import.meta.glob<string>("../../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    for (const [path, text] of Object.entries(sources)) {
      if (path.endsWith("/my-state.ts")) {
        // The one place: the signed-in person's own object, by the helper's name for the verified tenant; from step
        // 15 the company's own object, and a person's object for background work, by the same helper.
        expect(code(text).match(/USER_STATE[^\n]*/g)).toEqual([
          "USER_STATE.getByName(tenantObjectName(tenant));",
          'USER_STATE.getByName(tenantObjectName(tenant, "company"));',
          "USER_STATE.getByName(tenantObjectName(caller));",
        ]);
        continue;
      }
      // Nowhere else is an object looked up at all, by any of the ways there are.
      expect(code(text), path).not.toMatch(/USER_STATE|getByName\(|idFromName\(|idFromString\(|newUniqueId\(/);
    }

    const tools = await mcpClient(alpha.accessToken).listTools();
    const inputsOf = (name: string) => Object.keys((tools.find((tool) => tool.name === name)?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
    // And a note (step 16): text a person wrote, never a name of anything.
    expect(inputsOf("add_to_draft")).toEqual(["customer", "items", "note"]);
    // And an item holds a product and a quantity, nothing else.
    const item = ((tools.find((tool) => tool.name === "add_to_draft")?.inputSchema as { properties: { items: { items: { properties: Record<string, unknown> } } } }).properties.items.items.properties);
    expect(Object.keys(item)).toEqual(["product", "quantity"]);
    expect(inputsOf("view_draft")).toEqual([]);
    // And the confirmation of clearing the whole draft (step 16): sealed by the server, never a name of anything.
    expect(inputsOf("clear_draft")).toEqual(["product", "confirmation"]);
    expect(inputsOf("submit_draft")).toEqual(["ordered_on"]);
  });
});

// ---------------------------------------------------------------------------
// A person who is no longer a member
// ---------------------------------------------------------------------------

describe("a person who was removed from the company", () => {
  it("cannot reach the draft they left, by any of the draft tools", async () => {
    const leaver = await memberOf(alpha, "Alpha Admin");
    await add(leaver, { items: [{ product: "Sugar 5kg", quantity: 2 }] });
    const email = (await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(leaver.userId).first<{ email: string }>())?.email;
    const removed = await mcpClient(alpha.accessToken).callTool("remove_member", { email });
    expect(removed.result.isError, textOf(removed)).toBeFalsy();

    // The front door refuses the removed person's very next call, so no tool runs for them.
    for (const [tool, input] of [["view_draft", {}], ["add_to_draft", { items: [{ product: "Sugar 5kg", quantity: 5 }] }], ["clear_draft", {}], ["submit_draft", {}]] as const) {
      const response = await mcpClient(leaver.accessToken).raw("tools/call", { name: tool, arguments: input });
      expect(response.status, tool).toBe(401);
    }
    // What they left is still in their own object, out of everybody's reach, until its alarm deletes it within a day.
    expect((await inTheObject(leaver))?.lines).toEqual([{ product: "Sugar 5kg", quantity: 2 }]);
    // The admin who removed them sees nothing of it.
    expect(JSON.stringify((await view(alpha)).result)).not.toContain("Sugar 5kg");
  });
});
