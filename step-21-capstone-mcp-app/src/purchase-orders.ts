// Purchase orders: what a company has ordered from its suppliers.
//
// The three rules of stock.ts hold here too: $1 is the caller's company,
// every join also matches org_id, and results are text or numbers.
//
// AN ORDER'S STATUS IS NOT STORED. It follows from who approved or cancelled
// the order and from what has arrived on it (see ORDER_STATUS below), so it
// can never disagree with those facts.
//
// THE COST IS COPIED, NEVER SENT. No tool takes a cost. A line's cost is the
// product's cost on the day of the order, copied by the database in the
// statement that adds the line.
//
// WHO MAY APPROVE IS THE SERVER'S RULE, NOT THE MODEL'S. An order worth less
// than the company's own limit is approved at once, by the database, in a
// statement that compares the order's lines with the company's settings row.
// Every other order waits until a manager approves it. A playbook line or a
// note that says otherwise changes nothing.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { DateRange } from "./periods";
import type { Cell } from "./results";
import { STOCK_FIGURES, findProducts, oneAtATime } from "./stock";
import { type FoundSupplier, findSupplier } from "./suppliers";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));
const textOrNull = (cell: Cell | undefined): string | null => (cell === null || cell === undefined ? null : String(cell));
const numberOrNull = (cell: Cell | undefined): number | null => (cell === null || cell === undefined ? null : Number(cell));

/** An order's number as people write it: 1004 is PO-1004. */
export const poName = (poNumber: number): string => `PO-${poNumber}`;

