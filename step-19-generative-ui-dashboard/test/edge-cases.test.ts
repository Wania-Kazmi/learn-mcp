// Data the sample company does not have: two shops with one name, prices with
// paisa, sales that were free, an order with no lines, and far more rows than
// fit in an answer.
//
// Each test builds its own small company as the owner of the database, so the
// figures are easy to check by eye. The tools are then called as its admin,
// through the server, as the database user that cannot skip row-level security.

import { describe, expect, it } from "vitest";
import { transactionControlIn } from "../scripts/one-transaction";
import { ORDERS_PAGE_SQL } from "../src/orders";
import { MOST_ROWS } from "../src/questions";
import { newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";

type Row = Record<string, string | number | null>;
type Answer = { rows: Row[]; rowCount: number; moreRows: boolean };
type Summary = { totals: { orders: number; units: number; revenue: number }; rows: Row[]; notShown: { groups: number; revenue: number } };
type Page = { orders: { order_no: string; total: number }[]; nextCursor: string | null; matching: { orders: number; revenue: number } };
type Recorded = { order: { order_no: string; lines: { product: string; quantity: number; unit_price: number; line_total: number }[]; total: number } };

/** A new company with one category and one product, and a client that calls the tools as its admin. */
async function smallCompany(price = 100) {
  const user = await newUser();
  await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Staples')", [user.orgId]);
  await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 1, 1, 'Rice 5kg', $2)", [user.orgId, price]);
  const client = mcpClient(user.accessToken);
  const ask = async (question: string, more: Record<string, unknown> = {}) => {
    const reply = await client.callTool("answer_business_question", { question, ...more });
    return { reply, answer: dataOf<Answer>(reply) };
  };
  return { orgId: user.orgId, client, ask };
}

const customer = (orgId: string, id: number, name: string, email: string, city = "Lahore") =>
  sql("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, $4, $5)", [orgId, id, name, email, city]);

/** One order of the one product, for one customer. */
async function order(orgId: string, orderId: number, customerId: number, day: string, quantity: number, price: number) {
  await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, $2, $3, $4, $5)", [orgId, orderId, `SO-${orderId}`, customerId, day]);
  await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, 1, $3, $4)", [orgId, orderId, quantity, price]);
}

describe("two shops with the same name", () => {
  it("stay two customers in every answer, and the summary still adds up", async () => {
    const { orgId, client, ask } = await smallCompany();
    // Same name, same city, different email: the email is what tells them apart.
    await customer(orgId, 1, "General Store", "one@example.com");
    await customer(orgId, 2, "General Store", "two@example.com");
    await order(orgId, 1, 1, "2026-10-01", 1, 100);
    await order(orgId, 2, 2, "2026-10-02", 2, 100);

    expect((await ask("best_customers")).answer.rows).toEqual([
      { customer: "General Store", city: "Lahore", orders: 1, revenue: 200 },
      { customer: "General Store", city: "Lahore", orders: 1, revenue: 100 },
    ]);
    // Each shop ordered once, so neither one "came back".
    expect((await ask("repeat_customers")).answer.rows).toEqual([]);

    // Two customers are listed and two exist, so none is "not listed". Merged
    // into one row, the summary would report a customer worth 0 that is not there.
    const summary = dataOf<Summary>(await client.callTool("get_sales_summary", { group_by: "customer" }));
    expect(summary.rows).toHaveLength(2);
    expect(summary.notShown).toEqual({ groups: 0, revenue: 0 });
    expect(summary.totals).toMatchObject({ orders: 2, revenue: 300 });
  });

  it("asks which one is meant when an order names them, and takes the email as the answer", async () => {
    const { orgId, client } = await smallCompany();
    await customer(orgId, 1, "General Store", "one@example.com");
    await customer(orgId, 2, "General Store", "two@example.com");
    const items = [{ product: "Rice 5kg", quantity: 1 }];

    const unclear = await client.callTool("create_order", { customer: "General Store", items });
    expect(unclear.result.isError).toBe(true);
    expect(textOf(unclear)).toContain("More than one customer is named");
    expect(textOf(unclear)).toContain("one@example.com");

    const clear = await client.callTool("create_order", { customer: "two@example.com", items });
    expect(clear.result.isError).toBeFalsy();
    expect(await sql("select customer_id from orders where org_id = $1", [orgId])).toEqual([{ customer_id: 2 }]);
  });
});

