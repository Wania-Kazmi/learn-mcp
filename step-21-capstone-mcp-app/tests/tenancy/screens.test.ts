// What each screen is sent, and what it may send back, across two companies.
//
// A screen has no token and no say in whose data it gets. It draws the result
// of a tool call that the chat app made with the signed-in person's own
// token, and when it asks for a call itself, the chat app makes that call the
// same way. So the questions here are about those calls: is what a screen is
// handed its own company's alone, are the things it offers the caller's own
// rights, and is what a screen sends checked again by the tool?
//
// How each screen draws what it is sent is in widgets/*.test.tsx. That a
// screen's page holds nothing of anybody's is in cross-tenant.test.ts.

import { beforeAll, describe, expect, it } from "vitest";
import { memberOf } from "../../test/companies";
import type { Connection } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DISTRIBUTOR } from "../../test/sample";
import { sql } from "../../test/sales-db";
import { ALPHA_ONLY, ALPHA_OWN, ALPHA_VALUE, BRAVO_ONLY, BRAVO_OWN, BRAVO_VALUE, type User, alphaAndBravo } from "./two-companies";

type Who = { accessToken: string };
const call = (who: Who, tool: string, args: Record<string, unknown> = {}) => mcpClient(who.accessToken).callTool(tool, args);

let alpha: User;
let bravo: User;
/** One of Alpha's staff: not a manager. */
let staff: Connection;

beforeAll(async () => {
  ({ alpha, bravo } = await alphaAndBravo());
  staff = await memberOf(alpha, "Alpha Admin");
});

describe("the stock table", () => {
  type Page = { products: { sku: string; name: string; supplier: string }[]; nextCursor: string | null; matching: { products: number; value: number }; currency: string | null };

  it("is handed its own company's products and totals, page after page", async () => {
    for (const [who, value, theirs, own] of [
      [alpha, ALPHA_VALUE, BRAVO_ONLY, ALPHA_OWN],
      [bravo, BRAVO_VALUE, ALPHA_ONLY, BRAVO_OWN],
    ] as const) {
      const first = dataOf<Page>(await call(who, "list_stock", { limit: 6 }));
      expect(first.matching).toMatchObject({ products: DISTRIBUTOR.products + 1, value });
      // "Show more" sends back the cursor of the page on screen, and nothing else.
      const seen = [...first.products];
      for (let cursor = first.nextCursor; cursor; ) {
        const next = dataOf<Page>(await call(who, "list_stock", { cursor }));
        seen.push(...next.products);
        cursor = next.nextCursor;
      }
      expect(seen).toHaveLength(DISTRIBUTOR.products + 1);
      expect(seen.map((product) => product.sku)).toContain(own.sku);
      expect(JSON.stringify(seen)).not.toMatch(theirs);
    }
  });
});

describe("the reorder form", () => {
  type Form = { suppliers: { supplier: string; products: { sku: string; name: string }[] }[]; rules: string[]; approval: { limit: number | null }; currency: string | null };

  it("is handed its own company's suppliers, products, reorder rules and approval limit", async () => {
    const ours = dataOf<Form>(await call(alpha, "open_reorder_form"));
    expect(ours.suppliers.map((supplier) => supplier.supplier)).toContain(ALPHA_OWN.supplier);
    expect(ours.rules.length).toBeGreaterThan(0);
    for (const rule of ours.rules) expect(rule).toMatch(/\(alphaonly playbook\)$/);
    expect(ours.approval.limit).toBe(DISTRIBUTOR.approvalThreshold);
    expect(JSON.stringify(ours)).not.toMatch(BRAVO_ONLY);

    const theirs = dataOf<Form>(await call(bravo, "open_reorder_form"));
    for (const supplier of theirs.suppliers) expect(supplier.supplier === BRAVO_OWN.supplier || supplier.supplier.endsWith(" (bravo)"), supplier.supplier).toBe(true);
    for (const rule of theirs.rules) expect(rule).toMatch(/\(bravo\)$/);
    expect(JSON.stringify(theirs)).not.toMatch(ALPHA_ONLY);
  });

  it("records what the form sends in the sender's own company, at that company's own costs, whatever the page says", async () => {
    const rows = async () => [await sql("select count(*)::int as n from purchase_orders where org_id = $1", [bravo.orgId]), await sql("select count(*)::int as n from purchase_order_lines where org_id = $1", [bravo.orgId])];
    const before = await rows();
    const clifton = "Clifton Household Supplies";

    // What a page that somebody changed could send: a cost of its own, a worth, another company's product.
    const withACost = await call(alpha, "create_purchase_order", { supplier: clifton, lines: [{ product: "DET-3", quantity: 2, unit_cost: 1 }] });
    expect(textOf(withACost)).toContain("A line does not take: unit_cost.");
    const withAWorth = await call(alpha, "create_purchase_order", { supplier: clifton, lines: [{ product: "DET-3", quantity: 2 }], worth: 1 });
    expect(textOf(withAWorth)).toContain("create_purchase_order does not take: worth.");
    const theirProduct = await call(alpha, "create_purchase_order", { supplier: clifton, lines: [{ product: BRAVO_OWN.sku, quantity: 2 }] });
    expect(theirProduct.result.isError).toBe(true);
    for (const reply of [withACost, withAWorth, theirProduct]) expect(JSON.stringify(reply.result).replaceAll(BRAVO_OWN.sku, "(typed)")).not.toMatch(BRAVO_ONLY);

    // What the form really sends: the supplier's name, each product's code and a quantity. The server does the rest.
    const recorded = dataOf<{ order: { supplier: string; worth: number; lines: { sku: string; unit_cost: number; line_worth: number }[] } }>(
      await call(alpha, "create_purchase_order", { supplier: clifton, lines: [{ product: "DET-3", quantity: 2 }] }),
    );
    expect(recorded.order).toMatchObject({ supplier: clifton, worth: 2300, lines: [{ sku: "DET-3", unit_cost: 1150, line_worth: 2300 }] });
    expect(await rows()).toEqual(before);
  });
});