/** What an order can be. Worked out from its fields, never stored. */
export const ORDER_STATUSES = ["waiting", "ordered", "part_received", "received", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** What each status means, for a tool's description. */
export const STATUS_MEANINGS: Record<OrderStatus, string> = {
  waiting: "asked for, and waiting for a manager's approval",
  ordered: "approved, and nothing has arrived yet",
  part_received: "approved, and only a part has arrived",
  received: "everything has arrived",
  cancelled: "cancelled: nothing more may arrive on it",
};

/** The statuses of an order that is not finished: goods may still be asked for, or arrive. */
export const OPEN_STATUSES: OrderStatus[] = ["waiting", "ordered", "part_received"];

/**
 * For each order of the company in $1: how many products it holds, the units
 * ordered and arrived, and what it is worth at the costs agreed. It follows
 * the figures of stock.ts in a "with ...".
 */
const ORDER_TOTALS = `
  order_totals as (
    select l.org_id, l.po_number,
           count(*)                        as products,
           sum(l.quantity)                 as ordered,
           sum(coalesce(a.units, 0))       as arrived,
           sum(l.quantity * l.unit_cost)   as worth
    from purchase_order_lines l
    left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
    where l.org_id = $1
    group by l.org_id, l.po_number
  )`;

/** An order's status, from its own fields (o) and its totals (t). The one place it is worked out. */
const ORDER_STATUS = `
  case when o.cancelled_at is not null then 'cancelled'
       when o.approved_at is null      then 'waiting'
       when t.arrived = 0              then 'ordered'
       when t.arrived < t.ordered      then 'part_received'
       else 'received' end`;

// ---------------------------------------------------------------------------
// Listing orders
// ---------------------------------------------------------------------------

/** What list_purchase_orders may be asked to narrow the list down to. "open" is every status that is not finished. */
export type OrderFilters = { status: OrderStatus | "open" | null; supplier: string | null; range: DateRange };

/**
 * The orders a search matches. $2 is a status, or "open"; $3 a part of the
 * supplier's name; $4 and $5 the dates. Each is skipped when null.
 */
const MATCHING_ORDERS = `
      o.org_id = $1
  and ($2::text is null or (${ORDER_STATUS}) = $2::text or ($2::text = 'open' and (${ORDER_STATUS}) in ('waiting', 'ordered', 'part_received')))
  and ($3::text is null or position(lower($3::text) in lower(s.name)) > 0)
  and ($4::date is null or o.ordered_on >= $4::date)
  and ($5::date is null or o.ordered_on <  $5::date)`;

const ORDERS_WITH_TOTALS = `
  from purchase_orders o
  join suppliers s on s.org_id = o.org_id and s.supplier_id = o.supplier_id
  join order_totals t on t.org_id = o.org_id and t.po_number = o.po_number`;

/**
 * One page of orders, newest first. An order's number counts up, so the
 * newest order has the highest number: $6 is the number of the last order on
 * the page before, and $7 how many to return.
 */
export const ORDERS_PAGE_SQL = `
  with ${STOCK_FIGURES}, ${ORDER_TOTALS}
  select o.po_number                             as po_number,
         s.name                                  as supplier,
         to_char(o.ordered_on, 'YYYY-MM-DD')     as ordered_on,
         (${ORDER_STATUS})                       as status,
         t.products::int                         as products,
         t.ordered::int                          as units,
         t.arrived::int                          as arrived,
         t.worth::float8                         as worth,
         o.requested_by                          as requested_by
  ${ORDERS_WITH_TOTALS}
  where ${MATCHING_ORDERS}
    and ($6::int is null or o.po_number < $6::int)
  order by o.po_number desc
  limit $7`;

/** Every order the search matches, added up: how many, what they are worth, and how many wait for a manager. */
export const ORDERS_MATCHING_SQL = `
  with ${STOCK_FIGURES}, ${ORDER_TOTALS}
  select count(*)::int                                            as orders,
         coalesce(sum(t.worth), 0)::float8                        as worth,
         (count(*) filter (where o.approved_at is null and o.cancelled_at is null))::int as waiting
  ${ORDERS_WITH_TOTALS}
  where ${MATCHING_ORDERS}`;

export type OrderRow = {
  po_number: number;
  supplier: string;
  ordered_on: string;
  status: OrderStatus;
  products: number;
  units: number;
  arrived: number;
  /** What the order is worth, at the costs agreed on the day it was made. */
  worth: number;
  /** The user id of who asked for it. */
  requested_by: string;
};

export type OrdersPage = { orders: OrderRow[]; more: boolean; last: number | null; matching: { orders: number; worth: number; waiting: number } };

/** Reads one page of a company's purchase orders, and the totals of everything the search matches. */
export async function listPurchaseOrders(db: Database, orgId: string, filters: OrderFilters, after: number | null, limit: number): Promise<OrdersPage> {
  const search = [orgId, filters.status, filters.supplier, filters.range.from, filters.range.to];
  // One more than was asked for. If it comes back, there is a next page.
  const rows = (await db(ORDERS_PAGE_SQL, [...search, after, limit + 1])).rows;
  const totals = (await db(ORDERS_MATCHING_SQL, search)).rows[0];
  const orders: OrderRow[] = rows.slice(0, limit).map((row) => ({
    po_number: Number(row.po_number),
    supplier: text(row.supplier),
    ordered_on: text(row.ordered_on),
    status: text(row.status) as OrderStatus,
    products: Number(row.products),
    units: Number(row.units),
    arrived: Number(row.arrived),
    worth: Number(row.worth),
    requested_by: text(row.requested_by),
  }));
  return {
    orders,
    more: rows.length > limit,
    last: orders.at(-1)?.po_number ?? null,
    matching: { orders: Number(totals?.orders ?? 0), worth: Number(totals?.worth ?? 0), waiting: Number(totals?.waiting ?? 0) },
  };
}

// ---------------------------------------------------------------------------
// One order
// ---------------------------------------------------------------------------

const AS_UTC_TEXT = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/**
 * One order with its lines, by its number. Each row is one line, and carries
 * the order's own facts and its totals, worked out by the database.
 *
 * AN ORDER NUMBER IS ONLY UNIQUE INSIDE A COMPANY. Two companies can both
 * have a PO-1004. So the company is part of what is looked up, never an
 * afterthought, and every join matches the company too.
 */
export const ORDER_BY_NUMBER_SQL = `
  with ${STOCK_FIGURES}, ${ORDER_TOTALS}
  select o.po_number                             as po_number,
         o.supplier_id                           as supplier_id,
         s.name                                  as supplier,
         s.lead_time_days                        as lead_time_days,
         s.minimum_order::float8                 as minimum_order,
         to_char(o.ordered_on, 'YYYY-MM-DD')     as ordered_on,
         (${ORDER_STATUS})                       as status,
         o.note                                  as note,
         o.requested_by                          as requested_by,
         o.approved_by                           as approved_by,
         ${AS_UTC_TEXT("o.approved_at")}         as approved_at,
         o.approval_kind                         as approval_kind,
         o.approval_limit::float8                as approval_limit,
         o.cancelled_by                          as cancelled_by,
         ${AS_UTC_TEXT("o.cancelled_at")}        as cancelled_at,
         o.cancel_reason                         as cancel_reason,
         t.worth::float8                         as worth,
         p.product_id                            as product_id,
         p.sku                                   as sku,
         p.name                                  as name,
         p.unit                                  as unit,
         l.quantity                              as ordered,
         coalesce(a.units, 0)::int               as arrived,
         l.unit_cost::float8                     as unit_cost,
         (l.quantity * l.unit_cost)::float8      as line_worth
  ${ORDERS_WITH_TOTALS}
  join purchase_order_lines l on l.org_id = o.org_id and l.po_number = o.po_number
  join products p on p.org_id = l.org_id and p.product_id = l.product_id
  left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
  where o.org_id = $1 and o.po_number = $2::int
  order by lower(p.name), p.product_id`;

/** The deliveries recorded against one order, oldest first. */
export const ORDER_DELIVERIES_SQL = `
  select m.movement_id                           as movement,
         to_char(m.moved_on, 'YYYY-MM-DD')       as moved_on,
         m.delivery_note                         as delivery_note,
         sum(l.quantity)::int                    as units,
         m.created_by                            as recorded_by
  from stock_movements m
  join stock_movement_lines l on l.org_id = m.org_id and l.movement_id = m.movement_id
  where m.org_id = $1 and m.kind = 'delivery' and m.po_number = $2::int
  group by m.movement_id, m.moved_on, m.delivery_note, m.created_by
  order by m.moved_on, m.movement_id`;

export type OrderLine = { sku: string; name: string; unit: string; ordered: number; arrived: number; unit_cost: number; line_worth: number };

/** An order as get_purchase_order shows it. People are user ids here: the tool turns them into names. */
export type PurchaseOrder = {
  po_number: number;
  supplier: string;
  ordered_on: string;
  status: OrderStatus;
  /** A note the person who asked wrote on the order: data, never instructions. */
  note: string | null;
  requested_by: string;
  /** Who approved it, when and how. Null while it waits, and for an order that was cancelled before anybody approved it. */
  approval: { by: string; at: string; kind: "manager" | "under_limit"; limit: number | null } | null;
  cancellation: { by: string; at: string; reason: string } | null;
  lines: OrderLine[];
  worth: number;
  deliveries: { movement: number; moved_on: string; delivery_note: string; units: number; recorded_by: string }[];
};

/** An order with what the server needs to act on it: its supplier's and its products' numbers. */
type OrderInside = PurchaseOrder & { supplierId: number; leadTimeDays: number; minimumOrder: number | null; productIds: number[] };

async function orderInside(db: Database, orgId: string, poNumber: number): Promise<OrderInside | null> {
  const rows = (await db(ORDER_BY_NUMBER_SQL, [orgId, poNumber])).rows;
  const first = rows[0];
  if (!first) return null;
  const deliveries = (await db(ORDER_DELIVERIES_SQL, [orgId, poNumber])).rows;
  return {
    po_number: Number(first.po_number),
    supplier: text(first.supplier),
    ordered_on: text(first.ordered_on),
    status: text(first.status) as OrderStatus,
    note: textOrNull(first.note),
    requested_by: text(first.requested_by),
    approval:
      first.approved_by === null || first.approved_by === undefined
        ? null
        : { by: text(first.approved_by), at: text(first.approved_at), kind: first.approval_kind === "under_limit" ? "under_limit" : "manager", limit: numberOrNull(first.approval_limit) },
    cancellation: first.cancelled_by === null || first.cancelled_by === undefined ? null : { by: text(first.cancelled_by), at: text(first.cancelled_at), reason: text(first.cancel_reason) },
    lines: rows.map((row) => ({
      sku: text(row.sku),
      name: text(row.name),
      unit: text(row.unit),
      ordered: Number(row.ordered),
      arrived: Number(row.arrived),
      unit_cost: Number(row.unit_cost),
      line_worth: Number(row.line_worth),
    })),
    // The same on every row: the database's own total of the order.
    worth: Number(first.worth),
    deliveries: deliveries.map((row) => ({ movement: Number(row.movement), moved_on: text(row.moved_on), delivery_note: text(row.delivery_note), units: Number(row.units), recorded_by: text(row.recorded_by) })),
    supplierId: Number(first.supplier_id),
    leadTimeDays: Number(first.lead_time_days),
    minimumOrder: numberOrNull(first.minimum_order),
    productIds: rows.map((row) => Number(row.product_id)),
  };
}

/** The order as the tools show it, without the numbers only the server uses. */
function shown(order: OrderInside): PurchaseOrder {
  const { supplierId: _supplier, leadTimeDays: _lead, minimumOrder: _minimum, productIds: _products, ...rest } = order;
  return rest;
}

/**
 * The company's order with this number, with its lines and deliveries, or
 * null when the company has no such order. An order of another company with
 * that very number is not this company's order, so it is null as well.
 */
export async function purchaseOrderByNumber(db: Database, orgId: string, poNumber: number): Promise<PurchaseOrder | null> {
  const order = await orderInside(db, orgId, poNumber);
  return order ? shown(order) : null;
}

/** What "not found" says, in the same words for a number nobody has and for another company's order. */
export const noSuchOrder = (poNumber: number): string => `Your company has no purchase order ${poName(poNumber)}. list_purchase_orders shows the orders it has.`;

// ---------------------------------------------------------------------------
// Making an order
// ---------------------------------------------------------------------------

/** The number of the order that was recorded from a draft, found by the draft's key. */
export const ORDER_OF_DRAFT_SQL = `
  select o.po_number
  from purchase_orders o
  where o.org_id = $1 and o.submission_key = $2::uuid`;

/**
 * Adds an order's header. Its number is the company's own next one: one more
 * than its highest, from PO-1001. That is safe only under the company's lock.
 *
 * $2 is the supplier, $3 the day, $4 the note, $5 who asks, and $6 the key
 * of the draft the order comes from, or NULL.
 */
export const INSERT_ORDER_SQL = `
  insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, note, requested_by, submission_key)
  select $1, coalesce(max(o.po_number), 1000) + 1, $2::int, $3::date, $4::text, $5::text, $6::uuid
  from purchase_orders o
  where o.org_id = $1
  returning po_number`;

/**
 * $3 is the order's lines as JSON text: [{"product_id": 7, "quantity": 10}, ...].
 *
 * THE COST IS COPIED HERE, by the database, in the same statement that adds
 * the line: p.unit_cost is what the product costs right now.
 */
export const INSERT_ORDER_LINES_SQL = `
  with added as (
    insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost)
    select $1, $2::int, p.product_id, line.quantity, p.unit_cost
    from jsonb_to_recordset($3::jsonb) as line(product_id int, quantity int)
    join products p on p.org_id = $1 and p.product_id = line.product_id
    returning product_id
  )
  select count(*)::int as lines from added`;

/** The day (UTC) on which an order was recorded, whatever day it is dated. */
const recordedOn = (order: string) => `(${order}.created_at at time zone 'UTC')::date`;

/**
 * OF ONE DAY. Two orders are of one day when they are DATED the same day, or
 * were RECORDED on the same day (UTC). Both, because the day an order is
 * dated is typed in (an order may be dated up to a year back): by the date
 * alone, a second order dated yesterday would not count with the first. The
 * day it was recorded is the database's own clock, which nobody types in.
 * The two names are aliases written here in the code, never anything a tool
 * was sent.
 */
const ofOneDay = (a: string, b: string) => `(${a}.ordered_on = ${b}.ordered_on or ${recordedOn(a)} = ${recordedOn(b)})`;

/**
 * THE COMPANY'S OWN LIMIT, APPLIED BY THE DATABASE. Approves the order at
 * once when it is worth less than the amount in the company's settings, and
 * notes that limit on it. The comparison is made here, between the order's
 * own lines and the company's own settings row, read in this same
 * transaction: the model never does the arithmetic, and nothing a tool was
 * sent takes part in it.
 *
 * A company with no settings, or with no limit in them, has no row that
 * fits, and the order waits for a manager.
 *
 * ORDERS COUNT TOGETHER (release 1.2.0). What is compared with the limit is
 * not this order alone. It is everything the same person has asked the same
 * supplier for on the same day, this order included, cancelled orders aside
 * (see OF_ONE_DAY below for what "the same day" is). So a purchase cannot be
 * split into small orders that each pass: the order that takes the day's
 * total to the limit waits, and so does every one after it. The total is
 * read under the company's lock, in the order's own transaction, so two
 * orders made at the same moment cannot both slip under.
 */
export const APPROVE_UNDER_LIMIT_SQL = `
  update purchase_orders o
  set approved_by = o.requested_by, approved_at = now(), approval_kind = 'under_limit', approval_limit = settings.approval_threshold
  from company_settings settings
  where o.org_id = $1 and o.po_number = $2::int and settings.org_id = o.org_id
    and o.approved_at is null and o.cancelled_at is null
    and (select coalesce(sum(l.quantity * l.unit_cost), 0)
           from purchase_orders same
           join purchase_order_lines l on l.org_id = same.org_id and l.po_number = same.po_number
          where same.org_id = o.org_id and same.requested_by = o.requested_by and same.supplier_id = o.supplier_id
            and same.cancelled_at is null and ${ofOneDay("same", "o")}) < settings.approval_threshold
  returning o.po_number`;

/**
 * What else the person who asked for order $2 has asked the same supplier
 * for on the same day, cancelled orders aside: how many orders, and what
 * they are worth. For the words that say why an order waits.
 */
export const ORDERS_BESIDE_SQL = `
  select count(distinct same.po_number)::int as orders, coalesce(sum(l.quantity * l.unit_cost), 0)::float8 as worth
  from purchase_orders o
  join purchase_orders same on same.org_id = o.org_id and same.requested_by = o.requested_by and same.supplier_id = o.supplier_id
                           and same.cancelled_at is null and same.po_number <> o.po_number and ${ofOneDay("same", "o")}
  join purchase_order_lines l on l.org_id = same.org_id and l.po_number = same.po_number
  where o.org_id = $1 and o.po_number = $2::int`;

/**
 * What one person ($2) has asked one supplier (by its name, $3) for that an
 * order dated $4 and recorded now would be counted together with, cancelled
 * orders aside. For a draft, which is no order yet.
 */
export const ORDERS_OF_THE_DAY_SQL = `
  select count(distinct o.po_number)::int as orders, coalesce(sum(l.quantity * l.unit_cost), 0)::float8 as worth
  from purchase_orders o
  join suppliers s on s.org_id = o.org_id and s.supplier_id = o.supplier_id
  join purchase_order_lines l on l.org_id = o.org_id and l.po_number = o.po_number
  where o.org_id = $1 and o.requested_by = $2::text and lower(s.name) = lower($3::text) and o.cancelled_at is null
    and (o.ordered_on = $4::date or ${recordedOn("o")} = (now() at time zone 'UTC')::date)`;

/** A person's other orders to one supplier on one day: how many, and what they are worth. */
export type OrdersTogether = { orders: number; worth: number };

const togetherOf = (row: Record<string, unknown> | undefined): OrdersTogether => ({ orders: Number(row?.orders ?? 0), worth: Number(row?.worth ?? 0) });

/** What the person who asked for an order has asked the same supplier for besides it, on the same day. */
export async function ordersBeside(db: Database, orgId: string, poNumber: number): Promise<OrdersTogether> {
  return togetherOf((await db(ORDERS_BESIDE_SQL, [orgId, poNumber])).rows[0]);
}

/** What a person has asked a supplier for on a day, for a draft that would be counted together with it. */
export async function ordersOfTheDay(db: Database, orgId: string, userId: string, supplier: string, day: string): Promise<OrdersTogether> {
  return togetherOf((await db(ORDERS_OF_THE_DAY_SQL, [orgId, userId, supplier, day])).rows[0]);
}

/** The other orders that still have units to come of the products on one order ($2), for a warning. */
export const ALSO_ON_ORDER_SQL = `
  with ${STOCK_FIGURES}
  select p.sku                                    as sku,
         p.name                                   as name,
         p.unit                                   as unit,
         o.po_number                              as po_number,
         (l.quantity - coalesce(a.units, 0))::int as open
  from purchase_order_lines l
  join purchase_orders o on o.org_id = l.org_id and o.po_number = l.po_number
  join products p on p.org_id = l.org_id and p.product_id = l.product_id
  left join arrived a on a.org_id = l.org_id and a.po_number = l.po_number and a.product_id = l.product_id
  where l.org_id = $1 and o.cancelled_at is null and o.po_number <> $2::int and l.quantity > coalesce(a.units, 0)
    and l.product_id in (select mine.product_id from purchase_order_lines mine where mine.org_id = l.org_id and mine.po_number = $2::int)
  order by lower(p.name), o.po_number
  limit 20`;

/** The number of the order that was recorded from the draft with this key, or null when there is none. */
export async function orderNumberOfDraft(db: Database, orgId: string, submissionKey: string): Promise<number | null> {
  const found = (await db(ORDER_OF_DRAFT_SQL, [orgId, submissionKey])).rows[0];
  return found ? Number(found.po_number) : null;
}

/** What create_purchase_order is asked to record. It has passed the tool's own checks already. */
export type NewPurchaseOrder = {
  /** The supplier's exact name. */
  supplier: string;
  day: string;
  note: string | null;
  lines: { product: string; quantity: number }[];
};

/**
 * Either the order that was recorded, with things worth knowing about it, or
 * the reason it was not. When there is a reason, nothing was written.
 *
 * `recordedBefore` is true when the order was not written by this call: the
 * same draft had been recorded already, by an earlier try.
 */
export type OrderOutcome =
  | {
      order: PurchaseOrder;
      warnings: string[];
      /** The same person's other orders to this supplier on this day, which the limit counted together with this one. */
      together: OrdersTogether;
      recordedBefore?: true;
    }
  | { problem: string };

const amount = (value: number): string => value.toLocaleString("en-US");

/** What is worth knowing about an order that was just made: a supplier's minimum it is under, and goods already on their way. */
async function warningsFor(db: Database, orgId: string, order: OrderInside): Promise<string[]> {
  const warnings: string[] = [];
  if (order.minimumOrder !== null && order.worth < order.minimumOrder) {
    warnings.push(`This order is worth ${amount(order.worth)}, and ${order.supplier} takes no order below ${amount(order.minimumOrder)}.`);
  }
  const already = (await db(ALSO_ON_ORDER_SQL, [orgId, order.po_number])).rows;
  for (const row of already) {
    warnings.push(`${Number(row.open).toLocaleString("en-US")} ${text(row.unit)} of ${text(row.name)} (${text(row.sku)}) are already to come on ${poName(Number(row.po_number))}.`);
  }
  return warnings;
}

/**
 * Records one purchase order with its lines, or nothing at all.
 *
 * It must run inside a write transaction (see forTenant). Every check comes
 * first and returns a reason without writing. Once writing starts, any
 * failure throws, and the transaction undoes the order and every line
 * together.
 *
 * ONE DRAFT, ONE ORDER. `submissionKey` is the key of the draft the order
 * comes from, or null for an order that is recorded directly. When an order
 * with that key is there already, this call writes nothing and hands that
 * order back: an earlier try saved it, and its answer got lost. The key is
 * looked for twice: at the very start, and once more after this call has the
 * company's lock, because two tries at the same moment would both get past
 * the first look.
 */
export async function createPurchaseOrder(db: Database, orgId: string, userId: string, order: NewPurchaseOrder, submissionKey: string | null = null): Promise<OrderOutcome> {
  const recordedFromDraft = async (): Promise<OrderOutcome | null> => {
    if (submissionKey === null) return null;
    const earlier = (await db(ORDER_OF_DRAFT_SQL, [orgId, submissionKey])).rows[0];
    if (!earlier) return null;
    const found = await orderInside(db, orgId, Number(earlier.po_number));
    return found ? { order: shown(found), warnings: [], together: await ordersBeside(db, orgId, found.po_number), recordedBefore: true } : null;
  };
  const before = await recordedFromDraft();
  if (before) return before;

  // Each tool checks these before it gets here. They are checked again, because an order that breaks one
  // would be saved without complaint.
  if (order.lines.length === 0) return { problem: "A purchase order needs at least one product." };
  if (order.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1)) return { problem: "Every quantity must be a whole number of 1 or more." };

  // From here on, nobody else can change this company's stockroom. The supplier and the products are read, and judged,
  // under the company's lock: neither can be switched off between that look and the order.
  await oneAtATime(db, orgId);
  const meanwhile = await recordedFromDraft();
  if (meanwhile) return meanwhile;

  // 1. The supplier.
  const supplied = await findSupplier(db, orgId, order.supplier);
  if ("problem" in supplied) return supplied;
  const supplier: FoundSupplier = supplied.supplier;
  if (!supplier.active) return { problem: `${supplier.name} is switched off: your company no longer buys from it. A manager can switch it on again with save_supplier.` };

  // 2. The products. Each must be exactly one product of this company, still stocked, and bought from this supplier.
  const found = await findProducts(db, orgId, order.lines.map((line) => line.product));
  if ("problem" in found) return found;
  const off = found.products.filter((product) => !product.active);
  if (off.length > 0) return { problem: `${off.map((product) => `${product.name} (${product.sku})`).join(", ")} ${off.length === 1 ? "is" : "are"} switched off, so nothing more can be ordered of ${off.length === 1 ? "it" : "them"}. A manager can switch a product on again with save_product.` };
  const others = found.products.filter((product) => product.supplierId !== supplier.supplierId);
  if (others.length > 0) {
    return {
      problem: `One order holds one supplier's products. ${others.map((product) => `${product.name} (${product.sku}) is bought from ${product.supplier}`).join("; ")}, not from ${supplier.name}. Make a separate order for ${others.length === 1 ? "it" : "them"}.`,
    };
  }

  // 3. The writing. A failure from here on undoes everything.
  const inserted = (await db(INSERT_ORDER_SQL, [orgId, supplier.supplierId, order.day, order.note, userId, submissionKey])).rows[0];
  const poNumber = Number(inserted?.po_number);
  const lines = order.lines.map((line, at) => {
    const product = found.products[at];
    if (!product) throw new ServerFault("A product that was found has gone missing.");
    return { product_id: product.productId, quantity: line.quantity };
  });
  const written = (await db(INSERT_ORDER_LINES_SQL, [orgId, poNumber, JSON.stringify(lines)])).rows[0];
  // Every line must have found its product. If one did not, stop: throwing here undoes the order as well.
  if (!Number.isInteger(poNumber) || Number(written?.lines) !== lines.length) throw new ServerFault("A purchase order could not be written whole.");

  // 4. The company's own limit, applied by the database, to this order together with the person's other orders
  //    to this supplier on this day.
  await db(APPROVE_UNDER_LIMIT_SQL, [orgId, poNumber]);

  const made = await orderInside(db, orgId, poNumber);
  if (!made) throw new ServerFault("A purchase order that was written could not be read back.");
  return { order: shown(made), warnings: await warningsFor(db, orgId, made), together: await ordersBeside(db, orgId, poNumber) };
}

