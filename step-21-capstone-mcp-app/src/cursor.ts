// The cursor: where the next page of a list starts.
//
// A tool that lists (list_stock, list_stock_movements, list_purchase_orders)
// returns a page and, when there is more, a cursor. Sending the cursor back
// returns the next page. The cursor is a small note that the server writes
// for itself: the search it belongs to, the size of a page, and the last row
// of the page before.
//
// WHY A CURSOR AND NOT A PAGE NUMBER. "Page 3" means "skip 20 rows", and the
// database has to read those 20 to skip them. Worse, when a new row arrives
// between two pages, everything shifts by one and a row is shown twice. A
// cursor says "the rows after this one", which stays right when new rows
// arrive, and which an index answers without reading what came before.
//
// THE CURSOR IS NOT A SECRET, AND IT IS NOT TRUSTED. Anyone can read what is
// in it, and it is checked like any other input. It holds no company and no
// person: those always come from the token.
//
// IT IS SEALED FOR ONE PERSON IN ONE COMPANY, AND FOR ONE LIST (see seal.ts).
// A cursor marks one person's place in their own list. A cursor that was
// changed, or that was made for somebody else, for another company or for
// another tool, is refused, and the reply says to start again from the top.

import { z } from "zod";
import { seal, unseal } from "./seal";
import type { TenantContext } from "./tenant";

/** The most rows one page may hold. */
export const MOST_ON_A_PAGE = 50;

/**
 * A cursor may not be longer than this. A usual one is about 150 characters.
 * The longest the server can write itself, with three filters of 80
 * characters in a script that takes several bytes for each character, is
 * about 1,500.
 */
export const CURSOR_MAX_LENGTH = 2_000;

/**
 * What a cursor holds:
 *
 *   search   the search as the caller sent it. A next page must belong to
 *            the same search.
 *   fixed    what the first page worked out and every later page must use
 *            unchanged, such as the dates of "this_month": a search that
 *            started before midnight does not change halfway.
 *   after    the last row of the page before.
 *   shown    how many rows the pages before have shown. Only used to say
 *            "rows 11 to 20".
 *   limit    how many rows a page holds. The next page is the same size, so
 *            a model that asked for 5 at a time keeps getting 5.
 */
export type PageCursor<Search, After, Fixed> = { search: Search; fixed: Fixed; after: After; shown: number; limit: number };

/** The shape of one list's cursor, from the shapes of its three own parts. */
export function cursorSchema<Search extends z.ZodType, After extends z.ZodType, Fixed extends z.ZodType>(search: Search, after: After, fixed: Fixed) {
  return z.strictObject({
    search,
    fixed,
    after,
    shown: z.number().int().min(0).max(10_000_000),
    limit: z.number().int().min(1).max(MOST_ON_A_PAGE),
  });
}

// The note is written as JSON and then as base64url: letters, digits, "-" and
// "_". That keeps it one unbroken word, whatever a product's name contains.
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** What a list's notes are for. A seal made for one list does not fit another. */
const purposeOf = (list: string) => `${list} cursor`;

type Holder = Pick<TenantContext, "orgId" | "userId">;

/** Writes a list's cursor and seals it for the person and the company it is given to. */
export function writeCursor(tenant: Holder, list: string, cursor: PageCursor<unknown, unknown, unknown>): Promise<string> {
  return seal(tenant, purposeOf(list), toBase64Url(JSON.stringify(cursor)));
}

/**
 * Reads a list's cursor. Returns null for anything that is not a cursor this
 * server wrote for this same list, for this same person in this same company.
 */
export async function readCursor<Cursor>(tenant: Holder, list: string, schema: z.ZodType<Cursor>, text: string): Promise<Cursor | null> {
  if (text.length > CURSOR_MAX_LENGTH) return null;
  const note = await unseal(tenant, purposeOf(list), text);
  if (note === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(fromBase64Url(note)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A search with the filters that were not sent left out, in one written form. */
const written = (search: Record<string, unknown>): string =>
  JSON.stringify(
    Object.keys(search)
      .sort()
      .filter((key) => search[key] !== undefined)
      .map((key) => [key, search[key]]),
  );

/** True when two searches ask for the same thing. A filter that was not sent equals one that was not sent. */
export const sameSearch = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => written(a) === written(b);

/** Which page a call asks for: the search, what was fixed on the first page, where to start, how many were shown before, and the page length. */
export type WhichPage<Search, After, Fixed> = { search: Search; fixed: Fixed | null; after: After | null; shown: number; limit: number };

/**
 * Works out which page a call asks for, or the reason to give the model.
 *
 * Without a cursor, it is the first page of the search that was sent. With a
 * cursor, it is the page after the cursor's, of the cursor's own search: the
 * search may then be left out, and if it is sent, it must be the cursor's.
 */
export async function whichPage<Search extends Record<string, unknown>, After, Fixed>(
  tenant: Holder,
  list: string,
  schema: z.ZodType<PageCursor<Search, After, Fixed>>,
  call: { sent: Search; cursor: string | undefined; limit: number | undefined; usual: number },
): Promise<WhichPage<Search, After, Fixed> | { problem: string }> {
  if (call.cursor === undefined) return { search: call.sent, fixed: null, after: null, shown: 0, limit: call.limit ?? call.usual };

  const cursor = await readCursor(tenant, list, schema, call.cursor);
  if (!cursor) return { problem: `cursor is not one this server gave you for this company and this tool. Call ${list} again without a cursor to start from the top.` };
  const sentASearch = Object.values(call.sent).some((value) => value !== undefined);
  if (sentASearch && !sameSearch(call.sent, cursor.search)) {
    return { problem: "This cursor belongs to a different search. To continue that search, send the cursor alone. To start a new search, leave the cursor out." };
  }
  return { search: cursor.search, fixed: cursor.fixed, after: cursor.after, shown: cursor.shown, limit: call.limit ?? cursor.limit };
}

/** The cursor input every list takes, with the list's own name in its words. */
export function cursorInput(list: string) {
  const help = `cursor must be the nextCursor of an earlier ${list} result.`;
  return z.string({ error: help }).max(CURSOR_MAX_LENGTH, help).optional().describe("The nextCursor of the page before, to get the page after it. The cursor remembers the search and the page length, so send it alone.");
}
