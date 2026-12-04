// The stock: what a company has on hand and what is on its way, and how a
// product is found from what a person typed.
//
// The three rules of every query here:
//   1. $1 is the caller's company, and every table is filtered by it.
//   2. Every join also matches org_id, so a row can only meet rows of its own company.
//   3. Results are cast to text, whole numbers or plain numbers (see db.ts).
//
// NOTHING HERE IS STORED. How much is on hand is the sum of a product's
// movement lines. What is on order is what was ordered, less what has
// arrived. Both are worked out when they are asked for (see
// db/migrations/0002_inventory.sql), so they can never disagree with the
// rows they come from.

import type { Database } from "./db";
import type { Cell } from "./results";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/**
 * Makes everybody else who changes this company's stockroom wait until this
 * transaction ends. Every write to the stock, the orders and the catalogue
 * takes it first. Without it, two calls in the same moment would both read
 * "40 on hand" and both take 30, or both pick the same next number.
 * The lock belongs to the transaction and is released when it ends.
 */
export const ONE_AT_A_TIME_SQL = "select pg_advisory_xact_lock(hashtextextended('stock of ' || $1::text, 0))";

/** Takes the company's lock. Call it first in every transaction that writes to the stockroom. */
export async function oneAtATime(db: Database, orgId: string): Promise<void> {
  await db(ONE_AT_A_TIME_SQL, [orgId]);
}

/**
 * Three figures for the company in $1, as the first parts of a query ("with ..."):
 *
 *   arrived    for each product on each order, the units that deliveries brought.
 *   on_hand    for each product, the sum of its movement lines.
 *   on_order   for each product, what was ordered on every order that is not
 *              cancelled, less what has arrived on those orders. An order that
 *              still waits for a manager counts: somebody has asked for the goods.
 *
 * A product with no movement, or on no order, has no row in these: they are
 * read with a left join, and no row counts as 0.
 */
export const STOCK_FIGURES = `
  arrived as (
    select m.org_id, m.po_number, l.product_id, sum(l.quantity) as units
    from stock_movements m
    join stock_movement_lines l on l.org_id = m.org_id and l.movement_id = m.movement_id
    where m.org_id = $1 and m.kind = 'delivery'
    group by m.org_id, m.po_number, l.product_id
  ),
  on_hand as (
    select l.org_id, l.product_id, sum(l.quantity) as units
    from stock_movement_lines l
    where l.org_id = $1
    group by l.org_id, l.product_id
  ),
  on_order as (
    select l.org_id, l.product_id, sum(l.quantity - coalesce(a.units, 0)) as units
    from purchase_order_lines l
    join purchase_orders o on o.org_id = l.org_id and o.po_number = l.po_number
    left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
    where l.org_id = $1 and o.cancelled_at is null
    group by l.org_id, l.product_id
  )`;

// ---------------------------------------------------------------------------
// Listing the stock
// ---------------------------------------------------------------------------

/** What list_stock may be asked to narrow the list down to. */
export type StockFilters = {
  /** A part of a product's name or of its code. */
  search: string | null;
  /** A part of a category's name. */
  category: string | null;
  /** A part of a supplier's name. */
  supplier: string | null;
  /** Only products at or below their reorder level. */
  onlyLow: boolean;
  /** Also products that were switched off. */
  includeInactive: boolean;
};

/** Where a page starts: after this product. Null for the first page. */
export type AfterProduct = { name: string; productId: number } | null;

/**
 * The products a search matches. $2 is a part of the name or the code, $3 a
 * part of the category's name and $4 a part of the supplier's name; each is
 * skipped when null. $5 is 1 for "only low stock" and $6 is 1 for "switched-off
 * products too".
 *
 * position(a in b) finds one text inside another. Unlike LIKE, it has no
 * wildcard characters, so a "%" in what the model sends is just a "%".
 *
 * LOW means: still stocked (not switched off), and what is on hand is at or
 * below the product's reorder level.
 */
const MATCHING_PRODUCTS = `
      p.org_id = $1
  and ($2::text is null or position(lower($2::text) in lower(p.name)) > 0 or position(upper($2::text) in p.sku) > 0)
  and ($3::text is null or position(lower($3::text) in lower(c.name)) > 0)
  and ($4::text is null or position(lower($4::text) in lower(s.name)) > 0)
  and ($5::int = 0 or (p.active and coalesce(h.units, 0) <= p.reorder_level))
  and ($6::int = 1 or p.active)`;

const PRODUCTS_WITH_FIGURES = `
  from products p
  join categories c on c.org_id = p.org_id and c.category_id = p.category_id
  join suppliers s on s.org_id = p.org_id and s.supplier_id = p.supplier_id
  left join on_hand h on h.org_id = p.org_id and h.product_id = p.product_id
  left join on_order o on o.org_id = p.org_id and o.product_id = p.product_id`;