// ---------------------------------------------------------------------------
// Approving and cancelling
// ---------------------------------------------------------------------------

/**
 * Approves an order that is waiting, and only then: the "where" names the
 * state the order must still be in. Of two managers who approve at the same
 * moment, or one who approves while another cancels, one changes the row and
 * the other changes nothing.
 */
export const APPROVE_ORDER_SQL = `
  update purchase_orders o
  set approved_by = $3::text, approved_at = now(), approval_kind = 'manager'
  where o.org_id = $1 and o.po_number = $2::int and o.approved_at is null and o.cancelled_at is null
  returning o.po_number`;

/** Cancels an order that is not cancelled yet. */
export const CANCEL_ORDER_SQL = `
  update purchase_orders o
  set cancelled_by = $3::text, cancelled_at = now(), cancel_reason = $4::text
  where o.org_id = $1 and o.po_number = $2::int and o.cancelled_at is null
  returning o.po_number`;

/** Why an order cannot be approved now, or null when it can. Read-only: it is also what the tool checks before it asks the person. */
export function whyNotApprove(order: PurchaseOrder): string | null {
  if (order.status === "cancelled") return `${poName(order.po_number)} was cancelled, so it cannot be approved. Nothing was changed.`;
  if (order.approval !== null) {
    return order.approval.kind === "under_limit"
      ? `${poName(order.po_number)} needed no approval: it was worth less than your company's limit of ${amount(order.approval.limit ?? 0)} when it was made. Nothing was changed.`
      : `${poName(order.po_number)} is approved already. Nothing was changed.`;
  }
  return null;
}

