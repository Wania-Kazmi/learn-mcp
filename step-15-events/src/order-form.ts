// What the order form needs to show: the company's customers and products.
//
// Like every query in this project, each one names the company first, as $1,
// and runs inside forTenant, under row-level security. So a form can only
// ever list the customers and products of the company the caller connected as.

import type { Database } from "./db";

/** How many customers, and how many products, a form is given at most. */
export const MOST_CHOICES = 200;

/**
 * The company's customers by name. $2 is a part of a name, or null for all,
 * and $3 how many. The email is read because two customers may share a name,
 * and never an email: it is how the form says which one it means.
 */
export const FORM_CUSTOMERS_SQL = `
  select name, city, email
  from customers
  where org_id = $1 and ($2::text is null or position(lower($2::text) in lower(name)) > 0)
  order by name, customer_id
  limit $3`;

/** The company's products by name, each with its category and today's list price. */
export const FORM_PRODUCTS_SQL = `
  select p.name                as name,
         c.name                as category,
         p.list_price::float8  as list_price
  from products p
  join categories c on c.org_id = p.org_id and c.category_id = p.category_id
  where p.org_id = $1
  order by p.name, p.product_id
  limit $2`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const ORDER_FORM_QUERIES = { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL };

export type FormChoices = {
  customers: { name: string; city: string; email: string }[];
  products: { name: string; category: string; list_price: number }[];
  /** True when the company has more than were read. */
  moreCustomers: boolean;
  moreProducts: boolean;
};

/** The customers and products a form offers. One more than the limit is read, to know whether there are more. */
export async function formChoices(db: Database, orgId: string, customerLike: string | null): Promise<FormChoices> {
  const customers = (await db(FORM_CUSTOMERS_SQL, [orgId, customerLike, MOST_CHOICES + 1])).rows;
  const products = (await db(FORM_PRODUCTS_SQL, [orgId, MOST_CHOICES + 1])).rows;
  return {
    customers: customers.slice(0, MOST_CHOICES).map((row) => ({ name: String(row.name), city: String(row.city), email: String(row.email) })),
    products: products.slice(0, MOST_CHOICES).map((row) => ({ name: String(row.name), category: String(row.category), list_price: Number(row.list_price) })),
    moreCustomers: customers.length > MOST_CHOICES,
    moreProducts: products.length > MOST_CHOICES,
  };
}
