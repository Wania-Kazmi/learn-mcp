// get_order: one order, with its lines, found by its number.
//
// That it never finds another company's order, even one with the same
// number, is proved in tests/tenancy/cross-tenant.test.ts. Here: that what
// it shows is right, and that it takes an order number and nothing else.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type User, userWithSampleData } from "./companies";
import { dataOf, mcpClient, textOf } from "./mcp";

type Line = { product: string; quantity: number; unit_price: number; line_total: number };
type Order = { order_no: string; ordered_on: string; customer: string; city: string; lines: Line[]; total: number };
type Listed = { order_no: string; ordered_on: string; customer: string; city: string; products: number; units: number; total: number };

let user: User;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  user = await userWithSampleData("Order Admin");
});

afterAll(() => {
  vi.useRealTimers();
});

const get = (order_no: unknown, more: Record<string, unknown> = {}) => mcpClient(user.accessToken).callTool("get_order", { order_no, ...more });

/** Every order of the company, as list_orders shows them, from every page. */
async function everyListedOrder(): Promise<Listed[]> {
  const orders: Listed[] = [];
  let cursor: string | null = null;
  do {
    const page: { orders: Listed[]; nextCursor: string | null } = dataOf(await mcpClient(user.accessToken).callTool("list_orders", cursor ? { cursor } : { limit: 50 }));
    orders.push(...page.orders);
    cursor = page.nextCursor;
  } while (cursor);
  return orders;
}

describe("looking an order up by its number", () => {
  it("shows the order with every line, and a total that the lines add up to", async () => {
    const reply = await get("SO-1001");

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const { order } = dataOf<{ order: Order }>(reply);
    expect(order).toMatchObject({ order_no: "SO-1001", ordered_on: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    expect(order.lines.length).toBeGreaterThan(0);
    for (const line of order.lines) expect(line.line_total).toBe(line.quantity * line.unit_price);
    expect(order.lines.reduce((sum, line) => sum + line.line_total, 0)).toBe(order.total);
    // The words carry the same facts, for a client that shows only text.
    expect(textOf(reply)).toContain(`Order SO-1001 for ${order.customer} (${order.city}), dated ${order.ordered_on}.`);
    expect(textOf(reply)).toContain(`Total: ${order.total.toLocaleString("en-US")} rupees.`);
    for (const line of order.lines) expect(textOf(reply)).toContain(line.product);
  });

  it("agrees with list_orders on every one of the company's orders", async () => {
    const listed = await everyListedOrder();
    expect(listed).toHaveLength(123);

    for (const row of listed) {
      const { order } = dataOf<{ order: Order }>(await get(row.order_no));
      expect(
        { order_no: order.order_no, ordered_on: order.ordered_on, customer: order.customer, city: order.city, products: order.lines.length, units: order.lines.reduce((sum, line) => sum + line.quantity, 0), total: order.total },
        row.order_no,
      ).toEqual(row);
    }
  }, 60_000);

  it("shows a newly recorded order exactly as create_order reported it", async () => {
    const recorded = dataOf<{ order: Order & { largeSale: unknown; salesThreshold: unknown } }>(
      await mcpClient(user.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 3 }, { product: "Cooking Oil 5L", quantity: 2 }] }),
    ).order;
    const { largeSale: _largeSale, salesThreshold: _salesThreshold, ...asRecorded } = recorded;

    const { order } = dataOf<{ order: Order }>(await get(recorded.order_no));

    // The same order and the same lines. Only the order of the lines may differ.
    const byProduct = (a: Line, b: Line) => a.product.localeCompare(b.product);
    expect({ ...order, lines: [...order.lines].sort(byProduct) }).toEqual({ ...asRecorded, lines: [...asRecorded.lines].sort(byProduct) });
  });

  it("does not mind capitals, or spaces around the number", async () => {
    for (const typed of ["so-1001", "  SO-1001  ", "So-1001"]) {
      expect(dataOf<{ order: Order }>(await get(typed)).order.order_no, typed).toBe("SO-1001");
    }
  });

  it("answers 'no such order', without an error, for a number the company does not have", async () => {
    for (const number of ["SO-999999", "SO-0", "1001", "INV-1001", "SO-1001-A"]) {
      const reply = await get(number);
      expect(reply.result.isError, number).toBeFalsy();
      expect(dataOf<{ order: Order | null }>(reply).order, number).toBeNull();
      expect(textOf(reply), number).toBe("Your company has no order with that number. list_orders shows the orders it has, newest first.");
    }
  });

  it("takes an order number, and nothing that only looks like one", async () => {
    const bad = ["", "   ", "SO 1001", "SO-1001; drop table orders", "' or 1=1 --", "SO-1001%", "SO_1001", "-1001", "S".repeat(65), 1001, null, ["SO-1001"], { order_no: "SO-1001" }];
    for (const order_no of bad) {
      const reply = await get(order_no);
      expect(reply.result.isError, JSON.stringify(order_no)).toBe(true);
      expect(textOf(reply), JSON.stringify(order_no)).toContain("order_no must be an order number such as SO-1042");
      expect(reply.result.structuredContent, JSON.stringify(order_no)).toBeUndefined();
    }
    // The number is needed.
    const none = await mcpClient(user.accessToken).callTool("get_order", {});
    expect(textOf(none)).toContain("order_no must be an order number such as SO-1042");
    // And the company is never an input.
    const named = await get("SO-1001", { org_id: "another-company" });
    expect(textOf(named)).toContain("get_order does not take: org_id. It takes only: order_no.");
  });

  it("only reads", async () => {
    const tool = (await mcpClient(user.accessToken).listTools()).find((candidate) => candidate.name === "get_order");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tool?.description).toContain("returns order: null when that company has no order with this number");
  });
});
