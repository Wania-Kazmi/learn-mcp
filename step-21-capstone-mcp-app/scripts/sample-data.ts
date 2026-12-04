// Sample data: gives a company a stockroom to ask about.
//
// A new company starts with nothing: no products, no suppliers, no stock. A
// sample company (scripts/sample/) is a short, fixed description of a
// business: what it stocks, who it buys from, how fast each product sells.
// From that, historyOf() below works out months of ordinary trading: goods
// going out twice a week, a reorder review each week, deliveries arriving
// after each supplier's lead time, a count, a few corrections.
//
// THE SAME DESCRIPTION ALWAYS GIVES THE SAME HISTORY. Nothing here is
// random. Every quantity follows from the description by plain arithmetic,
// so two runs, two computers and two companies all get the same rows, and a
// test can know the numbers in advance.
//
// THE HISTORY KEEPS THE RULES THE SERVER KEEPS. The rows are written by the
// owner of the database, past the server and its checks. So the history is
// made the way the server would have made it: stock never goes below zero,
// goods arrive only on an approved order, and never more than was ordered.
//
// THE DAYS ARE COUNTED BACK FROM A DAY YOU CHOOSE. The last day of the
// history is the "as of" day, today unless you say otherwise. So the sample
// always looks like a business that was trading until yesterday.

import type { MigrationDatabase } from "./migrations.ts";
import { distributor } from "./sample/distributor.ts";
import { retailer } from "./sample/retailer.ts";

/** A company id as Better Auth makes it: letters, digits, "_" and "-". */
export const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The name written as "who" on sample rows, unless real people's ids are given. */
export const SAMPLE_PERSON = "sample-data";

// ---------------------------------------------------------------------------
// What a sample company is described by
// ---------------------------------------------------------------------------

/** Who did something in the history: one of the company's managers, or one of its staff. */
export type Who = "manager" | "staff";

export type SampleSupplier = {
  name: string;
  contactName: string | null;
  phone: string | null;
  city: string;
  leadTimeDays: number;
  minimumOrder: number | null;
  paymentTerms: string | null;
  note: string | null;
  /** The letters its delivery notes start with, such as RRM for RRM-1001. */
  notePrefix: string;
};

export type SampleProduct = {
  sku: string;
  name: string;
  category: string;
  supplier: string;
  unit: string;
  unitCost: number;
  reorderLevel: number;
  reorderQuantity: number;
  /** What the shelf held on the first day. */
  opening: number;
  /** How many units go out in an ordinary week. */
  weeklyOut: number;
  /** A product that stopped selling: nothing goes out from this week on. */
  stopsSellingInWeek?: number;
};

/** A correction or a count on one day, with the units by which each product changed. */
export type SampleEvent = {
  week: number;
  /** 1 to 7: the day of that week. */
  day: number;
  kind: "correction" | "count";
  by: Who;
  note: string;
  lines: { sku: string; quantity: number }[];
};

export type SampleCompany = {
  about: string;
  settings: { currency: string; approvalThreshold: number | null };
  playbook: { reorderRules: string[]; stockTerms: string[]; signOffSteps: string[] };
  categories: string[];
  suppliers: SampleSupplier[];
  products: SampleProduct[];
  /** How many weeks of history, ending on the "as of" day. */
  weeks: number;
  events: SampleEvent[];
  /** The order that this supplier is sent in this week is cancelled some days later, and nothing arrives on it. */
  cancelled: { week: number; supplier: string; afterDays: number; reason: string }[];
  /** The order that this supplier is sent in this week arrives in two parts. */
  inTwoParts: { week: number; supplier: string; firstShare: number; secondAfterDays: number }[];
  /** An order asked for on the very last day, so that it is still waiting for a manager. */
  lastDayOrder: { supplier: string; by: Who; note: string; lines: { sku: string; quantity: number }[] } | null;
};

/** The sample companies, by the name "npm run db:seed" takes. */
export const SAMPLES = { distributor, retailer } satisfies Record<string, SampleCompany>;
export type SampleName = keyof typeof SAMPLES;
export const isSampleName = (name: string): name is SampleName => Object.hasOwn(SAMPLES, name);

// ---------------------------------------------------------------------------
// The history that follows from a description
// ---------------------------------------------------------------------------

