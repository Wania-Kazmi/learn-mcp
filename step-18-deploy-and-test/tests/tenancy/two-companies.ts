// Two companies for the cross-tenant suite: Alpha on the shared tables, and
// Bravo, an enterprise company with a database of its own.
//
// Each holds a copy of the sample data, so their rows have the SAME ids.
// Bravo's copy is marked: every name ends in "(bravo)" and every quantity is
// a thousand times Alpha's. Bravo also has a customer, a product and a very
// large order that nobody else has.
//
// EACH HAS POLICIES OF ITS OWN, AND THEY DIFFER. Alpha has the "standard"
// sample policies (a discount of up to 15%), and Bravo the "strict" ones (up
// to 10%). Every rule of Alpha's ends in "(alphaonly rule)" and every rule of
// Bravo's in "(bravo)", so one rule in the wrong company's answer shows at once.
//
// EACH HAS A PLAYBOOK OF ITS OWN TOO, which the server serves as that
// company's skill. Every line of Alpha's ends in "(alphaonly playbook)" and
// every line of Bravo's in "(bravo)".
//
// A TRAP IN EACH DATABASE. Each company also has rows in the database it
// does NOT use: Bravo in the shared one (as left behind after a move), and
// Alpha in Bravo's own. Those rows are marked "(stale shared copy)" and
// "(wrong database)". They can only ever be seen if the router sends a
// company to the wrong database. No test may ever see one.

import { type Browser, type Connection, newUser } from "../../test/connect";
import { DEDICATED, moveToDedicated, prepareForSearch, seedCompany, sql } from "../../test/sales-db";
import type { DatabaseName } from "../../src/tenant";

export type User = Connection & { email: string; browser: Browser };

/** The revenue of the sample data, which is all of Alpha's. */
export const SAMPLE_REVENUE = 6_406_310;
/** Bravo sells a thousand times as much of everything, plus one order of its own. */
export const BRAVO_SELLS_TIMES = 1000;
export const BRAVO_EXTRA_REVENUE = 5_000_000;
export const BRAVO_REVENUE = SAMPLE_REVENUE * BRAVO_SELLS_TIMES + BRAVO_EXTRA_REVENUE;

/** What only Bravo has. None of it may ever reach Alpha. */
export const BRAVO_ONLY = /\(bravo\)|Only In Bravo Stores|Turbat|SO-9002|Bravo Secret|bravoonly/i;
/** What only Alpha has. None of it may ever reach Bravo. */
export const ALPHA_ONLY = /Only In Alpha Traders|Chitral|SO-9001|Alpha Secret|alphaonly/i;
/** Rows that sit in the database their company does not use. Nobody may ever see them. */
export const WRONG_DATABASE = /stale shared copy|wrong database/i;

/** Marks every name of a company's copy, and multiplies its quantities, in one database. */
async function mark(orgId: string, label: string, times: number, database?: DatabaseName): Promise<void> {
  for (const table of ["categories", "customers", "products"]) {
    await sql(`update ${table} set name = name || $2 where org_id = $1`, [orgId, ` (${label})`], database);
  }
  await sql("update order_items set quantity = quantity * $2 where org_id = $1", [orgId, times], database);
}

/**
 * Marks every rule and every document title of a company's policies, in one
 * database. The owner writes the note of what the embedding was made from
 * beside the new text, as the database insists (see migration 0013).
 */
export async function markPolicies(orgId: string, label: string, database?: DatabaseName): Promise<void> {
  await sql("update policy_passages set content = content || $2, embedded_of = md5(content || $2) where org_id = $1", [orgId, ` (${label})`], database);
  await sql("update policy_documents set title = title || $2 where org_id = $1", [orgId, ` (${label})`], database);
}

/** Gives a company a customer, a product and one order that nobody else has. */
async function ownBusiness(orgId: string, id: number, names: { customer: string; email: string; city: string; product: string }, total: number, database?: DatabaseName): Promise<void> {
  await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, $4, $5)", [orgId, id, names.customer, names.email, names.city], database);
  await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, $2, 1, $3, 5000)", [orgId, id, names.product], database);
  await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, $2, $3, $2, '2026-10-20')", [orgId, id, `SO-${id}`], database);
  await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $2, $3, 5000)", [orgId, id, total / 5000], database);
}

