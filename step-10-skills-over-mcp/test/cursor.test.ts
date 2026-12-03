// The cursor of list_orders, on its own. No database is needed for this.

import { describe, expect, it } from "vitest";
import { CURSOR_MAX_LENGTH, type Cursor, readCursor, sameSearch, writeCursor } from "../src/cursor";
import { seal } from "../src/seal";

const example: Cursor = {
  search: { period: "last_month", customer: "lahore" },
  from: "2026-10-01",
  to: "2026-11-01",
  afterDay: "2026-10-20",
  afterOrderNo: "SO-1111",
  shown: 10,
  limit: 10,
};

// Two people in one company, and a third person in another.
const ana = { orgId: "brightline", userId: "ana" };
const priya = { orgId: "brightline", userId: "priya" };
const luis = { orgId: "cedar-ridge", userId: "luis" };

/** The note inside a cursor is JSON written as base64url. This writes anything at all that way. */
const asNote = (content: unknown) => btoa(JSON.stringify(content)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
/** A cursor with a real seal for Ana around any content, to test what the content may hold. */
const sealedForAna = (content: unknown) => seal(ana, "list_orders cursor", asNote(content));

describe("the cursor", () => {
  it("comes back exactly as it was written, for the person it was written for", async () => {
    expect(await readCursor(ana, await writeCursor(ana, example))).toEqual(example);
  });

  it("is one unbroken word, with a mark for its kind and a seal at the end", async () => {
    const cursor = await writeCursor(ana, example);
    expect(cursor).toMatch(/^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(cursor.length).toBeLessThan(350);
  });

  it("keeps a name in any alphabet", async () => {
    const cursor = { ...example, search: { customer: "لاہور ٹریڈرز", product: "Café & Thé 50%" } };
    expect(await readCursor(ana, await writeCursor(ana, cursor))).toEqual(cursor);
  });

  it("holds no company and no user: they are part of the seal, not of the note", async () => {
    const fields = JSON.stringify(example).toLowerCase();
    for (const word of ["org", "company", "tenant", "user"]) expect(fields).not.toContain(word);

    const cursor = await writeCursor(ana, example);
    const note = atob((cursor.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/"));
    expect(note).not.toMatch(/brightline|ana/);
  });

  it("is refused when another person in the same company sends it", async () => {
    // A cursor marks one person's place in their own list.
    expect(await readCursor(priya, await writeCursor(ana, example))).toBeNull();
  });

  it("is refused when a person in another company sends it", async () => {
    expect(await readCursor(luis, await writeCursor(ana, example))).toBeNull();
    // The same name in another company is another person.
    expect(await readCursor({ orgId: "cedar-ridge", userId: "ana" }, await writeCursor(ana, example))).toBeNull();
  });

  it("is refused when one character of it was changed", async () => {
    const cursor = await writeCursor(ana, example);
    const [mark, note, signature] = cursor.split(".") as [string, string, string];
    const flip = (text: string) => (text.startsWith("A") ? "B" : "A") + text.slice(1);

    expect(await readCursor(ana, [mark, flip(note), signature].join("."))).toBeNull();
    expect(await readCursor(ana, [mark, note, flip(signature)].join("."))).toBeNull();
    // A note that says something else, with the seal of the real one.
    const other = (await writeCursor(ana, { ...example, shown: 0 })).split(".")[1];
    expect(await readCursor(ana, [mark, other, signature].join("."))).toBeNull();
  });

  it("is refused when it was sealed for something else, or the old way", async () => {
    // A seal made for another tool's cursor does not fit this one.
    expect(await readCursor(ana, await seal(ana, "list_company_members cursor", asNote(example)))).toBeNull();
    // Before this step a cursor was the bare note, with no mark and no seal.
    expect(await readCursor(ana, asNote(example))).toBeNull();
    expect(await readCursor(ana, `v1.${asNote(example)}.${"A".repeat(43)}`)).toBeNull();
  });

  it("is refused when it is not a cursor at all", async () => {
    for (const text of ["", "hello", "!!!", "e30", "v2", "v2..", "v2.e30.", "v2.e30.x.y", await sealedForAna("a string"), await sealedForAna(42)]) {
      expect(await readCursor(ana, text), text).toBeNull();
    }
  });

  it("is refused when a part is missing, wrong or added, even with a real seal", async () => {
    const { shown: _shown, ...withoutShown } = example;
    const { limit: _limit, ...withoutLimit } = example;
    const wrong: unknown[] = [
      withoutShown,
      withoutLimit,
      // A page is 1 to 50 orders long, whatever a cursor says.
      { ...example, limit: 0 },
      { ...example, limit: 51 },
      { ...example, limit: 1_000_000 },
      { ...example, limit: 2.5 },
      { ...example, limit: "10" },
      { ...example, afterDay: "2026-02-30" },
      { ...example, afterDay: "20 October" },
      { ...example, from: "yesterday" },
      { ...example, afterOrderNo: "" },
      { ...example, afterOrderNo: "x".repeat(65) },
      { ...example, shown: -1 },
      { ...example, shown: 1.5 },
      { ...example, search: { period: "last_week" } },
      { ...example, search: { customer: "x".repeat(81) } },
      // A company cannot be smuggled in: an unknown field makes the whole cursor invalid.
      { ...example, org_id: "another-company" },
      { ...example, search: { ...example.search, org_id: "another-company" } },
    ];
    for (const content of wrong) expect(await readCursor(ana, await sealedForAna(content)), JSON.stringify(content).slice(0, 90)).toBeNull();
  });

  it("counts an order number in characters, as the table does", async () => {
    // 64 characters are fine in any script, and 65 are too many.
    for (const letter of ["x", "آ", "店", "𝟘"]) {
      expect(await readCursor(ana, await writeCursor(ana, { ...example, afterOrderNo: letter.repeat(64) })), letter).not.toBeNull();
      expect(await readCursor(ana, await writeCursor(ana, { ...example, afterOrderNo: letter.repeat(65) })), letter).toBeNull();
    }
  });

  it("is refused when it is too long", async () => {
    expect(await readCursor(ana, "A".repeat(CURSOR_MAX_LENGTH + 1))).toBeNull();
  });

  it("accepts the longest cursor the server can write itself", async () => {
    // The longest order number the table allows, and the longest filters the
    // tool allows, in characters that each take several bytes.
    const longest: Cursor = {
      search: { customer: "店".repeat(80), product: "茶".repeat(80), from_date: "2026-01-01", to_date: "2026-12-31" },
      from: "2026-01-01",
      to: "2027-01-01",
      afterDay: "2026-11-30",
      afterOrderNo: "𝟘".repeat(64),
      shown: 10_000_000,
      limit: 50,
    };
    const written = await writeCursor(ana, longest);

    expect(written.length).toBeLessThanOrEqual(CURSOR_MAX_LENGTH);
    expect(await readCursor(ana, written)).toEqual(longest);
  });
});

describe("comparing two searches", () => {
  it("treats a filter that was left out the same on both sides", () => {
    expect(sameSearch({}, {})).toBe(true);
    expect(sameSearch({ customer: "lahore" }, { customer: "lahore", product: undefined })).toBe(true);
  });

  it("notices any filter that differs", () => {
    expect(sameSearch({ customer: "lahore" }, { customer: "karachi" })).toBe(false);
    expect(sameSearch({ customer: "lahore" }, {})).toBe(false);
    expect(sameSearch({ period: "last_month" }, { period: "this_month" })).toBe(false);
    expect(sameSearch({ from_date: "2026-10-01" }, { to_date: "2026-10-01" })).toBe(false);
    expect(sameSearch({ customer: "lahore" }, { product: "lahore" })).toBe(false);
  });
});
