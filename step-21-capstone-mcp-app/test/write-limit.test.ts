// The limit on calls that write, through /mcp: at most 20 a minute for one
// person in one company.
//
// Every other test file runs with the limit out of the way (see
// test/write-limit.ts). This one turns it on, so here every call that writes
// is counted by the real code, in the person's real Durable Object.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import * as myStateModule from "../src/my-state";
import { tenantObjectName } from "../src/tenant";
import { type UserState, WRITES_A_MINUTE } from "../src/user-state";
import { MAY_OR_MAY_NOT_BE_RECORDED, NOTHING_WAS_RECORDED } from "../src/widget-contract";
import { LIMIT_NOT_CHECKED, checkWriteLimit, tooManyWrites } from "../src/write-limit";
import { memberOf, userWithSampleData } from "./companies";
import { GOOD_ARGUMENTS } from "./every-tool";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sent, sql, tenantFor } from "./sales-db";
import { withTheRealWriteLimit } from "./write-limit";

withTheRealWriteLimit();

type Who = { accessToken: string; orgId: string; userId: string };
const stateOf = (who: { orgId: string; userId: string }) => env.USER_STATE.getByName(tenantObjectName(who));
/** Makes it as if this person had made so many calls that write, so many seconds ago. */
const fill = (who: { orgId: string; userId: string }, calls = WRITES_A_MINUTE, secondsAgo = 0) =>
  runInDurableObject(stateOf(who), (_instance: UserState, state) => {
    state.storage.kv.put("writes", Array.from({ length: calls }, () => Date.now() - secondsAgo * 1000));
  });
/** How many calls of this person count right now. */
const counted = (who: { orgId: string; userId: string }) => runInDurableObject(stateOf(who), (_instance: UserState, state) => (state.storage.kv.get<number[]>("writes") ?? []).length);
const ordersIn = async (orgId: string) => Number((await sql("select count(*)::int as n from purchase_orders where org_id = $1", [orgId]))[0]?.n);
const add = (who: Who, quantity: number) => mcpClient(who.accessToken).callTool("add_to_po_draft", { lines: [{ product: "DET-3", quantity }] });

const TURNED_AWAY = /^Too many changes in one minute: one person may make at most 20 calls that change something in a minute\. Nothing was recorded or changed\. Try again in (\d+) seconds?\.$/;
const secondsIn = (text: string): number => Number(TURNED_AWAY.exec(text)?.[1] ?? Number.NaN);

// ---------------------------------------------------------------------------
// The limit itself
// ---------------------------------------------------------------------------