/**
 * Gives a company a playbook in one database, written by the owner of the
 * database as the operator would. Every line ends in the label.
 */
export async function setPlaybook(orgId: string, label: string, database?: DatabaseName): Promise<void> {
  const lines = (list: string[]) => JSON.stringify(list.map((line) => `${line} (${label})`));
  await sql(
    `insert into company_playbooks (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
     values ($1, array(select jsonb_array_elements_text($2::jsonb)), array(select jsonb_array_elements_text($3::jsonb)), array(select jsonb_array_elements_text($4::jsonb)), 'the-test')
     on conflict (org_id) do update set sales_targets = excluded.sales_targets, product_terms = excluded.product_terms, sign_off_steps = excluded.sign_off_steps, version = company_playbooks.version + 1`,
    [orgId, lines(["Monthly revenue of Rs 600,000", "Three new customers a month"]), lines(["Cooking Oil 5L by the carton only"]), lines(["The sales manager checks the review", "The owner signs it"])],
    database,
  );
}

export const ALPHA_OWN = { customer: "Only In Alpha Traders", email: "buyer@alphaonly.example", city: "Chitral", product: "Alpha Secret" };
export const BRAVO_OWN = { customer: "Only In Bravo Stores", email: "buyer@bravoonly.example", city: "Turbat", product: "Bravo Secret" };
/** What Alpha's own order adds to the sample data's revenue. */
export const ALPHA_EXTRA_REVENUE = 50_000;
export const ALPHA_REVENUE = SAMPLE_REVENUE + ALPHA_EXTRA_REVENUE;

export async function sharedAndDedicated(): Promise<{ alpha: User; bravo: User }> {
  const [alpha, bravo] = await Promise.all([newUser("Alpha Admin"), newUser("Bravo Admin")]);

  // Bravo is an enterprise company: the operator points it at its own database.
  await moveToDedicated(bravo.orgId);

  // Alpha, in the shared database.
  await seedCompany(alpha.orgId);
  await ownBusiness(alpha.orgId, 9001, ALPHA_OWN, ALPHA_EXTRA_REVENUE);

  // Bravo, in its own database.
  await seedCompany(bravo.orgId, DEDICATED);
  await mark(bravo.orgId, "bravo", BRAVO_SELLS_TIMES, DEDICATED);
  await ownBusiness(bravo.orgId, 9002, BRAVO_OWN, BRAVO_EXTRA_REVENUE, DEDICATED);

  // Each company's own policies, and an embedded catalogue, in its own database.
  await prepareForSearch(alpha.orgId, "standard");
  await markPolicies(alpha.orgId, "alphaonly rule");
  await prepareForSearch(bravo.orgId, "strict", DEDICATED);
  await markPolicies(bravo.orgId, "bravo", DEDICATED);

  // Each company's own playbook, in its own database.
  await setPlaybook(alpha.orgId, "alphaonly playbook");
  await setPlaybook(bravo.orgId, "bravo", DEDICATED);

  // The traps: each company's rows in the database it does not use. Each
  // trap holds the OTHER set of policies, so a wrong route would also give
  // the wrong discount limit.
  await seedCompany(bravo.orgId);
  await mark(bravo.orgId, "stale shared copy", 7);
  await prepareForSearch(bravo.orgId, "standard");
  await markPolicies(bravo.orgId, "stale shared copy");
  await seedCompany(alpha.orgId, DEDICATED);
  await mark(alpha.orgId, "wrong database", 7, DEDICATED);
  await prepareForSearch(alpha.orgId, "strict", DEDICATED);
  await markPolicies(alpha.orgId, "wrong database", DEDICATED);
  await setPlaybook(bravo.orgId, "stale shared copy");
  await setPlaybook(alpha.orgId, "wrong database", DEDICATED);

  return { alpha, bravo };
}
