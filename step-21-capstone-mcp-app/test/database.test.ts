// The database itself: the migrations, the three normal forms, the rules the
// tables enforce, and what the server's database user may do. Whether one
// company can reach another's rows is the subject of data-matrix.test.ts.
//
// These tests talk to the test database directly, in SQL, without the tools.

import { describe, expect, it } from "vitest";
import { migrateAgain, seedCompany, sql, sqlAsServer } from "./sales-db";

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
      "0006_orders_from_the_server.sql",
      "0007_server_role.sql",
      "0008_row_level_security.sql",
      "0009_order_number_length.sql",
      "0010_no_temporary_tables.sql",
      "0011_tenants.sql",
      "0012_company_settings.sql",
      "0013_policies_and_search_by_meaning.sql",
      "0014_vector_index.sql",
      "0015_company_playbooks.sql",
      "0016_order_submission_key.sql",
      "0017_order_imports.sql",
      "0018_import_row_times.sql",
      "0019_sales_reports.sql",
      "0020_report_periods.sql",
      "0021_company_events.sql",
      "0022_order_notes_and_audit_log.sql",
      "0023_billing.sql",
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

  it("gives the same ids every time the migrations run", async () => {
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

describe("what the tables need before the server may record orders", () => {
  it("leaves the orders from the spreadsheet without a name and a time", async () => {
    const imported = await sql("select count(*)::int as n from orders where org_id = 'demo' and (created_by is not null or created_at is not null)");
    expect(imported).toEqual([{ n: 0 }]);
  });

  it("refuses an order that says who recorded it but not when, or the other way round", async () => {
    await expect(sql("update orders set created_by = 'somebody' where org_id = 'demo' and order_id = 1")).rejects.toThrow(/check constraint/);
    await expect(sql("update orders set created_at = now() where org_id = 'demo' and order_id = 1")).rejects.toThrow(/check constraint/);
    await expect(sql("update orders set created_by = '', created_at = now() where org_id = 'demo' and order_id = 1")).rejects.toThrow(/check constraint/);
  });

  it("refuses a row with an empty company in every table", async () => {
    // Between two transactions the company setting reads as an empty text, so
    // a row whose company is empty would be visible to everybody.
    // Each attempt must be stopped by that table's own rule, by name. Another
    // rule, such as a link to a row that does not exist, would not be enough.
    const attempts: [table: string, statement: string][] = [
      ["categories", "insert into categories (org_id, name) values ('', 'Nobody')"],
      ["customers", "insert into customers (org_id, name, email, city) values ('', 'Nobody', 'no@body.example', 'Nowhere')"],
      ["products", "update products set org_id = '' where org_id = 'demo' and product_id = 1"],
      ["orders", "update orders set org_id = '' where org_id = 'demo' and order_id = 1"],
      ["order_items", "update order_items set org_id = '' where org_id = 'demo' and order_id = 1"],
    ];
    for (const [table, statement] of attempts) {
      await expect(sql(statement), table).rejects.toThrow(`violates check constraint "${table}_org_id_not_empty"`);
    }
    expect(await number("select count(*)::int from customers where org_id = ''")).toBe(0);
  });

  it("refuses an order number longer than the 64 characters a cursor can hold", async () => {
    const add = "insert into orders (org_id, order_no, customer_id, ordered_on) values ('demo', $1, 1, '2026-11-01')";
    // Counted in characters, whatever the script: 64 are fine and 65 are not.
    await expect(sql(add, ["آ".repeat(65)])).rejects.toThrow('violates check constraint "orders_order_no_length"');
    await expect(sql(add, ["X".repeat(65)])).rejects.toThrow('violates check constraint "orders_order_no_length"');
    // sqlAsServer undoes what it did, so the sample company keeps its 123 orders.
    await expect(
      sqlAsServer("demo", "insert into orders (org_id, order_no, customer_id, ordered_on, created_by, created_at) values ($1, $2, 1, '2026-11-01', 'a-user', now()) returning char_length(order_no) as length", ["demo", "آ".repeat(64)]),
    ).resolves.toEqual([{ length: 64 }]);
    expect(await number("select count(*)::int from orders where org_id = 'demo'")).toBe(123);
  });

  it("has an index in the order that list_orders pages in", async () => {
    const index = await sql("select indexdef from pg_indexes where indexname = 'orders_newest_first_idx'");
    expect(String(index[0]?.indexdef)).toContain("(org_id, ordered_on DESC, length(order_no) DESC, order_no DESC)");
  });
});

describe("the database user the server connects as", () => {
  it("was made with nothing but the rights written in the migration", async () => {
    const role = await sql(
      "select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication from pg_roles where rolname = 'stockroom_server'",
    );
    expect(role).toEqual([
      // It cannot even sign in until scripts/server-access.ts gives it a password.
      { rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false },
    ]);
  });

  it("replaces the read-only user of step 5, which is gone", async () => {
    expect(await sql("select 1 from pg_roles where rolname = 'stockroom_reader'")).toEqual([]);
  });

  it("reads the five sales tables for the company that is set", async () => {
    expect(await sqlAsServer("demo", "select count(*)::int as n from orders where org_id = $1", ["demo"])).toEqual([{ n: 123 }]);
    expect(await sqlAsServer("demo", "select count(*)::int as n from order_items where org_id = $1", ["demo"])).toEqual([{ n: 296 }]);
  });

  it("may add an order and its lines, and the database gives the order its id", async () => {
    // Everything sqlAsServer does is undone afterwards.
    const added = await sqlAsServer(
      "demo",
      `with new_order as (
         insert into orders (org_id, order_no, customer_id, ordered_on, created_by, created_at)
         values ($1, 'SO-TRIAL', 1, '2026-11-28', 'a-user', now())
         returning org_id, order_id
       )
       insert into order_items (org_id, order_id, product_id, quantity, unit_price)
       select org_id, order_id, 1, 2, 100 from new_order
       returning quantity`,
      ["demo"],
    );
    expect(added).toEqual([{ quantity: 2 }]);
    expect(await number("select count(*)::int from orders where order_no = 'SO-TRIAL'")).toBe(0);
  });

  it("cannot create a temporary table, which no policy would guard", async () => {
    await expect(sqlAsServer("demo", "create temporary table kept_for_later as select * from orders where org_id = $1", ["demo"])).rejects.toThrow(
      /permission denied to create temporary tables/,
    );
  });

  it("cannot add a customer, a product or a category: no tool does", async () => {
    const attempts = [
      "insert into customers (org_id, name, email, city) values ($1, 'Intruder', 'in@truder.example', 'Nowhere')",
      "insert into products (org_id, category_id, name, list_price) values ($1, 1, 'Intruder', 1)",
      "insert into categories (org_id, name) values ($1, 'Intruder')",
    ];
    for (const attempt of attempts) {
      await expect(sqlAsServer("demo", attempt, ["demo"]), attempt).rejects.toThrow(/permission denied/);
    }
    expect(await number("select count(*)::int from customers where org_id = 'demo'")).toBe(12);
  });
});

describe("copying the sample data into a company", () => {
  it("gives the company the same rows as the sample company", async () => {
    expect(await seedCompany("copy-test")).toBe("copied");

    for (const table of ["categories", "customers", "products", "orders", "order_items"]) {
      const sample = await number(`select count(*)::int from ${table} where org_id = 'demo'`);
      const copy = await number(`select count(*)::int from ${table} where org_id = 'copy-test'`);
      expect(copy, table).toBe(sample);
    }
  });

  it("leaves the spreadsheet behind: it is history, and the server cannot read it", async () => {
    await seedCompany("copy-without-sheet");
    expect(await number("select count(*)::int from staging.flat_sales where org_id = 'copy-without-sheet'")).toBe(0);
  });

  it("says so when there is nothing to copy, instead of copying nothing in silence", async () => {
    const { copyCompany } = await import("../scripts/company-data");
    const database = {
      exec: async () => undefined,
      // A database user who is held to row-level security and has no policy sees no rows at all.
      query: async () => ({ rows: [] }),
    };
    await expect(copyCompany(database, "demo", "somewhere")).rejects.toThrow(/No rows of company "demo" can be seen/);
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
