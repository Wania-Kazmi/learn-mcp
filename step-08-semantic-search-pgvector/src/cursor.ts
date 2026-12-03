// The cursor: where the next page of orders starts.
//
// list_orders returns a page of orders and, when there are more, a cursor.
// Sending the cursor back returns the next page. The cursor is a small note
// that the server writes for itself: the search it belongs to, the size of a
// page, and the last order of the page before.
//
// WHY A CURSOR AND NOT A PAGE NUMBER. "Page 3" means "skip 20 orders", and
// the database has to read those 20 to skip them. Worse, when a new order
// arrives between two pages, everything shifts by one and an order is shown
// twice. A cursor says "the orders after this one", which stays right when
// new orders arrive, and which an index answers without reading what came before.
//
// THE CURSOR IS NOT A SECRET, AND IT IS NOT TRUSTED. Anyone can read what is
// in it, and it is checked like any other input. It holds no company and no
// person: those always come from the token.
//
// IT IS SEALED FOR ONE PERSON IN ONE COMPANY (see seal.ts). A cursor marks
// one person's place in their own list. A cursor that was changed, or that
// was made for somebody else, or for another company, is refused, and the
// reply says to start again from the first page.

import { z } from "zod";
import { type Period, PERIODS, isRealDay } from "./periods";
import { seal, unseal } from "./seal";
import type { TenantContext } from "./tenant";

/** The most orders one page may hold, and how many it holds when the caller does not say. */
export const MOST_ORDERS_ON_A_PAGE = 50;
export const USUAL_ORDERS_ON_A_PAGE = 10;

/** The longest order number the orders table allows (see db/migrations/0009_order_number_length.sql). */
const ORDER_NO_MAX_CHARACTERS = 64;

const day = z.string().refine(isRealDay);
const filterText = z.string().min(1).max(80);

/** The search as the caller sent it. A next page must belong to the same search. */
const searchSchema = z.strictObject({
  period: z.enum(PERIODS).optional(),
  from_date: day.optional(),
  to_date: day.optional(),
  customer: filterText.optional(),
  product: filterText.optional(),
});
export type Search = { period?: Period; from_date?: string; to_date?: string; customer?: string; product?: string };

const cursorSchema = z.strictObject({
  search: searchSchema,
  // The dates the search was first run with. Every page uses the same ones,
  // so a "this_month" that started before midnight does not change halfway.
  from: day.nullable(),
  to: day.nullable(),
  // The last order of the page before: its date and its number. The table
  // allows an order number of 64 characters (migration 0009), counted as
  // Postgres counts them, so the same count is used here.
  afterDay: day,
  afterOrderNo: z.string().min(1).refine((text) => [...text].length <= ORDER_NO_MAX_CHARACTERS),
  // How many orders the pages before have shown. Only used to say "orders 11 to 20".
  shown: z.number().int().min(0).max(10_000_000),
  // How many orders a page holds. The next page is the same size, so a model
  // that asked for 5 at a time keeps getting 5 without saying so again.
  limit: z.number().int().min(1).max(MOST_ORDERS_ON_A_PAGE),
});
export type Cursor = z.infer<typeof cursorSchema>;

/**
 * A cursor may not be longer than this. A usual one is about 150 characters.
 * The longest the server can write itself, with two filters of 80 characters
 * and an order number of 64 in a script that takes several bytes for each
 * character, is about 1,200.
 */
export const CURSOR_MAX_LENGTH = 2_000;

const SEARCH_FIELDS = ["period", "from_date", "to_date", "customer", "product"] as const;

/** True when two searches ask for the same thing. A filter that was not sent equals one that was not sent. */
export function sameSearch(a: Search, b: Search): boolean {
  return SEARCH_FIELDS.every((field) => a[field] === b[field]);
}

// The note is written as JSON and then as base64url: letters, digits, "-" and
// "_". That keeps it one unbroken word, whatever a customer's name contains.
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** What these notes are for. A seal made for one purpose does not fit another. */
const PURPOSE = "list_orders cursor";

type Holder = Pick<TenantContext, "orgId" | "userId">;

/** Writes a cursor and seals it for the person and the company it is given to. */
export function writeCursor(tenant: Holder, cursor: Cursor): Promise<string> {
  return seal(tenant, PURPOSE, toBase64Url(JSON.stringify(cursor)));
}

/**
 * Reads a cursor. Returns null for anything that is not a cursor this server
 * wrote for this same person in this same company.
 */
export async function readCursor(tenant: Holder, text: string): Promise<Cursor | null> {
  if (text.length > CURSOR_MAX_LENGTH) return null;
  const note = await unseal(tenant, PURPOSE, text);
  if (note === null) return null;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(fromBase64Url(note)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