describe("prices with paisa", () => {
  it("multiplies and adds them exactly, as the database does", async () => {
    // In JavaScript 10.10 times 3 is 30.299999999999997, and 0.1 + 0.2 is not 0.3.
    const { orgId, client } = await smallCompany(10.1);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 2, 1, 'Tea 250g', 20.2)", [orgId]);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 3, 1, 'Salt 800g', 0.1)", [orgId]);
    await customer(orgId, 1, "Sample Shop", "shop@example.com");

    const reply = await client.callTool("create_order", {
      customer: "Sample Shop",
      items: [
        { product: "Rice 5kg", quantity: 3 },
        { product: "Tea 250g", quantity: 3 },
        { product: "Salt 800g", quantity: 3 },
      ],
    });
    const { order: recorded } = dataOf<Recorded>(reply);

    expect(recorded.lines).toEqual([
      { product: "Rice 5kg", quantity: 3, unit_price: 10.1, line_total: 30.3 },
      { product: "Tea 250g", quantity: 3, unit_price: 20.2, line_total: 60.6 },
      { product: "Salt 800g", quantity: 3, unit_price: 0.1, line_total: 0.3 },
    ]);
    expect(recorded.total).toBe(91.2);
    expect(textOf(reply)).toContain("Total: 91.2 rupees");

    // Adding up is exact as well. In JavaScript, 0.1 + 0.2 is 0.30000000000000004.
    await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 4, 1, 'Matchbox', 0.2)", [orgId]);
    const small = dataOf<Recorded>(
      await client.callTool("create_order", {
        customer: "Sample Shop",
        items: [
          { product: "Salt 800g", quantity: 1 },
          { product: "Matchbox", quantity: 1 },
        ],
      }),
    ).order;
    expect(small.lines.map((line) => line.line_total)).toEqual([0.1, 0.2]);
    expect(small.total).toBe(0.3);

    // Looking each order up by its number gives the same exact figures.
    type Found = { order: { total: number; lines: { product: string; line_total: number }[] } };
    const found = dataOf<Found>(await client.callTool("get_order", { order_no: small.order_no })).order;
    expect(found.total).toBe(0.3);
    expect(found.lines).toMatchObject([{ product: "Matchbox", line_total: 0.2 }, { product: "Salt 800g", line_total: 0.1 }]);
    const foundBig = dataOf<Found>(await client.callTool("get_order", { order_no: recorded.order_no })).order;
    expect(foundBig.total).toBe(91.2);
    expect(foundBig.lines.map((line) => line.line_total).sort()).toEqual([0.3, 30.3, 60.6]);

    // And every tool that reads the orders back says the same.
    expect(dataOf<Page>(await client.callTool("list_orders", {})).orders).toMatchObject([
      { order_no: small.order_no, total: 0.3 },
      { order_no: recorded.order_no, total: 91.2 },
    ]);
    expect(dataOf<Summary>(await client.callTool("get_sales_summary", { group_by: "month" })).totals.revenue).toBe(91.5);
  });
});

describe("sales that brought in no money", () => {
  it("still answers when every price in the period was 0", async () => {
    const { orgId, ask } = await smallCompany();
    await customer(orgId, 1, "Sample Shop", "shop@example.com");
    await order(orgId, 1, 1, "2026-10-01", 5, 0);

    // The share of the total cannot be worked out when the total is 0. It is shown as 0, not as an error.
    const { reply, answer } = await ask("revenue_by_category");
    expect(reply.result.isError).toBeFalsy();
    expect(answer.rows).toEqual([{ category: "Staples", units_sold: 5, revenue: 0, percent_of_revenue: 0 }]);
  });
});

