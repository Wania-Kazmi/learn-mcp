// list_orders and get_sales_summary, called the way Claude or ChatGPT calls
// them, by a signed-in user whose company holds a copy of the sample data.
//
// The sample data never changes in this file, so the tests expect exact figures.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readCursor, writeCursor } from "../src/cursor";
import { noControlCharacters } from "../src/tool-inputs";
import { type User, userWithSampleData } from "./companies";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { sent, sql } from "./sales-db";

type Order = { order_no: string; ordered_on: string; customer: string; city: string; products: number; units: number; total: number };
type Page = {
  orders: Order[];
  returned: number;
  nextCursor: string | null;
  matching: { orders: number; revenue: number; firstOrderOn: string | null; lastOrderOn: string | null };
  search: { from_date: string | null; to_date: string | null; customer: string | null; product: string | null };
};
type Summary = {
  groupBy: string;
  dates: { from_date: string | null; to_date: string | null };
  totals: { orders: number; units: number; revenue: number; averageOrderValue: number };
  columns: string[];
  rows: Record<string, string | number | null>[];
  notShown: { groups: number; revenue: number };
};

let shop: User;
let client: ReturnType<typeof mcpClient>;

const list = (args: Record<string, unknown> = {}) => client.callTool("list_orders", args);
const page = async (args: Record<string, unknown> = {}) => dataOf<Page>(await list(args));
const summary = async (args: Record<string, unknown>) => dataOf<Summary>(await client.callTool("get_sales_summary", args));

/** Expects a tool to refuse, with words that say what to send instead. */
function expectRefusal(reply: ToolReply, words: string): void {
  expect(reply.result.isError, textOf(reply)).toBe(true);
  expect(textOf(reply)).toContain(words);
}

