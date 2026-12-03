// The draft order tools, through /mcp, as a chat app uses them: an order that
// is built over several calls, kept in the person's own Durable Object, and
// then recorded in the sales database.
//
// The object itself is tested in user-state.test.ts. Here the questions are
// about the whole way: is what the user built what gets recorded, is the
// draft emptied only after the order is saved, can one draft ever become
// two orders, and can a user ever be stuck with a draft they cannot change?

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { DRAFT_NOT_CONFIRMED, DRAFT_NOT_RECORDED, DRAFT_NOT_RECORDED_IN_TIME, DRAFT_UNREACHABLE, alreadyRecorded, draftRecordedButNotShown, underWay } from "../src/draft-tools";
import * as myStateModule from "../src/my-state";
import { StateUnavailable, withMyState } from "../src/my-state";
import * as results from "../src/results";
import { tenantObjectName } from "../src/tenant";
import { type Draft, TRY_GIVEN_UP_MS, type UserState } from "../src/user-state";
import { MAY_OR_MAY_NOT_BE_RECORDED, NOTHING_WAS_RECORDED } from "../src/widget-contract";
import { userWithSampleData } from "./companies";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { breakNextStatement, loseAnswerTo, sent, slipInBefore, sql, tenantFor } from "./sales-db";

type Who = { accessToken: string; orgId: string; userId: string };
type ShownDraft = { customer: { name: string; email: string; city: string } | null; lines: { product: string; quantity: number }[]; beingSubmitted: boolean; tryUnderWay: boolean; keptUntil: string };
type Priced = Omit<ShownDraft, "lines"> & { lines: { product: string; quantity: number; unit_price: number | null; line_total: number | null }[]; total: number | null };
type Viewed = { draft: Priced | null; lastOrder: { order_no: string; submitted_at: string } | null };
type Submitted = { order: { order_no: string; ordered_on: string; customer: string; city: string; lines: { product: string; quantity: number; unit_price: number; line_total: number }[]; total: number; largeSale: boolean | null }; recordedBefore: boolean };

const add = (user: Who, input: Record<string, unknown>) => mcpClient(user.accessToken).callTool("add_to_draft", input);
const view = (user: Who) => mcpClient(user.accessToken).callTool("view_draft");
const clear = (user: Who, input: Record<string, unknown> = {}) => mcpClient(user.accessToken).callTool("clear_draft", input);
const submit = (user: Who, input: Record<string, unknown> = {}) => mcpClient(user.accessToken).callTool("submit_draft", input);
/** Products for add_to_draft: ["Cooking Oil 5L", 4] becomes { product: "Cooking Oil 5L", quantity: 4 }. */
const items = (...pairs: [string, number][]) => pairs.map(([product, quantity]) => ({ product, quantity }));

/** The orders of a company that came from a draft, oldest first. */
const fromDrafts = (orgId: string) =>
  sql("select order_no, to_char(ordered_on, 'YYYY-MM-DD') as ordered_on, created_by, submission_key from orders where org_id = $1 and submission_key is not null order by order_id", [orgId]);
const ordersIn = async (orgId: string) => Number((await sql("select count(*)::int as n from orders where org_id = $1", [orgId]))[0]?.n);
const priceOf = async (orgId: string, product: string) => Number((await sql("select list_price::float8 as price from products where org_id = $1 and name = $2", [orgId, product]))[0]?.price);
const linesOf = (orgId: string, orderNo: string) =>
  sql(
    "select p.name as product, i.quantity, i.unit_price::float8 as unit_price from order_items i join orders o on o.org_id = i.org_id and o.order_id = i.order_id join products p on p.org_id = i.org_id and p.product_id = i.product_id where o.org_id = $1 and o.order_no = $2 order by p.name",
    [orgId, orderNo],
  );
const objectOf = (user: Who) => env.USER_STATE.getByName(tenantObjectName(user));
/** The draft exactly as the person's own object holds it, key and all. */
const inTheObject = (user: Who) => runInDurableObject(objectOf(user), (_instance: UserState, state) => state.storage.kv.get<Draft>("draft") ?? null);
/** Starts a try to record the draft straight in the object, as another call of the same person would: it is then under way. */
async function aTryUnderWay(user: Who): Promise<string> {
  const started = await objectOf(user).beginSubmit({ orgId: user.orgId, userId: user.userId }, new Date().toISOString().slice(0, 10));
  if (!started.ready) throw new Error(`the try must start, not ${started.why}`);
  return started.attempt;
}

function expectRefusal(reply: ToolReply, words: string): void {
  expect(reply.result.isError, textOf(reply)).toBe(true);
  expect(textOf(reply)).toContain(words);
  expect(reply.result.structuredContent).toBeUndefined();
}
const TODAY = new Date().toISOString().slice(0, 10);
const LAHORE = { name: "Lahore Traders", email: "accounts@lahoretraders.example", city: "Faisalabad" };

// ---------------------------------------------------------------------------
// Building it
// ---------------------------------------------------------------------------

