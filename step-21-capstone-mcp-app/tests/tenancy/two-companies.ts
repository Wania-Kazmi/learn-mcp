// Two companies for the cross-tenant suite, Alpha and Bravo, in the same
// tables.
//
// Each holds the sample distributor, so their rows have the SAME numbers:
// product 1, supplier 1, order 1001. Bravo's copy is marked: every name ends
// in "(bravo)" and every quantity is a thousand times Alpha's. Each also has
// a supplier, a product, a purchase order and a delivery that nobody else
// has.
//
// EACH HAS A PLAYBOOK OF ITS OWN TOO, which the server serves as that
// company's skill. Every line of Alpha's ends in "(alphaonly playbook)" and
// every line of Bravo's in "(bravo)".

import { markCompany, ownBusiness } from "../../test/companies";
import { type Browser, type Connection, newUser } from "../../test/connect";
import { DISTRIBUTOR } from "../../test/sample";
import { type SeedOptions, seedCompany, sql } from "../../test/sales-db";

export type User = Connection & { email: string; browser: Browser };

/** What the sample's stock is worth, which is all of Alpha's but its one own product. */
export const SAMPLE_VALUE = DISTRIBUTOR.value;
/** Bravo has a thousand times as much of everything, plus a product of its own. */
export const BRAVO_TIMES = 1000;
export const BRAVO_EXTRA_VALUE = 5_000_000;
export const BRAVO_VALUE = SAMPLE_VALUE * BRAVO_TIMES + BRAVO_EXTRA_VALUE;
/** What Alpha's own product adds to the sample's stock. */
export const ALPHA_EXTRA_VALUE = 50_000;
export const ALPHA_VALUE = SAMPLE_VALUE + ALPHA_EXTRA_VALUE;

/** What only Bravo has. None of it may ever reach Alpha. */
export const BRAVO_ONLY = /\(bravo\)|Only In Bravo Stores|Turbat|PO-9500|BRAVO-SECRET|Bravo Secret|bravoonly/i;
/** What only Alpha has. None of it may ever reach Bravo. */
export const ALPHA_ONLY = /Only In Alpha Traders|Chitral|PO-9001|ALPHA-SECRET|Alpha Secret|alphaonly/i;

export const ALPHA_OWN = { supplier: "Only In Alpha Traders", city: "Chitral", sku: "ALPHA-SECRET", product: "Alpha Secret", note: "An alphaonly note" };
export const BRAVO_OWN = { supplier: "Only In Bravo Stores", city: "Turbat", sku: "BRAVO-SECRET", product: "Bravo Secret", note: "A bravoonly note" };

/**
 * Gives a company a playbook, written by the owner of the database as the
 * operator would. Every line ends in the label.
 */
export async function setPlaybook(orgId: string, label: string): Promise<void> {
  const lines = (list: string[]) => JSON.stringify(list.map((line) => `${line} (${label})`));
  await sql(
    `insert into company_playbooks (org_id, reorder_rules, stock_terms, sign_off_steps, updated_by)
     values ($1, array(select jsonb_array_elements_text($2::jsonb)), array(select jsonb_array_elements_text($3::jsonb)), array(select jsonb_array_elements_text($4::jsonb)), 'the-test')
     on conflict (org_id) do update set reorder_rules = excluded.reorder_rules, stock_terms = excluded.stock_terms, sign_off_steps = excluded.sign_off_steps, version = company_playbooks.version + 1`,
    [orgId, lines(["Order rice on Mondays only", "Never more than one order a week for a supplier"]), lines(["A bag is one sealed sack"]), lines(["The store keeper checks the order", "The owner signs it"])],
  );
}

export async function alphaAndBravo(options: SeedOptions = {}): Promise<{ alpha: User; bravo: User }> {
  const [alpha, bravo] = await Promise.all([newUser("Alpha Admin"), newUser("Bravo Admin")]);

  // The sample comes with a playbook of its own. These two get theirs below, so the sample's is left out.
  await seedCompany(alpha.orgId, { manager: alpha.userId, playbook: false, ...options });
  await ownBusiness(alpha.orgId, 9001, ALPHA_OWN, ALPHA_EXTRA_VALUE / 5000);

  await seedCompany(bravo.orgId, { manager: bravo.userId, playbook: false, ...options });
  await markCompany(bravo.orgId, "bravo", BRAVO_TIMES);
  // Number 9500, not 9002: a company counts its own order numbers, so Alpha's next order after 9001 is PO-9002,
  // and that must not look like something of Bravo's.
  await ownBusiness(bravo.orgId, 9500, BRAVO_OWN, BRAVO_EXTRA_VALUE / 5000);

  // Each company's own playbook.
  await setPlaybook(alpha.orgId, "alphaonly playbook");
  await setPlaybook(bravo.orgId, "bravo");

  return { alpha, bravo };
}