describe("at most twenty calls that write in a minute", () => {
  it("lets twenty through, turns the twenty-first away, says when to try again, and does nothing", async () => {
    const rep = await userWithSampleData("Limit Twenty");
    for (let call = 1; call <= WRITES_A_MINUTE; call += 1) {
      const reply = await add(rep, call);
      expect(reply.result.isError, `call ${call}: ${textOf(reply)}`).toBeFalsy();
    }

    const log = vi.spyOn(console, "log");
    const start = sent.length;
    const refused = await add(rep, 999);
    try {
      expect(refused.result.isError).toBe(true);
      expect(textOf(refused)).toMatch(TURNED_AWAY);
      // The first of the twenty was a few seconds ago, so nearly a whole minute is left.
      expect(secondsIn(textOf(refused))).toBeGreaterThan(30);
      expect(secondsIn(textOf(refused))).toBeLessThanOrEqual(60);
      expect(refused.result.structuredContent).toBeUndefined();
      // Nothing was asked of the database, and the draft is what the twentieth call left.
      expect(sent.slice(start)).toEqual([]);
      const draft = await mcpClient(rep.accessToken).callTool("view_po_draft");
      expect(dataOf<{ draft: { lines: { sku: string; quantity: number }[] } }>(draft).draft.lines).toMatchObject([{ sku: "DET-3", quantity: WRITES_A_MINUTE }]);
      // The log says how the call ended, with the company first.
      const line = log.mock.calls.map((call) => String(call[0])).find((candidate) => candidate.includes('"outcome":"limited"')) ?? "";
      expect(line).toMatch(new RegExp(`^\\{"event":"tool_call","tenant":"org:${rep.orgId}","user":"${rep.userId}"`));
      expect(line).toContain('"tool":"add_to_po_draft"');
    } finally {
      log.mockRestore();
    }
  });

  it("does not count a call it turned away, and frees a place a minute after the call that took it", async () => {
    const rep = await userWithSampleData("Limit Wait");
    // Twenty calls, 59 seconds ago.
    await fill(rep, WRITES_A_MINUTE, 59);

    for (let knock = 0; knock < 5; knock += 1) {
      const refused = await add(rep, 1);
      expect(textOf(refused)).toBe(tooManyWrites(1));
      expect(textOf(refused)).toContain("Try again in 1 second.");
    }
    expect(await counted(rep)).toBe(WRITES_A_MINUTE);

    // Two seconds on, those twenty are over a minute old.
    await fill(rep, WRITES_A_MINUTE, 61);
    expect((await add(rep, 1)).result.isError).toBeFalsy();
    expect(await counted(rep)).toBe(1);
  });

  it("leaves room for a whole order: every product of a supplier goes on a draft in one counted call", async () => {
    const rep = await userWithSampleData("Limit Big Draft");
    // A draft is for one supplier, so it holds every product the sample buys from one. What counts is that one
    // call put them all on it.
    const bought = (
      await sql("select p.sku from products p join suppliers s on s.org_id = p.org_id and s.supplier_id = p.supplier_id where p.org_id = $1 and s.name = 'Ravi Rice Mills' order by p.sku", [rep.orgId])
    ).map((row) => String(row.sku));
    expect(bought.length).toBeGreaterThan(2);

    const reply = await mcpClient(rep.accessToken).callTool("add_to_po_draft", { lines: bought.map((product, index) => ({ product, quantity: index + 1 })) });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(textOf(reply)).toContain(`Put ${bought.length} products on your draft purchase order for Ravi Rice Mills.`);
    expect(await counted(rep)).toBe(1);

    // Submitting it is the second counted call, and leaves eighteen for the rest of the minute.
    expect((await mcpClient(rep.accessToken).callTool("submit_po_draft")).result.isError).toBeFalsy();
    expect(await counted(rep)).toBe(2);
  });

  it("does not count calls that only read", async () => {
    const rep = await userWithSampleData("Limit Reads");
    const client = mcpClient(rep.accessToken);
    for (let call = 0; call < 12; call += 1) {
      await client.callTool("view_po_draft");
      await client.callTool("list_purchase_orders", { limit: 1 });
      await client.callTool("get_company_playbook");
    }
    expect(await counted(rep)).toBe(0);
    expect((await add(rep, 1)).result.isError).toBeFalsy();
    expect(await counted(rep)).toBe(1);
  });

  it("is checked before anything else: a call the caller's role does not allow is counted too", async () => {
    const admin = await userWithSampleData("Limit Roles");
    const member = await memberOf(admin, "Limit Roles");
    const settings = { currency: "PKR", approval_threshold: 20_000 };

    // Refused for the role, and counted: a script that hammers on a tool it may not use is slowed down like any other.
    const forbidden = await mcpClient(member.accessToken).callTool("update_company_settings", settings);
    expect(textOf(forbidden)).toContain("Not allowed (403 Forbidden)");
    expect(await counted(member)).toBe(1);

    // Over the limit, the answer is the limit's, and the role is not even looked at.
    await fill(member);
    expect(textOf(await mcpClient(member.accessToken).callTool("update_company_settings", settings))).toMatch(TURNED_AWAY);
  });
});

// ---------------------------------------------------------------------------
// Which tools
// ---------------------------------------------------------------------------

