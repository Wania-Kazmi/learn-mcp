// The order a person is filling in on the form, before it is recorded.
//
// The form keeps to the same rules as create_order, so that the button is
// live only for an order the tool is expected to take. The tool checks
// everything again anyway: a screen is a convenience, never the guard.
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { z } from "zod";
import {
  MAY_OR_MAY_NOT_BE_RECORDED,
  MOST_LINES_ON_AN_ORDER,
  MOST_UNITS_ON_A_LINE,
  NOTHING_WAS_RECORDED,
  type OrderFormData,
  type OrderRow,
  type OrderWithLines,
  type OrdersPage,
  type RecordedOrder,
  foundOrderSchema,
  ordersPageSchema,
} from "../src/widget-contract";
import { type Answered, orAskInChat } from "./answers";
import { rupees, whole } from "./format";

/** One line of the form. The quantity is kept as it was typed. */
export type DraftLine = { product: string; quantity: string };
/**
 * The order as it stands on the form. "customer" is the chosen customer's
 * EMAIL, not the name: two customers of a company may share a name, and
 * never an email.
 */
export type Draft = { customer: string; orderedOn: string; lines: DraftLine[] };

/** What create_order takes. */
export type OrderToRecord = { customer: string; items: { product: string; quantity: number }[]; ordered_on: string };

type Customer = OrderFormData["customers"][number];

const ONE_DAY_MS = 86_400_000;

/** The person's own day as YYYY-MM-DD, by the clock and the time zone of their browser. */
export function localDay(now: Date): string {
  const two = (part: number): string => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * The form as it opens: the customer the request named, the person's own
 * day, and one empty line.
 *
 * The server's "today" is the day in UTC. East of it, as in Pakistan, the
 * person's day is already the next one for some hours of every night. So the
 * form starts on the person's own day. A browser whose clock is far off is
 * not believed: its day must be the server's, the one before or the one after.
 */
export function newDraft(form: OrderFormData, myDay: string = localDay(new Date())): Draft {
  const { today, earliest, latest } = form.orderedOn;
  const nearby = /^\d{4}-\d{2}-\d{2}$/.test(myDay) && Math.abs(Date.parse(myDay) - Date.parse(today)) <= ONE_DAY_MS;
  const orderedOn = nearby && myDay >= earliest && myDay <= latest ? myDay : today;
  return { customer: form.customer ?? "", orderedOn, lines: [{ product: "", quantity: "1" }] };
}

/** The customer the form has chosen, or undefined while none is. */
export const customerOf = (draft: Draft, form: OrderFormData): Customer | undefined => form.customers.find((customer) => customer.email === draft.customer);

/**
 * What the list of customers shows, in the order of form.customers: the name
 * and the city, and the email as well where two customers would otherwise
 * read the same.
 */
export function customerLabels(form: OrderFormData): string[] {
  const plain = form.customers.map((customer) => `${customer.name} (${customer.city})`);
  const times = new Map<string, number>();
  for (const label of plain) times.set(label.toLowerCase(), (times.get(label.toLowerCase()) ?? 0) + 1);
  return form.customers.map((customer, at) => {
    const label = plain[at] ?? customer.name;
    return (times.get(label.toLowerCase()) ?? 0) > 1 ? `${label}, ${customer.email}` : label;
  });
}

/** A quantity as a whole number from 1 to 100,000, or null when what was typed is not one. */
export function quantityOf(typed: string): number | null {
  if (!/^\d{1,6}$/.test(typed.trim())) return null;
  const quantity = Number(typed.trim());
  return quantity >= 1 && quantity <= MOST_UNITS_ON_A_LINE ? quantity : null;
}

/** What one line comes to at today's list price, or null while the line is not complete. */
export function lineTotal(line: DraftLine, form: OrderFormData): number | null {
  const product = form.products.find((candidate) => candidate.name === line.product);
  const quantity = quantityOf(line.quantity);
  return product && quantity !== null ? product.list_price * quantity : null;
}

/** What the complete lines come to together. */
export function draftTotal(draft: Draft, form: OrderFormData): number {
  const total = draft.lines.reduce((sum, line) => sum + (lineTotal(line, form) ?? 0), 0);
  // Adding prices as plain numbers can leave a stray 0.0000001.
  return Math.round(total * 100) / 100;
}

/** A line that has neither a product nor a changed quantity yet is left out, not complained about. */
const untouched = (line: DraftLine): boolean => line.product === "" && (line.quantity.trim() === "" || line.quantity.trim() === "1");

/**
 * Everything that stops the order from being recorded, in words for the
 * person at the form. An empty list means the button may be pressed.
 */
export function problemsOf(draft: Draft, form: OrderFormData): string[] {
  const problems: string[] = [];
  if (!customerOf(draft, form)) problems.push("Choose the customer.");

  const { earliest, latest } = form.orderedOn;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.orderedOn)) problems.push("Choose the day of the order.");
  else if (draft.orderedOn < earliest || draft.orderedOn > latest) problems.push(`The day must be from ${earliest} to ${latest}.`);

  const filled = draft.lines.filter((line) => !untouched(line)).length;
  if (filled === 0) problems.push("Add at least one product.");
  if (filled > MOST_LINES_ON_AN_ORDER) problems.push(`An order holds at most ${MOST_LINES_ON_AN_ORDER} products. Record a bigger order as two orders.`);

  // create_order takes each product once, and for that it does not look at
  // capitals: "Rice 5kg" and "RICE 5kg" on one order are refused as the same.
  const seen = new Set<string>();
  for (const [index, line] of draft.lines.entries()) {
    if (untouched(line)) continue;
    // The number the person sees beside this line on the form, empty lines counted.
    const where = `Line ${index + 1}`;
    if (!form.products.some((product) => product.name === line.product)) problems.push(`${where}: choose the product.`);
    else if (seen.has(line.product.toLowerCase())) problems.push(`${where}: ${line.product} is already on the order. Put each product once, with the total quantity.`);
    seen.add(line.product.toLowerCase());
    if (quantityOf(line.quantity) === null) problems.push(`${where}: the quantity must be a whole number from 1 to ${whole(MOST_UNITS_ON_A_LINE)}.`);
  }
  return problems;
}

