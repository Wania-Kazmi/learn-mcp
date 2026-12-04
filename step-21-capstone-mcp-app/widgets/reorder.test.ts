// The reorder form's arithmetic and its reading of an answer, without a
// browser: what the form starts with, what it sends, what it tells the
// person to expect, and above all when it may say "not recorded".

import { describe, expect, it } from "vitest";
import { MAY_OR_MAY_NOT_BE_RECORDED, MOST_LINES_ON_AN_ORDER, MOST_UNITS_ON_A_LINE, NOTHING_WAS_RECORDED, type ReorderForm } from "../src/widget-contract";
import { type Recorded, attemptOf, inWords, orderOf, standingOf, startingQuantities, termsOf, toRecord, whatToExpect, whereToLook, worthOf } from "./reorder";

type Supplier = ReorderForm["suppliers"][number];
const product = (sku: string, more: Partial<Supplier["products"][number]> = {}): Supplier["products"][number] => ({
  sku,
  name: `Product ${sku}`,
  unit: "bag",
  on_hand: 10,
  on_order: 0,
  reorder_level: 20,
  reorder_quantity: 50,
  unit_cost: 100,
  time_to_reorder: false,
  ...more,
});
const RAVI: Supplier = {
  supplier: "Ravi Rice Mills",
  lead_time_days: 3,
  minimum_order: 100_000,
  payment_terms: "30 days",
  note: null,
  products: [product("RICE-BAS-5", { name: "Basmati Rice 5kg", unit_cost: 1550, reorder_quantity: 200, time_to_reorder: true }), product("SUGAR-5", { name: "Sugar 5kg", unit_cost: 680.5 }), product("FLOUR-10", { name: "Wheat Flour 10kg", unit_cost: 1290, time_to_reorder: true })],
};

describe("what the form starts with", () => {
  it("is the usual quantity for each product it is time to reorder, and an empty box for the rest", () => {
    expect(startingQuantities(RAVI)).toEqual({ "RICE-BAS-5": "200", "SUGAR-5": "", "FLOUR-10": "50" });
  });
});

describe("the order as the boxes stand", () => {
  it("holds the products with a quantity, each at the cost the form was sent, and leaves out an empty box and a 0", () => {
    const { lines, problems } = orderOf(RAVI, { "RICE-BAS-5": "200", "SUGAR-5": " 3 ", "FLOUR-10": "0" });
    expect(problems).toEqual([]);
    expect(lines).toEqual([
      { sku: "RICE-BAS-5", name: "Basmati Rice 5kg", unit: "bag", quantity: 200, unitCost: 1550, worth: 310_000 },
      { sku: "SUGAR-5", name: "Sugar 5kg", unit: "bag", quantity: 3, unitCost: 680.5, worth: 2041.5 },
    ]);
    expect(worthOf(lines)).toBe(312_041.5);
  });

  it("says what is wrong, product by product, and is empty of problems only when it can be sent", () => {
    expect(orderOf(RAVI, {}).problems).toEqual(["Enter a quantity for at least one product."]);
    for (const wrong of ["1.5", "-3", "ten", "1e3", String(MOST_UNITS_ON_A_LINE + 1)]) {
      const { lines, problems } = orderOf(RAVI, { "SUGAR-5": wrong });
      expect(lines, wrong).toEqual([]);
      expect(problems, wrong).toEqual(["Sugar 5kg: the quantity must be a whole number from 1 to 1,000,000, or empty to leave it off the order."]);
    }
    expect(orderOf(RAVI, { "SUGAR-5": String(MOST_UNITS_ON_A_LINE) }).problems).toEqual([]);
    // A product that is not this supplier's cannot get onto the order, whatever is in the boxes.
    expect(orderOf(RAVI, { "OIL-5L": "5", "SUGAR-5": "1" }).lines.map((line) => line.sku)).toEqual(["SUGAR-5"]);
  });

  it("holds no more products than one order may", () => {
    const many: Supplier = { ...RAVI, products: Array.from({ length: MOST_LINES_ON_AN_ORDER + 1 }, (_, index) => product(`P-${index}`)) };
    const all = Object.fromEntries(many.products.map((one) => [one.sku, "1"]));
    expect(orderOf(many, all).problems).toEqual([`One order holds at most ${MOST_LINES_ON_AN_ORDER} products. This one has ${MOST_LINES_ON_AN_ORDER + 1}.`]);
  });
});

