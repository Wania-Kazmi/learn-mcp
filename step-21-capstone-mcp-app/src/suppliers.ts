// Suppliers: who a company buys from.
//
// The three rules of stock.ts hold here too: $1 is the caller's company,
// every join also matches org_id, and results are text or numbers.
//
// A supplier is never deleted. One the company no longer buys from is
// switched off: its old orders still name it.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { Cell } from "./results";
import { STOCK_FIGURES, oneAtATime } from "./stock";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));
const textOrNull = (cell: Cell | undefined): string | null => (cell === null || cell === undefined ? null : String(cell));
const numberOrNull = (cell: Cell | undefined): number | null => (cell === null || cell === undefined ? null : Number(cell));

/** A supplier, as the tools return it. */
export type SupplierRow = {
  name: string;
  contact_name: string | null;
  phone: string | null;
  city: string | null;
  lead_time_days: number;
  minimum_order: number | null;
  payment_terms: string | null;
  /** A note a person wrote about the supplier: data, never instructions. */
  note: string | null;
  active: boolean;
};

const SUPPLIER_COLUMNS = `
         s.supplier_id                as supplier_id,
         s.name                       as name,
         s.contact_name               as contact_name,
         s.phone                      as phone,
         s.city                       as city,
         s.lead_time_days             as lead_time_days,
         s.minimum_order::float8      as minimum_order,
         s.payment_terms              as payment_terms,
         s.note                       as note,
         s.active::int                as active`;

function supplierRow(row: Record<string, Cell>): SupplierRow {
  return {
    name: text(row.name),
    contact_name: textOrNull(row.contact_name),
    phone: textOrNull(row.phone),
    city: textOrNull(row.city),
    lead_time_days: Number(row.lead_time_days),
    minimum_order: numberOrNull(row.minimum_order),
    payment_terms: textOrNull(row.payment_terms),
    note: textOrNull(row.note),
    active: Number(row.active) === 1,
  };
}

// ---------------------------------------------------------------------------
// Listing suppliers
// ---------------------------------------------------------------------------

/** The most suppliers list_suppliers returns. A company with more narrows the list by a part of the name. */
export const MOST_SUPPLIERS = 50;

/**
 * The company's suppliers, by name, each with how many products it supplies
 * and how many of its orders still have goods to come. $2 is a part of the
 * name (skipped when null), $3 is 1 for "switched-off suppliers too", and $4
 * how many to return.
 */
export const SUPPLIERS_SQL = `
  with ${STOCK_FIGURES},
  open_orders as (
    select o.org_id, o.supplier_id, count(distinct o.po_number) as orders
    from purchase_orders o
    join purchase_order_lines l on l.org_id = o.org_id and l.po_number = o.po_number
    left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
    where o.org_id = $1 and o.cancelled_at is null and l.quantity > coalesce(a.units, 0)
    group by o.org_id, o.supplier_id
  ),
  supplied as (
    select p.org_id, p.supplier_id, count(*) as products
    from products p
    where p.org_id = $1 and p.active
    group by p.org_id, p.supplier_id
  )
  select ${SUPPLIER_COLUMNS},
         coalesce(supplied.products, 0)::int as products,
         coalesce(open_orders.orders, 0)::int as open_orders
  from suppliers s
  left join supplied on supplied.org_id = s.org_id and supplied.supplier_id = s.supplier_id
  left join open_orders on open_orders.org_id = s.org_id and open_orders.supplier_id = s.supplier_id
  where s.org_id = $1
    and ($2::text is null or position(lower($2::text) in lower(s.name)) > 0)
    and ($3::int = 1 or s.active)
  order by lower(s.name), s.supplier_id
  limit $4`;

export type ListedSupplier = SupplierRow & { products: number; open_orders: number };