describe("which tools are limited", () => {
  it("is every tool that says it writes, and no tool that says it only reads", async () => {
    const rep = await userWithSampleData("Limit Every Tool");
    const client = mcpClient(rep.accessToken);
    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(GOOD_ARGUMENTS).sort());
    const before = await ordersIn(rep.orgId);

    const writes: string[] = [];
    for (const tool of tools) {
      // The person's minute is full, as if they had just made twenty calls that write.
      await fill(rep);
      const start = sent.length;
      const reply = await client.callTool(tool.name, GOOD_ARGUMENTS[tool.name] ?? {});

      if (tool.annotations?.readOnlyHint === false) {
        writes.push(tool.name);
        expect(reply.result.isError, tool.name).toBe(true);
        expect(textOf(reply), tool.name).toMatch(TURNED_AWAY);
        // It was turned away before it did anything: nothing was asked of the database.
        expect(sent.slice(start), tool.name).toEqual([]);
      } else {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
        expect(textOf(reply), tool.name).not.toContain("Too many changes");
      }
    }
    // The tools that change something, or start something outside (upgrade_plan). A new one must be on this
    // list, or the test above fails for it.
    expect(writes.sort()).toEqual([
      "add_to_po_draft",
      "approve_purchase_order",
      "cancel_purchase_order",
      "clear_po_draft",
      "create_purchase_order",
      "invite_member",
      "receive_delivery",
      "record_stock_count",
      "record_stock_movement",
      "remove_member",
      "save_product",
      "save_supplier",
      "submit_po_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
    ]);
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await counted(rep)).toBe(WRITES_A_MINUTE);
  });

  it("says in words the reorder form understands that nothing was recorded", () => {
    // The reorder form presses "Record" again only after an answer that says nothing was recorded.
    for (const words of [tooManyWrites(7), LIMIT_NOT_CHECKED]) {
      expect(NOTHING_WAS_RECORDED.some((marker) => words.includes(marker)), words).toBe(true);
      expect(words).not.toContain(MAY_OR_MAY_NOT_BE_RECORDED);
    }
    expect(tooManyWrites(1)).toContain("Try again in 1 second.");
    expect(tooManyWrites(42)).toContain("Try again in 42 seconds.");
  });
});

// ---------------------------------------------------------------------------
// Whose limit
// ---------------------------------------------------------------------------

describe("whose limit it is", () => {
  it("is each person's own: a colleague and another company are not slowed down", async () => {
    const admin = await userWithSampleData("Limit Colleagues");
    const colleague = await memberOf(admin, "Limit Colleagues");
    const elsewhere = await userWithSampleData("Limit Elsewhere");
    await fill(admin);

    expect(textOf(await add(admin, 1))).toMatch(TURNED_AWAY);
    expect((await add(colleague, 1)).result.isError).toBeFalsy();
    expect((await add(elsewhere, 1)).result.isError).toBeFalsy();
    expect(await counted(colleague)).toBe(1);
    expect(await counted(elsewhere)).toBe(1);
  });

  it("is the same person's own in each company they belong to", async () => {
    const here = await userWithSampleData("Limit Here");
    const there = await userWithSampleData("Limit There");
    // One person, verified once for each of two companies.
    const inOne = tenantFor(here.orgId, { userId: here.userId });
    const inTheOther = tenantFor(there.orgId, { userId: here.userId });

    for (let call = 0; call < WRITES_A_MINUTE; call += 1) expect(await checkWriteLimit(inOne)).toBeNull();
    expect(await checkWriteLimit(inOne)).toMatch(TURNED_AWAY);
    // In the other company the count starts at nothing.
    expect(await checkWriteLimit(inTheOther)).toBeNull();
    expect(await counted({ orgId: there.orgId, userId: here.userId })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// When the count cannot be asked
// ---------------------------------------------------------------------------

describe("when the count cannot be asked", () => {
  it("does not go ahead, says that nothing was done, and logs why without the error's own words", async () => {
    const rep = await userWithSampleData("Limit Out Of Reach");
    const before = await ordersIn(rep.orgId);

    const unreachable = vi.spyOn(myStateModule, "myState").mockImplementation(() => {
      throw new Error("the object could not be reached at 203.0.113.5");
    });
    const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const start = sent.length;
    try {
      const reply = await mcpClient(rep.accessToken).callTool("create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] });

      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toBe(LIMIT_NOT_CHECKED);
      expect(sent.slice(start)).toEqual([]);
      const line = failed.mock.calls.map((call) => String(call[0])).find((candidate) => candidate.includes('"tool":"create_purchase_order"')) ?? "";
      expect(line).toMatch(new RegExp(`^\\{"event":"tool_call","tenant":"org:${rep.orgId}"`));
      expect(line).toContain('"outcome":"failed"');
      expect(line).toContain('"limit":"not-checked"');
      expect(line).not.toContain("203.0.113");
    } finally {
      unreachable.mockRestore();
      failed.mockRestore();
    }
    expect(await ordersIn(rep.orgId)).toBe(before);
    // The count answers again, and so does the tool.
    expect((await add(rep, 1)).result.isError).toBeFalsy();
  });
});