/** A purchase order of the history. Its days count from the first day of the history, which is day 0. */
export type HistoryOrder = {
  poNumber: number;
  supplierId: number;
  day: number;
  note: string | null;
  requestedBy: Who;
  approval: { day: number; kind: "manager" | "under_limit"; by: Who; limit: number | null } | null;
  cancel: { day: number; by: Who; reason: string } | null;
  lines: { productId: number; quantity: number; unitCost: number }[];
};

export type HistoryMovement = {
  movementId: number;
  kind: "delivery" | "goods_out" | "correction" | "count";
  day: number;
  note: string | null;
  poNumber: number | null;
  deliveryNote: string | null;
  by: Who;
  lines: { productId: number; quantity: number }[];
};

export type History = {
  /** The number of the last day, the "as of" day. */
  lastDay: number;
  orders: HistoryOrder[];
  movements: HistoryMovement[];
};

/** A low-stock alert of the history: a movement took a product from above its reorder level to at or below it. */
export type HistoryAlert = { alertNo: number; movementId: number; productId: number; onHand: number; reorderLevel: number; day: number };

/**
 * The low-stock alerts that follow from a history, by the server's own rule
 * (see src/alerts.ts): a product was above its reorder level before a
 * movement, and at or below it after. They are numbered in the order they
 * happened.
 */
export function alertsOf(company: SampleCompany, history: History): HistoryAlert[] {
  const onHand = new Map<number, number>();
  const alerts: HistoryAlert[] = [];
  for (const movement of history.movements) {
    for (const line of movement.lines) {
      const level = company.products[line.productId - 1]?.reorderLevel ?? 0;
      const before = onHand.get(line.productId) ?? 0;
      const after = before + line.quantity;
      onHand.set(line.productId, after);
      if (before > level && after <= level) alerts.push({ alertNo: alerts.length + 1, movementId: movement.movementId, productId: line.productId, onHand: after, reorderLevel: level, day: movement.day });
    }
  }
  return alerts;
}

/** A delivery that is on its way: it arrives on its day, unless its order is cancelled first. */
type Delivery = { day: number; order: HistoryOrder; lines: { productId: number; quantity: number }[]; deliveryNote: string };

/**
 * Works out the whole history of a sample company, day by day.
 *
 * Each company numbers its own rows from 1 (orders from 1001), in the order
 * the description lists them and the history makes them.
 */
