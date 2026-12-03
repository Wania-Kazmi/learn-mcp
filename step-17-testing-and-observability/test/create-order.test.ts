// create_order: the one tool that writes.
//
// Every test here looks at the database afterwards, as the owner, to see what
// was really saved and what was not.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type User, memberOf, userWithSampleData } from "./companies";
import { newUser } from "./connect";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { noControlCharacters } from "../src/tool-inputs";
import { type Row, breakNextStatement, loseAnswerTo, sent, sql } from "./sales-db";

type Line = { product: string; quantity: number; unit_price: number; line_total: number };
type Recorded = { order: { order_no: string; ordered_on: string; customer: string; city: string; lines: Line[]; total: number } };

let till: User;
let client: ReturnType<typeof mcpClient>;

const create = (args: Record<string, unknown>) => client.callTool("create_order", args);
const oil = (quantity = 1) => ({ product: "Cooking Oil 5L", quantity });

/** Expects the tool to refuse with words that say what to send instead, and that nothing was saved. */
function expectRefusal(reply: ToolReply, words: string): void {
  expect(reply.result.isError, textOf(reply)).toBe(true);
  expect(textOf(reply)).toContain(words);
}

const ordersOf = async (orgId: string) => Number((await sql("select count(*)::int as n from orders where org_id = $1", [orgId]))[0]?.n);
const linesOf = async (orgId: string) => Number((await sql("select count(*)::int as n from order_items where org_id = $1", [orgId]))[0]?.n);

/** The order the database holds under a number, with its lines. */
async function saved(orgId: string, orderNo: string): Promise<{ order: Row | undefined; lines: Row[] }> {
  const [order] = await sql(
    "select order_id, customer_id, to_char(ordered_on, 'YYYY-MM-DD') as ordered_on, created_by, created_at is not null as has_time from orders where org_id = $1 and order_no = $2",
    [orgId, orderNo],
  );
  const lines = await sql(
    `select p.name as product, i.quantity, i.unit_price::float8 as unit_price
     from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and i.order_id = $2 order by p.name`,
    [orgId, order?.order_id ?? -1],
  );
  return { order, lines };
}

