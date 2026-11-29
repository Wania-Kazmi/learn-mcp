// The cursor of list_orders, on its own. No database is needed for this.

import { describe, expect, it } from "vitest";
import { CURSOR_MAX_LENGTH, type Cursor, readCursor, sameSearch, writeCursor } from "../src/cursor";

const example: Cursor = {
  search: { period: "last_month", customer: "lahore" },
  from: "2026-10-01",
  to: "2026-11-01",
  afterDay: "2026-10-20",
  afterOrderNo: "SO-1111",
  shown: 10,
  limit: 10,
};

/** Writes anything at all the way a cursor is written, to see whether it is accepted. */
const forged = (content: unknown) => btoa(JSON.stringify(content)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

describe("the cursor", () => {
  it("comes back exactly as it was written", () => {
    expect(readCursor(writeCursor(example))).toEqual(example);
  });

  it("is one unbroken word of letters, digits, - and _", () => {
    expect(writeCursor(example)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(writeCursor(example).length).toBeLessThan(300);
  });

  it("keeps a name in any alphabet", () => {
    const cursor = { ...example, search: { customer: "لاہور ٹریڈرز", product: "Café & Thé 50%" } };
    expect(readCursor(writeCursor(cursor))).toEqual(cursor);
  });

  it("holds no company and no user", () => {
    const fields = JSON.stringify(example).toLowerCase();
    for (const word of ["org", "company", "tenant", "user"]) expect(fields).not.toContain(word);
  });

  it("is refused when it is not a cursor at all", () => {
    for (const text of ["", "hello", "!!!", "e30", "bnVsbA", "W10", forged("a string"), forged(42)]) {
      expect(readCursor(text), text).toBeNull();
    }
  });

  it("is refused when a part is missing, wrong or added", () => {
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
    for (const content of wrong) expect(readCursor(forged(content)), JSON.stringify(content).slice(0, 90)).toBeNull();
  });

  it("counts an order number in characters, as the table does", () => {
    // 64 characters are fine in any script, and 65 are too many.
    for (const letter of ["x", "آ", "店", "𝟘"]) {
      expect(readCursor(writeCursor({ ...example, afterOrderNo: letter.repeat(64) })), letter).not.toBeNull();
      expect(readCursor(writeCursor({ ...example, afterOrderNo: letter.repeat(65) })), letter).toBeNull();
    }
  });

  it("is refused when it is too long", () => {
    expect(readCursor("A".repeat(CURSOR_MAX_LENGTH + 1))).toBeNull();
  });

  it("accepts the longest cursor the server can write itself", () => {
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
    const written = writeCursor(longest);

    expect(written.length).toBeLessThanOrEqual(CURSOR_MAX_LENGTH);
    expect(readCursor(written)).toEqual(longest);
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