export function historyOf(company: SampleCompany): History {
  const lastDay = company.weeks * 7;
  const supplierId = (name: string): number => {
    const at = company.suppliers.findIndex((supplier) => supplier.name === name);
    if (at < 0) throw new Error(`The sample names a supplier it does not have: ${name}`);
    return at + 1;
  };
  const productId = (sku: string): number => {
    const at = company.products.findIndex((product) => product.sku === sku);
    if (at < 0) throw new Error(`The sample names a product it does not have: ${sku}`);
    return at + 1;
  };

  const onHand = new Map<number, number>();
  const onOrder = new Map<number, number>();
  const units = (book: Map<number, number>, id: number): number => book.get(id) ?? 0;
  const add = (book: Map<number, number>, id: number, change: number): void => void book.set(id, units(book, id) + change);

  const orders: HistoryOrder[] = [];
  const movements: HistoryMovement[] = [];
  const onTheirWay: Delivery[] = [];
  const notesOf = new Map<number, number>();

  /** Writes a movement down and moves the stock. A line that moves nothing is left out, and so is a movement with no line. */
  const move = (movement: Omit<HistoryMovement, "movementId">): void => {
    const lines = movement.lines.filter((line) => line.quantity !== 0);
    if (lines.length === 0) return;
    for (const line of lines) {
      add(onHand, line.productId, line.quantity);
      if (units(onHand, line.productId) < 0) throw new Error(`The sample takes more of product ${line.productId} than is on hand, on day ${movement.day}.`);
    }
    movements.push({ ...movement, movementId: movements.length + 1, lines });
  };

  /** The next delivery note number of a supplier, such as RRM-1001. */
  const nextNote = (id: number): string => {
    const count = (notesOf.get(id) ?? 0) + 1;
    notesOf.set(id, count);
    return `${company.suppliers[id - 1]?.notePrefix}-${1000 + count}`;
  };

  /** Writes an order down, decides who approves it and when, and puts its delivery on its way. */
  const order = (day: number, week: number, supplier: number, requestedBy: Who, note: string | null, asked: { productId: number; quantity: number }[]): void => {
    const lines = asked.map((line) => ({ ...line, unitCost: company.products[line.productId - 1]?.unitCost ?? 0 }));
    const worth = lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
    const limit = company.settings.approvalThreshold;
    // Worth less than the company's limit: approved at once, by the rule. Otherwise a manager says yes the next day.
    const approval: HistoryOrder["approval"] =
      limit !== null && worth < limit ? { day, kind: "under_limit", by: requestedBy, limit } : day + 1 <= lastDay ? { day: day + 1, kind: "manager", by: "manager", limit: null } : null;

    const made: HistoryOrder = { poNumber: 1001 + orders.length, supplierId: supplier, day, note, requestedBy, approval, cancel: null, lines };
    orders.push(made);
    for (const line of lines) add(onOrder, line.productId, line.quantity);

    const supplierName = company.suppliers[supplier - 1]?.name;
    const stopped = company.cancelled.find((cancelled) => cancelled.week === week && cancelled.supplier === supplierName);
    if (stopped) {
      made.cancel = { day: Math.min(day + stopped.afterDays, lastDay), by: "manager", reason: stopped.reason };
      for (const line of lines) add(onOrder, line.productId, -line.quantity);
      return;
    }
    if (approval === null) return;

    const due = approval.day + (company.suppliers[supplier - 1]?.leadTimeDays ?? 0);
    const split = company.inTwoParts.find((parts) => parts.week === week && parts.supplier === supplierName);
    if (!split) {
      onTheirWay.push({ day: due, order: made, lines, deliveryNote: nextNote(supplier) });
      return;
    }
    const first = lines.map((line) => ({ productId: line.productId, quantity: Math.floor(line.quantity * split.firstShare) }));
    const rest = lines.map((line, at) => ({ productId: line.productId, quantity: line.quantity - (first[at]?.quantity ?? 0) }));
    onTheirWay.push({ day: due, order: made, lines: first, deliveryNote: nextNote(supplier) });
    onTheirWay.push({ day: due + split.secondAfterDays, order: made, lines: rest, deliveryNote: nextNote(supplier) });
  };

  // Day 0: the shelves are counted for the first time. That is how opening stock goes in.
  move({
    kind: "count",
    day: 0,
    note: "Opening stock",
    poNumber: null,
    deliveryNote: null,
    by: "manager",
    lines: company.products.map((product, at) => ({ productId: at + 1, quantity: product.opening })),
  });

  for (let day = 1; day <= lastDay; day++) {
    const week = Math.floor((day - 1) / 7);
    const dayOfWeek = ((day - 1) % 7) + 1;

    // 1. What is due today arrives first, in the order it was sent.
    for (const delivery of onTheirWay.filter((due) => due.day === day)) {
      move({ kind: "delivery", day, note: null, poNumber: delivery.order.poNumber, deliveryNote: delivery.deliveryNote, by: "staff", lines: delivery.lines });
      for (const line of delivery.lines) add(onOrder, line.productId, -line.quantity);
    }

    // 2. The weekly reorder review, on the first day of each week: one order for each supplier that has a
    //    product at or below its reorder level, counting what is already on order, when the order is worth
    //    at least the supplier's minimum.
    if (dayOfWeek === 1 && week >= 1) {
      company.suppliers.forEach((supplier, at) => {
        const low = company.products
          .map((product, index) => ({ product, productId: index + 1 }))
          .filter(({ product, productId }) => product.supplier === supplier.name && units(onHand, productId) + units(onOrder, productId) <= product.reorderLevel);
        if (low.length === 0) return;
        // An order worth less than the supplier's minimum waits for another week, until more of its products run low.
        const worth = low.reduce((sum, { product }) => sum + product.reorderQuantity * product.unitCost, 0);
        if (supplier.minimumOrder !== null && worth < supplier.minimumOrder) return;
        order(
          day,
          week,
          at + 1,
          // Staff ask for most orders. A manager asks for every third.
          (orders.length + 1) % 3 === 0 ? "manager" : "staff",
          null,
          low.map(({ product, productId }) => ({ productId, quantity: product.reorderQuantity })),
        );
      });
    }

    // 3. Goods go out on the second and the fifth day of each week: about half a week's sales each time,
    //    a little more or less from one time to the next, and never more than is on the shelf.
    if (dayOfWeek === 2 || dayOfWeek === 5) {
      const slot = dayOfWeek === 2 ? 0 : 1;
      move({
        kind: "goods_out",
        day,
        note: null,
        poNumber: null,
        deliveryNote: null,
        by: "staff",
        lines: company.products.map((product, at) => {
          const selling = product.stopsSellingInWeek === undefined || week < product.stopsSellingInWeek;
          // Between 20% less and 20% more than half the week's sales, by a pattern that repeats every five times.
          const swing = ((week * 3 + at * 5 + slot * 2) % 5) - 2;
          const wanted = selling ? Math.round((product.weeklyOut / 2) * (1 + swing * 0.1)) : 0;
          return { productId: at + 1, quantity: -Math.min(wanted, units(onHand, at + 1)) };
        }),
      });
    }

    // 4. The corrections and counts the description lists for today.
    for (const event of company.events.filter((listed) => listed.week === week && listed.day === dayOfWeek)) {
      move({
        kind: event.kind,
        day,
        note: event.note,
        poNumber: null,
        deliveryNote: null,
        by: event.by,
        // A correction can take away what is there, and no more.
        lines: event.lines.map((line) => ({ productId: productId(line.sku), quantity: Math.max(line.quantity, -units(onHand, productId(line.sku))) })),
      });
    }
  }

  // The last day: somebody asks for one more order, which nobody has had the time to approve.
  if (company.lastDayOrder) {
    const asked = company.lastDayOrder;
    order(lastDay, company.weeks, supplierId(asked.supplier), asked.by, asked.note, asked.lines.map((line) => ({ productId: productId(line.sku), quantity: line.quantity })));
  }

  return { lastDay, orders, movements };
}