describe("the purchase order's card", () => {
  type Card = { order: { po_number: string; supplier: string; status: string } | null; can: { approve: boolean; cancel: boolean; receive: boolean } };
  const waiting = `PO-${DISTRIBUTOR.waitingOrder}`;

  it("offers an approval to a manager only, and the tool refuses the staff whatever a card says", async () => {
    expect(dataOf<Card>(await call(alpha, "get_purchase_order", { po_number: waiting })).can).toMatchObject({ approve: true });
    const forStaff = dataOf<Card>(await call(staff, "get_purchase_order", { po_number: waiting }));
    expect(forStaff.order?.status).toBe("waiting");
    expect(forStaff.can.approve).toBe(false);

    // The card's button only puts words into the chat. If the staff's assistant tries the tool all the same, the server says no.
    const tried = await call(staff, "approve_purchase_order", { po_number: waiting });
    expect(tried.result.isError).toBe(true);
    expect(textOf(tried)).toContain("only a manager of your company can approve its purchase orders");
    expect(await sql("select approved_by from purchase_orders where org_id = $1 and po_number = $2", [alpha.orgId, DISTRIBUTOR.waitingOrder])).toEqual([{ approved_by: null }]);
  });

  it("shows each company its own order under a number both have, and nothing for a number only the other has", async () => {
    const ours = dataOf<Card>(await call(alpha, "get_purchase_order", { po_number: waiting }));
    const theirs = dataOf<Card>(await call(bravo, "get_purchase_order", { po_number: waiting }));
    expect(ours.order?.supplier).toBe("Ravi Rice Mills");
    expect(theirs.order?.supplier).toBe("Ravi Rice Mills (bravo)");
    // Each manager may approve their own.
    expect([ours.can.approve, theirs.can.approve]).toEqual([true, true]);

    const notOurs = dataOf<Card>(await call(alpha, "get_purchase_order", { po_number: "PO-9500" }));
    expect(notOurs).toMatchObject({ order: null, can: { approve: false, cancel: false, receive: false } });
  });
});

describe("the dashboard", () => {
  type Panel = { view: string; figures?: { label: string; value: number }[]; rows?: Record<string, unknown>[] };
  const panels = async (who: Who) => dataOf<{ panels: Panel[] }>(await call(who, "show_dashboard", { panels: [{ show: "stock_totals" }, { show: "open_orders" }, { show: "low_stock" }, { show: "stock_by_category", as: "table" }] })).panels;

  it("is filled with its own company's figures and rows, in every view", async () => {
    const [ours, theirs] = [await panels(alpha), await panels(bravo)];
    const stockValue = (all: Panel[]) => all.find((panel) => panel.view === "stock_totals")?.figures?.find((figure) => figure.label === "Stock value")?.value;
    expect(stockValue(ours)).toBe(ALPHA_VALUE);
    expect(stockValue(theirs)).toBe(BRAVO_VALUE);
    expect(JSON.stringify(ours)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(theirs)).not.toMatch(ALPHA_ONLY);
    // Bravo's copy is marked, so its rows show that they are Bravo's.
    expect(JSON.stringify(theirs)).toContain("(bravo)");
  });
});
