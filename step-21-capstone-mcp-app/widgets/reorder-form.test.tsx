// The reorder form, drawn to HTML without a browser: what it shows before
// anything is pressed, that the only thing a person can type is a quantity,
// and what it shows when an order is recorded or in doubt. What it sends and
// how it reads an answer is in reorder.test.ts.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ReorderForm, reorderFormSchema } from "../src/widget-contract";
import type { Recorded } from "./reorder";
import { Form, Receipt, Unsure } from "./screens/reorder-form";

type Supplier = ReorderForm["suppliers"][number];
const product = (sku: string, name: string, more: Partial<Supplier["products"][number]> = {}): Supplier["products"][number] => ({
  sku,
  name,
  unit: "bag",
  on_hand: 60,
  on_order: 0,
  reorder_level: 80,
  reorder_quantity: 200,
  unit_cost: 1550,
  time_to_reorder: true,
  ...more,
});

const form = (more: Partial<ReorderForm> = {}): ReorderForm =>
  reorderFormSchema.parse({
    suppliers: [
      {
        supplier: "Ravi Rice Mills",
        lead_time_days: 3,
        minimum_order: 100_000,
        payment_terms: "30 days",
        note: 'Ring before noon" <b>or else</b>',
        products: [product("RICE-BAS-5", "Basmati Rice 5kg"), product("SUGAR-5", "Sugar 5kg", { on_hand: 300, reorder_level: 100, unit_cost: 680, time_to_reorder: false })],
      },
      { supplier: "Indus Oil Traders", lead_time_days: 2, minimum_order: null, payment_terms: null, note: null, products: [product("OIL-5L", "Cooking Oil 5L", { unit: "tin", time_to_reorder: false })] },
    ],
    more: false,
    supplier_search: null,
    to_reorder: 1,
    rules: ["One order for each supplier in a week <i>only</i>"],
    approval: { limit: 100_000 },
    currency: "PKR",
    ordered_on: { today: "2026-12-04", earliest: "2025-12-04", latest: "2026-12-04" },
    ...more,
  });

const host = (callTools = true, sendMessage = true) => ({
  can: { callTools, tellModel: true, sendMessage, openLinks: true },
  call: async () => ({ kind: "problem" as const, why: "not-sent" as const, message: "" }),
  say: async () => true,
  tellModel: async () => undefined,
});
const draw = (data: ReorderForm, callTools = true, sendMessage = true) => renderToStaticMarkup(<Form form={data} host={host(callTools, sendMessage)} />);

