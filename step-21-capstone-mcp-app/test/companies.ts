// Companies for the tests, and two of them for the tests that prove one
// cannot reach the other.
//
// Each of the two gets the sample distributor (see test/sample.ts). One of
// them, "the rival", also gets a supplier, a product, a purchase order and a
// delivery that nobody else has. Whatever the other company asks, none of
// that may ever come back.
//
// A sample has the same numbers in every company: product 1, order 1001.
// So a join that forgot the company would pair our rows with the rival's
// rows of the same number, and the result would look like ordinary data. To
// make that visible, every name of the rival's is marked "(rival)" and every
// quantity of the rival's is a thousand times ours. One row of the rival's
// in an answer of ours then shows at once.

import { env } from "cloudflare:workers";
import { type Browser, type Connection, connect, newUser } from "./connect";
import { DISTRIBUTOR } from "./sample";
import { type SeedOptions, seedCompany, sql } from "./sales-db";

export type User = Connection & { browser: Browser };

/** What only the rival company has. */
export const RIVAL_ONLY = /Only In Rival Traders|Gwadar|RIVAL-SECRET|Secret Product|PO-9001|rivalonly|\(rival\)/i;

/** What the sample's stock is worth. */
export const SAMPLE_VALUE = DISTRIBUTOR.value;
/** The rival has a thousand times as much of everything, plus a product of its own. */
export const RIVAL_TIMES = 1000;
export const RIVAL_EXTRA_VALUE = 5_000_000;
export const RIVAL_VALUE = SAMPLE_VALUE * RIVAL_TIMES + RIVAL_EXTRA_VALUE;

/**
 * A new user whose company holds the sample distributor. The user is the
 * company's manager, and the sample's rows carry their id, so that the tools
 * show their name on them.
 */
export async function userWithSampleData(name: string, options: SeedOptions = {}): Promise<User> {
  const user = await newUser(name);
  await seedCompany(user.orgId, { manager: user.userId, ...options });
  return user;
}

/**
 * Adds a new person to an existing company as one of its staff, not a
 * manager, and connects them to it. `admin` is the name its manager signed
 * up with.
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

/**
 * Marks every name and note of a company's copy of the sample, and
 * multiplies its quantities. Written by the owner of the database, because
 * the server's user may change none of this.
 */
export async function markCompany(orgId: string, label: string, times: number): Promise<void> {
  for (const table of ["categories", "suppliers", "products"]) await sql(`update ${table} set name = name || ' (' || $2 || ')' where org_id = $1`, [orgId, label]);
  await sql("update suppliers set note = note || ' (' || $2 || ')' where org_id = $1 and note is not null", [orgId, label]);
  await sql("update purchase_orders set note = note || ' (' || $2 || ')' where org_id = $1 and note is not null", [orgId, label]);
  await sql("update purchase_orders set cancel_reason = cancel_reason || ' (' || $2 || ')' where org_id = $1 and cancel_reason is not null", [orgId, label]);
  await sql("update stock_movements set note = note || ' (' || $2 || ')' where org_id = $1 and note is not null", [orgId, label]);
  await sql("update stock_movement_lines set quantity = quantity * $2 where org_id = $1", [orgId, times]);
  await sql("update purchase_order_lines set quantity = quantity * $2 where org_id = $1", [orgId, times]);
  await sql("update products set reorder_level = least(reorder_level * $2, 1000000), reorder_quantity = least(reorder_quantity * $2, 1000000) where org_id = $1", [orgId, times]);
  // The sample's past alerts hold the stock and the level of their moment: a thousand times ours too.
  await sql("update stock_alerts set on_hand = least(on_hand * $2, 1000000), reorder_level = least(reorder_level * $2, 1000000) where org_id = $1", [orgId, times]);
}

/**
 * Gives a company a supplier, a product, a purchase order and a delivery
 * that nobody else has: all under the number `id`, with `units` of the
 * product on hand at 5,000 each.
 */
export async function ownBusiness(orgId: string, id: number, names: { supplier: string; city: string; sku: string; product: string; note: string }, units: number): Promise<void> {
  await sql("insert into suppliers (org_id, supplier_id, name, city, lead_time_days, note, updated_by) values ($1, $2, $3, $4, 3, $5, 'the-test')", [orgId, id, names.supplier, names.city, names.note]);
  await sql("insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, updated_by) values ($1, $2, $3, $4, 1, $2, 'crate', 5000, 1, 10, 'the-test')", [orgId, id, names.sku, names.product]);
  await sql("insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, note, requested_by, approved_by, approved_at, approval_kind) values ($1, $2, $2, '2026-10-20', $3, 'the-test', 'the-test', now(), 'manager')", [orgId, id, names.note]);
  await sql("insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost) values ($1, $2, $2, $3, 5000)", [orgId, id, units]);
  await sql("insert into stock_movements (org_id, movement_id, kind, moved_on, note, po_number, delivery_note, created_by) values ($1, $2, 'delivery', '2026-10-21', $3, $2, $4, 'the-test')", [orgId, id, names.note, `${names.sku}-NOTE`]);
  await sql("insert into stock_movement_lines (org_id, movement_id, product_id, quantity) values ($1, $2, $2, $3)", [orgId, id, units]);
}

export const RIVAL_OWN = { supplier: "Only In Rival Traders", city: "Gwadar", sku: "RIVAL-SECRET", product: "Secret Product", note: "A rivalonly note" };

export async function twoCompanies(options: SeedOptions = {}): Promise<{ ours: User; rival: User }> {
  const [ours, rival] = await Promise.all([newUser("Our Admin"), newUser("Rival Admin")]);
  await seedCompany(ours.orgId, { manager: ours.userId, ...options });
  await seedCompany(rival.orgId, { manager: rival.userId, ...options });

  // The rival's copy: the same numbers as ours, and nothing else the same.
  await markCompany(rival.orgId, "rival", RIVAL_TIMES);
  // The rival's own business: 1,000 crates of a product only it has, worth 5,000,000.
  await ownBusiness(rival.orgId, 9001, RIVAL_OWN, RIVAL_EXTRA_VALUE / 5000);
  return { ours, rival };
}