// ---------------------------------------------------------------------------
// Writing a sample into a company
// ---------------------------------------------------------------------------

/** True for a real day written as YYYY-MM-DD. JavaScript alone would take 2026-02-31 for the 3rd of March. */
export function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
}

/** A day as YYYY-MM-DD, some days before another. */
function daysBefore(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}

export type SeedOptions = {
  /** The last day of the history, as YYYY-MM-DD. */
  asOf: string;
  /** The user ids written as "who", for rows a manager and a member of staff made. */
  manager?: string;
  staff?: string;
};

const INSERTS = {
  categories: `
    insert into categories (org_id, category_id, name)
    select $1, row.category_id, row.name
    from jsonb_to_recordset($2::jsonb) as row(category_id int, name text)`,
  suppliers: `
    insert into suppliers (org_id, supplier_id, name, contact_name, phone, city, lead_time_days, minimum_order, payment_terms, note, updated_by)
    select $1, row.supplier_id, row.name, row.contact_name, row.phone, row.city, row.lead_time_days, row.minimum_order, row.payment_terms, row.note, row.updated_by
    from jsonb_to_recordset($2::jsonb)
      as row(supplier_id int, name text, contact_name text, phone text, city text, lead_time_days int, minimum_order numeric, payment_terms text, note text, updated_by text)`,
  products: `
    insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, updated_by)
    select $1, row.product_id, row.sku, row.name, row.category_id, row.supplier_id, row.unit, row.unit_cost, row.reorder_level, row.reorder_quantity, row.updated_by
    from jsonb_to_recordset($2::jsonb)
      as row(product_id int, sku text, name text, category_id int, supplier_id int, unit text, unit_cost numeric, reorder_level int, reorder_quantity int, updated_by text)`,
  // A sample row is written "at ten in the morning" of its own day, so that the history does not look as if it was all typed today.
  purchase_orders: `
    insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, note, requested_by, created_at,
                                 approved_by, approved_at, approval_kind, approval_limit, cancelled_by, cancelled_at, cancel_reason)
    select $1, row.po_number, row.supplier_id, row.ordered_on, row.note, row.requested_by, (row.ordered_on + time '10:00') at time zone 'UTC',
           row.approved_by, (row.approved_on + time '11:00') at time zone 'UTC', row.approval_kind, row.approval_limit,
           row.cancelled_by, (row.cancelled_on + time '12:00') at time zone 'UTC', row.cancel_reason
    from jsonb_to_recordset($2::jsonb)
      as row(po_number int, supplier_id int, ordered_on date, note text, requested_by text,
             approved_by text, approved_on date, approval_kind text, approval_limit numeric, cancelled_by text, cancelled_on date, cancel_reason text)`,
  purchase_order_lines: `
    insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost)
    select $1, row.po_number, row.product_id, row.quantity, row.unit_cost
    from jsonb_to_recordset($2::jsonb) as row(po_number int, product_id int, quantity int, unit_cost numeric)`,
  stock_movements: `
    insert into stock_movements (org_id, movement_id, kind, moved_on, note, po_number, delivery_note, created_by, created_at)
    select $1, row.movement_id, row.kind, row.moved_on, row.note, row.po_number, row.delivery_note, row.created_by, (row.moved_on + time '10:00') at time zone 'UTC'
    from jsonb_to_recordset($2::jsonb) as row(movement_id int, kind text, moved_on date, note text, po_number int, delivery_note text, created_by text)`,
  stock_movement_lines: `
    insert into stock_movement_lines (org_id, movement_id, product_id, quantity)
    select $1, row.movement_id, row.product_id, row.quantity
    from jsonb_to_recordset($2::jsonb) as row(movement_id int, product_id int, quantity int)`,
  // The alerts of the history, each at the time of its movement. No email went out for any of them.
  stock_alerts: `
    insert into stock_alerts (org_id, alert_no, movement_id, product_id, on_hand, reorder_level, happened_at)
    select $1, row.alert_no, row.movement_id, row.product_id, row.on_hand, row.reorder_level, (row.happened_on + time '10:00') at time zone 'UTC'
    from jsonb_to_recordset($2::jsonb) as row(alert_no int, movement_id int, product_id int, on_hand int, reorder_level int, happened_on date)`,
} as const;