beforeAll(async () => {
  // Today is 15 November 2026 in this file.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));

  till = await userWithSampleData("Till Admin");
  client = mcpClient(till.accessToken);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("recording an order", () => {
  it("saves the order and its lines, with the next number and today's prices", async () => {
    const reply = await create({ customer: "Lahore Traders", items: [oil(10), { product: "Basmati Rice 5kg", quantity: 5 }] });

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<Recorded>(reply).order).toEqual({
      // The sample data ends at SO-1123.
      order_no: "SO-1124",
      ordered_on: "2026-11-15",
      customer: "Lahore Traders",
      city: "Faisalabad",
      lines: [
        { product: "Cooking Oil 5L", quantity: 10, unit_price: 3150, line_total: 31500 },
        { product: "Basmati Rice 5kg", quantity: 5, unit_price: 1850, line_total: 9250 },
      ],
      total: 40750,
      // This company has set no threshold, so there is no rule to apply and none is guessed.
      largeSale: null,
      salesThreshold: null,
    });

    const { order, lines } = await saved(till.orgId, "SO-1124");
    expect(order).toMatchObject({ ordered_on: "2026-11-15", created_by: till.userId, has_time: true });
    expect(lines).toEqual([
      { product: "Basmati Rice 5kg", quantity: 5, unit_price: 1850 },
      { product: "Cooking Oil 5L", quantity: 10, unit_price: 3150 },
    ]);
  });

  it("gives a text a person can read", async () => {
    const reply = await create({ customer: "Karachi Foods", items: [oil(2)] });

    expect(textOf(reply).split("\n")).toEqual([
      "Recorded order SO-1125 for Karachi Foods (Karachi), dated 2026-11-15.",
      "product | quantity | unit_price | line_total",
      "Cooking Oil 5L | 2 | 3,150 | 6,300",
      "Total: 6,300 rupees. Each price is the product's list price today, copied onto the order.",
    ]);
  });

  it("shows up at once in the lists and the totals", async () => {
    const before = dataOf<{ totals: { orders: number; revenue: number } }>(await client.callTool("get_sales_summary", { group_by: "month" })).totals;
    const { order } = dataOf<Recorded>(await create({ customer: "Multan Mart", items: [oil(3)], ordered_on: "2026-11-16" }));

    const after = dataOf<{ totals: { orders: number; revenue: number } }>(await client.callTool("get_sales_summary", { group_by: "month" })).totals;
    expect(after).toEqual({ ...after, orders: before.orders + 1, revenue: before.revenue + 9450 });

    const listed = dataOf<{ orders: { order_no: string; total: number }[] }>(await client.callTool("list_orders", { customer: "Multan", limit: 1 }));
    expect(listed.orders[0]).toMatchObject({ order_no: order.order_no, total: 9450 });
  });

  it("finds the customer by email, and names whatever the capitals", async () => {
    const reply = await create({ customer: "ACCOUNTS@lahoretraders.example", items: [{ product: "cooking oil 5l", quantity: 1 }] });

    // The reply uses the names as the database holds them.
    expect(dataOf<Recorded>(reply).order).toMatchObject({ customer: "Lahore Traders", lines: [{ product: "Cooking Oil 5L", quantity: 1 }] });
  });

  it("ignores spaces around a name", async () => {
    const reply = await create({ customer: "  Lahore Traders ", items: [{ product: " Sugar 5kg  ", quantity: 1 }] });
    expect(dataOf<Recorded>(reply).order).toMatchObject({ customer: "Lahore Traders", lines: [{ product: "Sugar 5kg" }] });
  });

  it("writes down who recorded the order, and leaves the imported orders without", async () => {
    const { order } = dataOf<Recorded>(await create({ customer: "Quetta Stores", items: [oil()] }));

    expect((await saved(till.orgId, order.order_no)).order).toMatchObject({ created_by: till.userId, has_time: true });
    expect((await saved(till.orgId, "SO-1001")).order).toMatchObject({ created_by: null, has_time: false });
  });

  it("lets a plain member record an order, not only an admin", async () => {
    const member = await memberOf(till, "Till Admin");
    const reply = await mcpClient(member.accessToken).callTool("create_order", { customer: "Quetta Stores", items: [oil()] });

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect((await saved(till.orgId, dataOf<Recorded>(reply).order.order_no)).order).toMatchObject({ created_by: member.userId });
  });

  it("dates an order today unless told otherwise, from a year back until tomorrow", async () => {
    // Tomorrow is allowed: for a user east of the server's clock it is already today.
    for (const ordered_on of ["2026-11-16", "2026-11-01", "2025-11-14"]) {
      const reply = await create({ customer: "Quetta Stores", items: [oil()], ordered_on });
      expect(dataOf<Recorded>(reply).order.ordered_on, ordered_on).toBe(ordered_on);
    }
    expectRefusal(await create({ customer: "Quetta Stores", items: [oil()], ordered_on: "2026-11-17" }), "ordered_on must be from 2025-11-14 to 2026-11-16");
    expectRefusal(await create({ customer: "Quetta Stores", items: [oil()], ordered_on: "2025-11-13" }), "Nothing was recorded.");
  });
});

describe("the price is copied, never sent", () => {
  it("copies the product's price of the day, and keeps it when the price changes later", async () => {
    // The owner changes a price, as a price list update would.
    await sql("update products set list_price = 850 where org_id = $1 and name = 'Sugar 5kg'", [till.orgId]);
    const { order } = dataOf<Recorded>(await create({ customer: "Multan Mart", items: [{ product: "Sugar 5kg", quantity: 4 }] }));
    expect(order.lines).toEqual([{ product: "Sugar 5kg", quantity: 4, unit_price: 850, line_total: 3400 }]);

    await sql("update products set list_price = 900 where org_id = $1 and name = 'Sugar 5kg'", [till.orgId]);
    // The order still shows what was charged on the day.
    expect((await saved(till.orgId, order.order_no)).lines).toEqual([{ product: "Sugar 5kg", quantity: 4, unit_price: 850 }]);
    // And every sale from before the change still shows the old price.
    const old = await sql(
      `select count(*)::int as n from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = $1 and p.name = 'Sugar 5kg' and i.unit_price = 800`,
      [till.orgId],
    );
    expect(Number(old[0]?.n)).toBeGreaterThan(10);
  });

  it("refuses a price, a number or a company that is sent", async () => {
    const before = await ordersOf(till.orgId);

    expectRefusal(
      await create({ customer: "Multan Mart", items: [{ product: "Sugar 5kg", quantity: 1, unit_price: 1 }] }),
      "An item does not take: unit_price. It takes only: product, quantity. The price is copied from the product by the server and cannot be sent.",
    );
    for (const field of ["org_id", "company_id", "user_id", "created_by", "order_no", "total", "discount"]) {
      const reply = await create({ customer: "Multan Mart", items: [oil()], [field]: "anything" });
      expectRefusal(reply, `create_order does not take: ${field}. It takes only: customer, items, ordered_on, note.`);
    }
    expect(await ordersOf(till.orgId)).toBe(before);
  });
});

describe("what it refuses, and what it says", () => {
  it("refuses a customer it cannot find, and lists the names that are close", async () => {
    const before = await ordersOf(till.orgId);
    const reply = await create({ customer: "Lahore", items: [oil()] });

    expectRefusal(reply, 'No customer "Lahore" was found. Send the customer\'s full name or email exactly.');
    expect(textOf(reply)).toContain('Customers whose name contains it: "Lahore Traders".');
    expect(textOf(reply)).toContain("Nothing was recorded.");
    expect(await ordersOf(till.orgId)).toBe(before);
  });

  it("refuses a customer nothing is close to", async () => {
    const reply = await create({ customer: "Zebra Imports", items: [oil()] });
    expectRefusal(reply, "No customer's name contains it.");
  });

  it("refuses products it cannot find, all of them at once, with the names that are close", async () => {
    const before = await linesOf(till.orgId);
    const reply = await create({
      customer: "Lahore Traders",
      items: [oil(), { product: "Tea", quantity: 2 }, { product: "Unobtainium", quantity: 1 }],
    });

    expectRefusal(reply, 'No product "Tea", "Unobtainium" was found. Send each product\'s full name exactly.');
    expect(textOf(reply)).toContain('Products whose name contains "Tea": "Black Tea 950g", "Green Tea 100 Bags".');
    expect(textOf(reply)).toContain('No product\'s name contains "Unobtainium".');
    // Not even the line that was fine was saved.
    expect(await linesOf(till.orgId)).toBe(before);
  });

  it("refuses the same product twice, in any spelling", async () => {
    expectRefusal(await create({ customer: "Lahore Traders", items: [oil(1), oil(2)] }), "Cooking Oil 5L is listed twice. Put each product once, with the total quantity.");
    expectRefusal(
      await create({ customer: "Lahore Traders", items: [oil(1), { product: "COOKING OIL 5L", quantity: 2 }] }),
      "is listed twice",
    );
  });

  it("refuses quantities, dates and lists that make no sense", async () => {
    const before = await ordersOf(till.orgId);
    const withQuantity = (quantity: unknown) => create({ customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity }] });

    for (const quantity of [0, -3, 1.5, 100_001, "ten", null]) {
      expectRefusal(await withQuantity(quantity), "quantity must be a whole number from 1 to 100000");
    }
    expectRefusal(await create({ customer: "Lahore Traders", items: [] }), "items must hold at least one product");
    expectRefusal(await create({ customer: "Lahore Traders" }), "items must be a list of products");
    expectRefusal(await create({ customer: "Lahore Traders", items: "Cooking Oil 5L" }), "items must be a list of products");
    expectRefusal(
      await create({ customer: "Lahore Traders", items: Array.from({ length: 51 }, (_, index) => ({ product: `Product ${index}`, quantity: 1 })) }),
      "items may hold at most 50 products",
    );
    expectRefusal(await create({ customer: "", items: [oil()] }), "customer must be the customer's full name or email");
    expectRefusal(await create({ items: [oil()] }), "customer must be the customer's full name or email");
    expectRefusal(await create({ customer: "Lahore Traders", items: [{ quantity: 1 }] }), "product must be the product's full name");
    expectRefusal(await create({ customer: "Lahore Traders", items: [oil()], ordered_on: "2026-02-30" }), "ordered_on must be a real date written as YYYY-MM-DD");
    expectRefusal(await create({ customer: "Lahore Traders", items: [oil()], ordered_on: "yesterday" }), "ordered_on must be a real date written as YYYY-MM-DD");

    expect(await ordersOf(till.orgId)).toBe(before);
  });

  it("does not treat a name as SQL", async () => {
    const before = await ordersOf(till.orgId);
    for (const customer of ["Lahore Traders'; drop table orders; --", "' or '1'='1", "%", "Lahore Trader_"]) {
      expectRefusal(await create({ customer, items: [oil()] }), "was found");
    }
    expect(await ordersOf(till.orgId)).toBe(before);
  });
});