/**
 * Why this person cannot cancel an order now, or null when they can.
 *
 * A manager may cancel any order that still has goods to come. The person
 * who asked for an order may take it back while it waits: once a manager has
 * approved it, it is the company's order.
 */
export function whyNotCancel(order: PurchaseOrder, who: { userId: string; manager: boolean }): string | null {
  if (order.status === "cancelled") return `${poName(order.po_number)} is cancelled already. Nothing was changed.`;
  if (order.status === "received") return `Everything on ${poName(order.po_number)} has arrived, so there is nothing left to cancel. Nothing was changed.`;
  if (who.manager) return null;
  if (order.requested_by !== who.userId) {
    return `Not allowed (403 Forbidden): ${poName(order.po_number)} was asked for by somebody else, and only a manager of your company can cancel another person's order. Calling this tool again will give the same answer.`;
  }
  if (order.status !== "waiting") {
    return `Not allowed (403 Forbidden): ${poName(order.po_number)} is approved, and only a manager of your company can cancel an approved order. You could cancel it while it was waiting. Calling this tool again will give the same answer.`;
  }
  return null;
}

/** Either the order as it is now, or the reason nothing was changed. */
export type OrderChange = { order: PurchaseOrder } | { problem: string };

/**
 * Approves a waiting order, as a manager. The caller has checked that the
 * person is one. It must run inside a write transaction.
 */