/** A company's rules, written only when it has none: a company that set its own keeps them. */
const SETTINGS_SQL = `
  insert into company_settings (org_id, currency, approval_threshold, updated_by)
  values ($1, $2, $3, $4)
  on conflict (org_id) do nothing`;
const PLAYBOOK_SQL = `
  insert into company_playbooks (org_id, reorder_rules, stock_terms, sign_off_steps, updated_by)
  values ($1, array(select jsonb_array_elements_text($2::jsonb)), array(select jsonb_array_elements_text($3::jsonb)), array(select jsonb_array_elements_text($4::jsonb)), $5)
  on conflict (org_id) do nothing`;

/**
 * Writes a sample company's catalogue, history and rules into a company. It
 * does nothing when the company already has products, so it is safe to run
 * twice. Everything is written together or not at all.
 *
 * It runs as the owner of the database, who may write past row-level
 * security. An owner who may not is refused by the tables themselves.
 */
export async function seedSample(db: MigrationDatabase, orgId: string, name: SampleName, options: SeedOptions): Promise<"seeded" | "already there"> {
  if (!COMPANY_ID.test(orgId)) throw new Error("That is not a company id.");
  if (!isDay(options.asOf)) throw new Error("The as-of day must be a day such as 2026-12-04.");
  const existing = await db.query("select 1 from products where org_id = $1 limit 1", [orgId]);
  if (existing.rows.length > 0) return "already there";

  const company: SampleCompany = SAMPLES[name];
  const history = historyOf(company);
  const who = (role: Who): string => (role === "manager" ? options.manager : options.staff) ?? SAMPLE_PERSON;
  const dayOf = (day: number): string => daysBefore(options.asOf, history.lastDay - day);
  const manager = who("manager");

  const rows = {
    categories: company.categories.map((category, at) => ({ category_id: at + 1, name: category })),
    suppliers: company.suppliers.map((supplier, at) => ({
      supplier_id: at + 1,
      name: supplier.name,
      contact_name: supplier.contactName,
      phone: supplier.phone,
      city: supplier.city,
      lead_time_days: supplier.leadTimeDays,
      minimum_order: supplier.minimumOrder,
      payment_terms: supplier.paymentTerms,
      note: supplier.note,
      updated_by: manager,
    })),
    products: company.products.map((product, at) => {
      const categoryAt = company.categories.indexOf(product.category);
      const supplierAt = company.suppliers.findIndex((supplier) => supplier.name === product.supplier);
      if (categoryAt < 0 || supplierAt < 0) throw new Error(`The sample's product ${product.sku} names a category or a supplier the sample does not have.`);
      return {
        product_id: at + 1,
        sku: product.sku,
        name: product.name,
        category_id: categoryAt + 1,
        supplier_id: supplierAt + 1,
        unit: product.unit,
        unit_cost: product.unitCost,
        reorder_level: product.reorderLevel,
        reorder_quantity: product.reorderQuantity,
        updated_by: manager,
      };
    }),
    purchase_orders: history.orders.map((order) => ({
      po_number: order.poNumber,
      supplier_id: order.supplierId,
      ordered_on: dayOf(order.day),
      note: order.note,
      requested_by: who(order.requestedBy),
      approved_by: order.approval ? who(order.approval.by) : null,
      approved_on: order.approval ? dayOf(order.approval.day) : null,
      approval_kind: order.approval?.kind ?? null,
      approval_limit: order.approval?.limit ?? null,
      cancelled_by: order.cancel ? who(order.cancel.by) : null,
      cancelled_on: order.cancel ? dayOf(order.cancel.day) : null,
      cancel_reason: order.cancel?.reason ?? null,
    })),
    purchase_order_lines: history.orders.flatMap((order) => order.lines.map((line) => ({ po_number: order.poNumber, product_id: line.productId, quantity: line.quantity, unit_cost: line.unitCost }))),
    stock_movements: history.movements.map((movement) => ({
      movement_id: movement.movementId,
      kind: movement.kind,
      moved_on: dayOf(movement.day),
      note: movement.note,
      po_number: movement.poNumber,
      delivery_note: movement.deliveryNote,
      created_by: who(movement.by),
    })),
    stock_movement_lines: history.movements.flatMap((movement) => movement.lines.map((line) => ({ movement_id: movement.movementId, product_id: line.productId, quantity: line.quantity }))),
    stock_alerts: alertsOf(company, history).map((alert) => ({
      alert_no: alert.alertNo,
      movement_id: alert.movementId,
      product_id: alert.productId,
      on_hand: alert.onHand,
      reorder_level: alert.reorderLevel,
      happened_on: dayOf(alert.day),
    })),
  };

  await db.exec("begin");
  try {
    // In an order that follows the links between the tables: a supplier must exist before a product can name it.
    for (const table of Object.keys(INSERTS) as (keyof typeof INSERTS)[]) await db.query(INSERTS[table], [orgId, JSON.stringify(rows[table])]);
    await db.query(SETTINGS_SQL, [orgId, company.settings.currency, company.settings.approvalThreshold, manager]);
    await db.query(PLAYBOOK_SQL, [orgId, JSON.stringify(company.playbook.reorderRules), JSON.stringify(company.playbook.stockTerms), JSON.stringify(company.playbook.signOffSteps), manager]);
    await db.exec("commit");
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
  return "seeded";
}

/** The tables a company's stockroom is in, in the order their rows can be deleted: a line before what it points at. */
const STOCKROOM_TABLES = ["stock_alerts", "stock_movement_lines", "stock_movements", "purchase_order_lines", "purchase_orders", "products", "suppliers", "categories", "company_playbooks", "company_settings"] as const;

/**
 * Deletes one company's stockroom and rules, and says how many rows went
 * from each table. For a test company that is to be given its sample again.
 * The audit log and the company's plan are left alone.
 */
export async function emptyCompany(db: MigrationDatabase, orgId: string): Promise<Record<string, number>> {
  if (!COMPANY_ID.test(orgId)) throw new Error("That is not a company id.");
  const deleted: Record<string, number> = {};
  await db.exec("begin");
  try {
    for (const table of STOCKROOM_TABLES) {
      const gone = await db.query(`with gone as (delete from ${table} where org_id = $1 returning 1) select count(*)::int as n from gone`, [orgId]);
      deleted[table] = Number((gone.rows[0] as { n: number } | undefined)?.n ?? 0);
    }
    await db.exec("commit");
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }
  return deleted;
}