/** The columns of one product with its figures, as every tool here shows it. */
const STOCK_COLUMNS = `
         p.product_id                                           as product_id,
         p.sku                                                  as sku,
         p.name                                                 as name,
         c.name                                                 as category,
         s.name                                                 as supplier,
         p.unit                                                 as unit,
         coalesce(h.units, 0)::int                              as on_hand,
         coalesce(o.units, 0)::int                              as on_order,
         p.reorder_level                                        as reorder_level,
         p.reorder_quantity                                     as reorder_quantity,
         (p.active and coalesce(h.units, 0) <= p.reorder_level)::int as low,
         p.unit_cost::float8                                    as unit_cost,
         (coalesce(h.units, 0) * p.unit_cost)::float8           as value,
         p.active::int                                          as active`;

/**
 * One page of the company's products with their figures, by name. $7 and $8
 * are the name and the number of the last product on the page before, and $9
 * is how many to return.
 *
 * "(a, b) > (x, y)" compares two values in order, like sorting by two
 * columns. It is true for exactly the products that come after the given one
 * in the "order by" below, so each page starts where the last one ended.
 */
export const STOCK_PAGE_SQL = `
  with ${STOCK_FIGURES}
  select ${STOCK_COLUMNS}
  ${PRODUCTS_WITH_FIGURES}
  where ${MATCHING_PRODUCTS}
    and ($7::text is null or (lower(p.name), p.product_id) > (lower($7::text), $8::int))
  order by lower(p.name), p.product_id
  limit $9`;

/** Every product the search matches, added up: how many, their units, what they are worth, and how many are low. */
export const STOCK_MATCHING_SQL = `
  with ${STOCK_FIGURES}
  select count(*)::int                                                                        as products,
         coalesce(sum(coalesce(h.units, 0)), 0)::float8                                       as units,
         coalesce(sum(coalesce(h.units, 0) * p.unit_cost), 0)::float8                         as value,
         (count(*) filter (where p.active and coalesce(h.units, 0) <= p.reorder_level))::int  as low
  ${PRODUCTS_WITH_FIGURES}
  where ${MATCHING_PRODUCTS}`;

/** One product with its figures, as the tools return it. */
export type StockRow = {
  sku: string;
  name: string;
  category: string;
  supplier: string;
  unit: string;
  on_hand: number;
  on_order: number;
  reorder_level: number;
  reorder_quantity: number;
  /** True when it is still stocked and what is on hand is at or below its reorder level. */
  low: boolean;
  unit_cost: number;
  /** What is on hand, at the product's cost today. */
  value: number;
  active: boolean;
};

export type StockPage = {
  products: StockRow[];
  /** True when the search matches more products after this page. */
  more: boolean;
  /** Where the next page starts: after the last product of this one. */
  last: AfterProduct;
  matching: { products: number; units: number; value: number; low: number };
};

function stockRow(row: Record<string, Cell>): StockRow {
  return {
    sku: text(row.sku),
    name: text(row.name),
    category: text(row.category),
    supplier: text(row.supplier),
    unit: text(row.unit),
    on_hand: Number(row.on_hand),
    on_order: Number(row.on_order),
    reorder_level: Number(row.reorder_level),
    reorder_quantity: Number(row.reorder_quantity),
    low: Number(row.low) === 1,
    unit_cost: Number(row.unit_cost),
    value: Number(row.value),
    active: Number(row.active) === 1,
  };
}

/** Reads one page of a company's stock, and the totals of everything the search matches. */
export async function listStock(db: Database, orgId: string, filters: StockFilters, after: AfterProduct, limit: number): Promise<StockPage> {
  const search = [orgId, filters.search, filters.category, filters.supplier, filters.onlyLow ? 1 : 0, filters.includeInactive ? 1 : 0];

  // One more than was asked for. If it comes back, there is a next page.
  const page = await db(STOCK_PAGE_SQL, [...search, after?.name ?? null, after?.productId ?? null, limit + 1]);
  const totals = (await db(STOCK_MATCHING_SQL, search)).rows[0];
  const shown = page.rows.slice(0, limit);
  const lastRow = shown.at(-1);

  return {
    products: shown.map(stockRow),
    more: page.rows.length > limit,
    last: lastRow ? { name: text(lastRow.name), productId: Number(lastRow.product_id) } : null,
    matching: {
      products: Number(totals?.products ?? 0),
      units: Number(totals?.units ?? 0),
      value: Number(totals?.value ?? 0),
      low: Number(totals?.low ?? 0),
    },
  };
}

// ---------------------------------------------------------------------------
// One product
// ---------------------------------------------------------------------------