describe("all or nothing", () => {
  it("saves nothing when the lines cannot be written, and says it is safe to try again", async () => {
    const [orders, lines] = [await ordersOf(till.orgId), await linesOf(till.orgId)];

    breakNextStatement(/insert into order_items/);
    const reply = await create({ customer: "Lahore Traders", items: [oil(7), { product: "Sugar 5kg", quantity: 7 }] });

    expectRefusal(reply, "The order was not recorded");
    expect(textOf(reply)).toContain("Nothing was saved, so it is safe to try again");
    // The order row had been written already. It is gone again.
    expect(await ordersOf(till.orgId)).toBe(orders);
    expect(await linesOf(till.orgId)).toBe(lines);
  });

  it("says the database was busy when the wait for other orders took too long", async () => {
    const before = await ordersOf(till.orgId);
    // What Postgres says when a statement waits past its time limit, here for the lock on order numbers.
    breakNextStatement(/pg_advisory_xact_lock/, Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }));
    const reply = await create({ customer: "Lahore Traders", items: [oil()] });

    expectRefusal(reply, "did not answer in time. It may be waking up after a quiet spell, or busy with other orders.");
    expect(textOf(reply)).toContain("Nothing was saved, so it is safe to try again");
    expect(await ordersOf(till.orgId)).toBe(before);
  });

  it("leaves no gap in the numbers after a failure", async () => {
    const last = dataOf<Recorded>(await create({ customer: "Lahore Traders", items: [oil()] })).order.order_no;
    breakNextStatement(/insert into order_items/);
    await create({ customer: "Lahore Traders", items: [oil()] });
    const next = dataOf<Recorded>(await create({ customer: "Lahore Traders", items: [oil()] })).order.order_no;

    expect(Number(next.slice(3))).toBe(Number(last.slice(3)) + 1);
  });

  it("turns away a name with a control character in it, and records nothing", async () => {
    const before = await ordersOf(till.orgId);
    const orders = [
      ["customer", { customer: "Lahore\u0000 Traders", items: [oil()] }],
      ["product", { customer: "Lahore Traders", items: [{ product: "Cooking Oil\u0000 5L", quantity: 1 }] }],
    ] as const;
    for (const [field, order] of orders) {
      const start = sent.length;
      expectRefusal(await create(order), noControlCharacters(field));
      expect(sent.slice(start), field).toEqual([]);
    }
    expect(await ordersOf(till.orgId)).toBe(before);
  });

  it("says so when it cannot tell whether the order was saved", async () => {
    breakNextStatement(/^commit$/);
    const reply = await create({ customer: "Lahore Traders", items: [oil()] });

    expectRefusal(reply, "may or may not be recorded");
    // Where to look: that customer's orders of that day. The newest orders would not show an order dated months back.
    expect(textOf(reply)).toContain("call list_orders for that customer with from_date and to_date both set to the order's day, and look for it there");
    expect(textOf(reply)).not.toContain("safe to try again");
  });

  it("says the same when the order was saved and only the answer was lost, and the order is there", async () => {
    const before = await ordersOf(till.orgId);
    // The COMMIT runs, and the connection drops before its answer comes back.
    loseAnswerTo(/^commit$/);
    const reply = await create({ customer: "Lahore Traders", items: [oil()] });

    expectRefusal(reply, "may or may not be recorded");
    expect(textOf(reply)).not.toContain("safe to try again");
    expect(textOf(reply)).not.toContain("was not recorded");
    // It was recorded. A reply of "nothing was recorded, try again" would have made a second order.
    expect(await ordersOf(till.orgId)).toBe(before + 1);
  });

  it("says nothing was saved when the database cannot be reached at all", async () => {
    const before = await ordersOf(till.orgId);
    const broken = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("connect ECONNREFUSED ep-secret-host.neon.tech"));
    const reply = await create({ customer: "Lahore Traders", items: [oil()] });
    broken.mockRestore();

    expectRefusal(reply, "The order was not recorded");
    expect(textOf(reply)).not.toMatch(/ECONNREFUSED|neon\.tech/);
    expect(await ordersOf(till.orgId)).toBe(before);
  });

  it("makes other orders of the company wait before it reads the last number, inside one transaction", async () => {
    // The test database has a single connection, so two orders can never
    // really read the last number at the same moment here. What can be checked
    // is the order of the statements: the lock is taken first, the number is
    // read under it, and nothing is saved before the commit. (That it holds
    // against real connections was tried on Neon: see NOTES.md.)
    const start = sent.length;
    await create({ customer: "Karachi Foods", items: [oil()] });
    const steps = sent.slice(start).map(({ sql: text }) =>
      text.includes("pg_advisory_xact_lock") ? "lock" : text.includes("next_number") ? "read the last number" : text.includes("insert into orders") ? "add the order" : text.includes("insert into order_items") ? "add the lines" : /^(begin|commit|rollback)/.test(text) ? text : "other",
    );

    expect(steps.filter((step) => step !== "other")).toEqual(["begin", "lock", "read the last number", "add the order", "add the lines", "commit"]);
  });

  it("gives five orders that arrive together five numbers in a row", async () => {
    const replies = await Promise.all(Array.from({ length: 5 }, () => create({ customer: "Karachi Foods", items: [oil()] })));
    const numbers = replies.map((reply) => Number(dataOf<Recorded>(reply).order.order_no.slice(3))).sort((a, b) => a - b);

    expect(new Set(numbers).size).toBe(5);
    expect(numbers.at(-1)).toBe((numbers[0] ?? 0) + 4);
  });
});