describe("what the form sends, and what it says to expect", () => {
  const { lines } = orderOf(RAVI, { "RICE-BAS-5": "20", "SUGAR-5": "3" });

  it("sends the supplier by its full name and each product by its code with its quantity: no cost, no worth, no limit", () => {
    expect(toRecord(RAVI, lines)).toEqual({ supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 20 }, { product: "SUGAR-5", quantity: 3 }] });
    expect(JSON.stringify(toRecord(RAVI, lines))).not.toMatch(/cost|worth|1550|680/);
    expect(inWords(RAVI, lines)).toBe("Order from Ravi Rice Mills: 20 bag of Basmati Rice 5kg (RICE-BAS-5), 3 bag of Sugar 5kg (SUGAR-5).");
  });

  it("says who would approve it by the company's limit: under it at once, at it or over it a manager, and with no limit always a manager", () => {
    const first = (worth: number, limit: number | null) => whatToExpect(worth, { ...RAVI, minimum_order: null }, limit, "PKR")[0];
    // The form does not know the person's other orders of the day, so it says what could still make this one wait.
    expect(first(99_999.99, 100_000)).toBe("It is worth less than your company's limit of PKR 100,000, so it would be approved at once, unless your other orders to this supplier from the same day take it to the limit.");
    // Exactly the limit waits, as on the server.
    expect(first(100_000, 100_000)).toBe("It is worth PKR 100,000 or more, your company's limit, so it would wait for a manager's approval.");
    expect(first(1, null)).toBe("Every order of your company waits for a manager's approval.");
  });

  it("warns of an order under the supplier's minimum, and says nothing of a minimum the supplier does not have", () => {
    expect(whatToExpect(33_041.5, RAVI, 100_000, "PKR")).toEqual([
      "It is worth less than your company's limit of PKR 100,000, so it would be approved at once, unless your other orders to this supplier from the same day take it to the limit.",
      "Ravi Rice Mills takes no order below PKR 100,000: this one would be recorded with a warning.",
    ]);
    expect(whatToExpect(100_000, RAVI, null, "PKR")).toHaveLength(1);
    expect(whatToExpect(5, { ...RAVI, minimum_order: null }, null, null)).toHaveLength(1);
  });

  it("writes a supplier's terms on one line", () => {
    expect(termsOf(RAVI, "PKR")).toBe("Delivers in 3 days · no order below PKR 100,000 · payment: 30 days");
    expect(termsOf({ ...RAVI, lead_time_days: 0, minimum_order: null, payment_terms: null }, null)).toBe("Delivers the same day · no minimum order");
    expect(termsOf({ ...RAVI, lead_time_days: 1 }, null)).toContain("Delivers in 1 day ·");
  });
});

describe("how a press of the button ended", () => {
  const order = { po_number: "PO-1045", supplier: "Ravi Rice Mills", status: "ordered", worth: 31_000, approval: { by: "Sana", at: "2026-12-04T05:00:00.000Z", kind: "under_limit", limit: 100_000 } } as unknown as Recorded["order"];
  const recorded = { order, currency: "PKR", warnings: [] } as Recorded;

  it("is recorded when the tool sent the order, and recorded but unread when it answered without an error in a shape the screen cannot read", () => {
    expect(attemptOf({ kind: "data", data: recorded })).toEqual({ ended: "recorded", order: recorded });
    expect(attemptOf({ kind: "problem", why: "unreadable", message: "Recorded PO-1045." })).toEqual({ ended: "recorded-unread", words: "Recorded PO-1045." });
  });

  it("is not recorded only when the call never left, or the tool said so in the words the tools use for it", () => {
    expect(attemptOf({ kind: "problem", why: "not-sent", message: "Not connected yet." })).toEqual({ ended: "not-recorded", words: "Not connected yet." });
    for (const marker of NOTHING_WAS_RECORDED) {
      expect(attemptOf({ kind: "problem", why: "refused", message: `No supplier is named "X". ${marker}.` }).ended, marker).toBe("not-recorded");
    }
  });

  it("is not known when no answer came, when the server says it cannot tell, and when an error does not say that nothing was saved", () => {
    expect(attemptOf({ kind: "problem", why: "no-answer", message: "The chat app did not complete the call." })).toEqual({ ended: "unknown", words: "The chat app did not complete the call. The order may or may not have been recorded." });
    expect(attemptOf({ kind: "problem", why: "refused", message: `The order ${MAY_OR_MAY_NOT_BE_RECORDED}.` }).ended).toBe("unknown");
    // An error can come after the order was saved. Without the tools' own words for "nothing was saved", the form does not claim it.
    const vague = attemptOf({ kind: "problem", why: "refused", message: "Something went wrong." });
    expect(vague.ended).toBe("unknown");
    expect(vague).toMatchObject({ words: "Something went wrong.\n\nThis answer does not say whether the order was recorded." });
  });

  it("looks for an order in doubt from the day the form was opened to the latest day an order may carry", () => {
    // A form opened at 23:59 (UTC) and sent at 00:01 made an order dated the next day. A look at the first day only
    // would find nothing, say "not recorded", and offer to record it a second time.
    expect(whereToLook(RAVI, { ordered_on: { today: "2026-12-04", earliest: "2025-12-04", latest: "2026-12-05" } })).toEqual({ supplier: "Ravi Rice Mills", from_date: "2026-12-04", to_date: "2026-12-05", limit: 20 });
  });

  it("says in a sentence how a recorded order stands", () => {
    expect(standingOf(order, "PKR")).toBe("It was approved at once: it is worth less than your company's limit of PKR 100,000.");
    expect(standingOf({ ...order, status: "waiting", approval: null } as Recorded["order"], "PKR")).toBe("It waits for a manager's approval.");
  });
});