/**
 * One product with its figures, by its code or by its exact name, whatever
 * the capitals. A code that fits comes first: a name can be the same text as
 * another product's code, and then the code is what was meant.
 */
export const PRODUCT_SQL = `
  with ${STOCK_FIGURES}
  select ${STOCK_COLUMNS},
         s.lead_time_days as lead_time_days
  ${PRODUCTS_WITH_FIGURES}
  where p.org_id = $1 and (p.sku = upper($2::text) or lower(p.name) = lower($2::text))
  order by (p.sku = upper($2::text)) desc, p.product_id
  limit 1`;

/** The orders a product is still to come on: every order that is not cancelled and has units of it open. */
export const PRODUCT_OPEN_ORDERS_SQL = `
  with ${STOCK_FIGURES}
  select o.po_number                             as po_number,
         to_char(o.ordered_on, 'YYYY-MM-DD')     as ordered_on,
         (o.approved_at is null)::int            as waiting,
         l.quantity                              as ordered,
         coalesce(a.units, 0)::int               as arrived
  from purchase_order_lines l
  join purchase_orders o on o.org_id = l.org_id and o.po_number = l.po_number
  left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
  where l.org_id = $1 and l.product_id = $2::int and o.cancelled_at is null and l.quantity > coalesce(a.units, 0)
  order by o.po_number`;

/** The newest movements of one product: $2 is the product and $3 how many. */
export const PRODUCT_MOVEMENTS_SQL = `
  select m.movement_id                        as movement,
         to_char(m.moved_on, 'YYYY-MM-DD')    as moved_on,
         m.kind                               as kind,
         l.quantity                           as change,
         m.note                               as note,
         m.po_number                          as po_number
  from stock_movement_lines l
  join stock_movements m on m.org_id = l.org_id and m.movement_id = l.movement_id
  where l.org_id = $1 and l.product_id = $2::int
  order by m.moved_on desc, m.movement_id desc
  limit $3`;

/** Products whose name or code holds what was typed, for the hint when nothing fits exactly. */
export const SIMILAR_PRODUCTS_SQL = `
  select asked.text as asked, p.name as name, p.sku as sku
  from jsonb_array_elements_text($2::jsonb) as asked(text)
  join products p on p.org_id = $1 and (position(lower(asked.text) in lower(p.name)) > 0 or position(upper(asked.text) in p.sku) > 0)
  order by asked.text, p.name
  limit 15`;

export type ProductDetails = StockRow & {
  lead_time_days: number;
  open_orders: { po_number: number; ordered_on: string; waiting: boolean; ordered: number; arrived: number }[];
  recent_movements: { movement: number; moved_on: string; kind: string; change: number; note: string | null; po_number: number | null }[];
};

const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

/** The hint for what was typed and fits no product: the products whose name or code holds it. */
async function similarTo(db: Database, orgId: string, asked: string[]): Promise<string> {
  const similar = (await db(SIMILAR_PRODUCTS_SQL, [orgId, JSON.stringify(asked)])).rows;
  return asked
    .map((typed) => {
      const close = similar.filter((row) => row.asked === typed).map((row) => `${text(row.name)} (${text(row.sku)})`);
      return close.length > 0 ? `Products whose name or code contains "${typed}": ${close.join(", ")}.` : `No product's name or code contains "${typed}".`;
    })
    .join(" ");
}

/** One product with its figures, by its code or its exact name, or null when the company has no such product. */
export async function stockOfProduct(db: Database, orgId: string, asked: string): Promise<StockRow | null> {
  const found = (await db(PRODUCT_SQL, [orgId, asked])).rows[0];
  return found ? stockRow(found) : null;
}

/** How many of a product's newest movements get_product shows. */
export const RECENT_MOVEMENTS = 10;

/**
 * One product of the company, by its code or its exact name, with its
 * figures, the orders it is still to come on and its newest movements. Or
 * the reason it was not found, with the products that come close.
 *
 * "Not found" reads the same whether no company has such a product or
 * another company has: the query can only see the caller's own.
 */