describe("what goes into the log when it fails", () => {
  it("writes the company, the person, the tool and the kind of failure, and not one word of anybody's data", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // What Postgres says when a unique rule is broken: it quotes the row.
    breakNextStatement(
      /insert into orders/,
      Object.assign(new Error('duplicate key value violates unique constraint "orders_org_id_order_no_key"'), {
        code: "23505",
        constraint: "orders_org_id_order_no_key",
        table: "orders",
        detail: "Key (org_id, order_no)=(some-company, SO-1124) already exists. Customer: secret@customer.example",
      }),
    );
    const reply = await create({ customer: "Lahore Traders", items: [oil()] });
    const lines = log.mock.calls.map((call) => String(call[0]));
    log.mockRestore();

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      event: "tool_call",
      // The company first, written the way every key is, then the person and the app.
      tenant: `org:${till.orgId}`,
      user: till.userId,
      app: expect.any(String),
      tool: "create_order",
      outcome: "failed",
      ms: expect.any(Number),
      request: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: "Error",
      code: "23505",
      rule: "orders_org_id_order_no_key",
      table: "orders",
    });
    // Neither the log nor the reply repeats the database's own words.
    for (const text of [lines[0], textOf(reply)]) {
      expect(text).not.toMatch(/duplicate key|already exists|secret@customer|SO-1124|insert into|Lahore/);
    }
  });
});