describe("a draft order is built over several calls", () => {
  it("is not there until something is put on it", async () => {
    const rep = await userWithSampleData("No Draft Yet");

    const nothing = await view(rep);
    expect(dataOf<Viewed>(nothing)).toEqual({ draft: null, lastOrder: null });
    expect(textOf(nothing)).toBe("You have no draft order. add_to_draft starts one.");
    // Clearing nothing is not a failure: the draft is as empty as was asked.
    const cleared = await clear(rep);
    expect(cleared.result.isError).toBeFalsy();
    expect(dataOf<{ draft: null; changed: boolean }>(cleared)).toEqual({ draft: null, changed: false });
    expectRefusal(await submit(rep), "You have no draft order to submit. add_to_draft starts one. Nothing was recorded.");
    expect(await inTheObject(rep)).toBeNull();
  });

  it("takes a customer first, then products, and shows the whole with today's prices", async () => {
    const rep = await userWithSampleData("Draft Builder");
    const before = await ordersIn(rep.orgId);

    const first = await add(rep, { customer: "Lahore Traders" });
    expect(dataOf<{ draft: ShownDraft }>(first).draft).toMatchObject({ customer: LAHORE, lines: [], beingSubmitted: false, tryUnderWay: false });
    expect(textOf(first)).toContain("Your draft order is now for Lahore Traders (Faisalabad). It holds 0 products.");

    const second = await add(rep, { items: items(["Cooking Oil 5L", 4]) });
    expect(textOf(second)).toContain("Put 4 of Cooking Oil 5L on your draft order for Lahore Traders (Faisalabad). It holds 1 product.");
    expect(textOf(second)).toContain("It is not an order yet: view_draft shows it with today's prices, and submit_draft records it.");
    await add(rep, { items: items(["Sugar 5kg", 10]) });

    const shown = await view(rep);
    const key = String((await inTheObject(rep))?.key);
    for (const reply of [first, second, shown]) expect(JSON.stringify(reply.result)).not.toContain(key);
    const oil = await priceOf(rep.orgId, "Cooking Oil 5L");
    const sugar = await priceOf(rep.orgId, "Sugar 5kg");
    const { draft } = dataOf<Viewed>(shown);
    expect(draft).toMatchObject({
      customer: LAHORE,
      lines: [
        { product: "Cooking Oil 5L", quantity: 4, unit_price: oil, line_total: 4 * oil },
        { product: "Sugar 5kg", quantity: 10, unit_price: sugar, line_total: 10 * sugar },
      ],
      total: 4 * oil + 10 * sugar,
      beingSubmitted: false,
    });
    expect(textOf(shown)).toContain("Your draft order, for Lahore Traders (Faisalabad).");
    expect(textOf(shown)).toContain(`Cooking Oil 5L | 4 | ${oil.toLocaleString("en-US")} | ${(4 * oil).toLocaleString("en-US")}`);
    expect(textOf(shown)).toContain(`Total at today's prices: ${(4 * oil + 10 * sugar).toLocaleString("en-US")} rupees.`);
    expect(textOf(shown)).toContain("It is not an order yet: submit_draft records it.");
    // It is kept for a day after its last change.
    const kept = Date.parse(draft?.keptUntil ?? "") - Date.now();
    expect(kept).toBeGreaterThan(24 * 60 * 60 * 1000 - 60_000);
    expect(kept).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    expect(textOf(shown)).toMatch(/The draft is kept until \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC, a day after its last change\./);

    // All of that, and nothing is recorded: a draft is not an order.
    expect(await ordersIn(rep.orgId)).toBe(before);
  });

  it("takes every product the user named in one call", async () => {
    const rep = await userWithSampleData("Draft Many");
    const named = items(["Basmati Rice 5kg", 3], ["Sugar 5kg", 10], ["Wheat Flour 10kg", 6], ["Cooking Oil 5L", 4], ["Daal Chana 1kg", 12], ["Black Tea 950g", 2]);

    const reply = await add(rep, { customer: "Karachi Foods", items: named });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(textOf(reply)).toContain("Put 6 products on your draft order for Karachi Foods (Karachi). It holds 6 products.");
    expect(dataOf<{ draft: ShownDraft }>(reply).draft.lines).toEqual(named);
  });

  it("gives a product that is on it the new quantity, and does not add the two up", async () => {
    const rep = await userWithSampleData("Draft Quantities");
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 5]) });

    // The same call again, as an app may send it when an answer was slow.
    const again = await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 5]) });
    expect(dataOf<{ draft: ShownDraft }>(again).draft.lines).toEqual([{ product: "Cooking Oil 5L", quantity: 5 }]);
    const changed = await add(rep, { items: items(["Cooking Oil 5L", 8]) });
    expect(dataOf<{ draft: ShownDraft }>(changed).draft.lines).toEqual([{ product: "Cooking Oil 5L", quantity: 8 }]);
    expect(textOf(changed)).toContain("It holds 1 product.");
  });

  it("looks every name up in the company's own catalogue at once, stores the catalogue's own spelling, and changes nothing when one name is wrong", async () => {
    const rep = await userWithSampleData("Draft Names");
    await add(rep, { customer: "ACCOUNTS@LAHORETRADERS.EXAMPLE", items: items(["cooking oil 5l", 2]) });
    expect(await inTheObject(rep)).toMatchObject({ customer: LAHORE, lines: [{ product: "Cooking Oil 5L", quantity: 2 }] });

    // One name of three is no product: said now, with the closest names, and none of the three is put on the draft.
    const unknown = await add(rep, { items: items(["Sugar 5kg", 1], ["Cooking Oil", 3], ["Black Tea 950g", 1]) });
    expectRefusal(unknown, 'No product "Cooking Oil" was found.');
    expect(textOf(unknown)).toContain('Products whose name contains "Cooking Oil": "Cooking Oil 5L".');
    expect(textOf(unknown)).toContain("Nothing was changed.");
    const nobody = await add(rep, { customer: "Nobody At All", items: items(["Sugar 5kg", 1]) });
    expectRefusal(nobody, 'No customer "Nobody At All" was found.');
    // Neither call left anything behind, not even the half of it that was right.
    expect((await inTheObject(rep))?.lines).toEqual([{ product: "Cooking Oil 5L", quantity: 2 }]);

    // Another customer replaces the one that was there.
    const other = await add(rep, { customer: "Karachi Foods" });
    expect(dataOf<{ draft: ShownDraft }>(other).draft.customer?.name).toBe("Karachi Foods");
  });

  it("takes a customer, items, or both, and nothing else", async () => {
    const rep = await userWithSampleData("Draft Inputs");
    await view(rep);
    const fiftyOne = Array.from({ length: 51 }, (_, index) => ({ product: `Product ${index}`, quantity: 1 }));
    const refused: [input: Record<string, unknown>, words: string][] = [
      [{}, "Send a customer, or items, or a note, or any of them together. Nothing was changed."],
      [{ items: [] }, "items must hold at least one product."],
      [{ items: "Cooking Oil 5L" }, "items must be a list of products, each with product and quantity."],
      [{ items: [{ product: "Cooking Oil 5L" }] }, "quantity must be a whole number from 1 to 100000."],
      [{ items: [{ quantity: 3 }] }, "product must be the product's full name."],
      [{ items: items(["Cooking Oil 5L", 0]) }, "quantity must be a whole number from 1 to 100000."],
      [{ items: items(["Cooking Oil 5L", 1.5]) }, "quantity must be a whole number from 1 to 100000."],
      [{ items: items(["Cooking Oil 5L", 100_001]) }, "quantity must be a whole number from 1 to 100000."],
      [{ items: [{ product: "Cooking Oil 5L", quantity: "3" }] }, "quantity must be a whole number from 1 to 100000."],
      [{ items: items(["", 1]) }, "product must be the product's full name."],
      [{ items: items(["Cooking\u0000 Oil 5L", 1]) }, "product holds a control character"],
      [{ items: fiftyOne }, "items may hold at most 50 products."],
      // The second time a name comes is the one that is named, as create_order does.
      [{ items: items(["Cooking Oil 5L", 1], ["cooking oil 5l", 2]) }, "cooking oil 5l is listed twice. Put each product once, with its quantity. Nothing was changed."],
      [{ customer: "x".repeat(121) }, "customer must be at most 120 characters."],
      [{ items: [{ product: "Cooking Oil 5L", quantity: 1, price: 1 }] }, "An item does not take: price. It takes only: product, quantity."],
      [{ product: "Cooking Oil 5L", quantity: 1 }, "add_to_draft does not take: product, quantity. It takes only: customer, items, note."],
      [{ customer: "Lahore Traders", draft_id: "another" }, "add_to_draft does not take: draft_id."],
      [{ customer: "Lahore Traders", user_id: rep.userId }, "add_to_draft does not take: user_id."],
    ];
    for (const [input, words] of refused) {
      const start = sent.length;
      expectRefusal(await add(rep, input), words);
      // Nothing was asked of the database for a call that was refused as it came in.
      expect(sent.slice(start), JSON.stringify(input).slice(0, 80)).toEqual([]);
    }
    expect(await inTheObject(rep)).toBeNull();
    expectRefusal(await mcpClient(rep.accessToken).callTool("view_draft", { user_id: rep.userId }), "view_draft does not take: user_id.");
    expectRefusal(await submit(rep, { customer: "Lahore Traders" }), "submit_draft does not take: customer. It takes only: ordered_on.");
    expectRefusal(await clear(rep, { all: true }), "clear_draft does not take: all. It takes only: product, confirmation.");
  });

  it("takes one product off, or clears it all, and never touches an order", async () => {
    const rep = await userWithSampleData("Draft Clearing");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 5], ["Sugar 5kg", 2]) });

    const wrong = await clear(rep, { product: "Black Tea 950g" });
    expectRefusal(wrong, '"Black Tea 950g" is not on your draft. It holds: "Cooking Oil 5L", "Sugar 5kg". Nothing was changed.');

    const one = await clear(rep, { product: "Sugar 5kg" });
    expect(dataOf<{ draft: ShownDraft; changed: boolean }>(one)).toMatchObject({ changed: true, draft: { lines: [{ product: "Cooking Oil 5L", quantity: 5 }] } });
    expect(textOf(one)).toBe('Took "Sugar 5kg" off your draft order for Lahore Traders (Faisalabad). It holds 1 product.');

    const all = await clear(rep);
    expect(dataOf<{ draft: null; changed: boolean }>(all)).toEqual({ draft: null, changed: true });
    expect(textOf(all)).toBe("Your draft order is cleared. Nothing was recorded.");
    expect(dataOf<Viewed>(await view(rep)).draft).toBeNull();
    expect(await ordersIn(rep.orgId)).toBe(before);
  });

  it("keeps two products whose names differ only in capitals apart, and asks which one is meant", async () => {
    const rep = await userWithSampleData("Draft Capitals");
    // The catalogue can hold both: a product's name is unique with its capitals.
    await sql("insert into products (org_id, category_id, name, list_price) select $1, category_id, 'SUGAR 5KG', 999 from products where org_id = $1 and name = 'Sugar 5kg'", [rep.orgId]);
    await add(rep, { customer: "Lahore Traders", items: items(["Sugar 5kg", 1]) });
    await add(rep, { items: items(["SUGAR 5KG", 2]) });
    expect((await inTheObject(rep))?.lines).toEqual([{ product: "Sugar 5kg", quantity: 1 }, { product: "SUGAR 5KG", quantity: 2 }]);

    expectRefusal(await clear(rep, { product: "sugar 5kg" }), '"sugar 5kg" fits more than one product on your draft: "Sugar 5kg", "SUGAR 5KG". Send the name with the same capitals as the one you mean. Nothing was changed.');
    expect((await inTheObject(rep))?.lines).toHaveLength(2);
    expect(dataOf<{ draft: ShownDraft }>(await clear(rep, { product: "SUGAR 5KG" })).draft.lines).toEqual([{ product: "Sugar 5kg", quantity: 1 }]);
  });
});