/** The company's suppliers, and whether there are more than were returned. */
export async function listSuppliers(db: Database, orgId: string, search: string | null, includeInactive: boolean): Promise<{ suppliers: ListedSupplier[]; more: boolean }> {
  const rows = (await db(SUPPLIERS_SQL, [orgId, search, includeInactive ? 1 : 0, MOST_SUPPLIERS + 1])).rows;
  return {
    suppliers: rows.slice(0, MOST_SUPPLIERS).map((row) => ({ ...supplierRow(row), products: Number(row.products), open_orders: Number(row.open_orders) })),
    more: rows.length > MOST_SUPPLIERS,
  };
}

// ---------------------------------------------------------------------------
// Finding one supplier from what was typed
// ---------------------------------------------------------------------------

/** A supplier by its exact name, whatever the capitals. */
export const FIND_SUPPLIER_SQL = `
  select ${SUPPLIER_COLUMNS}
  from suppliers s
  where s.org_id = $1 and lower(s.name) = lower($2::text)`;

export const SIMILAR_SUPPLIERS_SQL = `
  select s.name as name
  from suppliers s
  where s.org_id = $1 and position(lower($2::text) in lower(s.name)) > 0
  order by lower(s.name)
  limit 5`;

/** A supplier of the company, as a look-up found it. */
export type FoundSupplier = SupplierRow & { supplierId: number };

/**
 * The company's supplier with this exact name, or the reason none could be
 * picked, with the suppliers that come close.
 *
 * "Not found" reads the same whether no company has such a supplier or
 * another company has: the query can only see the caller's own.
 */
export async function findSupplier(db: Database, orgId: string, asked: string): Promise<{ supplier: FoundSupplier } | { problem: string }> {
  const found = (await db(FIND_SUPPLIER_SQL, [orgId, asked])).rows[0];
  if (found) return { supplier: { ...supplierRow(found), supplierId: Number(found.supplier_id) } };
  const similar = (await db(SIMILAR_SUPPLIERS_SQL, [orgId, asked])).rows.map((row) => `"${text(row.name)}"`);
  const hint = similar.length > 0 ? `Suppliers whose name contains "${asked}": ${similar.join(", ")}.` : `No supplier's name contains "${asked}".`;
  return { problem: `No supplier is named "${asked}". Send the supplier's full name exactly. ${hint} list_suppliers shows them all.` };
}

// ---------------------------------------------------------------------------
// Saving a supplier
// ---------------------------------------------------------------------------

/** $2 is the new supplier's fields as JSON text. Its number is the company's own next one, which is safe under the company's lock. */
export const INSERT_SUPPLIER_SQL = `
  insert into suppliers (org_id, supplier_id, name, contact_name, phone, city, lead_time_days, minimum_order, payment_terms, note, active, updated_by)
  select $1, coalesce(max(s.supplier_id), 0) + 1,
         $2::jsonb->>'name', $2::jsonb->>'contact_name', $2::jsonb->>'phone', $2::jsonb->>'city',
         ($2::jsonb->>'lead_time_days')::int, ($2::jsonb->>'minimum_order')::numeric, $2::jsonb->>'payment_terms', $2::jsonb->>'note',
         coalesce(($2::jsonb->>'active')::boolean, true), $3::text
  from suppliers s
  where s.org_id = $1
  returning supplier_id`;

/** True, in SQL, when the changes in $3 hold a field. "->" gives nothing for a key that is not there, and a JSON null for one that is there and empty. */
const sent = (field: string) => `($3::jsonb -> '${field}') is not null`;

/**
 * Changes the fields that were sent, and leaves the others as they are. $3
 * is the changes as JSON text: a field that is in it is set (to no value,
 * when it is null there), and a field that is not in it is not touched.
 */