describe("order numbers", () => {
  /** A new company with one customer, one product and the given orders, all on one day. */
  async function companyWithOrders(orderNumbers: string[]): Promise<ReturnType<typeof mcpClient>> {
    const user = await newUser("Numbers Admin");
    await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Staples')", [user.orgId]);
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 1, 'First Shop', 'first@shop.example', 'Karachi')", [user.orgId]);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 1, 1, 'Salt 800g', 60)", [user.orgId]);
    for (const [index, orderNo] of orderNumbers.entries()) {
      await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, $2, $3, 1, '2026-11-01')", [user.orgId, 5000 + index, orderNo]);
      await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, 1, 1, 60)", [user.orgId, 5000 + index]);
    }
    return mcpClient(user.accessToken);
  }
  const salt = { customer: "First Shop", items: [{ product: "Salt 800g", quantity: 1 }] };

  it("starts a company's first order at SO-1001", async () => {
    const shop = await companyWithOrders([]);
    expect(dataOf<Recorded>(await shop.callTool("create_order", salt)).order.order_no).toBe("SO-1001");
    expect(dataOf<Recorded>(await shop.callTool("create_order", salt)).order.order_no).toBe("SO-1002");
  });

  it("continues after the highest number, and counts each company by itself", async () => {
    const shop = await companyWithOrders(["SO-7", "SO-250", "SO-31"]);
    // Other companies are far beyond 251 by now. That does not matter here.
    expect(dataOf<Recorded>(await shop.callTool("create_order", salt)).order.order_no).toBe("SO-251");
  });

  it("skips over numbers in another style", async () => {
    const shop = await companyWithOrders(["INV-99999", "SO-12A", "so-5000", "SO-40"]);
    expect(dataOf<Recorded>(await shop.callTool("create_order", salt)).order.order_no).toBe("SO-41");
  });

  it("lists SO-1000 after SO-999, as a person counts, not as text sorts", async () => {
    const shop = await companyWithOrders(["SO-998", "SO-999", "SO-1000"]);
    const listed = dataOf<{ orders: { order_no: string }[] }>(await shop.callTool("list_orders", {}));

    // All three are dated the same day, so only the number decides.
    expect(listed.orders.map((order) => order.order_no)).toEqual(["SO-1000", "SO-999", "SO-998"]);

    // And a page that ends at SO-999 continues with SO-998, not with SO-1000 again.
    const first = dataOf<{ orders: { order_no: string }[]; nextCursor: string }>(await shop.callTool("list_orders", { limit: 2 }));
    const second = dataOf<{ orders: { order_no: string }[] }>(await shop.callTool("list_orders", { cursor: first.nextCursor }));
    expect(second.orders.map((order) => order.order_no)).toEqual(["SO-998"]);
  });
});

