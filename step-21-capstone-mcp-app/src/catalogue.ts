// The catalogue: adding a product, or changing one.
//
// The three rules of stock.ts hold here too: $1 is the caller's company,
// every join also matches org_id, and results are text or numbers.
//
// A product is never deleted. One the company no longer stocks is switched
// off: its movements and its old orders still name it.
//
// A PRODUCT IS KNOWN BY ITS CODE. The code is the company's own short name
// for the product, as on a shelf label, and it never changes: the name, the
// cost and everything else may.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { Cell } from "./results";
import { type StockRow, oneAtATime, stockOfProduct } from "./stock";
import { findSupplier } from "./suppliers";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/** A category by its exact name, whatever the capitals. */
export const FIND_CATEGORY_SQL = `
  select c.category_id, c.name
  from categories c
  where c.org_id = $1 and lower(c.name) = lower($2::text)`;

/** Adds a category, numbered as the company's own next one. Safe under the company's lock. */
export const INSERT_CATEGORY_SQL = `
  insert into categories (org_id, category_id, name)
  select $1, coalesce(max(c.category_id), 0) + 1, $2::text
  from categories c
  where c.org_id = $1
  returning category_id, name`;

/** The company's categories, to show beside a new one: a category made by a slip of the pen is then seen at once. */
export const CATEGORIES_SQL = `
  select c.name
  from categories c
  where c.org_id = $1
  order by lower(c.name)
  limit 30`;

/** A product by its code, with what it costs now. */
export const PRODUCT_BY_CODE_SQL = `
  select p.product_id, p.sku, p.name, p.unit, p.unit_cost::float8 as unit_cost
  from products p
  where p.org_id = $1 and p.sku = upper($2::text)`;

/** A product by its exact name, whatever the capitals. */
export const PRODUCT_BY_NAME_SQL = `
  select p.product_id, p.sku, p.name
  from products p
  where p.org_id = $1 and lower(p.name) = lower($2::text)`;

/** The company's own next product number: one more than its highest. Safe under the company's lock. */
export const NEXT_PRODUCT_NUMBER_SQL = `
  select coalesce(max(p.product_id), 0) + 1 as next_number
  from products p
  where p.org_id = $1`;

/** $2 is the new product's number, $3 its fields as JSON text, and $4 who adds it. */
export const INSERT_PRODUCT_SQL = `
  insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, active, updated_by)
  values ($1, $2::int, $3::jsonb->>'sku', $3::jsonb->>'name', ($3::jsonb->>'category_id')::int, ($3::jsonb->>'supplier_id')::int, $3::jsonb->>'unit',
          ($3::jsonb->>'unit_cost')::numeric, ($3::jsonb->>'reorder_level')::int, ($3::jsonb->>'reorder_quantity')::int,
          coalesce(($3::jsonb->>'active')::boolean, true), $4::text)
  returning product_id`;

/** True, in SQL, when the changes in $3 hold a field. */
const sent = (field: string) => `($3::jsonb -> '${field}') is not null`;

/**
 * Changes the fields that were sent, and leaves the others as they are. $3
 * is the changes as JSON text. The code is not among them: it never changes.
 */
export const UPDATE_PRODUCT_SQL = `
  update products p
  set name             = case when ${sent("name")}             then $3::jsonb->>'name'                        else p.name end,
      category_id      = case when ${sent("category_id")}      then ($3::jsonb->>'category_id')::int          else p.category_id end,
      supplier_id      = case when ${sent("supplier_id")}      then ($3::jsonb->>'supplier_id')::int          else p.supplier_id end,
      unit             = case when ${sent("unit")}             then $3::jsonb->>'unit'                        else p.unit end,
      unit_cost        = case when ${sent("unit_cost")}        then ($3::jsonb->>'unit_cost')::numeric        else p.unit_cost end,
      reorder_level    = case when ${sent("reorder_level")}    then ($3::jsonb->>'reorder_level')::int        else p.reorder_level end,
      reorder_quantity = case when ${sent("reorder_quantity")} then ($3::jsonb->>'reorder_quantity')::int     else p.reorder_quantity end,
      active           = case when ${sent("active")}           then ($3::jsonb->>'active')::boolean           else p.active end,
      updated_by       = $4::text,
      updated_at       = now()
  where p.org_id = $1 and p.product_id = $2::int
  returning p.product_id`;

/** What save_product is asked to save. A field that is left out of a change stays as it is. */
export type ProductChanges = {
  /** With the code of a product the company has: that product is changed. With a new code, or none: a product is added. */
  sku?: string;
  name?: string;
  category?: string;
  supplier?: string;
  unit?: string;
  unit_cost?: number;
  reorder_level?: number;
  reorder_quantity?: number;
  active?: boolean;
};

/** The fields a new product must have. */
const NEEDED_FOR_A_NEW_PRODUCT = ["name", "category", "supplier", "unit", "unit_cost", "reorder_level", "reorder_quantity"] as const;

/**
 * Either the product as it is now, or the reason nothing was saved.
 * `newCategory` is the category that was made for it, if one was, with the
 * company's other categories: a category made by a slip of the pen is then
 * seen at once.
 */
export type ProductOutcome = { product: StockRow; added: boolean; newCategory: { name: string; others: string[] } | null } | { problem: string };

/** The company's own code for a product that was given none: P-0016 for product 16. */
const codeFor = (productNumber: number, tries: number): string => `P-${String(productNumber).padStart(4, "0")}${tries === 0 ? "" : `-${tries + 1}`}`;

