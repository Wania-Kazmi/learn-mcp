// The stock table, drawn to HTML without a browser: what it shows of a page
// of products, that everything is written as text, and when it offers the
// next page.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type StockPage, stockPageSchema } from "../src/widget-contract";
import { StockTable, searchInWords } from "./screens/stock-table";

const row = (sku: string, name: string, more: Partial<StockPage["products"][number]> = {}): StockPage["products"][number] => ({
  sku,
  name,
  category: "Staples",
  supplier: "Ravi Rice Mills",
  unit: "bag",
  on_hand: 120,
  on_order: 0,
  reorder_level: 80,
  reorder_quantity: 200,
  low: false,
  unit_cost: 1550,
  value: 186_000,
  active: true,
  ...more,
});

const page = (more: Partial<StockPage> = {}): StockPage =>
  stockPageSchema.parse({
    products: [row("RICE-BAS-5", "Basmati Rice 5kg"), row("MAS-BIR-12", "Biryani Masala x12", { unit: "carton", on_hand: 18, reorder_level: 30, on_order: 80, low: true, value: 16_560.5 })],
    returned: 2,
    nextCursor: null,
    matching: { products: 15, units: 1427, value: 1_519_425, low: 2 },
    search: { search: null, category: null, supplier: null, only_low: false, include_inactive: false },
    currency: "PKR",
    ...more,
  });

const host = (callTools = true) => ({ can: { callTools, tellModel: true, sendMessage: true, openLinks: true }, call: async () => ({ kind: "problem" as const, why: "not-sent" as const, message: "" }) });
const draw = (data: StockPage, callTools = true) => renderToStaticMarkup(<StockTable first={data} host={host(callTools)} />);

describe("the stock table", () => {
  it("shows the totals of everything the search matches, and each product with what is on hand, on order and what it is worth", () => {
    const html = draw(page());
    expect(html).toContain("15 products, 1,427 units on hand worth PKR 1,519,425, 2 low: every product");
    // The product's code is a second line under its name.
    expect(html).toContain('<th scope="row">Basmati Rice 5kg<small>RICE-BAS-5</small></th><td>Ravi Rice Mills</td><td class="num">120 bag</td><td class="num">0</td><td class="num">80</td><td class="num">PKR 186,000</td>');
    // A product that is low says so in words, beside its figure.
    expect(html).toContain('<td class="num">18 carton (low)</td><td class="num">80</td><td class="num">30</td><td class="num">PKR 16,560.50</td>');
    // The total row is of the rows shown, not of the search.
    expect(html).toContain('<td colSpan="5">The 2 products shown</td><td class="num">PKR 202,560.50</td>');
    expect(html).toContain("Showing 2 of 15");
  });

  it("writes every name as text: one that looks like markup shows as the characters it is", () => {
    const html = draw(page({ products: [row("X-1", '<img src=x onerror="alert(1)">', { supplier: "<b>Bold & Sons</b>" })] }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;b&gt;Bold &amp; Sons&lt;/b&gt;");
  });

  it("says in words which search it shows", () => {
    expect(searchInWords({ search: null, category: null, supplier: null, only_low: false, include_inactive: false })).toBe("every product");
    expect(searchInWords({ search: "rice", category: "Staples", supplier: "ravi", only_low: true, include_inactive: true })).toBe(
      'low stock only, name or code contains "rice", category contains "Staples", supplier contains "ravi", with products that are switched off',
    );
    expect(draw(page({ search: { search: null, category: null, supplier: "ravi", only_low: true, include_inactive: false } }))).toContain("low stock only, supplier contains &quot;ravi&quot;");
  });

  it("offers the next page only when there is one and the chat app lets a screen call a tool", () => {
    expect(draw(page())).not.toContain("Show more");
    expect(draw(page({ nextCursor: "a-sealed-cursor" }))).toContain('<button type="button">Show more</button>');
    const elsewhere = draw(page({ nextCursor: "a-sealed-cursor" }), false);
    expect(elsewhere).not.toContain("<button");
    expect(elsewhere).toContain("There are more products. Ask for the next page in the chat.");
    // The cursor is sent back, never shown.
    expect(elsewhere).not.toContain("a-sealed-cursor");
  });

  it("says so when nothing matches, and marks a product that is switched off", () => {
    const nothing = draw(page({ products: [], returned: 0, matching: { products: 0, units: 0, value: 0, low: 0 }, search: { search: "saffron", category: null, supplier: null, only_low: false, include_inactive: false } }));
    expect(nothing).toContain("No products match this search.");
    expect(nothing).not.toContain("<table");
    expect(draw(page({ products: [row("OLD-1", "An old product", { active: false, on_hand: 0, value: 0 })] }))).toContain("0 bag (switched off)");
  });

  it("writes the worth without a currency for a company that has set none", () => {
    expect(draw(page({ currency: null }))).toContain("worth 1,519,425, 2 low");
  });
});