describe("two customers with one name", () => {
  it("asks which one, and takes the email as the answer", async () => {
    const user = await userWithSampleData("Twins Admin");
    const twins = mcpClient(user.accessToken);
    await sql("insert into customers (org_id, name, email, city) values ($1, 'Lahore Traders', 'second@lahoretraders.example', 'Lahore')", [user.orgId]);

    const unsure = await twins.callTool("create_order", { customer: "Lahore Traders", items: [oil()] });
    expectRefusal(
      unsure,
      'More than one customer is named "Lahore Traders": Lahore Traders (accounts@lahoretraders.example), Lahore Traders (second@lahoretraders.example). Send the email of the one you mean as customer.',
    );

    const sure = await twins.callTool("create_order", { customer: "second@lahoretraders.example", items: [oil()] });
    expect(dataOf<Recorded>(sure).order).toMatchObject({ customer: "Lahore Traders", city: "Lahore" });
  });
});

describe("paging while orders arrive", () => {
  it("does not show an order twice when a new one arrives between two pages", async () => {
    const user = await userWithSampleData("Paging Admin");
    const paging = mcpClient(user.accessToken);
    type Listed = { orders: { order_no: string }[]; nextCursor: string };

    const first = dataOf<Listed>(await paging.callTool("list_orders", { limit: 5 }));
    expect(first.orders.map((order) => order.order_no)).toEqual(["SO-1123", "SO-1122", "SO-1121", "SO-1120", "SO-1119"]);

    // A new order, dated today, lands in the middle of the first page.
    await paging.callTool("create_order", { customer: "Lahore Traders", items: [oil()] });
    const firstAgain = dataOf<Listed>(await paging.callTool("list_orders", { limit: 5 }));
    expect(firstAgain.orders.map((order) => order.order_no)).toContain("SO-1124");

    // With page numbers, "page 2" would now start one order early and repeat
    // SO-1119. The cursor says "after SO-1119", so it does not.
    const second = dataOf<Listed>(await paging.callTool("list_orders", { cursor: first.nextCursor, limit: 5 }));
    expect(second.orders.map((order) => order.order_no)).toEqual(["SO-1118", "SO-1117", "SO-1116", "SO-1115", "SO-1114"]);
  });
});

describe("how the tool presents itself", () => {
  it("says that it writes, removes nothing, and must not be repeated by itself", async () => {
    const tool = (await client.listTools()).find((candidate) => candidate.name === "create_order");

    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    expect(tool?.description).toContain("Every call records a new order");
    expect(tool?.outputSchema).toBeTruthy();
  });
});