beforeAll(async () => {
  // "last_month" needs a fixed today: 15 November 2026.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));

  shop = await userWithSampleData("Shop Admin");
  client = mcpClient(shop.accessToken);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("list_orders: one page", () => {
  it("returns the ten newest orders, with what each is worth", async () => {
    const first = await page();

    expect(first.returned).toBe(10);
    expect(first.orders.map((order) => order.order_no)).toEqual([
      "SO-1123", "SO-1122", "SO-1121", "SO-1120", "SO-1119", "SO-1118", "SO-1117", "SO-1116", "SO-1115", "SO-1114",
    ]);
    expect(first.orders[0]).toEqual({
      order_no: "SO-1123",
      ordered_on: "2026-11-27",
      customer: "Sialkot Superstore",
      city: "Sialkot",
      products: 2,
      units: 26,
      total: 60450,
    });
    expect(first.nextCursor).toEqual(expect.any(String));
  });

  it("says on every page what the whole search adds up to", async () => {
    const first = await page({ limit: 1 });

    expect(first.matching).toEqual({ orders: 123, revenue: 6406310, firstOrderOn: "2025-12-01", lastOrderOn: "2026-11-27" });
    expect(first.search).toEqual({ from_date: null, to_date: null, customer: null, product: null });
  });

  it("gives a text a person can read, with the cursor for the next page in it", async () => {
    const reply = await list({ limit: 2 });
    const lines = textOf(reply).split("\n");

    expect(lines.slice(0, 5)).toEqual([
      "Orders 1 to 2 of 123, newest first (for all time):",
      "order_no | ordered_on | customer | city | products | units | total",
      "SO-1123 | 2026-11-27 | Sialkot Superstore | Sialkot | 2 | 26 | 60,450",
      "SO-1122 | 2026-11-23 | Hyderabad General Store | Hyderabad | 3 | 57 | 83,700",
      "All 123 matching orders together are worth 6,406,310 rupees, from 2025-12-01 to 2026-11-27.",
    ]);
    expect(lines[5]).toBe(`121 more. For the next page call list_orders with only this cursor: ${dataOf<Page>(reply).nextCursor}`);
  });

  it("returns as many orders as asked for, up to 50", async () => {
    expect((await page({ limit: 3 })).orders).toHaveLength(3);
    expect((await page({ limit: 50 })).orders).toHaveLength(50);

    expectRefusal(await list({ limit: 51 }), "limit must be a whole number from 1 to 50");
    expectRefusal(await list({ limit: 0 }), "limit must be a whole number from 1 to 50");
    expectRefusal(await list({ limit: 2.5 }), "limit must be a whole number from 1 to 50");
  });
});

describe("list_orders: from page to page", () => {
  it("continues where the page before ended, with the cursor alone", async () => {
    const first = await page();
    const reply = await list({ cursor: first.nextCursor });
    const second = dataOf<Page>(reply);

    expect(second.orders[0]?.order_no).toBe("SO-1113");
    expect(second.orders).toHaveLength(10);
    expect(textOf(reply).split("\n")[0]).toBe("Orders 11 to 20 of 123, newest first (for all time):");
  });

  it("walks through every order exactly once, in the right order", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      // The page length is sent once. After that the cursor is sent alone, as the tool's text asks.
      const next: Page = await page(cursor ? { cursor } : { limit: 7 });
      seen.push(...next.orders.map((order) => order.order_no));
      cursor = next.nextCursor;
      pages++;
    } while (cursor);

    const expected = await sql(
      "select order_no from orders where org_id = $1 order by ordered_on desc, length(order_no) desc, order_no desc",
      [shop.orgId],
    );
    expect(seen).toEqual(expected.map((row) => row.order_no));
    expect(seen).toHaveLength(123);
    // 17 full pages of 7, and a last page of 4.
    expect(pages).toBe(18);
  });

  it("keeps the page length from page to page, until another is asked for", async () => {
    const first = await page({ limit: 4 });
    expect(first.orders).toHaveLength(4);

    // The cursor alone: the next page is as long as the first.
    const secondReply = await list({ cursor: first.nextCursor });
    const second = dataOf<Page>(secondReply);
    expect(second.orders.map((order) => order.order_no)).toEqual(["SO-1119", "SO-1118", "SO-1117", "SO-1116"]);
    expect(textOf(secondReply).split("\n")[0]).toBe("Orders 5 to 8 of 123, newest first (for all time):");

    // A new length may be asked for at any page, and it is the one remembered from then on.
    const third = await page({ cursor: second.nextCursor, limit: 2 });
    expect(third.orders.map((order) => order.order_no)).toEqual(["SO-1115", "SO-1114"]);
    const fourth = await page({ cursor: third.nextCursor });
    expect(fourth.orders.map((order) => order.order_no)).toEqual(["SO-1113", "SO-1112"]);
    // 4 + 4 + 2 + 2 orders have been shown by now.
    expect(await readCursor(shop, fourth.nextCursor ?? "")).toMatchObject({ limit: 2, shown: 12 });
  });

  it("says so on the last page", async () => {
    const all = await page({ customer: "Sukkur" });
    expect(all.nextCursor).toBeNull();

    const reply = await list({ from_date: "2026-11-20", limit: 50 });
    expect(dataOf<Page>(reply).nextCursor).toBeNull();
    expect(textOf(reply)).toContain("This is the last page.");
  });

  it("remembers the search inside the cursor", async () => {
    const first = await page({ customer: "lahore", limit: 5 });
    const second = await page({ cursor: first.nextCursor, limit: 5 });

    expect(second.search.customer).toBe("lahore");
    expect(second.matching.orders).toBe(22);
    expect(second.orders.every((order) => order.customer === "Lahore Traders")).toBe(true);
    // The model may also send the same search again beside the cursor.
    const again = await page({ customer: "lahore", cursor: first.nextCursor, limit: 5 });
    expect(again.orders).toEqual(second.orders);
  });

  it("refuses a cursor that is sent with a different search", async () => {
    const first = await page({ customer: "lahore", limit: 5 });

    expectRefusal(await list({ customer: "karachi", cursor: first.nextCursor }), "This cursor belongs to a different search");
    expectRefusal(await list({ period: "last_month", cursor: first.nextCursor }), "This cursor belongs to a different search");
  });

  it("refuses a cursor it did not write", async () => {
    for (const cursor of ["not-a-cursor", "", "e30", btoa(JSON.stringify({ afterDay: "2026-11-01" })), "x".repeat(2000)]) {
      const reply = await list({ cursor });
      expect(reply.result.isError, cursor.slice(0, 20)).toBe(true);
      expect(textOf(reply), cursor.slice(0, 20)).toMatch(/cursor is not one this server gave you|cursor must be the nextCursor/);
    }
  });

  it("keeps the same dates on every page of a search by period", async () => {
    const first = await page({ period: "last_month", limit: 5 });
    const cursor = await readCursor(shop, first.nextCursor ?? "");
    expect(cursor).toMatchObject({ search: { period: "last_month" }, from: "2026-10-01", to: "2026-11-01" });
    if (!cursor) return;

    // A month later the same place in the list still means October, not "last
    // month" of the new today. By then the first token has run out, so another
    // person asks, with the same cursor sealed for them.
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    try {
      const later = await userWithSampleData("Later Admin");
      const theirs = await writeCursor(later, cursor);
      const second = dataOf<Page>(await mcpClient(later.accessToken).callTool("list_orders", { cursor: theirs, limit: 50 }));
      expect(second.search).toMatchObject({ from_date: "2026-10-01", to_date: "2026-10-31" });
      expect(second.orders).toHaveLength(6);
    } finally {
      vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
    }
  });

  it("refuses a cursor that was made for another person or another company, and says to start again", async () => {
    const place = { search: {}, from: null, to: null, afterDay: "2026-11-01", afterOrderNo: "SO-9999", shown: 0, limit: 3 };
    const colleague = { orgId: shop.orgId, userId: "a-colleague" };
    const stranger = { orgId: "another-company", userId: shop.userId };

    for (const [who, holder] of [["a colleague", colleague], ["another company", stranger]] as const) {
      const reply = await list({ cursor: await writeCursor(holder, place) });
      expect(reply.result.isError, who).toBe(true);
      expect(textOf(reply), who).toContain("Call list_orders again without a cursor");
    }

    // The very same place, sealed for the person who asks, is a good cursor.
    const mine = await page({ cursor: await writeCursor(shop, place) });
    expect(mine.orders.map((order) => order.order_no)).toEqual(["SO-1115", "SO-1114", "SO-1113"]);
  });
});