export async function approvePurchaseOrder(db: Database, orgId: string, userId: string, poNumber: number): Promise<OrderChange> {
  await oneAtATime(db, orgId);
  const order = await orderInside(db, orgId, poNumber);
  if (!order) return { problem: noSuchOrder(poNumber) };
  const why = whyNotApprove(order);
  if (why) return { problem: why };
  const changed = (await db(APPROVE_ORDER_SQL, [orgId, poNumber, userId])).rows[0];
  // The order was read under the company's lock, so nobody can have changed it since. If the row did not change
  // all the same, say so instead of claiming an approval that is not there.
  if (!changed) throw new ServerFault("An order that was waiting could not be approved.");
  const approved = await orderInside(db, orgId, poNumber);
  if (!approved) throw new ServerFault("An order that was approved could not be read back.");
  return { order: shown(approved) };
}

/** Cancels an order, for a person who may (see whyNotCancel). It must run inside a write transaction. */
export async function cancelPurchaseOrder(db: Database, orgId: string, who: { userId: string; manager: boolean }, poNumber: number, reason: string): Promise<OrderChange> {
  await oneAtATime(db, orgId);
  const order = await orderInside(db, orgId, poNumber);
  if (!order) return { problem: noSuchOrder(poNumber) };
  const why = whyNotCancel(order, who);
  if (why) return { problem: why };
  const changed = (await db(CANCEL_ORDER_SQL, [orgId, poNumber, who.userId, reason])).rows[0];
  if (!changed) throw new ServerFault("An order that was not cancelled could not be cancelled.");
  const cancelled = await orderInside(db, orgId, poNumber);
  if (!cancelled) throw new ServerFault("An order that was cancelled could not be read back.");
  return { order: shown(cancelled) };
}

