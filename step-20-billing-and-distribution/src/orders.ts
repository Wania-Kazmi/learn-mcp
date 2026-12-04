// Orders: paging through them, and recording a new one.
//
// The three rules of questions.ts hold here too:
//   1. $1 is the caller's company, and every table is filtered by it.
//   2. Every join also matches org_id, so a row can only meet rows of its own company.
//   3. Results are cast to text, whole numbers or plain numbers (see db.ts).

import type { Database } from "./db";
import { ServerFault } from "./failures";
import { type DateRange, addDays, asDay } from "./periods";
import type { Cell } from "./results";

// ---------------------------------------------------------------------------
// Paging through orders
// ---------------------------------------------------------------------------

/** What list_orders may be asked to narrow the list down to. */
export type OrderFilters = { range: DateRange; customer: string | null; product: string | null };

/** Where a page starts: after this order. Null for the first page. */
export type After = { day: string; orderNo: string } | null;

/**
 * The orders a search matches. $2 and $3 are the dates, $4 a part of the
 * customer's name and $5 a part of a product's name. Each is skipped when null.
 *
 * position(a in b) finds one text inside another. Unlike LIKE, it has no
 * wildcard characters, so a "%" in what the model sends is just a "%".
 */
const MATCHING_ORDERS = `
      o.org_id = $1
  and ($2::date is null or o.ordered_on >= $2::date)
  and ($3::date is null or o.ordered_on <  $3::date)
  and ($4::text is null or position(lower($4::text) in lower(cu.name)) > 0)
  and ($5::text is null or exists (
        select 1
        from order_items line
        join products p on p.org_id = line.org_id and p.product_id = line.product_id
        where line.org_id = o.org_id and line.order_id = o.order_id
          and position(lower($5::text) in lower(p.name)) > 0))`;

/**
 * One page, newest first. $6 and $7 are the date and the number of the last
 * order on the page before, and $8 is how many to return.
 *
 * "(a, b, c) < (x, y, z)" compares three values in order, like sorting by
 * three columns. It is true for exactly the orders that come after the given
 * one in the "order by" below, so each page starts where the last one ended.
 *
 * IT WORKS IN TWO STEPS. The first part, "page", picks the orders of this one
 * page and nothing else. It walks the index orders_newest_first_idx, which is
 * kept in the same order, and stops as soon as it has enough. Only then are
 * the lines of those few orders read and added up. Written as one step, the
 * database would add up the lines of every matching order before it could
 * pick a page.
 *
 * An order is listed when it has at least one line, which is also how the
 * totals below count.
 */
export const ORDERS_PAGE_SQL = `
  with page as (
    select o.org_id, o.order_id, o.order_no, o.ordered_on, cu.name as customer, cu.city as city
    from orders o
    join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
    where ${MATCHING_ORDERS}
      and exists (select 1 from order_items has where has.org_id = o.org_id and has.order_id = o.order_id)
      and ($6::date is null
           or (o.ordered_on, length(o.order_no), o.order_no) < ($6::date, length($7::text), $7::text))
    order by o.ordered_on desc, length(o.order_no) desc, o.order_no desc
    limit $8
  )
  select page.order_no                           as order_no,
         to_char(page.ordered_on, 'YYYY-MM-DD')  as ordered_on,
         page.customer                           as customer,
         page.city                               as city,
         count(*)::int                           as products,
         sum(i.quantity)::int                    as units,
         sum(i.quantity * i.unit_price)::float8  as total
  from page
  join order_items i on i.org_id = page.org_id and i.order_id = page.order_id
  group by page.org_id, page.order_id, page.order_no, page.ordered_on, page.customer, page.city
  order by page.ordered_on desc, length(page.order_no) desc, page.order_no desc`;

/**
 * Every order the search matches, added up. It gives the model the whole
 * picture without the whole list. Unlike the page, this does read every
 * matching order: that is what a total is.
 */
