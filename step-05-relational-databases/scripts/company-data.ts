// Copies the sample sales data from one company to another.
//
// The migrations load the sample data into a company called "demo". A real
// account belongs to a company of its own, which starts with no sales at all.
// Copying the demo rows gives that company something to ask questions about.

import type { MigrationDatabase } from "./migrations.ts";

/** The company that the migrations load the sample data into. */
export const DEMO_COMPANY = "demo";

/** A company id as Better Auth makes it: letters, digits, "_" and "-". */
export const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Copies every row of one company to another. It does nothing when the
 * target company already has sales data, so it is safe to run twice.
 *
 * The ids are copied as they are. That works because every key starts with
 * the company: customer 6 of "demo" and customer 6 of another company are
 * two different rows that never meet. The tables are filled in an order that
 * follows the links between them: a customer must exist before an order can
 * point at it.
 */
export async function copyCompany(
  db: MigrationDatabase,
  from: string,
  to: string,
): Promise<"copied" | "already there"> {
  const existing = await db.query("select 1 from customers where org_id = $1 limit 1", [to]);
  if (existing.rows.length > 0) return "already there";

  const copies = [
    `insert into staging.flat_sales
       (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, quantity, unit_price)
     select $2, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, quantity, unit_price
     from staging.flat_sales where org_id = $1`,
    `insert into categories (org_id, category_id, name)
     select $2, category_id, name from categories where org_id = $1`,
    `insert into customers (org_id, customer_id, name, email, city)
     select $2, customer_id, name, email, city from customers where org_id = $1`,
    `insert into products (org_id, product_id, category_id, name, list_price)
     select $2, product_id, category_id, name, list_price from products where org_id = $1`,
    `insert into orders (org_id, order_id, order_no, customer_id, ordered_on)
     select $2, order_id, order_no, customer_id, ordered_on from orders where org_id = $1`,
    `insert into order_items (org_id, order_id, product_id, quantity, unit_price)
     select $2, order_id, product_id, quantity, unit_price from order_items where org_id = $1`,
  ];

  // All six copies succeed together or not at all.
  await db.exec("begin");
  try {
    for (const sql of copies) await db.query(sql, [from, to]);
    await db.exec("commit");
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
  return "copied";
}