// ---------------------------------------------------------------------------
// Submitting it
// ---------------------------------------------------------------------------

describe("submitting a draft", () => {
  it("records what the user built as one order, at the catalogue's prices, and empties the draft only then", async () => {
    const rep = await userWithSampleData("Draft Submitter");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4], ["Sugar 5kg", 10]) });
    const key = (await inTheObject(rep))?.key;

    const reply = await submit(rep);
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const { order, recordedBefore } = dataOf<Submitted>(reply);
    const oil = await priceOf(rep.orgId, "Cooking Oil 5L");
    const sugar = await priceOf(rep.orgId, "Sugar 5kg");

    expect(recordedBefore).toBe(false);
    expect(order).toMatchObject({ customer: "Lahore Traders", city: "Faisalabad", ordered_on: TODAY, total: 4 * oil + 10 * sugar });
    expect(order.order_no).toMatch(/^SO-\d+$/);
    expect(textOf(reply)).toContain(`Recorded your draft as order ${order.order_no} for Lahore Traders (Faisalabad), dated ${TODAY}.`);
    expect(textOf(reply)).toContain("Your draft is now empty.");

    // In the database: one more order, made by this person, carrying the draft's key, with the catalogue's prices.
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await fromDrafts(rep.orgId)).toEqual([{ order_no: order.order_no, ordered_on: TODAY, created_by: rep.userId, submission_key: key }]);
    expect(await linesOf(rep.orgId, order.order_no)).toEqual([
      { product: "Cooking Oil 5L", quantity: 4, unit_price: oil },
      { product: "Sugar 5kg", quantity: 10, unit_price: sugar },
    ]);

    // The draft's key is the server's own business: no answer of any draft tool holds it.
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(reply.result)).not.toContain(String(key));

    // The draft is gone, and the person is told what became of it.
    expect(await inTheObject(rep)).toBeNull();
    const after = await view(rep);
    expect(dataOf<Viewed>(after)).toMatchObject({ draft: null, lastOrder: { order_no: order.order_no } });
    expect(textOf(after)).toContain(`The last draft you submitted was recorded as order ${order.order_no}.`);

    // Submitting again records nothing: there is no draft, and the answer names the order.
    expectRefusal(await submit(rep), `You have no draft order to submit. The last draft you submitted was recorded as order ${order.order_no}. Nothing was recorded now.`);
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    // The next draft is another order, with a key of its own.
    await add(rep, { customer: "Karachi Foods", items: items(["Sugar 5kg", 1]) });
    expect((await inTheObject(rep))?.key).not.toBe(key);
    const next = dataOf<Submitted>(await submit(rep));
    expect(next.order.order_no).not.toBe(order.order_no);
    expect(await ordersIn(rep.orgId)).toBe(before + 2);
  });

  it("needs a customer and a product, and a day that an order may have", async () => {
    const rep = await userWithSampleData("Draft Incomplete");
    const before = await ordersIn(rep.orgId);

    await add(rep, { items: items(["Cooking Oil 5L", 4]) });
    expectRefusal(await submit(rep), "Your draft has no customer yet. Add one with add_to_draft, then submit again. Nothing was recorded.");
    await clear(rep, { product: "Cooking Oil 5L" });
    await add(rep, { customer: "Lahore Traders" });
    expectRefusal(await submit(rep), "Your draft has no products yet. Add them with add_to_draft, then submit again. Nothing was recorded.");

    await add(rep, { items: items(["Cooking Oil 5L", 4]) });
    for (const ordered_on of ["2031-01-01", "2020-01-01"]) {
      expectRefusal(await submit(rep, { ordered_on }), "ordered_on must be from ");
    }
    expectRefusal(await submit(rep, { ordered_on: "yesterday" }), "ordered_on");
    // None of that recorded anything, or left the draft marked as being submitted.
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await inTheObject(rep)).toMatchObject({ state: "open", attempt: null, orderedOn: null });

    // A day in the past year is taken.
    const dated = dataOf<Submitted>(await submit(rep, { ordered_on: "2026-10-15" }));
    expect(dated.order.ordered_on).toBe("2026-10-15");
    expect((await fromDrafts(rep.orgId))[0]).toMatchObject({ ordered_on: "2026-10-15" });
  });

  it("says a large sale is one, by the company's own threshold", async () => {
    const rep = await userWithSampleData("Draft Large Sale");
    await mcpClient(rep.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1000 });
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });

    const reply = await submit(rep);
    expect(dataOf<Submitted>(reply).order.largeSale).toBe(true);
    expect(textOf(reply)).toContain("This is a large sale for your company: it is over the threshold of 1,000 in its settings.");
  });
});