export const ORDERS_MATCHING_SQL = `
  select count(distinct o.order_id)::int                      as orders,
         coalesce(sum(i.quantity * i.unit_price), 0)::float8  as revenue,
         to_char(min(o.ordered_on), 'YYYY-MM-DD')             as first_order_on,
         to_char(max(o.ordered_on), 'YYYY-MM-DD')             as last_order_on
  from orders o
  join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
  where ${MATCHING_ORDERS}`;

export type OrderRow = {
  order_no: string;
  ordered_on: string;
  customer: string;
  city: string;
  products: number;
  units: number;
  total: number;
};

export type OrdersPage = {
  orders: OrderRow[];
  /** True when the search matches more orders after this page. */
  more: boolean;
  matching: { orders: number; revenue: number; firstOrderOn: string | null; lastOrderOn: string | null };
};

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/** Reads one page of a company's orders, and the totals of everything the search matches. */
export async function listOrders(
  db: Database,
  orgId: string,
  filters: OrderFilters,
  after: After,
  limit: number,
): Promise<OrdersPage> {
  const search = [orgId, filters.range.from, filters.range.to, filters.customer, filters.product];

  // One more than was asked for. If it comes back, there is a next page.
  const page = await db(ORDERS_PAGE_SQL, [...search, after?.day ?? null, after?.orderNo ?? null, limit + 1]);
  const totals = (await db(ORDERS_MATCHING_SQL, search)).rows[0];

  return {
    orders: page.rows.slice(0, limit).map((row) => ({
      order_no: text(row.order_no),
      ordered_on: text(row.ordered_on),
      customer: text(row.customer),
      city: text(row.city),
      products: Number(row.products),
      units: Number(row.units),
      total: Number(row.total),
    })),
    more: page.rows.length > limit,
    matching: {
      orders: Number(totals?.orders ?? 0),
      revenue: Number(totals?.revenue ?? 0),
      firstOrderOn: totals?.first_order_on ? text(totals.first_order_on) : null,
      lastOrderOn: totals?.last_order_on ? text(totals.last_order_on) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Recording an order
// ---------------------------------------------------------------------------

/** A customer by their exact name or by their email, whatever the capitals. */
const FIND_CUSTOMER_SQL = `
  select customer_id, name, email, city
  from customers
  where org_id = $1 and (lower(name) = lower($2::text) or lower(email) = lower($2::text))
  order by name, email
  limit 6`;

const SIMILAR_CUSTOMERS_SQL = `
  select name
  from customers
  where org_id = $1 and position(lower($2::text) in lower(name)) > 0
  order by name
  limit 5`;

/** $2 is the list of product names that were asked for, as JSON text. */
const FIND_PRODUCTS_SQL = `
  select p.product_id, p.name, p.list_price::float8 as list_price
  from products p
  where p.org_id = $1
    and lower(p.name) in (select lower(asked.name) from jsonb_array_elements_text($2::jsonb) as asked(name))
  order by p.name`;

const SIMILAR_PRODUCTS_SQL = `
  select asked.name as asked, p.name as similar
  from jsonb_array_elements_text($2::jsonb) as asked(name)
  join products p on p.org_id = $1 and position(lower(asked.name) in lower(p.name)) > 0
  order by asked.name, p.name
  limit 15`;

/**
 * Makes everybody else who records an order for this company wait until this
 * transaction ends. Without it, two orders recorded in the same moment would
 * both read "the last number is SO-1123" and both try to be SO-1124.
 * The lock belongs to the transaction and is released when it ends.
 */
const ONE_AT_A_TIME_SQL = "select pg_advisory_xact_lock(hashtextextended('order numbers of ' || $1::text, 0))";

/** The next free order number of this company: one more than its highest "SO-" number. */
const NEXT_NUMBER_SQL = `
  select coalesce(max(substring(order_no from '^SO-([0-9]{1,9})$')::int), 1000) + 1 as next_number
  from orders
  where org_id = $1`;

/**
 * $6 is the key of the draft the order is recorded from, or NULL for an order
 * that is recorded directly (see migration 0016).
 */
const INSERT_ORDER_SQL = `
  insert into orders (org_id, order_no, customer_id, ordered_on, created_by, created_at, submission_key, note)
  values ($1, $2, $3, $4::date, $5, now(), $6, $7)
  returning order_id`;

/** The number of the order that was recorded from a draft, found by the draft's key. */
const ORDER_OF_SUBMISSION_SQL = `
  select order_no
  from orders
  where org_id = $1 and submission_key = $2`;

/**
 * $3 is the order's lines as JSON text: [{"product_id": 7, "quantity": 10}, ...].
 *
 * THE PRICE IS COPIED HERE, by the database, in the same statement that adds
 * the line: p.list_price is what the product costs right now. Nobody sends a
 * price, so nobody can send a wrong one, and next month's price change will
 * not touch this order (see migration 0004).
 *
 * THE TOTALS ARE WORKED OUT HERE TOO. Postgres multiplies and adds prices as
 * exact decimal numbers. In JavaScript, 10.10 times 3 is 30.299999999999997.
 *
 * AND SO IS THE COMPANY'S OWN RULE. Each company may set an amount above
 * which an order counts as a large sale (see settings.ts). The comparison is
 * made here, by the database, against that company's own row, read in this
 * same transaction. The model never does the arithmetic, and one company's
 * threshold can never meet another company's order: row-level security shows
 * the server one company's settings only. A company with no settings has no
 * threshold, and the answer is "no value", not a guess.
 */
const INSERT_LINES_SQL = `
  with added as (
    insert into order_items (org_id, order_id, product_id, quantity, unit_price)
    select $1, $2::int, p.product_id, line.quantity, p.list_price
    from jsonb_to_recordset($3::jsonb) as line(product_id int, quantity int)
    join products p on p.org_id = $1 and p.product_id = line.product_id
    returning product_id, quantity, unit_price
  )
  select added.product_id,
         added.quantity,
         added.unit_price::float8                                             as unit_price,
         (added.quantity * added.unit_price)::float8                          as line_total,
         (sum(added.quantity * added.unit_price) over ())::float8             as order_total,
         s.sales_threshold::float8                                            as sales_threshold,
         ((sum(added.quantity * added.unit_price) over ()) > s.sales_threshold)::int as over_threshold
  from added
  left join company_settings s on s.org_id = $1`;

/**
 * One order with its lines, found by its number. Each row is one line, and
 * carries the order's own facts and its total, worked out by the database.
 *
 * AN ORDER NUMBER IS ONLY UNIQUE INSIDE A COMPANY. Two companies can both
 * have an SO-1042. So the company is part of what is looked up, never an
 * afterthought: "where o.org_id = $1 and o.order_no = $2" is the very index
 * that keeps a number unique in a company. And every join matches the
 * company too, so an order can only meet its own customer and products.
 */
export const ORDER_BY_NUMBER_SQL = `
  select o.order_no,
         to_char(o.ordered_on, 'YYYY-MM-DD')              as ordered_on,
         cu.name                                          as customer,
         cu.city                                          as city,
         p.name                                           as product,
         i.quantity                                       as quantity,
         i.unit_price::float8                             as unit_price,
         (i.quantity * i.unit_price)::float8              as line_total,
         (sum(i.quantity * i.unit_price) over ())::float8 as order_total,
         o.note                                           as note
  from orders o
  join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
  join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
  join products p    on p.org_id = i.org_id and p.product_id = i.product_id
  where o.org_id = $1 and o.order_no = $2
  order by p.name, i.product_id`;

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const ORDER_QUERIES = {
  ORDERS_PAGE_SQL,
  ORDERS_MATCHING_SQL,
  ORDER_BY_NUMBER_SQL,
  FIND_CUSTOMER_SQL,
  SIMILAR_CUSTOMERS_SQL,
  FIND_PRODUCTS_SQL,
  SIMILAR_PRODUCTS_SQL,
  ONE_AT_A_TIME_SQL,
  NEXT_NUMBER_SQL,
  INSERT_ORDER_SQL,
  ORDER_OF_SUBMISSION_SQL,
  INSERT_LINES_SQL,
};

/** What create_order is asked to record. It has passed the tool's own checks already. */
export type NewOrder = {
  customer: string;
  items: { product: string; quantity: number }[];
  orderedOn: string;
  /** A short note a person wrote on the order (step 16): data, never instructions. */
  note?: string;
};

export type RecordedOrder = {
  order_no: string;
  ordered_on: string;
  customer: string;
  city: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  /** The note a person wrote on the order (step 16). Present only when it has one. */
  note?: string;
  /**
   * True when the order is worth more than the company's own threshold for a
   * large sale. Null when the company has not set one.
   */
  largeSale: boolean | null;
  /** That threshold, or null when the company has not set one. */
  salesThreshold: number | null;
};

/** An order as get_order shows it: the order and its lines. */
export type OrderWithLines = Omit<RecordedOrder, "largeSale" | "salesThreshold">;

/**
 * The company's order with this number, with its lines, or null when the
 * company has no such order. An order of another company with that very
 * number is not this company's order, so it is null as well.
 */
export async function orderByNumber(db: Database, orgId: string, orderNo: string): Promise<OrderWithLines | null> {
  const { rows } = await db(ORDER_BY_NUMBER_SQL, [orgId, orderNo]);
  const first = rows[0];
  if (!first) return null;
  return {
    order_no: String(first.order_no),
    ordered_on: String(first.ordered_on),
    customer: String(first.customer),
    city: String(first.city),
    lines: rows.map((row) => ({
      product: String(row.product),
      quantity: Number(row.quantity),
      unit_price: Number(row.unit_price),
      line_total: Number(row.line_total),
    })),
    // The same on every row: the database's own total of the order.
    total: Number(first.order_total),
    ...(first.note === null || first.note === undefined ? {} : { note: String(first.note) }),
  };
}

/**
 * Either the order that was recorded, or the reason it was not. A reason is
 * for the model: it says what was wrong and what to send instead. When there
 * is a reason, nothing was written.
 *
 * `recordedBefore` is true when the order was not written by this call: the
 * same draft had been recorded already, by an earlier try (see recordOrder).
 */
export type RecordOutcome = { order: RecordedOrder; recordedBefore?: true } | { problem: string };

/** The days an order may be dated: from a year back until tomorrow. */
export function allowedOrderDays(today: Date): { earliest: string; latest: string } {
  // Tomorrow is allowed because the server's clock is in UTC. For a user east
  // of it, such as in Pakistan, today can already be the server's tomorrow.
  return { earliest: addDays(asDay(today), -366), latest: addDays(asDay(today), 1) };
}

const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

/** A customer of the company, as the look-up found them. */
export type FoundCustomer = { customer_id: number; name: string; email: string; city: string };

/**
 * The company's customer with this exact name or this email, or the reason
 * none could be picked.
 *
 * "Not found" reads the same whether no company has such a customer or
 * another company has: the query can only see the caller's own.
 */
export async function findCustomer(db: Database, orgId: string, asked: string): Promise<{ customer: FoundCustomer } | { problem: string }> {
  const customers = (await db(FIND_CUSTOMER_SQL, [orgId, asked])).rows;
  const byEmail = customers.filter((row) => text(row.email).toLowerCase() === asked.toLowerCase());
  // The database keeps two customers apart whose emails differ only in capitals. So when the email fits
  // more than one, the one written with exactly these capitals is meant, as for the names of products below.
  const byExactEmail = byEmail.filter((row) => text(row.email) === asked);
  const customer = customers.length === 1 ? customers[0] : byEmail.length === 1 ? byEmail[0] : byExactEmail.length === 1 ? byExactEmail[0] : undefined;
  if (customer) {
    return { customer: { customer_id: Number(customer.customer_id), name: text(customer.name), email: text(customer.email), city: text(customer.city) } };
  }
  if (customers.length > 1) {
    const choices = customers.map((row) => `${text(row.name)} (${text(row.email)})`).join(", ");
    return { problem: `More than one customer is named "${asked}": ${choices}. Send the email of the one you mean as customer.` };
  }
  const similar = (await db(SIMILAR_CUSTOMERS_SQL, [orgId, asked])).rows.map((row) => text(row.name));
  const hint =
    similar.length > 0
      ? `Customers whose name contains it: ${quoted(similar)}.`
      : "No customer's name contains it. get_sales_summary with group_by customer lists the customers who have ordered.";
  return {
    problem: `No customer "${asked}" was found. Send the customer's full name or email exactly. ${hint} This tool records orders for existing customers only.`,
  };
}

/** A product of the company, as the look-up found it, with what it costs today. */
export type FoundProduct = { product_id: number; name: string; list_price: number };

/**
 * The company's products with these names, in the order they were asked
 * for, or the reason one of them could not be picked. Every name must be
 * exactly one product of this company.
 */
export async function findProducts(db: Database, orgId: string, names: string[]): Promise<{ products: FoundProduct[] } | { problem: string }> {
  const rows = (await db(FIND_PRODUCTS_SQL, [orgId, JSON.stringify(names)])).rows;
  const products: FoundProduct[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const sameName = rows.filter((row) => text(row.name).toLowerCase() === name.toLowerCase());
    const exact = sameName.filter((row) => row.name === name);
    const product = sameName.length === 1 ? sameName[0] : exact.length === 1 ? exact[0] : undefined;
    if (!product) {
      if (sameName.length > 1) {
        return { problem: `More than one product is named "${name}": ${quoted(sameName.map((row) => text(row.name)))}. Send the name with the same capitals as the one you mean.` };
      }
      missing.push(name);
      continue;
    }
    products.push({ product_id: Number(product.product_id), name: text(product.name), list_price: Number(product.list_price) });
  }
  if (missing.length > 0) {
    const similar = (await db(SIMILAR_PRODUCTS_SQL, [orgId, JSON.stringify(missing)])).rows;
    const hints = missing.map((name) => {
      const close = similar.filter((row) => row.asked === name).map((row) => text(row.similar));
      return close.length > 0 ? `Products whose name contains "${name}": ${quoted(close)}.` : `No product's name contains "${name}".`;
    });
    return {
      problem: `No product ${quoted(missing)} was found. Send each product's full name exactly. ${hints.join(" ")} answer_business_question with slow_products lists every product.`,
    };
  }
  return { products };
}

/** The number of the order that was recorded from the draft with this key, or null when there is none. */
export async function orderNumberOfSubmission(db: Database, orgId: string, submissionKey: string): Promise<string | null> {
  const found = (await db(ORDER_OF_SUBMISSION_SQL, [orgId, submissionKey])).rows[0];
  return found ? text(found.order_no) : null;
}

/**
 * The order that was recorded from the draft with this key, or null when there is none.
 *
 * An order and its lines are always written together, in one transaction, so
 * an order with this key always has its lines, and orderByNumber finds it.
 */
async function orderOfSubmission(db: Database, orgId: string, submissionKey: string): Promise<RecordedOrder | null> {
  const orderNo = await orderNumberOfSubmission(db, orgId, submissionKey);
  if (orderNo === null) return null;
  const order = await orderByNumber(db, orgId, orderNo);
  // Whether it was a large sale was said when it was recorded. It is not worked out a second time.
  return order ? { ...order, largeSale: null, salesThreshold: null } : null;
}

/**
 * Records one order with its lines, or nothing at all.
 *
 * It must run inside a write transaction (see forTenant). Every check comes
 * first and returns a reason without writing. Once writing starts, any
 * failure throws, and the transaction undoes the order and every line
 * together. So there is never an order without its lines.
 *
 * ONE DRAFT, ONE ORDER. `submissionKey` is the key of the draft the order
 * comes from, or null for an order that is recorded directly. When an order
 * with that key is there already, this call writes nothing and hands that
 * order back: an earlier try saved it, and its answer got lost. The key is
 * looked for twice. Once at the very start, because the draft's customer or
 * products may have changed since and must not stand in the way of finding
 * an order that exists. And once more after this call has the company's
 * order numbers to itself, because two tries for the same draft at the same
 * moment would both get past the first look.
 */
export async function recordOrder(db: Database, orgId: string, userId: string, order: NewOrder, submissionKey: string | null = null): Promise<RecordOutcome> {
  if (submissionKey !== null) {
    const earlier = await orderOfSubmission(db, orgId, submissionKey);
    if (earlier) return { order: earlier, recordedBefore: true };
  }

  // An order is for something. Each tool checks this before it gets here, and it is checked again
  // here, because an order with no lines would be saved without complaint.
  if (order.items.length === 0) return { problem: "An order needs at least one product." };

  // 1. The customer.
  const found = await findCustomer(db, orgId, order.customer);
  if ("problem" in found) return found;
  const { customer } = found;

  // 2. The products. Every name must be exactly one product of this company.
  const catalogue = await findProducts(db, orgId, order.items.map((item) => item.product));
  if ("problem" in catalogue) return catalogue;
  const lines = order.items.map((item, index) => {
    const product = catalogue.products[index];
    if (!product) throw new ServerFault("A product that was found has gone missing.");
    return { product_id: product.product_id, product: product.name, quantity: item.quantity };
  });
  // Two names can turn out to be the same product, such as "tea 250g" and "Tea 250g".
  const repeated = lines.find((line, index) => lines.findIndex((other) => other.product_id === line.product_id) !== index);
  if (repeated) {
    return { problem: `${repeated.product} is listed twice. Put each product once, with the total quantity.` };
  }

  // 3. The writing. From here on, a failure undoes everything.
  await db(ONE_AT_A_TIME_SQL, [orgId]);
  if (submissionKey !== null) {
    const meanwhile = await orderOfSubmission(db, orgId, submissionKey);
    if (meanwhile) return { order: meanwhile, recordedBefore: true };
  }
  const next = (await db(NEXT_NUMBER_SQL, [orgId])).rows[0];
  const orderNo = `SO-${Number(next?.next_number)}`;

  const inserted = (await db(INSERT_ORDER_SQL, [orgId, orderNo, customer.customer_id, order.orderedOn, userId, submissionKey, order.note ?? null])).rows[0];
  const orderId = Number(inserted?.order_id);

  const written = (
    await db(INSERT_LINES_SQL, [
      orgId,
      orderId,
      JSON.stringify(lines.map((line) => ({ product_id: line.product_id, quantity: line.quantity }))),
    ])
  ).rows;
  // Every line must have found its product. If one did not, stop: throwing
  // here undoes the order as well.
  if (written.length !== lines.length) throw new ServerFault("An order line could not be written.");

  const recordedLines = lines.map((line) => {
    const saved = written.find((row) => Number(row.product_id) === line.product_id);
    return {
      product: line.product,
      quantity: line.quantity,
      unit_price: Number(saved?.unit_price),
      line_total: Number(saved?.line_total),
    };
  });

  return {
    order: {
      order_no: orderNo,
      ordered_on: order.orderedOn,
      customer: customer.name,
      city: customer.city,
      lines: recordedLines,
      // The same on every row: the database's own total of the order.
      total: Number(written[0]?.order_total),
      ...(order.note ? { note: order.note } : {}),
      // 1, 0 or no value, worked out by the database against the company's own settings.
      largeSale: written[0]?.over_threshold === null || written[0]?.over_threshold === undefined ? null : Number(written[0].over_threshold) === 1,
      salesThreshold: written[0]?.sales_threshold === null || written[0]?.sales_threshold === undefined ? null : Number(written[0].sales_threshold),
    },
  };
}
