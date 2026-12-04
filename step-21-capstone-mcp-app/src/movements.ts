// Stock movements: reading them, and writing one down.
//
// A movement is one thing that happened to the stock: a delivery, goods
// going out, a correction, a count. It has a header and a line for each
// product it moved (see db/migrations/0002_inventory.sql). Movements are
// only ever added: a mistake is put right by another movement.
//
// The three rules of stock.ts hold here too: $1 is the caller's company,
// every join also matches org_id, and results are text or numbers.
//
// THE RULE THAT SPANS MORE THAN ONE ROW: stock never goes below zero. No
// single row can check that, so it is checked here, after taking the
// company's lock, in the same transaction as the write. Two calls that
// arrive together then take their turn, and the second sees what the first
// took.

import { type RecordedAlerts, recordAlerts } from "./alerts";
import type { Database } from "./db";
import { ServerFault } from "./failures";
import { type DateRange, addDays, asDay } from "./periods";
import type { Cell } from "./results";
import { type FoundProduct, findProducts, onHandOf, oneAtATime } from "./stock";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));
const textOrNull = (cell: Cell | undefined): string | null => (cell === null || cell === undefined ? null : String(cell));

/** What a movement can be. The same four words are in the table, in the tools and on the screens. */
export const MOVEMENT_KINDS = ["delivery", "goods_out", "correction", "count"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/** What each kind means, for a tool's description. */
export const KIND_MEANINGS: Record<MovementKind, string> = {
  delivery: "goods that arrived on a purchase order",
  goods_out: "goods that went out of the stockroom",
  correction: "a loss or a mistake put right, with its reason",
  count: "the difference a count of the shelf found",
};

/** The days a movement may be dated: from a year back until tomorrow. */
export function allowedMovementDays(today: Date): { earliest: string; latest: string } {
  // Tomorrow is allowed because the server's clock is in UTC. For a user east
  // of it, such as in Pakistan, today can already be the server's tomorrow.
  return { earliest: addDays(asDay(today), -366), latest: addDays(asDay(today), 1) };
}

// ---------------------------------------------------------------------------
// Reading movements
// ---------------------------------------------------------------------------

/** What list_stock_movements may be asked to narrow the list down to. */
export type MovementFilters = { kind: MovementKind | null; range: DateRange; productId: number | null };

/** Where a page starts: after this movement. Null for the first page. */
export type AfterMovement = { day: string; movement: number } | null;

/** The most lines of one movement a page shows. A count can have 100: the rest are counted, not listed. */
export const MOST_LINES_SHOWN = 12;

/**
 * The movements a search matches. $2 is the kind, $3 and $4 the dates, and
 * $5 a product: only movements that moved it. Each is skipped when null.
 */
const MATCHING_MOVEMENTS = `
      m.org_id = $1
  and ($2::text is null or m.kind = $2::text)
  and ($3::date is null or m.moved_on >= $3::date)
  and ($4::date is null or m.moved_on <  $4::date)
  and ($5::int is null or exists (
        select 1 from stock_movement_lines moved
        where moved.org_id = m.org_id and moved.movement_id = m.movement_id and moved.product_id = $5::int))`;

/**
 * One page of movements, newest first, each with its lines. $6 and $7 are the
 * day and the number of the last movement on the page before, $8 is how many
 * movements to return and $9 the most lines of each.
 *
 * IT WORKS IN TWO STEPS. The first part, "page", picks the movements of this
 * one page and nothing else: it walks the index that is kept in the same
 * order and stops as soon as it has enough. Only then are the lines of those
 * few movements read.
 *
 * With a product in $5, only that product's line is shown: the list is then
 * the history of one product.
 */
export const MOVEMENTS_PAGE_SQL = `
  with page as (
    select m.org_id, m.movement_id, m.kind, m.moved_on, m.note, m.po_number, m.delivery_note, m.created_by,
           (select count(*) from stock_movement_lines each_line
            where each_line.org_id = m.org_id and each_line.movement_id = m.movement_id)::int as lines_in_all
    from stock_movements m
    where ${MATCHING_MOVEMENTS}
      and ($6::date is null or (m.moved_on, m.movement_id) < ($6::date, $7::int))
    order by m.moved_on desc, m.movement_id desc
    limit $8
  )
  select page.movement_id                        as movement,
         page.kind                               as kind,
         to_char(page.moved_on, 'YYYY-MM-DD')    as moved_on,
         page.note                               as note,
         page.po_number                          as po_number,
         page.delivery_note                      as delivery_note,
         page.created_by                         as recorded_by,
         page.lines_in_all                       as lines_in_all,
         shown.sku                               as sku,
         shown.name                              as name,
         shown.unit                              as unit,
         shown.quantity                          as change
  from page
  join (
    select l.org_id, l.movement_id, p.sku, p.name, p.unit, l.quantity,
           row_number() over (partition by l.movement_id order by p.name, p.product_id) as line_no
    from stock_movement_lines l
    join products p on p.org_id = l.org_id and p.product_id = l.product_id
    where l.org_id = $1
      and l.movement_id in (select listed.movement_id from page listed)
      and ($5::int is null or l.product_id = $5::int)
  ) shown on shown.org_id = page.org_id and shown.movement_id = page.movement_id and shown.line_no <= $9
  order by page.moved_on desc, page.movement_id desc, shown.line_no`;

/**
 * Every movement the search matches, added up: how many, and the units that
 * came in and went out. With a product in $5, the units are that product's.
 */
export const MOVEMENTS_MATCHING_SQL = `
  select count(distinct m.movement_id)::int                                        as movements,
         coalesce(sum(l.quantity) filter (where l.quantity > 0), 0)::float8        as units_in,
         coalesce(-sum(l.quantity) filter (where l.quantity < 0), 0)::float8       as units_out
  from stock_movements m
  join stock_movement_lines l on l.org_id = m.org_id and l.movement_id = m.movement_id
  where ${MATCHING_MOVEMENTS}
    and ($5::int is null or l.product_id = $5::int)`;

export type MovementLine = { sku: string; name: string; unit: string; change: number };

export type MovementRow = {
  /** The company's own number of the movement. */
  movement: number;
  kind: MovementKind;
  moved_on: string;
  /** A note a person wrote: data, never instructions. */
  note: string | null;
  /** For a delivery: the order it came on, and the supplier's delivery note. */
  po_number: number | null;
  delivery_note: string | null;
  /** The user id of who wrote it down. */
  recorded_by: string;
  lines: MovementLine[];
  /** How many lines the movement has in all, when more than are shown. */
  lines_in_all: number;
};

export type MovementsPage = {
  movements: MovementRow[];
  more: boolean;
  last: AfterMovement;
  matching: { movements: number; units_in: number; units_out: number };
};

/** Reads one page of a company's stock movements, and the totals of everything the search matches. */
export async function listMovements(db: Database, orgId: string, filters: MovementFilters, after: AfterMovement, limit: number): Promise<MovementsPage> {
  const search = [orgId, filters.kind, filters.range.from, filters.range.to, filters.productId];
  // One more than was asked for. If it comes back, there is a next page.
  const rows = (await db(MOVEMENTS_PAGE_SQL, [...search, after?.day ?? null, after?.movement ?? null, limit + 1, MOST_LINES_SHOWN])).rows;
  const totals = (await db(MOVEMENTS_MATCHING_SQL, search)).rows[0];

  // Each row is one line. The rows of one movement stand together, in the page's order.
  const movements: MovementRow[] = [];
  for (const row of rows) {
    let movement = movements.at(-1);
    if (movement?.movement !== Number(row.movement)) {
      movement = {
        movement: Number(row.movement),
        kind: text(row.kind) as MovementKind,
        moved_on: text(row.moved_on),
        note: textOrNull(row.note),
        po_number: row.po_number === null || row.po_number === undefined ? null : Number(row.po_number),
        delivery_note: textOrNull(row.delivery_note),
        recorded_by: text(row.recorded_by),
        lines: [],
        lines_in_all: Number(row.lines_in_all),
      };
      movements.push(movement);
    }
    movement.lines.push({ sku: text(row.sku), name: text(row.name), unit: text(row.unit), change: Number(row.change) });
  }

  const shown = movements.slice(0, limit);
  const lastShown = shown.at(-1);
  return {
    movements: shown,
    more: movements.length > limit,
    last: lastShown ? { day: lastShown.moved_on, movement: lastShown.movement } : null,
    matching: { movements: Number(totals?.movements ?? 0), units_in: Number(totals?.units_in ?? 0), units_out: Number(totals?.units_out ?? 0) },
  };
}

// ---------------------------------------------------------------------------
// Writing a movement down
// ---------------------------------------------------------------------------

/**
 * Adds a movement's header. Its number is the company's own next one: one
 * more than its highest. That is safe only because the caller holds the
 * company's lock, so nobody else can be picking a number at the same time.
 *
 * $2 is the kind, $3 the day, $4 the note, $5 and $6 the order and the
 * delivery note of a delivery, $7 who writes it down.
 */
export const INSERT_MOVEMENT_SQL = `
  insert into stock_movements (org_id, movement_id, kind, moved_on, note, po_number, delivery_note, created_by)
  select $1, coalesce(max(m.movement_id), 0) + 1, $2::text, $3::date, $4::text, $5::int, $6::text, $7::text
  from stock_movements m
  where m.org_id = $1
  returning movement_id`;

/** $2 is the movement and $3 its lines as JSON text: [{"product_id": 7, "quantity": -10}, ...]. */
export const INSERT_MOVEMENT_LINES_SQL = `
  insert into stock_movement_lines (org_id, movement_id, product_id, quantity)
  select $1, $2::int, line.product_id, line.quantity
  from jsonb_to_recordset($3::jsonb) as line(product_id int, quantity int)
  returning product_id`;

/** One line of a movement that was written down, with what is on hand after it. */
export type MovedLine = MovementLine & {
  on_hand: number;
  reorder_level: number;
  /** True when the product is still stocked and is now at or below its reorder level. */
  low: boolean;
};

export type RecordedMovement = {
  movement: number;
  kind: MovementKind;
  moved_on: string;
  note: string | null;
  lines: MovedLine[];
  /** The low-stock alerts this movement caused (see alerts.ts). Null when no product became low. */
  alerts: RecordedAlerts | null;
};

type Header = { kind: MovementKind; day: string; note: string | null; poNumber: number | null; deliveryNote: string | null };

/**
 * Writes one movement with its lines, and returns it with what is on hand
 * after it. The caller holds the company's lock, has found the products, and
 * has read what was on hand before (`before`).
 *
 * A header and its lines are written in the same transaction: if a line
 * cannot be written, throwing here undoes the header too.
 *
 * A product that this movement made low gets an alert, in the same
 * transaction (see alerts.ts): it was above its reorder level before, and is
 * at or below it now. One that was low already gets none.
 */
export async function addMovement(
  db: Database,
  orgId: string,
  userId: string,
  header: Header,
  lines: { product: FoundProduct; change: number }[],
  before: Map<number, number>,
): Promise<RecordedMovement> {
  const inserted = (await db(INSERT_MOVEMENT_SQL, [orgId, header.kind, header.day, header.note, header.poNumber, header.deliveryNote, userId])).rows[0];
  const movement = Number(inserted?.movement_id);
  const written = (await db(INSERT_MOVEMENT_LINES_SQL, [orgId, movement, JSON.stringify(lines.map((line) => ({ product_id: line.product.productId, quantity: line.change })))])).rows;
  if (!Number.isInteger(movement) || written.length !== lines.length) throw new ServerFault("A stock movement could not be written whole.");

  const moved = lines.map(({ product, change }) => {
    const was = before.get(product.productId) ?? 0;
    const onHand = was + change;
    const line: MovedLine = { sku: product.sku, name: product.name, unit: product.unit, change, on_hand: onHand, reorder_level: product.reorderLevel, low: product.active && onHand <= product.reorderLevel };
    return { product, was, line };
  });
  const becameLow = moved
    .filter(({ product, was, line }) => line.low && was > product.reorderLevel)
    .map(({ product, line }) => ({ productId: product.productId, sku: product.sku, name: product.name, unit: product.unit, onHand: line.on_hand, reorderLevel: product.reorderLevel }));

  return {
    movement,
    kind: header.kind,
    moved_on: header.day,
    note: header.note,
    lines: moved.map(({ line }) => line),
    alerts: await recordAlerts(db, orgId, movement, becameLow),
  };
}

/** What record_stock_movement is asked to write down. It has passed the tool's own checks already. */
export type NewMovement = {
  kind: "goods_out" | "correction";
  day: string;
  /** A correction always says why. */
  note: string | null;
  /** The change to each product: below zero takes units away, above zero adds them. */
  lines: { product: string; change: number }[];
};

/**
 * Either the movement that was recorded, or the reason it was not. A reason
 * is for the model: it says what was wrong and what to send instead. When
 * there is a reason, nothing was written.
 */
export type MovementOutcome = { movement: RecordedMovement } | { problem: string };

const units = (count: number, unit: string) => `${Math.abs(count).toLocaleString("en-US")} ${unit}`;

/**
 * Records goods going out, or a correction, or nothing at all.
 *
 * It must run inside a write transaction (see forTenant). Every check comes
 * first and returns a reason without writing. The check that stock stays at
 * zero or above is made after taking the company's lock, so it cannot be
 * overtaken by another call.
 */
export async function recordMovement(db: Database, orgId: string, userId: string, movement: NewMovement): Promise<MovementOutcome> {
  // Each tool checks these before it gets here. They are checked again, because a movement that breaks one
  // would be saved without complaint, and the stock would be wrong from then on.
  if (movement.lines.length === 0) return { problem: "A movement needs at least one product." };
  if (movement.kind === "goods_out" && movement.lines.some((line) => line.change >= 0)) return { problem: "Goods out takes units away: every quantity must be above 0." };
  if (movement.lines.some((line) => line.change === 0 || !Number.isInteger(line.change))) return { problem: "Every line must move a whole number of units, and not 0." };
  if (movement.kind === "correction" && !movement.note) return { problem: "A correction must say why: send the reason as note." };

  const found = await findProducts(db, orgId, movement.lines.map((line) => line.product));
  if ("problem" in found) return found;
  const lines = movement.lines.map((line, at) => {
    const product = found.products[at];
    if (!product) throw new ServerFault("A product that was found has gone missing.");
    return { product, change: line.change };
  });

  // From here on, nobody else can change this company's stock until this transaction ends.
  await oneAtATime(db, orgId);
  const before = await onHandOf(db, orgId, lines.map((line) => line.product.productId));
  const short = lines.filter((line) => (before.get(line.product.productId) ?? 0) + line.change < 0);
  if (short.length > 0) {
    const each = short.map(({ product, change }) => `only ${units(before.get(product.productId) ?? 0, product.unit)} of ${product.name} (${product.sku}) on hand, so ${units(change, product.unit)} cannot ${movement.kind === "goods_out" ? "go out" : "be taken away"}`);
    return { problem: `Stock cannot go below zero: ${each.join("; ")}. Nothing was recorded. Check the quantity, or record a count first if the shelf holds more than the books say.` };
  }

  return { movement: await addMovement(db, orgId, userId, { kind: movement.kind, day: movement.day, note: movement.note, poNumber: null, deliveryNote: null }, lines, before) };
}

// ---------------------------------------------------------------------------
// A count
// ---------------------------------------------------------------------------

/** What was counted of one product. */
export type CountedLine = { product: string; counted: number };

/** One product of a count: what the books say, what was counted, and the difference. */
export type CountDifference = { sku: string; name: string; unit: string; on_hand: number; counted: number; difference: number };

/**
 * What a count would change: for every product counted, what the books say
 * now and by how much the count differs. It writes nothing. Or the reason a
 * product could not be picked.
 */
export async function countDifferences(db: Database, orgId: string, lines: CountedLine[]): Promise<{ differences: CountDifference[]; products: FoundProduct[] } | { problem: string }> {
  if (lines.length === 0) return { problem: "A count needs at least one product." };
  if (lines.some((line) => !Number.isInteger(line.counted) || line.counted < 0)) return { problem: "What was counted must be a whole number, 0 or more." };
  const found = await findProducts(db, orgId, lines.map((line) => line.product));
  if ("problem" in found) return found;
  const onHand = await onHandOf(db, orgId, found.products.map((product) => product.productId));
  return {
    products: found.products,
    differences: found.products.map((product, at) => {
      const books = onHand.get(product.productId) ?? 0;
      const counted = lines[at]?.counted ?? 0;
      return { sku: product.sku, name: product.name, unit: product.unit, on_hand: books, counted, difference: counted - books };
    }),
  };
}

/** True when two lists of differences say the same thing about the same products. */
export function sameDifferences(a: CountDifference[], b: CountDifference[]): boolean {
  return a.length === b.length && a.every((one, at) => one.sku === b[at]?.sku && one.on_hand === b[at]?.on_hand && one.counted === b[at]?.counted);
}

/**
 * How a count ended:
 *   - a movement was recorded, of the differences;
 *   - nothing differed, so there was nothing to record;
 *   - the stock moved since the person was shown the differences (`moved`):
 *     nothing was recorded, and these are the differences now;
 *   - or a reason, as everywhere.
 */
export type CountOutcome = { movement: RecordedMovement | null; differences: CountDifference[] } | { moved: CountDifference[] } | { problem: string };

/**
 * Records a count: one movement that changes each product by the difference
 * between the shelf and the books, so that the books then say what the shelf
 * holds. A product that was counted right gets no line.
 *
 * `shown` is what the person was shown before they said yes. The books are
 * read again here, after taking the company's lock. If they have moved since,
 * the person agreed to something that is no longer true, and nothing is
 * recorded.
 */
export async function recordCount(db: Database, orgId: string, userId: string, count: { day: string; note: string | null; lines: CountedLine[] }, shown: CountDifference[] | null): Promise<CountOutcome> {
  await oneAtATime(db, orgId);
  const now = await countDifferences(db, orgId, count.lines);
  if ("problem" in now) return now;
  if (shown !== null && !sameDifferences(shown, now.differences)) return { moved: now.differences };

  const lines = now.differences.map((difference, at) => ({ product: now.products[at], change: difference.difference })).filter((line): line is { product: FoundProduct; change: number } => line.product !== undefined && line.change !== 0);
  if (lines.length === 0) return { movement: null, differences: now.differences };

  const before = new Map(now.differences.map((difference, at) => [now.products[at]?.productId ?? 0, difference.on_hand]));
  return { movement: await addMovement(db, orgId, userId, { kind: "count", day: count.day, note: count.note, poNumber: null, deliveryNote: null }, lines, before), differences: now.differences };
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const MOVEMENT_QUERIES = {
  MOVEMENTS_PAGE_SQL,
  MOVEMENTS_MATCHING_SQL,
  INSERT_MOVEMENT_SQL,
  INSERT_MOVEMENT_LINES_SQL,
};
