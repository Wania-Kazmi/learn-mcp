// Data the sample company does not have: two shops with one name, sales that
// were free, far more rows than fit in an answer, and a company with nothing.
//
// Each test builds its own small company, so the figures are easy to check by eye.

import { describe, expect, it } from "vitest";
import { MOST_ROWS } from "../src/questions";
import { transactionControlIn } from "../scripts/one-transaction";
import { newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";

type Row = Record<string, string | number | null>;
type Answer = { rows: Row[]; rowCount: number; moreRows: boolean };
type Comparison = { flat: { rows: Row[] }; normalized: { rows: Row[] }; rowCounts: { flat: number; normalized: number; differences: number }; differences: string[] };

/** A new company with one category and one product, and a client that calls the tools as its admin. */
async function smallCompany() {
  const user = await newUser();
  await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Staples')", [user.orgId]);
  await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 1, 1, 'Rice 5kg', 100)", [user.orgId]);
  const client = mcpClient(user.accessToken);
  const ask = async (question: string, more: Record<string, unknown> = {}) => {
    const reply = await client.callTool("answer_business_question", { question, ...more });
    return { reply, answer: dataOf<Answer>(reply) };
  };
  return { orgId: user.orgId, client, ask };
}

/** One order of one product, for one customer. */
async function order(orgId: string, orderId: number, customerId: number, day: string, quantity: number, price: number, orderNo = `SO-${orderId}`) {
  await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, $2, $3, $4, $5)", [orgId, orderId, orderNo, customerId, day]);
  await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, 1, $3, $4)", [orgId, orderId, quantity, price]);
}

describe("two shops with the same name", () => {
  it("stay two customers in every answer", async () => {
    const { orgId, ask } = await smallCompany();
    // Same name, same city, different email: the email is what tells them apart.
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 1, 'General Store', 'one@example.com', 'Lahore')", [orgId]);
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 2, 'General Store', 'two@example.com', 'Lahore')", [orgId]);
    await order(orgId, 1, 1, "2026-10-01", 1, 100);
    await order(orgId, 2, 2, "2026-10-02", 2, 100);

    expect((await ask("best_customers")).answer.rows).toEqual([
      { customer: "General Store", city: "Lahore", orders: 1, revenue: 200 },
      { customer: "General Store", city: "Lahore", orders: 1, revenue: 100 },
    ]);
    // Each shop ordered once, so neither one "came back".
    expect((await ask("repeat_customers")).answer.rows).toEqual([]);
    // One city, two customers in it.
    expect((await ask("revenue_by_city")).answer.rows).toEqual([{ city: "Lahore", customers: 2, orders: 2, revenue: 300 }]);
  });
});

describe("sales that brought in no money", () => {
  it("still answers when every price in the period was 0", async () => {
    const { orgId, ask } = await smallCompany();
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 1, 'Sample Shop', 'shop@example.com', 'Lahore')", [orgId]);
    await order(orgId, 1, 1, "2026-10-01", 5, 0);

    // The share of the total cannot be worked out when the total is 0. It is shown as 0, not as an error.
    const { reply, answer } = await ask("revenue_by_category");
    expect(reply.result.isError).toBeFalsy();
    expect(answer.rows).toEqual([{ category: "Staples", units_sold: 5, revenue: 0, percent_of_revenue: 0 }]);
  });
});

describe("order numbers of different lengths", () => {
  it("puts SO-1000 before SO-999 on the same day, because it is the newer order", async () => {
    const { orgId, ask } = await smallCompany();
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 1, 'Sample Shop', 'shop@example.com', 'Lahore')", [orgId]);
    await order(orgId, 999, 1, "2026-10-01", 1, 100);
    await order(orgId, 1000, 1, "2026-10-01", 1, 100);

    expect((await ask("recent_orders")).answer.rows.map((row) => row.order_no)).toEqual(["SO-1000", "SO-999"]);
  });
});

describe("more rows than fit in an answer", () => {
  it("keeps the newest months, and says that older ones were left out", async () => {
    const { orgId, ask } = await smallCompany();
    await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 1, 'Sample Shop', 'shop@example.com', 'Lahore')", [orgId]);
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
    // The newest month is the one with the largest order: 60 units at 100.
    expect((await ask("monthly_revenue")).answer.rows.at(-1)).toEqual({ month: "2024-12", orders: 1, revenue: 6000 });
  });

  it("never returns more than fifty rows, and says when there are more", async () => {
    const { orgId, client, ask } = await smallCompany();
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

    // The comparison lists fifty rows and fifty differences, and counts them all.
    const reply = await client.callTool("compare_designs", { comparison: "customer_cities" });
    const comparison = dataOf<Comparison>(reply);
    expect(comparison.normalized.rows).toHaveLength(MOST_ROWS);
    expect(comparison.differences).toHaveLength(MOST_ROWS);
    expect(comparison.rowCounts).toEqual({ flat: 0, normalized: 55, differences: 55 });
    expect(textOf(reply)).toContain("And 5 more differences that are not listed.");
  });
});

describe("a company with no sales at all", () => {
  it("is told there is nothing to compare, in every comparison", async () => {
    const newcomer = await newUser();
    const client = mcpClient(newcomer.accessToken);

    for (const comparison of ["customer_cities", "revenue_by_product", "revenue_by_category", "total_revenue"]) {
      const reply = await client.callTool("compare_designs", { comparison });
      // A total of 0 would look like an answer. There is none.
      expect(textOf(reply), comparison).toBe("Your company has no sales data yet, so there is nothing to compare.");
      expect(dataOf<Comparison>(reply).rowCounts, comparison).toEqual({ flat: 0, normalized: 0, differences: 0 });
    }
  });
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
