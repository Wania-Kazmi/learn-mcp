// The cursor (src/cursor.ts): where the next page of a list starts, sealed
// for one person in one company and for one list.
//
// These tests call the cursor's own functions. That a cursor made for one
// company is refused by every list of another is in
// tests/tenancy/cross-tenant.test.ts, through the tools themselves.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CURSOR_MAX_LENGTH, MOST_ON_A_PAGE, cursorInput, cursorSchema, readCursor, sameSearch, whichPage, writeCursor } from "../src/cursor";

const search = z.strictObject({ supplier: z.string().optional(), only_low: z.boolean().optional() });
const after = z.strictObject({ name: z.string(), id: z.number() }).nullable();
const schema = cursorSchema(search, after, z.null());

const alice = { orgId: "org-cursor-test-a", userId: "user-cursor-alice" };
const bob = { orgId: alice.orgId, userId: "user-cursor-bob" };
const aliceElsewhere = { orgId: "org-cursor-test-b", userId: alice.userId };
const place = { search: { supplier: "ravi" }, fixed: null, after: { name: "Sugar 5kg", id: 3 }, shown: 10, limit: 5 };

describe("a cursor", () => {
  it("comes back as it was written, to the person, the company and the list it was made for", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    expect(await readCursor(alice, "list_stock", schema, cursor)).toEqual(place);
    // One unbroken word of letters, digits, "-", "_" and ".": it travels through any chat app as it is.
    expect(cursor).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(cursor.length).toBeLessThan(400);
  });

  it("is refused for another person of the same company, the same person in another company, and another list", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    expect(await readCursor(bob, "list_stock", schema, cursor)).toBeNull();
    expect(await readCursor(aliceElsewhere, "list_stock", schema, cursor)).toBeNull();
    expect(await readCursor(alice, "list_purchase_orders", schema, cursor)).toBeNull();
  });

  it("is refused when a single character was changed: in the note, or in its signature", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    // Not the very last character: it holds two bits that stand for nothing, so two last characters can spell the
    // same signature. Nothing is forged by that. The note and the signature are still what the server wrote.
    for (const at of [0, Math.floor(cursor.length / 3), Math.floor(cursor.length / 2), cursor.length - 2]) {
      const changed = `${cursor.slice(0, at)}${cursor[at] === "A" ? "B" : "A"}${cursor.slice(at + 1)}`;
      expect(await readCursor(alice, "list_stock", schema, changed), `character ${at}`).toBeNull();
    }
  });

  it("is refused when it is not a cursor at all, or longer than any cursor the server writes", async () => {
    for (const text of ["", "1", "next", "eyJhbGciOiJIUzI1NiJ9.e30.abc", "x".repeat(CURSOR_MAX_LENGTH + 1)]) {
      expect(await readCursor(alice, "list_stock", schema, text), text.slice(0, 20)).toBeNull();
    }
  });

  it("is refused when what it holds is not what the list expects, even with the server's own seal on it", async () => {
    // Sealed for the right person and list, but not a place in this list: a page longer than a page may be,
    // a search this list does not take, and a place that is not a product.
    for (const wrong of [{ ...place, limit: MOST_ON_A_PAGE + 1 }, { ...place, search: { customer: "anybody" } }, { ...place, after: "Sugar 5kg" }, { ...place, shown: -1 }, { ...place, more: true }]) {
      const cursor = await writeCursor(alice, "list_stock", wrong as never);
      expect(await readCursor(alice, "list_stock", schema, cursor), JSON.stringify(wrong)).toBeNull();
    }
  });

  it("holds the search and the place, and neither the company nor the person", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    expect(cursor).not.toContain(alice.orgId);
    expect(cursor).not.toContain(alice.userId);
    expect(Object.keys(place).sort()).toEqual(["after", "fixed", "limit", "search", "shown"]);
  });
});

describe("which page a call asks for", () => {
  const ask = (sent: { supplier?: string; only_low?: boolean }, cursor: string | undefined, limit?: number) => whichPage(alice, "list_stock", schema, { sent, cursor, limit, usual: 20 });

  it("is the first page of the search that was sent, of the usual length unless one was asked for", async () => {
    expect(await ask({ supplier: "ravi" }, undefined)).toEqual({ search: { supplier: "ravi" }, fixed: null, after: null, shown: 0, limit: 20 });
    expect(await ask({}, undefined, 5)).toMatchObject({ search: {}, limit: 5 });
  });

  it("is the page after the cursor's, of the cursor's own search and length, when the cursor comes alone", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    expect(await ask({}, cursor)).toEqual({ search: { supplier: "ravi" }, fixed: null, after: { name: "Sugar 5kg", id: 3 }, shown: 10, limit: 5 });
    // The same search sent again with it is fine, and a new length for the next page is taken.
    expect(await ask({ supplier: "ravi" }, cursor, 8)).toMatchObject({ search: { supplier: "ravi" }, shown: 10, limit: 8 });
  });

  it("refuses a cursor sent with another search, and a cursor it did not write, and says what to do instead", async () => {
    const cursor = await writeCursor(alice, "list_stock", place);
    expect(await ask({ supplier: "indus" }, cursor)).toEqual({ problem: "This cursor belongs to a different search. To continue that search, send the cursor alone. To start a new search, leave the cursor out." });
    expect(await ask({ supplier: "ravi", only_low: true }, cursor)).toHaveProperty("problem");
    expect(await ask({}, await writeCursor(bob, "list_stock", place))).toEqual({
      problem: "cursor is not one this server gave you for this company and this tool. Call list_stock again without a cursor to start from the top.",
    });
  });

  it("counts two searches as the same when they ask for the same thing, whatever the order of their filters", () => {
    expect(sameSearch({ supplier: "ravi", only_low: undefined }, { supplier: "ravi" })).toBe(true);
    expect(sameSearch({ supplier: "ravi", only_low: true }, { only_low: true, supplier: "ravi" })).toBe(true);
    expect(sameSearch({ supplier: "ravi" }, { supplier: "Ravi" })).toBe(false);
    expect(sameSearch({}, { only_low: false })).toBe(false);
  });

  it("takes a cursor as a short text, and refuses one that is too long before anything is unsealed", () => {
    const input = cursorInput("list_stock");
    expect(input.safeParse(undefined).success).toBe(true);
    expect(input.safeParse("a-cursor").success).toBe(true);
    const tooLong = input.safeParse("x".repeat(CURSOR_MAX_LENGTH + 1));
    expect(tooLong.success).toBe(false);
    expect(JSON.stringify(tooLong.error?.issues)).toContain("cursor must be the nextCursor of an earlier list_stock result.");
    expect(input.safeParse(7).success).toBe(false);
  });
});