describe("an order with no lines", () => {
  it("is left out of the list and of the totals alike, and does not end a page early", async () => {
    const { orgId, client } = await smallCompany();
    await customer(orgId, 1, "Sample Shop", "shop@example.com");
    for (const id of [1, 2, 3, 4, 5]) await order(orgId, id, 1, `2026-10-0${id}`, 1, 100);
    // No tool can make such an order. The owner of the database can, by hand.
    await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, 6, 'SO-6', 1, '2026-10-04')", [orgId]);

    const first = dataOf<Page>(await client.callTool("list_orders", { limit: 2 }));
    expect(first.orders.map((row) => row.order_no)).toEqual(["SO-5", "SO-4"]);
    expect(first.matching).toMatchObject({ orders: 5, revenue: 500 });

    // The empty order sits right where the second page starts. The page is still full.
    const second = dataOf<Page>(await client.callTool("list_orders", { cursor: first.nextCursor }));
    expect(second.orders.map((row) => row.order_no)).toEqual(["SO-3", "SO-2"]);
    const third = dataOf<Page>(await client.callTool("list_orders", { cursor: second.nextCursor }));
    expect(third.orders.map((row) => row.order_no)).toEqual(["SO-1"]);
    expect(third.nextCursor).toBeNull();
  });
});

describe("order numbers of different lengths", () => {
  it("puts SO-1000 before SO-999 on the same day, in every tool that lists orders", async () => {
    const { orgId, client, ask } = await smallCompany();
    await customer(orgId, 1, "Sample Shop", "shop@example.com");
    await order(orgId, 999, 1, "2026-10-01", 1, 100);
    await order(orgId, 1000, 1, "2026-10-01", 1, 100);

    expect((await ask("recent_orders")).answer.rows.map((row) => row.order_no)).toEqual(["SO-1000", "SO-999"]);
    expect(dataOf<Page>(await client.callTool("list_orders", {})).orders.map((row) => row.order_no)).toEqual(["SO-1000", "SO-999"]);
  });
});

describe("more rows than fit in an answer", () => {
  it("keeps the newest months, and says that older ones were left out", async () => {
    const { orgId, client, ask } = await smallCompany();
    await customer(orgId, 1, "Sample Shop", "shop@example.com");
    // Five years of sales: one order in each of 60 months, January 2020 to December 2024.
    await sql(
      `insert into orders (org_id, order_id, order_no, customer_id, ordered_on)
       select $1, n, 'SO-' || n, 1, (date '2020-01-15' + (n - 1) * interval '1 month')::date from generate_series(1, 60) as n`,
      [orgId],
    );
    await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) select $1, n, 1, n, 100 from generate_series(1, 60) as n", [orgId]);

    for (const question of ["monthly_revenue", "average_order_value"]) {
      const { reply, answer } = await ask(question);
      const months = answer.rows.map((row) => row.month);

      expect(months, question).toHaveLength(MOST_ROWS);
      // Oldest first, and the ten oldest months are the ones left out.
      expect(months[0], question).toBe("2020-11");
      expect(months.at(-1), question).toBe("2024-12");
      expect(answer.moreRows, question).toBe(true);
      expect(textOf(reply), question).toContain(`Only the newest ${MOST_ROWS} months are shown.`);
    }

    // The summary by month lists the newest months too, and what it leaves out still adds up.
    const summary = dataOf<Summary>(await client.callTool("get_sales_summary", { group_by: "month", limit: 12 }));
    expect(summary.rows.map((row) => row.month)).toEqual(["2024-01", "2024-02", "2024-03", "2024-04", "2024-05", "2024-06", "2024-07", "2024-08", "2024-09", "2024-10", "2024-11", "2024-12"]);
    expect(summary.notShown.groups).toBe(48);
    const listed = summary.rows.reduce((sum, row) => sum + Number(row.revenue), 0);
    // 1 + 2 + ... + 60 units at 100 rupees.
    expect(summary.totals.revenue).toBe(183000);
    expect(listed + summary.notShown.revenue).toBe(183000);
  });

  it("never returns more than fifty rows, and says when there are more", async () => {
    const { orgId, ask } = await smallCompany();
    // 55 customers, each in a city of their own, each with one order. Customer 1 buys least.
    await sql(
      `insert into customers (org_id, customer_id, name, email, city)
       select $1, n, 'Shop ' || lpad(n::text, 2, '0'), 'shop' || n || '@example.com', 'City ' || lpad(n::text, 2, '0') from generate_series(1, 55) as n`,
      [orgId],
    );
    await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) select $1, n, 'SO-' || n, n, date '2026-10-01' from generate_series(1, 55) as n", [orgId]);
    await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) select $1, n, 1, n, 100 from generate_series(1, 55) as n", [orgId]);

    const cities = await ask("revenue_by_city");
    expect(cities.answer.rows).toHaveLength(MOST_ROWS);
    // The biggest come first, so the five smallest cities are the ones left out.
    expect(cities.answer.rows[0]).toEqual({ city: "City 55", customers: 1, orders: 1, revenue: 5500 });
    expect(cities.answer.rows.at(-1)).toMatchObject({ city: "City 06" });
    expect(cities.answer.moreRows).toBe(true);
    expect(textOf(cities.reply)).toContain(`Only the first ${MOST_ROWS} rows are shown.`);

    // A list question: fifty is the most that can be asked for, and the answer says there are more.
    const best = await ask("best_customers", { limit: MOST_ROWS });
    expect(best.answer.rows).toHaveLength(MOST_ROWS);
    expect(best.answer.moreRows).toBe(true);
  });
});