describe("list_orders: narrowing the list", () => {
  it("finds orders by part of the customer's name, whatever the capitals", async () => {
    const found = await page({ customer: "LAHORE", limit: 50 });

    expect(found.matching).toMatchObject({ orders: 22, revenue: 1000270 });
    expect(found.orders).toHaveLength(22);
    expect(new Set(found.orders.map((order) => order.customer))).toEqual(new Set(["Lahore Traders"]));
  });

  it("finds orders that hold a product", async () => {
    const found = await page({ product: "matchboxes" });

    // The whole order is listed and added up, not only the line with that product.
    expect(found.orders).toEqual([
      { order_no: "SO-1074", ordered_on: "2026-06-28", customer: "Sukkur Kiryana", city: "Sukkur", products: 2, units: 26, total: 7800 },
    ]);
    expect(found.matching).toEqual({ orders: 1, revenue: 7800, firstOrderOn: "2026-06-28", lastOrderOn: "2026-06-28" });
  });

  it("works out a period by name itself", async () => {
    const october = await page({ period: "last_month", limit: 50 });

    expect(october.search).toMatchObject({ from_date: "2026-10-01", to_date: "2026-10-31" });
    expect(october.matching).toMatchObject({ orders: 11, revenue: 578740 });
    expect(october.orders.every((order) => order.ordered_on.startsWith("2026-10-"))).toBe(true);
  });

  it("takes two dates, and counts both of those days", async () => {
    const october = await page({ from_date: "2026-10-01", to_date: "2026-10-31", limit: 50 });
    expect(october.matching).toMatchObject({ orders: 11, revenue: 578740, lastOrderOn: "2026-10-31" });

    const oneDay = await list({ from_date: "2026-10-31", to_date: "2026-10-31" });
    expect(dataOf<Page>(oneDay).orders.map((order) => order.order_no)).toEqual(["SO-1115"]);
    expect(textOf(oneDay)).toContain("newest first (on 2026-10-31)");
  });

  it("takes one date alone", async () => {
    expect((await page({ from_date: "2026-11-01" })).matching.orders).toBe(8);
    expect((await page({ to_date: "2025-12-31" })).matching).toMatchObject({ orders: 11, revenue: 629540 });
  });

  it("combines the filters", async () => {
    const found = await page({ customer: "traders", product: "oil", period: "this_year", limit: 50 });

    expect(found.matching.orders).toBeGreaterThan(0);
    expect(found.matching.orders).toBeLessThan(22);
    expect(found.orders.every((order) => order.customer === "Lahore Traders" && order.ordered_on.startsWith("2026-"))).toBe(true);
  });

  it("treats % and _ as ordinary characters, not as 'anything'", async () => {
    for (const customer of ["%", "_", "Lahore%", "%Traders"]) {
      expect((await page({ customer })).matching.orders, customer).toBe(0);
    }
  });

  it("says what to try when nothing matches", async () => {
    const reply = await list({ customer: "Nobody At All" });

    expect(dataOf<Page>(reply)).toMatchObject({ orders: [], returned: 0, nextCursor: null, matching: { orders: 0, revenue: 0 } });
    expect(textOf(reply)).toBe(
      'No orders match (for all time, customer contains "Nobody At All").\nTry a wider search: a longer time, or a shorter part of the name.',
    );
  });

  it("refuses dates and periods it cannot use, and says why", async () => {
    expectRefusal(await list({ period: "last_month", from_date: "2026-10-01" }), "Send a period or dates, not both");
    expectRefusal(await list({ from_date: "2026-10-31", to_date: "2026-10-01" }), "from_date (2026-10-31) is after to_date (2026-10-01)");
    expectRefusal(await list({ from_date: "2026-02-30" }), "from_date must be a real date written as YYYY-MM-DD");
    expectRefusal(await list({ to_date: "31/10/2026" }), "to_date must be a real date written as YYYY-MM-DD");
    expectRefusal(await list({ period: "last_week" }), "period must be one of: all_time");
    expectRefusal(await list({ customer: "" }), "customer must be 1 to 80 characters");
    expectRefusal(await list({ product: "x".repeat(81) }), "product must be 1 to 80 characters");
  });

  it("turns away a name with a control character in it, and says what to change", async () => {
    // Postgres cannot store a NUL, so the database would refuse it and the model would be told to try again, for ever.
    for (const field of ["customer", "product"]) {
      const start = sent.length;
      const reply = await list({ [field]: "Lahore\u0000" });
      expectRefusal(reply, noControlCharacters(field));
      expect(sent.slice(start), field).toEqual([]);
    }
  });

  it("refuses a field it does not take, instead of quietly dropping it", async () => {
    for (const field of ["org_id", "company", "tenant_id", "user_id", "sql", "where", "order_by", "offset", "page"]) {
      const reply = await list({ [field]: "anything" });
      expect(reply.result.isError, field).toBe(true);
      expect(textOf(reply), field).toContain(`list_orders does not take: ${field}`);
    }
  });
});