// ---------------------------------------------------------------------------
// One try at a time
// ---------------------------------------------------------------------------

describe("one try to record a draft at a time", () => {
  it("tells a second try that one is under way, and it records, changes and clears nothing", async () => {
    const rep = await userWithSampleData("Draft Under Way");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    // Another call of the same person, in another chat app perhaps, has started to record the draft.
    const theOther = await aTryUnderWay(rep);

    const replies = { submit: await submit(rep), add: await add(rep, { items: items(["Sugar 5kg", 1]) }), clear: await clear(rep) };
    for (const [tool, reply] of Object.entries(replies)) {
      expectRefusal(reply, underWay(0).split(" started ")[0] ?? "");
      expect(textOf(reply), tool).toMatch(/^A try to record this draft started \d+ seconds? ago and has not ended yet\. This call changed and recorded nothing\./);
    }
    const shown = await view(rep);
    expect(dataOf<Viewed>(shown).draft).toMatchObject({ beingSubmitted: true, tryUnderWay: true, lines: [{ product: "Cooking Oil 5L", quantity: 4 }] });
    expect(textOf(shown)).toMatch(/A try to record it started \d+ seconds? ago and has not ended yet\./);
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await inTheObject(rep)).toMatchObject({ state: "submitting", attempt: { id: theOther }, lines: [{ product: "Cooking Oil 5L", quantity: 4 }] });

    // The other try ends, having saved nothing. The draft is open again, and the next try records it.
    await objectOf(rep).endSubmit({ orgId: rep.orgId, userId: rep.userId }, String((await inTheObject(rep))?.key), theOther, { nothingSaved: true });
    expect(dataOf<Submitted>(await submit(rep)).recordedBefore).toBe(false);
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
  });

  it("records it once when three tries arrive at the same moment, and tells the others what happened", async () => {
    const rep = await userWithSampleData("Draft Double Press");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });

    const replies = await Promise.all([submit(rep), submit(rep), submit(rep)]);
    const recorded = replies.filter((reply) => !reply.result.isError);
    expect(recorded).toHaveLength(1);
    const orderNo = dataOf<Submitted>(recorded[0] as ToolReply).order.order_no;
    // Each of the others was either turned away while the first was under way, or came after it and was told its number.
    for (const reply of replies.filter((candidate) => candidate.result.isError)) {
      expect(textOf(reply)).toMatch(new RegExp(`^A try to record this draft started|recorded as order ${orderNo}\\.`));
    }
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await fromDrafts(rep.orgId)).toHaveLength(1);
    expect(await inTheObject(rep)).toBeNull();
  });

  it("gives up a try that has not ended after two minutes, so that a stopped Worker does not hold the draft", async () => {
    const rep = await userWithSampleData("Draft Stopped Worker");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    await aTryUnderWay(rep);
    // The Worker that ran it was stopped, and never said how it ended. Two minutes pass.
    await runInDurableObject(objectOf(rep), (_instance: UserState, state) => {
      const draft = state.storage.kv.get<Draft>("draft");
      if (draft?.attempt) state.storage.kv.put("draft", { ...draft, attempt: { ...draft.attempt, startedAt: draft.attempt.startedAt - TRY_GIVEN_UP_MS - 1_000 } });
    });

    const reply = await submit(rep);
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await inTheObject(rep)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// One draft, one order
// ---------------------------------------------------------------------------

describe("one draft becomes one order, whatever goes wrong on the way", () => {
  it("finds the order again when the answer to the save was lost, and does not record it twice", async () => {
    const rep = await userWithSampleData("Draft Lost Answer");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });

    // The COMMIT runs, and the connection drops before its answer comes back.
    loseAnswerTo(/^commit$/);
    const lost = await submit(rep);
    expectRefusal(lost, MAY_OR_MAY_NOT_BE_RECORDED);
    expect(textOf(lost)).toBe(DRAFT_NOT_CONFIRMED);
    // The words must never say that nothing was saved: the order form reads exactly such words as "safe to send again".
    for (const words of NOTHING_WAS_RECORDED) expect(textOf(lost)).not.toContain(words);

    // The order IS there. The draft waits, as it was sent, with no try under way.
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await inTheObject(rep)).toMatchObject({ state: "submitting", attempt: null, orderedOn: TODAY, lines: [{ product: "Cooking Oil 5L", quantity: 4 }] });
    const waiting = await view(rep);
    expect(dataOf<Viewed>(waiting).draft).toMatchObject({ beingSubmitted: true, tryUnderWay: false });
    expect(textOf(waiting)).toContain("It was sent to be recorded, and the server does not know whether that worked.");

    // The second try, as the message says. It finds the first order and records nothing.
    const again = await submit(rep);
    expect(again.result.isError, textOf(again)).toBeFalsy();
    const found = dataOf<Submitted>(again);
    expect(found.recordedBefore).toBe(true);
    expect(textOf(again)).toContain(`Your draft had already been recorded, as order ${found.order.order_no} for Lahore Traders (Faisalabad), dated ${TODAY}. It was not recorded a second time.`);
    expect(found.order.lines).toMatchObject([{ product: "Cooking Oil 5L", quantity: 4 }]);
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await fromDrafts(rep.orgId)).toHaveLength(1);
    expect(await inTheObject(rep)).toBeNull();
  });

  it("names the order when the user changes their mind about a draft that turns out to be recorded, and changes nothing", async () => {
    for (const changeOfMind of ["add", "clear"] as const) {
      const rep = await userWithSampleData(`Draft Mind ${changeOfMind}`);
      const before = await ordersIn(rep.orgId);
      await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
      loseAnswerTo(/^commit$/);
      await submit(rep);
      const orderNo = String((await fromDrafts(rep.orgId))[0]?.order_no);

      const reply = changeOfMind === "add" ? await add(rep, { items: items(["Sugar 5kg", 1]) }) : await clear(rep);
      if (changeOfMind === "add") {
        expectRefusal(reply, alreadyRecorded(orderNo));
      } else {
        expect(reply.result.isError, textOf(reply)).toBeFalsy();
        expect(textOf(reply)).toBe(`Your draft had already been recorded, as order ${orderNo}, so there was no draft left to clear. Nothing was changed. No tool changes an order once it is recorded.`);
        expect(dataOf<{ draft: null; changed: boolean }>(reply)).toEqual({ draft: null, changed: false });
      }
      // One order, no draft, and the person is told which order the draft became.
      expect(await ordersIn(rep.orgId), changeOfMind).toBe(before + 1);
      expect(await inTheObject(rep), changeOfMind).toBeNull();
      expect(dataOf<Viewed>(await view(rep)).lastOrder?.order_no, changeOfMind).toBe(orderNo);
    }
  });

  it("opens a waiting draft again, and makes the change, when its order turns out not to have been saved", async () => {
    const rep = await userWithSampleData("Draft Not Saved After All");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    // The COMMIT itself never gets through. The server cannot tell, so it says "may or may not". The database undid it.
    breakNextStatement(/^commit$/);
    expect(textOf(await submit(rep))).toBe(DRAFT_NOT_CONFIRMED);
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await inTheObject(rep)).toMatchObject({ state: "submitting", attempt: null });

    // The user adds a product. The server finds out that no order has the draft's key, opens the draft and adds it.
    const added = await add(rep, { items: items(["Sugar 5kg", 1]) });
    expect(added.result.isError, textOf(added)).toBeFalsy();
    expect(await inTheObject(rep)).toMatchObject({ state: "open", attempt: null, lines: [{ product: "Cooking Oil 5L", quantity: 4 }, { product: "Sugar 5kg", quantity: 1 }] });
    // And when it is submitted, the change is in the order.
    expect(dataOf<Submitted>(await submit(rep)).order.lines.map((line) => line.product)).toEqual(["Cooking Oil 5L", "Sugar 5kg"]);
    expect(await ordersIn(rep.orgId)).toBe(before + 1);

    // The same with clear_draft: the user cancels a draft whose order was not saved, and it is cleared.
    await add(rep, { customer: "Karachi Foods", items: items(["Sugar 5kg", 2]) });
    breakNextStatement(/^commit$/);
    await submit(rep);
    const cleared = await clear(rep);
    expect(textOf(cleared)).toBe("Your draft order is cleared. Nothing was recorded.");
    expect(await inTheObject(rep)).toBeNull();
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
  });

  it("keeps the day of the first try when the second try comes with another", async () => {
    const rep = await userWithSampleData("Draft Lost Day");
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    loseAnswerTo(/^commit$/);
    await submit(rep, { ordered_on: "2026-10-15" });

    const again = dataOf<Submitted>(await submit(rep, { ordered_on: "2026-11-20" }));
    expect(again).toMatchObject({ recordedBefore: true, order: { ordered_on: "2026-10-15" } });
    expect(await fromDrafts(rep.orgId)).toMatchObject([{ ordered_on: "2026-10-15" }]);
  });

  it("records it once when another try saved it between this try's first look and its turn to write", async () => {
    const rep = await userWithSampleData("Draft Race");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    const key = String((await inTheObject(rep))?.key);

    // This try looks for an order with the draft's key and finds none. Before it gets the company's order
    // numbers to itself, an order with that key is recorded (a try that was given up on, for instance).
    // This try must then find it. The other write is what recordOrder always writes in one go: the order and its line.
    slipInBefore(
      /pg_advisory_xact_lock/,
      `with o as (
         insert into orders (org_id, order_no, customer_id, ordered_on, submission_key)
         select $1, 'SO-77001', customer_id, current_date, $2 from customers where org_id = $1 and name = 'Lahore Traders'
         returning org_id, order_id
       )
       insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select o.org_id, o.order_id, p.product_id, 4, p.list_price from o join products p on p.org_id = o.org_id and p.name = 'Cooking Oil 5L'`,
      [rep.orgId, key],
    );
    const reply = await submit(rep);

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<Submitted>(reply)).toMatchObject({ recordedBefore: true, order: { order_no: "SO-77001", lines: [{ product: "Cooking Oil 5L", quantity: 4 }] } });
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await inTheObject(rep)).toBeNull();
  });

  it("records the order for the very customer that was chosen, when two customers have the same name", async () => {
    const rep = await userWithSampleData("Draft Twins");
    await sql(
      "insert into customers (org_id, customer_id, name, email, city) values ($1, 9101, 'Twin Shop', 'karachi@twinshop.example', 'Karachi'), ($1, 9102, 'Twin Shop', 'lahore@twinshop.example', 'Lahore')",
      [rep.orgId],
    );
    // The name alone fits two customers, so the email says which one.
    expectRefusal(await add(rep, { customer: "Twin Shop" }), 'More than one customer is named "Twin Shop"');
    await add(rep, { customer: "lahore@twinshop.example", items: items(["Sugar 5kg", 2]) });

    const reply = await submit(rep);
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<Submitted>(reply).order).toMatchObject({ customer: "Twin Shop", city: "Lahore" });
    expect(await sql("select customer_id from orders where org_id = $1 and submission_key is not null", [rep.orgId])).toEqual([{ customer_id: 9102 }]);
  });

  it("finds the order even when the product it was made of has been renamed since", async () => {
    const rep = await userWithSampleData("Draft Renamed After");
    await add(rep, { customer: "Lahore Traders", items: items(["Dish Soap 1L", 3]) });
    loseAnswerTo(/^commit$/);
    await submit(rep);
    // Between the two tries, somebody renames the product. The names on the draft no longer fit the catalogue.
    await sql("update products set name = 'Dish Soap 1 Litre' where org_id = $1 and name = 'Dish Soap 1L'", [rep.orgId]);

    const again = await submit(rep);
    expect(again.result.isError, textOf(again)).toBeFalsy();
    // The order that exists is found first, before any name is looked up again.
    expect(dataOf<Submitted>(again)).toMatchObject({ recordedBefore: true, order: { lines: [{ product: "Dish Soap 1 Litre", quantity: 3 }] } });
    expect(await fromDrafts(rep.orgId)).toHaveLength(1);
  });

  it("leaves the draft open, as it was, when the order could not be saved", async () => {
    const rep = await userWithSampleData("Draft Not Saved");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    const key = (await inTheObject(rep))?.key;

    // The database refuses the order itself.
    breakNextStatement(/insert into orders/);
    const failed = await submit(rep);
    expectRefusal(failed, "The order was not recorded");
    expect(textOf(failed)).toBe(DRAFT_NOT_RECORDED);
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await inTheObject(rep)).toMatchObject({ state: "open", attempt: null, key, lines: [{ product: "Cooking Oil 5L", quantity: 4 }] });

    // The database cannot be reached at all.
    breakNextStatement(/insert into orders/, new Error("connect ETIMEDOUT"));
    const slow = await submit(rep);
    expect(textOf(slow)).toBe(DRAFT_NOT_RECORDED_IN_TIME);
    expect(await inTheObject(rep)).toMatchObject({ state: "open", attempt: null, key });

    // The draft can be changed again, and then it is recorded: once, and with the change.
    expect((await add(rep, { items: items(["Sugar 5kg", 2]) })).result.isError).toBeFalsy();
    const done = dataOf<Submitted>(await submit(rep));
    expect(done).toMatchObject({ recordedBefore: false, order: { lines: [{ product: "Cooking Oil 5L", quantity: 4 }, { product: "Sugar 5kg", quantity: 2 }] } });
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
  });

  it("says what is wrong with the draft when a name no longer fits, records nothing, and lets the user put it right", async () => {
    const rep = await userWithSampleData("Draft Renamed Before");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Sugar 5kg", 1], ["Turmeric Powder 400g", 3]) });
    // The product is renamed after it was put on the draft.
    await sql("update products set name = 'Haldi Powder 400g' where org_id = $1 and name = 'Turmeric Powder 400g'", [rep.orgId]);

    const refused = await submit(rep);
    expectRefusal(refused, 'No product "Turmeric Powder 400g" was found.');
    expect(textOf(refused)).toContain("Nothing was recorded, and your draft is as it was: change it with add_to_draft or clear_draft, then submit again.");
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect(await inTheObject(rep)).toMatchObject({ state: "open", attempt: null });

    // view_draft shows which line is the trouble, and no total that would be wrong.
    const shown = await view(rep);
    expect(dataOf<Viewed>(shown).draft).toMatchObject({ total: null });
    expect(textOf(shown)).toContain("A product on it can no longer be priced.");
    expect(textOf(shown)).toContain("Take it off with clear_draft before you submit.");

    await clear(rep, { product: "Turmeric Powder 400g" });
    await add(rep, { items: items(["Haldi Powder 400g", 3]) });
    // The order's lines are the draft's, in the order they were put on it.
    expect(dataOf<Submitted>(await submit(rep)).order.lines.map((line) => line.product)).toEqual(["Sugar 5kg", "Haldi Powder 400g"]);
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
  });

  it("never says that nothing was saved once the order is saved, even if the server then fails", async () => {
    const rep = await userWithSampleData("Draft Fails After");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });

    // The order is saved and the draft emptied. Then writing the answer fails.
    const broken = vi.spyOn(results, "tableAsText").mockImplementationOnce(() => {
      throw new Error("could not write the answer");
    });
    try {
      const reply = await submit(rep);
      const recorded = (await fromDrafts(rep.orgId))[0]?.order_no;
      expect(recorded).toMatch(/^SO-\d+$/);
      expectRefusal(reply, draftRecordedButNotShown(String(recorded)));
      expect(textOf(reply)).toContain("Do not record it again.");
      for (const words of NOTHING_WAS_RECORDED) expect(textOf(reply)).not.toContain(words);
    } finally {
      broken.mockRestore();
    }
    expect(await ordersIn(rep.orgId)).toBe(before + 1);
    expect(await inTheObject(rep)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// When the person's own object cannot be reached
// ---------------------------------------------------------------------------

describe("when the person's own object cannot be reached", () => {
  it("is said to be the draft's trouble, not the sales database's, and nothing is changed or recorded", async () => {
    const rep = await userWithSampleData("Draft Unreachable");
    const before = await ordersIn(rep.orgId);
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
    const unreachable = vi.spyOn(myStateModule, "withMyState").mockRejectedValue(new StateUnavailable());
    const failed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const reply of [await view(rep), await add(rep, { items: items(["Sugar 5kg", 1]) }), await clear(rep), await submit(rep)]) {
        expectRefusal(reply, DRAFT_UNREACHABLE);
        expect(textOf(reply)).not.toMatch(/sales database/);
      }
      const lines = failed.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"tool_call"'));
      expect(lines).toHaveLength(4);
      for (const line of lines) expect(line).toContain('"kind":"StateUnavailable"');
    } finally {
      unreachable.mockRestore();
      failed.mockRestore();
    }
    expect(await ordersIn(rep.orgId)).toBe(before);
    expect((await inTheObject(rep))?.lines).toEqual([{ product: "Cooking Oil 5L", quantity: 4 }]);
  });

  it("turns any failure of the object into that one kind of failure, without the runtime's own words", async () => {
    const tenant = tenantFor("orgSomeCompany00000aaaaaaaaaaaaa", { userId: "userSomebody00000aaaaaaaaaaaaaa" });
    let caught: unknown = null;
    try {
      await withMyState(tenant, async () => {
        throw new Error("network connection lost at 203.0.113.5");
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StateUnavailable);
    expect(String((caught as Error).message)).not.toContain("203.0.113");
  });
});

// ---------------------------------------------------------------------------
// What create_order still does
// ---------------------------------------------------------------------------

describe("an order that is recorded directly", () => {
  it("carries no key, and two of them with the same lines are two orders", async () => {
    const rep = await userWithSampleData("Direct Orders");
    const before = await ordersIn(rep.orgId);
    const order = { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 1]) };

    await mcpClient(rep.accessToken).callTool("create_order", order);
    await mcpClient(rep.accessToken).callTool("create_order", order);

    expect(await ordersIn(rep.orgId)).toBe(before + 2);
    expect(await fromDrafts(rep.orgId)).toEqual([]);
  });

  it("is kept apart from a draft's order by the database: one order for each key, in each company", async () => {
    const rep = await userWithSampleData("Draft Keys");
    const other = await userWithSampleData("Draft Keys Elsewhere");
    await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 1]) });
    const key = (await inTheObject(rep))?.key;
    await submit(rep);
    const copy = "insert into orders (org_id, order_no, customer_id, ordered_on, submission_key) select org_id, $2, customer_id, ordered_on, $3 from orders where org_id = $1 limit 1";

    // The same key twice in one company is refused by the database itself, whoever asks.
    await expect(sql(copy, [rep.orgId, "SO-88001", key])).rejects.toMatchObject({ code: "23505", constraint: "orders_one_for_each_submission" });
    // Another company may happen to have the same key: a key means nothing outside its company.
    await expect(sql(copy, [other.orgId, "SO-88002", key])).resolves.toBeDefined();
    // And a key is a key: nothing else can be stored in its place.
    await expect(sql(copy, [rep.orgId, "SO-88003", "not-a-key"])).rejects.toMatchObject({ code: "23514" });
  });
});

// ---------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------

describe("the log of the draft tools", () => {
  it("has one line for each call, with the company first, and nothing of what is on the draft", async () => {
    const rep = await userWithSampleData("Draft Log");
    const log = vi.spyOn(console, "log");
    try {
      await add(rep, { customer: "Lahore Traders", items: items(["Cooking Oil 5L", 4]) });
      await view(rep);
      await submit(rep);

      const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"tool_call"'));
      expect(lines.map((line) => (JSON.parse(line) as { tool: string; outcome: string }).tool)).toEqual(["add_to_draft", "view_draft", "submit_draft"]);
      for (const line of lines) {
        expect(line).toMatch(new RegExp(`^\\{"event":"tool_call","tenant":"org:${rep.orgId}","user":"${rep.userId}"`));
        expect(line).toContain('"outcome":"ok"');
        expect(line).not.toMatch(/Lahore|Cooking Oil|lahoretraders|SO-\d/);
      }
    } finally {
      log.mockRestore();
    }
  });
});
