// The database itself: the migrations, the three normal forms, the rules the
// tables enforce, and what the server's database user may do.
//
// These tests talk to the test database directly, in SQL, without the tools.

import { describe, expect, it } from "vitest";
import { migrateAgain, seedCompany, sql, sqlAsReader } from "./sales-db";

/** The one number a query returns. */
async function number(text: string, params: unknown[] = []): Promise<number> {
  const rows = await sql(text, params);
  return Number(Object.values(rows[0] ?? {})[0]);
}

describe("the migrations", () => {
  it("ran once each, in order, and do nothing when run again", async () => {
    const ran = await sql("select name from schema_migrations order by name");

    expect(ran.map((row) => row.name)).toEqual([
      "0001_flat_sales.sql",
      "0002_first_normal_form.sql",
      "0003_second_normal_form.sql",
      "0004_third_normal_form.sql",
      "0005_reader_role.sql",
    ]);
    expect(await migrateAgain()).toEqual([]);
  });
});

describe("the flat spreadsheet", () => {
  it("repeats the customer on every row, so one customer has two cities", async () => {
    const cities = await sql(
      "select customer_city as city, count(*)::int as rows from staging.flat_sales where org_id = 'demo' and customer_name = 'Lahore Traders' group by customer_city order by customer_city",
    );
    expect(cities).toEqual([
      { city: "Faisalabad", rows: 13 },
      { city: "Lahore", rows: 32 },
    ]);
  });

  it("cannot hold a product that nobody has ordered yet", async () => {
    await expect(
      sql("insert into staging.flat_sales (org_id, row_no, product_name, category, unit_price) values ('demo', 999, 'Honey 500g', 'Staples', '950')"),
    ).rejects.toThrow(/null value in column "order_no"/);
  });

  it("holds a customer and a product that live on one order only", async () => {
    const rows = await sql(
      "select distinct order_no from staging.flat_sales where org_id = 'demo' and (customer_name = 'Sukkur Kiryana' or product_name = 'Matchboxes x10')",
    );
    // Delete this one order, and the sheet has no record that either ever existed.
    expect(rows).toEqual([{ order_no: "SO-1074" }]);
  });
});

describe("first normal form", () => {
  it("gives every cell one value", async () => {
    expect(await number("select count(*)::int from staging.flat_sales where org_id = 'demo' and product_name like '%,%'")).toBe(3);
    expect(await number("select count(*)::int from staging.sales_1nf where product_name like '%,%' or category like '%,%'")).toBe(0);
  });

  it("turns three rows with two products each into six rows", async () => {
    expect(await number("select count(*)::int from staging.flat_sales where org_id = 'demo'")).toBe(293);
    expect(await number("select count(*)::int from staging.sales_1nf where org_id = 'demo'")).toBe(296);
  });

  it("splits a cell with two products into the right pairs", async () => {
    // Row 1 of the sheet: 'Daal Chana 1kg, Biryani Masala x12' with '4, 16' and '380, 1080'.
    const lines = await sql(
      "select product_name, quantity, unit_price::float8 as unit_price from staging.sales_1nf where org_id = 'demo' and order_no = 'SO-1001' order by product_name",
    );
    expect(lines).toEqual([
      { product_name: "Biryani Masala x12", quantity: 16, unit_price: 1080 },
      { product_name: "Daal Chana 1kg", quantity: 4, unit_price: 380 },
    ]);
  });
});

describe("second normal form", () => {
  it("stores each order's date and customer once, and each product's category once", async () => {
    expect(await number("select count(*)::int from staging.orders_2nf where org_id = 'demo'")).toBe(123);
    expect(await number("select count(*)::int from staging.products_2nf where org_id = 'demo'")).toBe(15);
    expect(await number("select count(*)::int from staging.order_items_2nf where org_id = 'demo'")).toBe(296);
  });

  it("gives one spelling to the product and the category that were typed two ways", async () => {
    expect(await number("select count(*)::int from staging.products_2nf where product_name = 'Cooking Oil 5 Ltr' or category = 'Beverages'")).toBe(0);
  });
});

describe("third normal form", () => {
  it("stores each customer once, with one city", async () => {
    expect(await number("select count(*)::int from customers where org_id = 'demo'")).toBe(12);
    const lahore = await sql("select city from customers where org_id = 'demo' and name = 'Lahore Traders'");
    // The newest order wins: they moved to Faisalabad in August 2026.
    expect(lahore).toEqual([{ city: "Faisalabad" }]);
  });

  it("loses no money on the way from the spreadsheet to the tidy tables", async () => {
    const firstForm = await number("select sum(quantity * unit_price)::float8 from staging.sales_1nf where org_id = 'demo'");
    const tidy = await number("select sum(quantity * unit_price)::float8 from order_items where org_id = 'demo'");

    expect(tidy).toBe(firstForm);
    expect(tidy).toBe(6406310);
  });

  it("keeps the price that was charged on each order, beside today's list price", async () => {
    const prices = await sql(
      `select distinct i.unit_price::float8 as charged, p.list_price::float8 as list_price
       from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = 'demo' and p.name = 'Cooking Oil 5L' order by charged`,
    );
    expect(prices).toEqual([
      { charged: 2900, list_price: 3150 },
      { charged: 3150, list_price: 3150 },
    ]);
  });

  it("numbers the customers in the order of their names, so the ids are the same on every database", async () => {
    const first = await sql("select customer_id, name from customers where org_id = 'demo' order by customer_id limit 2");
    expect(first).toEqual([
      { customer_id: 1, name: "Faisalabad Wholesale" },
      { customer_id: 2, name: "Gujranwala Grocers" },
    ]);
  });
});