describe("the reorder form", () => {
  it("opens on the first supplier, with its terms, its products, and the usual quantity where it is time to reorder", () => {
    const html = draw(form());
    expect(html).toContain("1 product to reorder");
    expect(html).toContain("Ravi Rice Mills (1 product to reorder)");
    expect(html).toContain("Indus Oil Traders (0 products to reorder)");
    expect(html).toContain("Delivers in 3 days · no order below PKR 100,000 · payment: 30 days");
    expect(html).toContain('<th scope="row">Basmati Rice 5kg<small>RICE-BAS-5 · time to reorder</small></th><td class="num">60 bag</td><td class="num">0</td><td class="num">80</td><td class="num">PKR 1,550</td>');
    // A product that is not due says nothing after its code.
    expect(html).toContain('<th scope="row">Sugar 5kg<small>SUGAR-5</small></th>');
    // The box of a product it is time to reorder starts with its usual quantity. Any other box starts empty.
    expect(html).toContain('aria-label="Quantity of Basmati Rice 5kg to order" type="number" inputMode="numeric" min="0" step="1" value="200"');
    expect(html).toContain('aria-label="Quantity of Sugar 5kg to order" type="number" inputMode="numeric" min="0" step="1" value=""');
    expect(html).toContain('<td colSpan="6">The order: 1 product, 200 units</td><td class="num">PKR 310,000</td>');
    expect(html).toContain('<button type="button" class="main">Record the order for Ravi Rice Mills</button>');
  });

  it("says what to expect of the order as it stands: who would approve it, by the company's own limit", () => {
    expect(draw(form())).toContain("It is worth PKR 100,000 or more, your company&#x27;s limit, so it would wait for a manager&#x27;s approval.");
    expect(draw(form({ approval: { limit: null } }))).toContain("Every order of your company waits for a manager&#x27;s approval.");
    expect(draw(form())).toContain("The server copies each product&#x27;s cost again when it records the order.");
  });

  it("lets a person type quantities and nothing else: no cost, no supplier's name, no day, and no form to submit", () => {
    const html = draw(form());
    expect(html).not.toContain("<form");
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(2);
    for (const input of inputs) expect(input).toContain("Quantity of ");
    // The supplier is picked from the company's own, never typed.
    expect(html.match(/<select/g)).toHaveLength(1);
    expect(html).not.toMatch(/<textarea|type="text"|type="date"/);
  });

  it("shows the company's rules and a supplier's note as quoted text, never as markup", () => {
    const html = draw(form());
    expect(html).toContain("<li>&quot;One order for each supplier in a week &lt;i&gt;only&lt;/i&gt;&quot;</li>");
    expect(html).toContain("Note about the supplier, as a person in your company wrote it: &quot;Ring before noon\\&quot; &lt;b&gt;or else&lt;/b&gt;&quot;");
    expect(html).not.toContain("<i>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("The form does not apply them: check your order against them.");
  });

  it("puts the order into the chat in words where a screen may not call a tool, and shows the words where it may not even do that", () => {
    const noTools = draw(form(), false);
    expect(noTools).toContain('<button type="button" class="main">Put the order into the chat</button>');
    expect(noTools).not.toContain("Record the order for");
    const nothing = draw(form(), false, false);
    expect(nothing).not.toContain("<button");
    expect(nothing).toContain("This chat app does not let a screen record an order. Type it in the chat: Order from Ravi Rice Mills: 200 bag of Basmati Rice 5kg (RICE-BAS-5).");
  });

  it("says so when no supplier fits, and when the company has none", () => {
    expect(draw(form({ suppliers: [], supplier_search: "nobody", to_reorder: 0 }))).toContain("No supplier your company still buys from has a name that contains &quot;nobody&quot;.");
    const none = draw(form({ suppliers: [], to_reorder: 0 }));
    expect(none).toContain("Your company has no supplier with products to reorder yet.");
    expect(none).not.toContain("<button");
  });
});

describe("after the button", () => {
  const recorded = {
    order: {
      po_number: "PO-1045",
      supplier: "Ravi Rice Mills",
      status: "waiting",
      worth: 310_000,
      approval: null,
      lines: [{ sku: "RICE-BAS-5", name: "Basmati Rice 5kg", unit: "bag", ordered: 200, arrived: 0, unit_cost: 1550, line_worth: 310_000 }],
    },
    currency: "PKR",
    warnings: ["Basmati Rice 5kg is already on order: 200 bag on PO-1044."],
  } as unknown as Recorded;

  it("shows the recorded order in place of the form: its number, what it is worth, how it stands, and what the server warned of", () => {
    const html = renderToStaticMarkup(<Receipt recorded={recorded} onAnother={() => undefined} />);
    expect(html).toContain("<h1>PO-1045 is recorded</h1>");
    expect(html).toContain("Ravi Rice Mills, worth PKR 310,000. It waits for a manager&#x27;s approval.");
    expect(html).toContain("200 bag of Basmati Rice 5kg");
    expect(html).toContain("Basmati Rice 5kg is already on order: 200 bag on PO-1044.");
    expect(html).toContain("Enter another order");
  });

  const unsure = (looked: Parameters<typeof Unsure>[0]["looked"], canLook = true) =>
    renderToStaticMarkup(<Unsure words="The chat app did not complete the call." supplier="Ravi Rice Mills" currency="PKR" looking={false} looked={looked} canLook={canLook} onLook={() => undefined} onThere={() => undefined} onRecord={() => undefined} />);

  it("offers only to look, not to record, while nobody knows whether the order was recorded", () => {
    const html = unsure(null);
    expect(html).toContain("The chat app did not complete the call.");
    expect(html).toContain("the same order twice is two orders");
    expect(html).toContain("Show today&#x27;s orders for Ravi Rice Mills");
    expect(html).not.toMatch(/Record the order/);
    expect(unsure(null, false)).toContain("Ask in the chat for today&#x27;s purchase orders for Ravi Rice Mills.");
  });

  it("offers to record only after it looked: at once when nothing is there, and beside the orders it found when something is", () => {
    const page = { returned: 0, nextCursor: null, matching: { orders: 0, worth: 0 }, search: {} };
    const none = unsure({ kind: "data", data: { ...page, orders: [] } as never });
    expect(none).toContain("No order for Ravi Rice Mills is recorded today. The order was not recorded.");
    expect(none).toContain("Record the order now");
    const some = unsure({
      kind: "data",
      data: { ...page, orders: [{ po_number: "PO-1045", supplier: "Ravi Rice Mills", ordered_on: "2026-12-04", status: "waiting", products: 1, units: 200, arrived: 0, worth: 310_000, requested_by: "Bilal Staff" }] } as never,
    });
    expect(some).toContain("PO-1045: 1 product, 200 units");
    expect(some).toContain("PKR 310,000");
    expect(some).toContain("One of these is my order");
    expect(some).toContain("None of these is it: record the order");
    // And when looking itself fails, it still does not offer to record.
    const failed = unsure({ kind: "problem", why: "no-answer", message: "The chat app did not complete the call to list_purchase_orders." });
    expect(failed).toContain("You can ask for the same thing in the chat.");
    expect(failed).not.toMatch(/Record the order/);
  });
});