describe("get_sales_summary", () => {
  it("adds up everything, and splits it by month", async () => {
    const byMonth = await summary({ group_by: "month" });

    expect(byMonth.totals).toEqual({ orders: 123, units: 4685, revenue: 6406310, averageOrderValue: 52083.82 });
    expect(byMonth.columns).toEqual(["month", "orders", "revenue"]);
    expect(byMonth.rows).toHaveLength(12);
    expect(byMonth.rows[0]).toEqual({ month: "2025-12", orders: 11, revenue: 629540 });
    expect(byMonth.rows[11]).toEqual({ month: "2026-11", orders: 8, revenue: 539030 });
    expect(byMonth.notShown).toEqual({ groups: 0, revenue: 0 });
  });

  it("lists the products that sold most, and says what the rest are worth", async () => {
    const byProduct = await summary({ group_by: "product", limit: 3 });

    expect(byProduct.rows).toEqual([
      { product: "Cooking Oil 5L", category: "Oil & Ghee", units_sold: 466, revenue: 1410400 },
      { product: "Basmati Rice 5kg", category: "Staples", units_sold: 590, revenue: 1091500 },
      { product: "Wheat Flour 10kg", category: "Staples", units_sold: 496, revenue: 734600 },
    ]);
    // 15 products were sold. The 12 that are not listed make up the difference.
    expect(byProduct.notShown).toEqual({ groups: 12, revenue: 6406310 - 1410400 - 1091500 - 734600 });
  });

  it("keeps the latest months when there are more months than the limit", async () => {
    const byMonth = await summary({ group_by: "month", limit: 3 });

    expect(byMonth.rows.map((row) => row.month)).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(byMonth.notShown).toEqual({ groups: 9, revenue: 6406310 - 543860 - 578740 - 539030 });
    // The totals are still for all twelve months.
    expect(byMonth.totals.revenue).toBe(6406310);
  });

  it("takes two dates, and counts both of those days", async () => {
    const october = await summary({ group_by: "customer", from_date: "2026-10-01", to_date: "2026-10-31", limit: 3 });

    expect(october.dates).toEqual({ from_date: "2026-10-01", to_date: "2026-10-31" });
    expect(october.totals).toEqual({ orders: 11, units: 389, revenue: 578740, averageOrderValue: 52612.73 });
    expect(october.rows).toEqual([
      { customer: "Islamabad Fresh", city: "Islamabad", orders: 2, revenue: 127650 },
      { customer: "Peshawar Supplies", city: "Peshawar", orders: 1, revenue: 102000 },
      { customer: "Gujranwala Grocers", city: "Gujranwala", orders: 3, revenue: 97920 },
    ]);
    // Seven customers ordered in October.
    expect(october.notShown).toEqual({ groups: 4, revenue: 578740 - 127650 - 102000 - 97920 });
  });

  it("works out a period by name itself, to the same answer as the dates", async () => {
    const byName = await summary({ group_by: "product", period: "last_month" });
    const byDates = await summary({ group_by: "product", from_date: "2026-10-01", to_date: "2026-10-31" });

    expect(byName).toEqual(byDates);
    expect(byName.rows[0]).toEqual({ product: "Cooking Oil 5L", category: "Oil & Ghee", units_sold: 51, revenue: 160650 });
    expect(byName.rows).toHaveLength(12);
    expect(byName.notShown.groups).toBe(1);
  });

  it("always adds up: what is listed plus what is not listed is the total", async () => {
    for (const group_by of ["month", "product", "customer"]) {
      for (const limit of [1, 5, 50]) {
        const { totals, rows, notShown } = await summary({ group_by, limit });
        const listed = rows.reduce((sum, row) => sum + Number(row.revenue), 0);

        expect(listed + notShown.revenue, `${group_by}, limit ${limit}`).toBe(totals.revenue);
        expect(rows.length, `${group_by}, limit ${limit}`).toBeLessThanOrEqual(limit);
        // The groups add up as well: the sample data has 12 months, 15 products and 12 customers.
        const groupsInAll = { month: 12, product: 15, customer: 12 }[group_by];
        expect(rows.length + notShown.groups, `${group_by}, limit ${limit}`).toBe(groupsInAll);
        // Nothing can be left out and be worth nothing, or be worth something and not exist.
        expect(notShown.groups === 0, `${group_by}, limit ${limit}`).toBe(notShown.revenue === 0);
      }
    }
  });

  it("gives a text a person can read", async () => {
    const reply = await client.callTool("get_sales_summary", { group_by: "product", period: "last_month", limit: 2 });

    expect(textOf(reply).split("\n")).toEqual([
      "Sales by product, from 2026-10-01 to 2026-10-31:",
      "Total: 578,740 rupees in 11 orders (389 units). An average order is worth 52,612.73 rupees.",
      "product | category | units_sold | revenue",
      "Cooking Oil 5L | Oil & Ghee | 51 | 160,650",
      "Basmati Rice 5kg | Staples | 66 | 122,100",
      "11 more (by product) are not listed. Together they are worth 295,990 rupees. Raise limit, up to 50, to see more.",
    ]);
  });

  it("says so when nothing was sold in the dates", async () => {
    const reply = await client.callTool("get_sales_summary", { group_by: "month", from_date: "2020-01-01", to_date: "2020-12-31" });

    expect(dataOf<Summary>(reply)).toMatchObject({
      totals: { orders: 0, units: 0, revenue: 0, averageOrderValue: 0 },
      rows: [],
      notShown: { groups: 0, revenue: 0 },
    });
    expect(textOf(reply)).toContain("No sales in these dates. Try a longer time");
  });

  it("refuses what it cannot use, and says what to send", async () => {
    const call = (args: Record<string, unknown>) => client.callTool("get_sales_summary", args);

    expectRefusal(await call({}), "group_by must be one of: month, product, customer");
    expectRefusal(await call({ group_by: "city" }), "group_by must be one of: month, product, customer");
    expectRefusal(await call({ group_by: "month", period: "this_year", to_date: "2026-10-31" }), "Send a period or dates, not both");
    expectRefusal(await call({ group_by: "month", from_date: "2026-13-01" }), "from_date must be a real date");
    expectRefusal(await call({ group_by: "month", limit: 500 }), "limit must be a whole number from 1 to 50");
    expectRefusal(await call({ group_by: "month", org_id: "demo" }), "get_sales_summary does not take: org_id");
  });
});

describe("how the two tools present themselves", () => {
  it("marks both as tools that only read", async () => {
    const tools = await client.listTools();
    for (const name of ["list_orders", "get_sales_summary"]) {
      const tool = tools.find((candidate) => candidate.name === name);
      expect(tool?.annotations, name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool?.outputSchema, name).toBeTruthy();
    }
  });

  it("tells the client that no other field is accepted", async () => {
    const tools = await client.listTools();
    for (const name of ["list_orders", "get_sales_summary", "create_order"]) {
      const schema = tools.find((tool) => tool.name === name)?.inputSchema as { additionalProperties?: unknown };
      expect(schema.additionalProperties, name).toBe(false);
    }
  });
});