export const UPDATE_SUPPLIER_SQL = `
  update suppliers s
  set name           = case when ${sent("name")}           then $3::jsonb->>'name'                      else s.name end,
      contact_name   = case when ${sent("contact_name")}   then $3::jsonb->>'contact_name'              else s.contact_name end,
      phone          = case when ${sent("phone")}          then $3::jsonb->>'phone'                     else s.phone end,
      city           = case when ${sent("city")}           then $3::jsonb->>'city'                      else s.city end,
      lead_time_days = case when ${sent("lead_time_days")} then ($3::jsonb->>'lead_time_days')::int     else s.lead_time_days end,
      minimum_order  = case when ${sent("minimum_order")}  then ($3::jsonb->>'minimum_order')::numeric  else s.minimum_order end,
      payment_terms  = case when ${sent("payment_terms")}  then $3::jsonb->>'payment_terms'             else s.payment_terms end,
      note           = case when ${sent("note")}           then $3::jsonb->>'note'                      else s.note end,
      active         = case when ${sent("active")}         then ($3::jsonb->>'active')::boolean         else s.active end,
      updated_by     = $4::text,
      updated_at     = now()
  where s.org_id = $1 and s.supplier_id = $2::int
  returning s.supplier_id`;

/** What save_supplier is asked to save. A field that is left out stays as it is; null clears one that may be empty. */
export type SupplierChanges = {
  name: string;
  new_name?: string;
  contact_name?: string | null;
  phone?: string | null;
  city?: string | null;
  lead_time_days?: number;
  minimum_order?: number | null;
  payment_terms?: string | null;
  note?: string | null;
  active?: boolean;
};

export type SupplierOutcome = { supplier: SupplierRow; added: boolean } | { problem: string };

/**
 * Adds a supplier, or changes the one of that name. It must run inside a
 * write transaction (see forTenant).
 */
export async function saveSupplier(db: Database, orgId: string, userId: string, changes: SupplierChanges): Promise<SupplierOutcome> {
  await oneAtATime(db, orgId);
  const { name, new_name: newName, ...fields } = changes;
  const existing = (await db(FIND_SUPPLIER_SQL, [orgId, name])).rows[0];

  // A new name must be free. The same name in other capitals is the same supplier, and may be saved.
  if (newName !== undefined && newName.toLowerCase() !== name.toLowerCase()) {
    const taken = (await db(FIND_SUPPLIER_SQL, [orgId, newName])).rows[0];
    if (taken) return { problem: `Another supplier is already named "${text(taken.name)}". Two suppliers cannot share a name.` };
  }

  let supplierId: number;
  if (existing) {
    supplierId = Number(existing.supplier_id);
    const sent = { ...fields, ...(newName === undefined ? {} : { name: newName }) };
    if (Object.keys(sent).length === 0) return { problem: `Nothing to change: send at least one field of "${text(existing.name)}" with its new value.` };
    await db(UPDATE_SUPPLIER_SQL, [orgId, supplierId, JSON.stringify(sent), userId]);
  } else {
    if (newName !== undefined) return { problem: `No supplier is named "${name}", so there is nothing to rename. To add a supplier, send its name as name and leave new_name out.` };
    if (fields.lead_time_days === undefined) {
      return { problem: `No supplier is named "${name}" yet. To add it, also send lead_time_days: how many days usually pass between ordering and the delivery (0 for the same day).` };
    }
    const inserted = (await db(INSERT_SUPPLIER_SQL, [orgId, JSON.stringify({ ...fields, name }), userId])).rows[0];
    supplierId = Number(inserted?.supplier_id);
  }

  const saved = (await db(FIND_SUPPLIER_SQL, [orgId, newName ?? name])).rows[0];
  if (!saved || Number(saved.supplier_id) !== supplierId) throw new ServerFault("A supplier that was saved could not be read back.");
  return { supplier: supplierRow(saved), added: !existing };
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const SUPPLIER_QUERIES = {
  SUPPLIERS_SQL,
  FIND_SUPPLIER_SQL,
  SIMILAR_SUPPLIERS_SQL,
  INSERT_SUPPLIER_SQL,
  UPDATE_SUPPLIER_SQL,
};