/**
 * What a product costs now, by its code: what a manager is shown before a
 * cost changes (see save_product). Null when the company has no such product.
 */
export async function productCostNow(db: Database, orgId: string, sku: string): Promise<{ sku: string; name: string; unit: string; unitCost: number } | null> {
  const row = (await db(PRODUCT_BY_CODE_SQL, [orgId, sku])).rows[0];
  return row ? { sku: text(row.sku), name: text(row.name), unit: text(row.unit), unitCost: Number(row.unit_cost) } : null;
}

/**
 * Adds a product, or changes the one with that code. It must run inside a
 * write transaction (see forTenant).
 */
export async function saveProduct(db: Database, orgId: string, userId: string, changes: ProductChanges): Promise<ProductOutcome> {
  await oneAtATime(db, orgId);
  const existing = changes.sku === undefined ? undefined : (await db(PRODUCT_BY_CODE_SQL, [orgId, changes.sku])).rows[0];

  // A name must be free. The same name in other capitals is the same product, and may be saved.
  if (changes.name !== undefined) {
    const named = (await db(PRODUCT_BY_NAME_SQL, [orgId, changes.name])).rows[0];
    if (named && Number(named.product_id) !== Number(existing?.product_id)) {
      return {
        problem: existing
          ? `Another product is already named "${text(named.name)}" (code ${text(named.sku)}). Two products cannot share a name.`
          : `A product named "${text(named.name)}" is there already, with the code ${text(named.sku)}. To change it, send that code as sku. Two products cannot share a name.`,
      };
    }
  }

  if (!existing) {
    const missing = NEEDED_FOR_A_NEW_PRODUCT.filter((field) => changes[field] === undefined);
    if (missing.length > 0) {
      const what = changes.sku === undefined ? "To add a product" : `No product has the code ${changes.sku.toUpperCase()} yet. To add it`;
      return { problem: `${what}, also send: ${missing.join(", ")}. To change a product instead, send its code as sku: list_stock shows every product with its code.` };
    }
  } else if (Object.keys(changes).filter((field) => field !== "sku").length === 0) {
    return { problem: `Nothing to change: send at least one field of ${text(existing.name)} (${text(existing.sku)}) with its new value.` };
  }

  // The supplier must be one the company has, and still buys from.
  let supplierId: number | undefined;
  if (changes.supplier !== undefined) {
    const supplied = await findSupplier(db, orgId, changes.supplier);
    if ("problem" in supplied) return { problem: `${supplied.problem} A manager adds a supplier with save_supplier.` };
    if (!supplied.supplier.active) return { problem: `${supplied.supplier.name} is switched off: your company no longer buys from it. Switch it on again with save_supplier, or name another supplier.` };
    supplierId = supplied.supplier.supplierId;
  }

  // The category is found by its name, and made when the company has none of that name.
  let categoryId: number | undefined;
  let newCategory: { name: string; others: string[] } | null = null;
  if (changes.category !== undefined) {
    const found = (await db(FIND_CATEGORY_SQL, [orgId, changes.category])).rows[0];
    if (found) {
      categoryId = Number(found.category_id);
    } else {
      const others = (await db(CATEGORIES_SQL, [orgId])).rows.map((row) => text(row.name));
      const made = (await db(INSERT_CATEGORY_SQL, [orgId, changes.category])).rows[0];
      if (!made) throw new ServerFault("A category could not be made.");
      categoryId = Number(made.category_id);
      newCategory = { name: text(made.name), others };
    }
  }

  const { sku: _sku, category: _category, supplier: _supplier, ...plain } = changes;
  const fields = { ...plain, ...(categoryId === undefined ? {} : { category_id: categoryId }), ...(supplierId === undefined ? {} : { supplier_id: supplierId }) };

  let code: string;
  if (existing) {
    code = text(existing.sku);
    await db(UPDATE_PRODUCT_SQL, [orgId, Number(existing.product_id), JSON.stringify(fields), userId]);
  } else {
    const productNumber = Number((await db(NEXT_PRODUCT_NUMBER_SQL, [orgId])).rows[0]?.next_number);
    code = changes.sku?.toUpperCase() ?? "";
    // A product that was given no code gets the company's own: P-0016. Somebody may have used that very code
    // by hand, so the next free one is taken.
    for (let tries = 0; code === "" && tries < 5; tries++) {
      const candidate = codeFor(productNumber, tries);
      if (!(await db(PRODUCT_BY_CODE_SQL, [orgId, candidate])).rows[0]) code = candidate;
    }
    if (code === "") throw new ServerFault("No free code could be found for a new product.");
    await db(INSERT_PRODUCT_SQL, [orgId, productNumber, JSON.stringify({ ...fields, sku: code }), userId]);
  }

  const saved = await stockOfProduct(db, orgId, code);
  if (!saved || saved.sku !== code) throw new ServerFault("A product that was saved could not be read back.");
  return { product: saved, added: !existing, newCategory };
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const CATALOGUE_QUERIES = {
  FIND_CATEGORY_SQL,
  INSERT_CATEGORY_SQL,
  CATEGORIES_SQL,
  PRODUCT_BY_CODE_SQL,
  PRODUCT_BY_NAME_SQL,
  NEXT_PRODUCT_NUMBER_SQL,
  INSERT_PRODUCT_SQL,
  UPDATE_PRODUCT_SQL,
};