/**
 * The order as create_order takes it. Only call this when problemsOf is
 * empty. The customer is sent by email, which create_order takes as well as
 * a name, because the email cannot mean two customers.
 */
export function toRecord(draft: Draft): OrderToRecord {
  return {
    customer: draft.customer,
    items: draft.lines.filter((line) => !untouched(line)).map((line) => ({ product: line.product, quantity: quantityOf(line.quantity) ?? 0 })),
    ordered_on: draft.orderedOn,
  };
}

/**
 * The order in words, for a chat app that does not let a screen call a tool.
 * The person sends it as a message, and the assistant records the order.
 */
export function inWords(draft: Draft, form: OrderFormData): string {
  const order = toRecord(draft);
  const customer = customerOf(draft, form);
  return [
    `Record this order with create_order, dated ${order.ordered_on}, for the customer "${customer?.name ?? order.customer}" (${order.customer}):`,
    ...order.items.map((item) => `- ${whole(item.quantity)} of "${item.product}"`),
    `At today's list prices it comes to ${rupees(draftTotal(draft, form))}.`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// After the button was pressed
// ---------------------------------------------------------------------------

/**
 * How an attempt to record an order ended, as far as the form can know.
 *
 * Recording is the one thing a screen does that cannot be done twice without
 * harm. So the form never treats "I got no answer" as "nothing happened".
 */
export type Attempt =
  /** Recorded, and the screen can show the order. */
  | { ended: "recorded"; order: RecordedOrder }
  /** Recorded: the tool answered without an error. But the screen cannot read the order, so it shows the tool's words. */
  | { ended: "recorded-unread"; words: string }
  /** Not recorded. The words say why. The person may change the form and press again. */
  | { ended: "not-recorded"; words: string }
  /** Nobody knows. The button stays off until the form has looked for the order. */
  | { ended: "unknown"; words: string };

/** What the form adds to an error that does not say whether anything was saved. */
export const DOES_NOT_SAY = "This answer does not say whether the order was recorded. It may or may not have been.";

export function attemptOf(answer: Answered<{ order: RecordedOrder }>): Attempt {
  if (answer.kind === "data") return { ended: "recorded", order: answer.data.order };
  switch (answer.why) {
    case "unreadable":
      return { ended: "recorded-unread", words: answer.message };
    case "not-sent":
      return { ended: "not-recorded", words: answer.message };
    case "no-answer":
      return { ended: "unknown", words: `${answer.message} The order may or may not have been recorded.` };
    case "refused":
      // The server says itself that it cannot tell.
      if (answer.message.includes(MAY_OR_MAY_NOT_BE_RECORDED)) return { ended: "unknown", words: answer.message };
      // An error is read as "nothing was saved" only when it says so, in the
      // words the tool uses for it (see the contract). An error can also come
      // after the order was saved: from the MCP SDK, when it checks the
      // tool's answer, or from a chat app that gave up waiting.
      return NOTHING_WAS_RECORDED.some((words) => answer.message.includes(words)) ? { ended: "not-recorded", words: answer.message } : { ended: "unknown", words: `${answer.message}\n\n${DOES_NOT_SAY}` };
  }
}

// ---------------------------------------------------------------------------
// Looking for an order that may or may not have been recorded
// ---------------------------------------------------------------------------

/** The order the form sent, kept as the form needs it to know that order again. */
export type Sent = { customer: Customer; orderedOn: string; lines: { product: string; quantity: number }[] };

/** What the form is about to send, or null while no customer is chosen. */
export function sentOf(draft: Draft, form: OrderFormData): Sent | null {
  const customer = customerOf(draft, form);
  const order = toRecord(draft);
  return customer ? { customer, orderedOn: order.ordered_on, lines: order.items } : null;
}

/** How many orders of one customer and one day the form asks for: one page of list_orders at its largest. */
export const MOST_ORDERS_OF_A_DAY = 50;
/** How many orders that look like the one sent the form reads line by line. */
export const MOST_TO_READ = 5;

/**
 * What to send list_orders: that customer's orders of that ONE DAY.
 *
 * Not "the newest orders". An order may be dated up to a year back, and the
 * customer's newest orders would then not show it, although it was recorded.
 * list_orders takes a part of a name of at most 80 characters.
 */
export const lookFor = (sent: Sent): { customer: string; from_date: string; to_date: string; limit: number } => ({
  customer: sent.customer.name.trim().slice(0, 80),
  from_date: sent.orderedOn,
  to_date: sent.orderedOn,
  limit: MOST_ORDERS_OF_A_DAY,
});

/** The orders on a page that could be the one that was sent: the same customer and day, as many products and as many units. */
export function couldBe(sent: Sent, page: OrdersPage): OrderRow[] {
  const units = sent.lines.reduce((sum, line) => sum + line.quantity, 0);
  return page.orders.filter(
    (order) => order.customer === sent.customer.name && order.city === sent.customer.city && order.ordered_on === sent.orderedOn && order.products === sent.lines.length && order.units === units,
  );
}

/** True when an order is the one that was sent, line for line: the same customer and day, and each product with the same quantity. */
export function isTheOrder(sent: Sent, order: OrderWithLines): boolean {
  if (order.customer !== sent.customer.name || order.city !== sent.customer.city || order.ordered_on !== sent.orderedOn) return false;
  if (order.lines.length !== sent.lines.length) return false;
  const quantities = new Map(order.lines.map((line) => [line.product, line.quantity]));
  return sent.lines.every((line) => quantities.get(line.product) === line.quantity);
}

/** The number in an order's number: 1130 for SO-1130. An order numbered some other way counts as 0. */
const numberOf = (orderNo: string): number => Number(/(\d+)$/.exec(orderNo)?.[1] ?? 0);

/** What looking for the order found. */
export type Looked =
  /**
   * The company's records hold an order of that customer and day with exactly
   * these lines, or several: newest first. Whether it is the one that was
   * just sent, or the same order recorded earlier, the form cannot know.
   */
  | { found: "there"; orders: OrderWithLines[] }
  /** Every order of that customer and that day was seen, and none of them has these lines. */
  | { found: "not-there" }
  /** The form could not look, or there was more than it can look through. The words say which. */
  | { found: "cannot-tell"; words: string };

/** Asks the chat app to call a tool, and reads the answer against a shape (see host.tsx). */
type Call = <R>(tool: string, input: Record<string, unknown>, shape: z.ZodType<R>) => Promise<Answered<R>>;

/**
 * Looks for the order that was sent, in the company's own records.
 *
 * It only reads: list_orders for the customer and the day, and then
 * get_order for each order that could be the one, to compare the lines. So
 * the form does not ask a person to spot an order in a list of the newest
 * ones. It says "an order with these very lines is there", "there is none",
 * or "I cannot tell", and why.
 *
 * WHAT IT CANNOT KNOW. An order with the very same lines, recorded for the
 * same customer and day before this one, looks exactly like it: the form
 * says what it found, and the person decides. And if the first call is
 * still being worked on when the form looks, the order is not there yet and
 * may still arrive. Only a key that the server remembers for each press
 * would close both, and this step does not have one yet.
 */
export async function findTheOrder(sent: Sent, call: Call): Promise<Looked> {
  const page = await call("list_orders", lookFor(sent), ordersPageSchema);
  if (page.kind !== "data") return { found: "cannot-tell", words: orAskInChat(page) };

  const candidates = couldBe(sent, page.data);
  const same: OrderWithLines[] = [];
  for (const candidate of candidates.slice(0, MOST_TO_READ)) {
    const read = await call("get_order", { order_no: candidate.order_no }, foundOrderSchema);
    if (read.kind !== "data") return { found: "cannot-tell", words: orAskInChat(read) };
    if (read.data.order && isTheOrder(sent, read.data.order)) same.push(read.data.order);
  }
  // The newest first: the server numbers a company's orders in the order they are recorded.
  if (same.length > 0) return { found: "there", orders: same.sort((a, b) => numberOf(b.order_no) - numberOf(a.order_no)) };

  const who = `${sent.customer.name} (${sent.customer.city})`;
  if (candidates.length > MOST_TO_READ) {
    return { found: "cannot-tell", words: `${who} has more than ${MOST_TO_READ} orders dated ${sent.orderedOn} with as many products and units as this one. That is more than this screen reads through.` };
  }
  // The page did not hold every order of that customer and day, so the order could be among the rest.
  if (page.data.nextCursor !== null) {
    return { found: "cannot-tell", words: `More than ${MOST_ORDERS_OF_A_DAY} orders dated ${sent.orderedOn} match the name ${sent.customer.name}. That is more than this screen reads through.` };
  }
  return { found: "not-there" };
}