describe("a page of orders in a company with very many", () => {
  it("reads the orders of that page, not every order the company has", async () => {
    const orgId = "edge-cases-many-orders";
    await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Staples')", [orgId]);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 1, 1, 'Rice 5kg', 100)", [orgId]);
    await customer(orgId, 1, "Sample Shop", "shop@example.com");
    await sql(
      "insert into orders (org_id, order_id, order_no, customer_id, ordered_on) select $1, n, 'SO-' || n, 1, date '2020-01-01' + (n % 2000) from generate_series(1, 20000) as n",
      [orgId],
    );
    await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) select $1, n, 1, 1, 100 from generate_series(1, 20000) as n", [orgId]);
    // Tell the database how big the tables are now, as it would learn by itself on Neon.
    for (const table of ["orders", "order_items", "customers"]) await sql(`analyze ${table}`);

    // "explain analyze" runs the query and reports every step, with the rows each step really handled.
    const explain = async (params: unknown[]) => (await sql(`explain (analyze, costs off, timing off, summary off) ${ORDERS_PAGE_SQL}`, params)).map((row) => String(Object.values(row)[0]));
    const mostRowsInOneStep = (plan: string[]) => Math.max(...plan.map((line) => Number(/actual rows=(\d+)/.exec(line)?.[1] ?? 0)));

    for (const [label, params] of [
      ["the first page", [orgId, null, null, null, null, null, null, 11]],
      ["a page in the middle", [orgId, null, null, null, null, "2023-01-01", "SO-15000", 11]],
    ] as const) {
      const plan = await explain([...params]);
      // It walks the index that is kept in the order of the list, and stops when the page is full.
      expect(plan.join("\n"), label).toContain("orders_newest_first_idx");
      // Eleven orders and their lines. Before, this was all 20,000.
      expect(mostRowsInOneStep(plan), label).toBeLessThan(200);
    }
  }, 120_000);
});

describe("the check on SQL typed into npm run db:query", () => {
  it("finds a statement that would end the transaction", () => {
    expect(transactionControlIn("delete from orders; commit")).toBe("COMMIT");
    expect(transactionControlIn("  Rollback ; delete from orders")).toBe("ROLLBACK");
    expect(transactionControlIn("select 1;\nEND;\nselect 2")).toBe("END");
    expect(transactionControlIn("begin; select 1")).toBe("BEGIN");
    expect(transactionControlIn("start   transaction")).toBe("START TRANSACTION");
    expect(transactionControlIn("select 1; -- harmless\n abort")).toBe("ABORT");
    expect(transactionControlIn("savepoint a")).toBe("SAVEPOINT");
    expect(transactionControlIn("/* note */ commit")).toBe("COMMIT");
  });

  it("lets ordinary SQL through, also when it only mentions those words", () => {
    for (const fine of [
      "select * from customers limit 3",
      "delete from orders where org_id = 'demo'; select count(*) from orders",
      // END closes a CASE here. It does not start a statement.
      "select case when city = 'Lahore' then 1 else 0 end from customers",
      // Inside a value, a name or a comment, the words are only text.
      "select 'commit; rollback' as words",
      'select 1 as "commit"',
      "select 1 -- commit\n",
      "select 1 /* ; rollback ; */",
      "do $$ begin perform 1; end $$",
      "update products set name = 'begin; end' where org_id = 'demo'",
    ]) {
      expect(transactionControlIn(fine), fine).toBeNull();
    }
  });
});