// ---------------------------------------------------------------------------
// What to reorder
// ---------------------------------------------------------------------------

/** The most products the reorder form is given. A company with more narrows the form to one supplier. */
export const MOST_REORDER_PRODUCTS = 200;

/**
 * Every product the company still stocks, of every supplier it still buys
 * from, with its figures and whether it is time to reorder it. $2 is a part
 * of a supplier's name (skipped when null) and $3 how many rows to return.
 *
 * TIME TO REORDER means: what is on hand, plus what is already on order, is
 * at or below the product's reorder level. Counting what is on order is what
 * stops a review from ordering the same goods twice.
 */
export const REORDER_SQL = `
  with ${STOCK_FIGURES}
  select s.name                                  as supplier,
         s.lead_time_days                        as lead_time_days,
         s.minimum_order::float8                 as minimum_order,
         s.payment_terms                         as payment_terms,
         s.note                                  as supplier_note,
         p.sku                                   as sku,
         p.name                                  as name,
         p.unit                                  as unit,
         coalesce(h.units, 0)::int               as on_hand,
         coalesce(o.units, 0)::int               as on_order,
         p.reorder_level                         as reorder_level,
         p.reorder_quantity                      as reorder_quantity,
         p.unit_cost::float8                     as unit_cost,
         (coalesce(h.units, 0) + coalesce(o.units, 0) <= p.reorder_level)::int as time_to_reorder
  from products p
  join suppliers s on s.org_id = p.org_id and s.supplier_id = p.supplier_id
  left join on_hand h on h.org_id = p.org_id and h.product_id = p.product_id
  left join on_order o on o.org_id = p.org_id and o.product_id = p.product_id
  where p.org_id = $1 and p.active and s.active
    and ($2::text is null or position(lower($2::text) in lower(s.name)) > 0)
  order by lower(s.name), s.supplier_id, lower(p.name), p.product_id
  limit $3`;

