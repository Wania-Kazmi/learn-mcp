// Two companies for the tests that prove one cannot reach the other.
//
// Each gets a copy of the sample data. One of them, "the rival", also gets a
// customer, a product and a very large order that nobody else has. Whatever
// the other company asks, none of that may ever come back.
//
// A copy has the same ids as the original. So a join that forgot the company
// would pair our rows with the rival's rows of the same id, and the result
// would look like ordinary data. To make that visible, every name of the
// rival's is marked "(rival)" and every quantity of the rival's is a thousand
// times ours. One row of the rival's in an answer of ours then shows at once.

import { env } from "cloudflare:workers";
import { type Browser, type Connection, connect, newUser } from "./connect";
import { seedCompany, sql } from "./sales-db";

export type User = Connection & { browser: Browser };

/** What only the rival company has. */
export const RIVAL_ONLY = /Only In Rival Traders|Gwadar|SO-9001|Secret Product|rivalonly|\(rival\)/i;

/** The revenue of the sample data. */
export const SAMPLE_REVENUE = 6_406_310;
/** The rival sells a thousand times as much of everything, plus one order of its own. */
export const RIVAL_SELLS_TIMES = 1000;
export const RIVAL_EXTRA_REVENUE = 5_000_000;
export const RIVAL_REVENUE = SAMPLE_REVENUE * RIVAL_SELLS_TIMES + RIVAL_EXTRA_REVENUE;

/** A new user whose company holds a copy of the sample data. */
export async function userWithSampleData(name: string): Promise<User> {
  const user = await newUser(name);
  await seedCompany(user.orgId);
  return user;
}

/**
 * Adds a new person to an existing company as a plain member, not an admin,
 * and connects them to it. `admin` is the name its admin signed up with.
 */
export async function memberOf(company: User, admin: string): Promise<Connection> {
  // Their own company's name must not contain the other one's: the company
  // picker in the tests chooses by a part of the name.
  const person = await newUser("A Colleague");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), company.orgId, person.userId, new Date().toISOString())
    .run();
  return connect(person.browser, { company: `${admin}'s company` });
}

export async function twoCompanies(): Promise<{ ours: User; rival: User }> {
  const [ours, rival] = await Promise.all([newUser("Our Admin"), newUser("Rival Admin")]);
  await seedCompany(ours.orgId);
  await seedCompany(rival.orgId);

  // The rival's copy: the same ids as ours, and nothing else the same.
  for (const table of ["categories", "customers", "products"]) {
    await sql(`update ${table} set name = name || ' (rival)' where org_id = $1`, [rival.orgId]);
  }
  await sql("update order_items set quantity = quantity * $2 where org_id = $1", [rival.orgId, RIVAL_SELLS_TIMES]);

  // The rival's own business. The owner of the database writes it, because
  // the server's database user may not add a customer or a product.
  await sql(
    "insert into customers (org_id, customer_id, name, email, city) values ($1, 9001, 'Only In Rival Traders', 'buyer@rivalonly.example', 'Gwadar')",
    [rival.orgId],
  );
  await sql(
    "insert into products (org_id, product_id, category_id, name, list_price) values ($1, 9001, 1, 'Secret Product', 5000)",
    [rival.orgId],
  );
  await sql(
    "insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, 9001, 'SO-9001', 9001, '2026-10-20')",
    [rival.orgId],
  );
  await sql(
    "insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, 9001, 9001, 1000, 5000)",
    [rival.orgId],
  );
  return { ours, rival };
}