describe("the rules the tables enforce", () => {
  const SALES_TABLES = "('categories', 'customers', 'products', 'orders', 'order_items')";

  it("puts the company first in every primary key", async () => {
    const keys = await sql(
      `select t.relname as "table", pg_get_constraintdef(con.oid) as rule
       from pg_constraint con join pg_class t on t.oid = con.conrelid
       where con.contype = 'p' and t.relname in ${SALES_TABLES} order by t.relname`,
    );
    expect(keys).toHaveLength(5);
    for (const key of keys) expect(String(key.rule), String(key.table)).toMatch(/^PRIMARY KEY \(org_id, /);
  });

  it("includes the company in every link between tables", async () => {
    const links = await sql(
      `select pg_get_constraintdef(con.oid) as rule
       from pg_constraint con join pg_class t on t.oid = con.conrelid
       where con.contype = 'f' and t.relname in ${SALES_TABLES}`,
    );
    expect(links).toHaveLength(4);
    for (const link of links) {
      expect(String(link.rule)).toMatch(/^FOREIGN KEY \(org_id, \w+\) REFERENCES \w+\(org_id, \w+\)$/);
    }
  });

  it("refuses an order that points at another company's customer", async () => {
    // Customer 6 exists, but in the company "demo".
    await expect(
      sql("insert into orders (org_id, order_no, customer_id, ordered_on) values ('another-company', 'SO-1', 6, '2026-11-28')"),
    ).rejects.toThrow(/foreign key constraint/);
  });

  it("refuses an order line for another company's product or order", async () => {
    await expect(
      sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ('another-company', 1, 1, 1, 100)"),
    ).rejects.toThrow(/foreign key constraint/);
  });

  it("refuses a quantity of zero, a negative price and an empty name", async () => {
    await expect(sql("update order_items set quantity = 0 where org_id = 'demo' and order_id = 1")).rejects.toThrow(/check constraint/);
    await expect(sql("update products set list_price = -1 where org_id = 'demo' and product_id = 1")).rejects.toThrow(/check constraint/);
    await expect(sql("update customers set name = '' where org_id = 'demo' and customer_id = 1")).rejects.toThrow(/check constraint/);
    await expect(sql("update customers set email = 'not-an-email' where org_id = 'demo' and customer_id = 1")).rejects.toThrow(/check constraint/);
  });

  it("refuses the same email twice in one company, and allows it in two companies", async () => {
    await sql("insert into customers (org_id, name, email, city) values ('rule-test-a', 'First Shop', 'same@shop.example', 'Karachi')");

    await expect(
      sql("insert into customers (org_id, name, email, city) values ('rule-test-a', 'Second Shop', 'same@shop.example', 'Lahore')"),
    ).rejects.toThrow(/unique constraint/);
    await expect(
      sql("insert into customers (org_id, name, email, city) values ('rule-test-b', 'Other Shop', 'same@shop.example', 'Lahore') returning name"),
    ).resolves.toEqual([{ name: "Other Shop" }]);
  });

  it("refuses the same product twice on one order", async () => {
    await expect(
      sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) select org_id, order_id, product_id, 1, 1 from order_items where org_id = 'demo' limit 1"),
    ).rejects.toThrow(/unique constraint|duplicate key/);
  });
});

describe("the database user the server connects as", () => {
  it("can read the sales tables and the flat spreadsheet", async () => {
    expect(await sqlAsReader("select count(*)::int as n from orders where org_id = 'demo'")).toEqual([{ n: 123 }]);
    expect(await sqlAsReader("select count(*)::int as n from staging.flat_sales where org_id = 'demo'")).toEqual([{ n: 293 }]);
  });

  it("cannot add, change or remove a single row", async () => {
    const attempts = [
      "insert into customers (org_id, name, email, city) values ('demo', 'Intruder', 'in@truder.example', 'Nowhere')",
      "update products set list_price = 1 where org_id = 'demo'",
      "delete from order_items where org_id = 'demo'",
      "truncate orders cascade",
      "drop table customers cascade",
      "create table public.loot (stolen text)",
    ];
    for (const attempt of attempts) {
      await expect(sqlAsReader(attempt), attempt).rejects.toThrow(/permission denied|must be owner/);
    }
    // And nothing changed.
    expect(await number("select count(*)::int from customers where org_id = 'demo'")).toBe(12);
  });

  it("cannot read the tables it was not given", async () => {
    await expect(sqlAsReader("select * from schema_migrations")).rejects.toThrow(/permission denied/);
    await expect(sqlAsReader("select * from staging.sales_1nf")).rejects.toThrow(/permission denied/);
  });
});

describe("copying the sample data into a company", () => {
  it("gives the company the same rows as the sample company", async () => {
    expect(await seedCompany("copy-test")).toBe("copied");

    for (const table of ["staging.flat_sales", "categories", "customers", "products", "orders", "order_items"]) {
      const sample = await number(`select count(*)::int from ${table} where org_id = 'demo'`);
      const copy = await number(`select count(*)::int from ${table} where org_id = 'copy-test'`);
      expect(copy, table).toBe(sample);
    }
  });

  it("does nothing the second time", async () => {
    await seedCompany("copy-twice");
    expect(await seedCompany("copy-twice")).toBe("already there");
    expect(await number("select count(*)::int from orders where org_id = 'copy-twice'")).toBe(123);
  });

  it("leaves the sample company exactly as it was", async () => {
    await seedCompany("copy-leaves-sample");
    expect(await number("select count(*)::int from orders where org_id = 'demo'")).toBe(123);
    expect(await number("select sum(quantity * unit_price)::float8 from order_items where org_id = 'demo'")).toBe(6406310);
  });
});