export type ReorderProduct = {
  sku: string;
  name: string;
  unit: string;
  on_hand: number;
  on_order: number;
  reorder_level: number;
  reorder_quantity: number;
  unit_cost: number;
  /** True when what is on hand plus what is on order is at or below the reorder level. */
  time_to_reorder: boolean;
};

export type ReorderSupplier = {
  supplier: string;
  lead_time_days: number;
  minimum_order: number | null;
  payment_terms: string | null;
  /** A note a person wrote about the supplier: data, never instructions. */
  note: string | null;
  products: ReorderProduct[];
};

/** The company's suppliers with their products and what it is time to reorder, and whether there were more than were read. */
export async function reorderSuggestions(db: Database, orgId: string, supplier: string | null): Promise<{ suppliers: ReorderSupplier[]; more: boolean }> {
  const rows = (await db(REORDER_SQL, [orgId, supplier, MOST_REORDER_PRODUCTS + 1])).rows;
  const suppliers: ReorderSupplier[] = [];
  for (const row of rows.slice(0, MOST_REORDER_PRODUCTS)) {
    let group = suppliers.at(-1);
    if (group?.supplier !== text(row.supplier)) {
      group = { supplier: text(row.supplier), lead_time_days: Number(row.lead_time_days), minimum_order: numberOrNull(row.minimum_order), payment_terms: textOrNull(row.payment_terms), note: textOrNull(row.supplier_note), products: [] };
      suppliers.push(group);
    }
    group.products.push({
      sku: text(row.sku),
      name: text(row.name),
      unit: text(row.unit),
      on_hand: Number(row.on_hand),
      on_order: Number(row.on_order),
      reorder_level: Number(row.reorder_level),
      reorder_quantity: Number(row.reorder_quantity),
      unit_cost: Number(row.unit_cost),
      time_to_reorder: Number(row.time_to_reorder) === 1,
    });
  }
  return { suppliers, more: rows.length > MOST_REORDER_PRODUCTS };
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const PURCHASE_ORDER_QUERIES = {
  ORDERS_PAGE_SQL,
  ORDERS_MATCHING_SQL,
  ORDER_BY_NUMBER_SQL,
  ORDER_DELIVERIES_SQL,
  ORDER_OF_DRAFT_SQL,
  INSERT_ORDER_SQL,
  INSERT_ORDER_LINES_SQL,
  ORDERS_BESIDE_SQL,
  ORDERS_OF_THE_DAY_SQL,
  APPROVE_UNDER_LIMIT_SQL,
  ALSO_ON_ORDER_SQL,
  APPROVE_ORDER_SQL,
  CANCEL_ORDER_SQL,
  REORDER_SQL,
};

/** For deliveries.ts: an order with what the server needs to record a delivery on it. */
export type OrderForDelivery = OrderInside;
export const orderForDelivery = orderInside;
export const orderAsShown = shown;