export async function productDetails(db: Database, orgId: string, asked: string): Promise<{ product: ProductDetails } | { problem: string }> {
  const found = (await db(PRODUCT_SQL, [orgId, asked])).rows[0];
  if (!found) {
    return { problem: `No product has the code or the exact name "${asked}". ${await similarTo(db, orgId, [asked])} list_stock shows every product with its code.` };
  }
  const productId = Number(found.product_id);
  const orders = (await db(PRODUCT_OPEN_ORDERS_SQL, [orgId, productId])).rows;
  const movements = (await db(PRODUCT_MOVEMENTS_SQL, [orgId, productId, RECENT_MOVEMENTS])).rows;
  return {
    product: {
      ...stockRow(found),
      lead_time_days: Number(found.lead_time_days),
      open_orders: orders.map((row) => ({
        po_number: Number(row.po_number),
        ordered_on: text(row.ordered_on),
        waiting: Number(row.waiting) === 1,
        ordered: Number(row.ordered),
        arrived: Number(row.arrived),
      })),
      recent_movements: movements.map((row) => ({
        movement: Number(row.movement),
        moved_on: text(row.moved_on),
        kind: text(row.kind),
        change: Number(row.change),
        note: row.note === null || row.note === undefined ? null : text(row.note),
        po_number: row.po_number === null || row.po_number === undefined ? null : Number(row.po_number),
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Finding products from what was typed, for a tool that writes
// ---------------------------------------------------------------------------

/**
 * The products that fit a list of codes and names. $2 is the list of what
 * was typed, as JSON text. A product is found by its code or by its exact
 * name, whatever the capitals.
 */
export const FIND_PRODUCTS_SQL = `
  select p.product_id, p.sku, p.name, p.unit, p.unit_cost::float8 as unit_cost, p.supplier_id, s.name as supplier, p.reorder_level, p.active::int as active
  from products p
  join suppliers s on s.org_id = p.org_id and s.supplier_id = p.supplier_id
  where p.org_id = $1
    and (p.sku in (select upper(asked.text) from jsonb_array_elements_text($2::jsonb) as asked(text))
      or lower(p.name) in (select lower(asked.text) from jsonb_array_elements_text($2::jsonb) as asked(text)))
  order by p.product_id`;

/** How much of some products is on hand: $2 is the list of their numbers, as JSON text. */
export const ON_HAND_OF_SQL = `
  select p.product_id, coalesce(sum(l.quantity), 0)::int as on_hand
  from products p
  left join stock_movement_lines l on l.org_id = p.org_id and l.product_id = p.product_id
  where p.org_id = $1 and p.product_id in (select asked.id::int from jsonb_array_elements_text($2::jsonb) as asked(id))
  group by p.product_id`;

/** A product of the company, as a look-up found it. */
export type FoundProduct = { productId: number; sku: string; name: string; unit: string; unitCost: number; supplierId: number; supplier: string; reorderLevel: number; active: boolean };

/**
 * The company's products for a list of codes or exact names, in the order
 * they were asked for, or the reason one could not be picked. Nothing is
 * guessed: what was typed must be exactly one product's code or name.
 */
export async function findProducts(db: Database, orgId: string, asked: string[]): Promise<{ products: FoundProduct[] } | { problem: string }> {
  const rows = (await db(FIND_PRODUCTS_SQL, [orgId, JSON.stringify(asked)])).rows;
  const all: FoundProduct[] = rows.map((row) => ({
    productId: Number(row.product_id),
    sku: text(row.sku),
    name: text(row.name),
    unit: text(row.unit),
    unitCost: Number(row.unit_cost),
    supplierId: Number(row.supplier_id),
    supplier: text(row.supplier),
    reorderLevel: Number(row.reorder_level),
    active: Number(row.active) === 1,
  }));

  const products: FoundProduct[] = [];
  const missing: string[] = [];
  for (const typed of asked) {
    // A code that fits is what was meant, also when another product's name is the same text.
    const product = all.find((one) => one.sku === typed.toUpperCase()) ?? all.find((one) => one.name.toLowerCase() === typed.toLowerCase());
    if (product) products.push(product);
    else missing.push(typed);
  }
  if (missing.length > 0) {
    return {
      problem: `No product has the code or the exact name ${quoted(missing)}. Send each product's code, or its full name exactly. ${await similarTo(db, orgId, missing)} list_stock shows every product with its code.`,
    };
  }
  // Two things that were typed can turn out to be the same product, such as its code and its name.
  const repeated = products.find((product, at) => products.findIndex((other) => other.productId === product.productId) !== at);
  if (repeated) return { problem: `${repeated.name} (${repeated.sku}) is listed twice. Put each product once, with the whole quantity.` };
  return { products };
}

/** How much of each of some products is on hand, by the product's number. Read it after taking the company's lock. */
export async function onHandOf(db: Database, orgId: string, productIds: number[]): Promise<Map<number, number>> {
  const rows = (await db(ON_HAND_OF_SQL, [orgId, JSON.stringify(productIds)])).rows;
  return new Map(rows.map((row) => [Number(row.product_id), Number(row.on_hand)]));
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const STOCK_QUERIES = {
  ONE_AT_A_TIME_SQL,
  STOCK_PAGE_SQL,
  STOCK_MATCHING_SQL,
  PRODUCT_SQL,
  PRODUCT_OPEN_ORDERS_SQL,
  PRODUCT_MOVEMENTS_SQL,
  SIMILAR_PRODUCTS_SQL,
  FIND_PRODUCTS_SQL,
  ON_HAND_OF_SQL,
};
