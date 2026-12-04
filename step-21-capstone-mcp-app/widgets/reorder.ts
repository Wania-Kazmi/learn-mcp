// The reorder form's arithmetic, and how it reads the answer to "record this
// order".
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { z } from "zod";
import { MAY_OR_MAY_NOT_BE_RECORDED, MOST_LINES_ON_AN_ORDER, MOST_UNITS_ON_A_LINE, NOTHING_WAS_RECORDED, type ReorderForm, type changedPurchaseOrderSchema } from "../src/widget-contract";
import type { Answered } from "./answers";
import { count, money, whole } from "./format";

export type Supplier = ReorderForm["suppliers"][number];
/** What create_purchase_order answers when it recorded the order. */
export type Recorded = z.infer<typeof changedPurchaseOrderSchema>;

/**
 * What is typed in each product's quantity box, by the product's code. It is
 * kept as text, so that an empty box means "not on the order" and is never
 * taken for a quantity.
 */
export type Typed = Readonly<Record<string, string>>;

/** The quantities a supplier's form starts with: the usual quantity for each product it is time to reorder, and an empty box for the rest. */
export function startingQuantities(supplier: Supplier): Typed {
  return Object.fromEntries(supplier.products.map((product) => [product.sku, product.time_to_reorder ? String(product.reorder_quantity) : ""]));
}

export type Line = { sku: string; name: string; unit: string; quantity: number; unitCost: number; worth: number };

/** The lines of the order as the boxes stand, and what is wrong with them: no problems means the order can be sent. */
export function orderOf(supplier: Supplier, typed: Typed): { lines: Line[]; problems: string[] } {
  const lines: Line[] = [];
  const problems: string[] = [];
  for (const product of supplier.products) {
    const text = (typed[product.sku] ?? "").trim();
    // An empty box, or a 0, leaves the product off the order.
    if (text === "" || /^0+$/.test(text)) continue;
    const quantity = /^\d+$/.test(text) ? Number(text) : Number.NaN;
    if (!(quantity >= 1 && quantity <= MOST_UNITS_ON_A_LINE)) {
      problems.push(`${product.name}: the quantity must be a whole number from 1 to ${whole(MOST_UNITS_ON_A_LINE)}, or empty to leave it off the order.`);
      continue;
    }
    lines.push({ sku: product.sku, name: product.name, unit: product.unit, quantity, unitCost: product.unit_cost, worth: Math.round(quantity * product.unit_cost * 100) / 100 });
  }
  if (lines.length === 0 && problems.length === 0) problems.push("Enter a quantity for at least one product.");
  if (lines.length > MOST_LINES_ON_AN_ORDER) problems.push(`One order holds at most ${MOST_LINES_ON_AN_ORDER} products. This one has ${lines.length}.`);
  return { lines, problems };
}

/** What the lines come to, at the costs the form was sent. The server works it out again from its own costs when it records the order. */
export const worthOf = (lines: readonly Line[]): number => Math.round(lines.reduce((sum, line) => sum + line.worth, 0) * 100) / 100;

/**
 * What to expect of an order worth this much: who approves it, and whether
 * it is under the supplier's minimum. The server decides both when it
 * records the order. This only says what its rules are today.
 */
export function whatToExpect(worth: number, supplier: Supplier, limit: number | null, currency: string | null): string[] {
  const approval =
    limit === null
      ? "Every order of your company waits for a manager's approval."
      : worth < limit
        ? `It is worth less than your company's limit of ${money(limit, currency)}, so it would be approved at once, unless your other orders to this supplier from the same day take it to the limit.`
        : `It is worth ${money(limit, currency)} or more, your company's limit, so it would wait for a manager's approval.`;
  const underMinimum = supplier.minimum_order !== null && worth < supplier.minimum_order;
  return [approval, ...(underMinimum ? [`${supplier.supplier} takes no order below ${money(supplier.minimum_order ?? 0, currency)}: this one would be recorded with a warning.`] : [])];
}

/** A supplier's terms on one line: "Delivers in 3 days · no order below PKR 100,000 · 30 days". */
export function termsOf(supplier: Supplier, currency: string | null): string {
  return [
    supplier.lead_time_days === 0 ? "Delivers the same day" : `Delivers in ${count(supplier.lead_time_days, "day")}`,
    supplier.minimum_order === null ? "no minimum order" : `no order below ${money(supplier.minimum_order, currency)}`,
    ...(supplier.payment_terms ? [`payment: ${supplier.payment_terms}`] : []),
  ].join(" · ");
}

/** What create_purchase_order is sent: the supplier by its full name and each product by its code. No cost: the tool takes none. */
export const toRecord = (supplier: Supplier, lines: readonly Line[]) => ({ supplier: supplier.supplier, lines: lines.map((line) => ({ product: line.sku, quantity: line.quantity })) });

/** The same order in words, for a chat app whose screens cannot call a tool: the person sends it into the chat instead. */
export const inWords = (supplier: Supplier, lines: readonly Line[]): string =>
  `Order from ${supplier.supplier}: ${lines.map((line) => `${whole(line.quantity)} ${line.unit} of ${line.name} (${line.sku})`).join(", ")}.`;

/** How a press of the button ended, as far as the screen can tell. */
export type Attempt =
  /** Recorded, and the screen can show the order. */
  | { ended: "recorded"; order: Recorded }
  /** Recorded: the tool answered without an error. But the screen cannot read the order, so it shows the tool's words. */
  | { ended: "recorded-unread"; words: string }
  /** Not recorded. The words say why. The person may change the form and press again. */
  | { ended: "not-recorded"; words: string }
  /** Nobody knows. The button stays off until the person has looked for the order. */
  | { ended: "unknown"; words: string };

const DOES_NOT_SAY = "This answer does not say whether the order was recorded.";

/** Reads the answer to create_purchase_order (see Attempt). */
export function attemptOf(answer: Answered<Recorded>): Attempt {
  if (answer.kind === "data") return { ended: "recorded", order: answer.data };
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
      // words the tools use for it (see the contract). An error can also come
      // after the order was saved: from the MCP SDK, when it checks the
      // tool's answer, or from a chat app that gave up waiting.
      return NOTHING_WAS_RECORDED.some((words) => answer.message.includes(words)) ? { ended: "not-recorded", words: answer.message } : { ended: "unknown", words: `${answer.message}\n\n${DOES_NOT_SAY}` };
  }
}

/**
 * Where an order in doubt would be: this supplier's orders from the day the form was opened to the latest day an order
 * may carry. Not that one day only: a form opened before midnight (UTC) and sent after it made an order dated the
 * next day, and a look at the first day alone would say "not recorded" and offer to record a second one.
 */
export const whereToLook = (supplier: Supplier, form: Pick<ReorderForm, "ordered_on">) => ({ supplier: supplier.supplier, from_date: form.ordered_on.today, to_date: form.ordered_on.latest, limit: 20 });

/** How a recorded order stands, in a sentence. */
export function standingOf(order: Recorded["order"], currency: string | null): string {
  if (order.status === "waiting") return "It waits for a manager's approval.";
  if (order.approval?.kind === "under_limit") return `It was approved at once: it is worth less than your company's limit${order.approval.limit === null ? "" : ` of ${money(order.approval.limit, currency)}`}.`;
  return "It is approved.";
}
