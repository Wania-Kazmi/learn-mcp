// Low-stock alerts (release 1.1.0): what one is, how it is recorded, and how
// it is read back. The email about an alert is in alert-email.ts, the
// stock.low event in events.ts, and the tool in alert-tools.ts.
//
// WHAT AN ALERT IS. A product BECAME low: a stock change took it from above
// its reorder level to at or below it. "Low" is what it is everywhere here:
// an active product with no more on hand than its reorder level (see
// STOCK_COLUMNS in stock.ts). A product that was low already, and stays low,
// gets no second alert. Goods out, a correction and a count can cause one. A
// delivery cannot: it only adds.
//
// WHEN IT IS WRITTEN. In the same transaction as the stock change, under the
// company's lock (see addMovement in movements.ts). So an alert exists
// exactly when its change does, and its number is the company's own next one.
//
// WHETHER IT IS MAILED is decided here too, in that transaction: the
// company's switch (company_settings.low_stock_email) and its limit for one
// day are read under the lock, so two changes at once cannot both take the
// day's last email. The sending happens afterwards, outside the transaction.
//
// The three rules of stock.ts hold here too: $1 is the caller's company,
// every join also matches org_id, and results are text or numbers.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import type { MovementKind } from "./movements";
import { STOCK_FIGURES } from "./stock";

/** What became of an alert's email (see db/migrations/0005_stock_alerts.sql). */
export const EMAIL_STATES = ["off", "limit", "due", "sent", "failed"] as const;
export type EmailState = (typeof EMAIL_STATES)[number];
/** What is decided when the alert is written: no email, or one to send. */
export type EmailDecision = "off" | "limit" | "due";

/**
 * The most stock changes of one company that are mailed in 24 hours. A shop
 * has a handful of products fall to their level in a day, and a count that
 * makes many low is one change and one email. More than this is a mistake or
 * somebody making the server send mail, and the alerts are still recorded
 * and listed.
 */
export const MOST_MAILED_CHANGES_A_DAY = 20;

const AS_TIMESTAMP = `to_char(a.happened_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Whether the company wants emails, and how many of its stock changes were mailed in the last 24 hours. */
export const EMAIL_DECISION_SQL = `
  select coalesce((select s.low_stock_email from company_settings s where s.org_id = $1), false)::int as wanted,
         (select count(distinct a.movement_id)
            from stock_alerts a
           where a.org_id = $1 and a.email in ('due', 'sent', 'failed') and a.happened_at > now() - interval '24 hours')::int as mailed_today`;

/**
 * Adds the alerts of one movement. $2 is the movement, $3 its products that
 * became low as JSON text: [{"at": 1, "product_id": 7, "on_hand": 20,
 * "reorder_level": 25}, ...], and $4 what was decided about the email.
 *
 * Each alert's number is one more than the company's highest, counted on in
 * the order of "at". That is safe only because the caller holds the
 * company's lock.
 */
export const INSERT_ALERTS_SQL = `
  insert into stock_alerts (org_id, alert_no, movement_id, product_id, on_hand, reorder_level, email)
  select $1, (select coalesce(max(a.alert_no), 0) from stock_alerts a where a.org_id = $1) + line.at, $2::int, line.product_id, line.on_hand, line.reorder_level, $4::text
  from jsonb_to_recordset($3::jsonb) as line(at int, product_id int, on_hand int, reorder_level int)
  returning alert_no, product_id, to_char(happened_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as happened_at`;

/** The number of the company's newest alert, or 0 before its first. */
export const LAST_ALERT_SQL = `
  select coalesce(max(a.alert_no), 0)::int as last_no from stock_alerts a where a.org_id = $1`;

/** One alert with its product and the movement that caused it. */
const ALERT_COLUMNS = `
         a.alert_no      as alert_no,
         ${AS_TIMESTAMP} as happened_at,
         p.sku           as sku,
         p.name          as name,
         p.unit          as unit,
         a.on_hand       as on_hand,
         a.reorder_level as reorder_level,
         a.movement_id   as movement,
         m.kind          as kind,
         a.email         as email,
         a.email_to      as email_to,
         a.email_note    as email_note`;

const ALERTS_WITH_THEIR_PRODUCTS = `
  from stock_alerts a
  join products p on p.org_id = a.org_id and p.product_id = a.product_id
  join stock_movements m on m.org_id = a.org_id and m.movement_id = a.movement_id`;

/**
 * One poll, in one statement, so that it reads one moment: the company's
 * newest alert, the alerts after $2 up to it, and how many of them the chat
 * app's oldest wanted time ($3, or null) leaves out. $4 is how many rows to
 * give.
 */
export const POLL_ALERTS_SQL = `
  with head as (
    select $1::text as org_id, coalesce(max(a.alert_no), 0)::int as last_no from stock_alerts a where a.org_id = $1
  )
  select h.last_no as last_no,
         (select count(*)
            from stock_alerts s
           where s.org_id = $1 and s.alert_no > $2::int and s.alert_no <= h.last_no
             and s.happened_at < coalesce($3::timestamptz, '-infinity'::timestamptz))::int as skipped,
         e.*
  from head h
  left join lateral (
    select a.org_id as of_company, ${ALERT_COLUMNS}
    ${ALERTS_WITH_THEIR_PRODUCTS}
    where a.org_id = $1 and a.alert_no > $2::int and a.alert_no <= h.last_no
      and a.happened_at >= coalesce($3::timestamptz, '-infinity'::timestamptz)
    order by a.alert_no
    limit $4::int
  ) e on e.of_company = h.org_id
  order by e.alert_no`;

/**
 * The company's newest alerts of the last $2 days, newest first, at most $3,
 * each with what is on hand and on order NOW: an alert says what happened,
 * and these say whether it still needs anybody.
 */
export const RECENT_ALERTS_SQL = `
  with ${STOCK_FIGURES}
  select ${ALERT_COLUMNS},
         coalesce(h.units, 0)::int as on_hand_now,
         coalesce(o.units, 0)::int as on_order_now,
         (p.active and coalesce(h.units, 0) <= p.reorder_level)::int as low_now
  ${ALERTS_WITH_THEIR_PRODUCTS}
  left join on_hand h on h.org_id = a.org_id and h.product_id = a.product_id
  left join on_order o on o.org_id = a.org_id and o.product_id = a.product_id
  where a.org_id = $1 and a.happened_at > now() - make_interval(days => $2::int)
  order by a.alert_no desc
  limit $3::int`;

/**
 * Writes what became of the email of one movement's alerts: $3 is sent or
 * failed, $4 how many managers it went to, $5 why it failed. Only alerts
 * that are still due are touched, so an outcome is written once.
 */
export const NOTE_EMAIL_SQL = `
  update stock_alerts a
  set email = $3::text, email_to = $4::int, email_note = $5::text, emailed_at = clock_timestamp()
  where a.org_id = $1 and a.movement_id = $2::int and a.email = 'due'
  returning a.alert_no`;

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const ALERT_QUERIES = { EMAIL_DECISION_SQL, INSERT_ALERTS_SQL, LAST_ALERT_SQL, POLL_ALERTS_SQL, RECENT_ALERTS_SQL, NOTE_EMAIL_SQL };

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

/** A product that a movement made low, as the movement knows it. */
export type BecameLow = { productId: number; sku: string; name: string; unit: string; onHand: number; reorderLevel: number };

/** One alert that was recorded. */
export type RecordedAlert = { alert: number; sku: string; name: string; unit: string; on_hand: number; reorder_level: number };

/** The alerts of one movement, and what was decided about their email. */
export type RecordedAlerts = { email: EmailDecision; happened_at: string; products: RecordedAlert[] };

/**
 * Records the alerts of a movement that was just written, in its own
 * transaction, or nothing when no product became low. The caller holds the
 * company's lock.
 */
export async function recordAlerts(db: Database, orgId: string, movement: number, becameLow: BecameLow[]): Promise<RecordedAlerts | null> {
  if (becameLow.length === 0) return null;
  const decision = (await db(EMAIL_DECISION_SQL, [orgId])).rows[0];
  const email: EmailDecision = Number(decision?.wanted) !== 1 ? "off" : Number(decision?.mailed_today) >= MOST_MAILED_CHANGES_A_DAY ? "limit" : "due";

  const lines = becameLow.map((line, at) => ({ at: at + 1, product_id: line.productId, on_hand: line.onHand, reorder_level: line.reorderLevel }));
  const written = (await db(INSERT_ALERTS_SQL, [orgId, movement, JSON.stringify(lines), email])).rows;
  if (written.length !== becameLow.length) throw new ServerFault("A movement's alerts could not be written whole.");

  const numberOf = new Map(written.map((row) => [Number(row.product_id), Number(row.alert_no)]));
  return {
    email,
    happened_at: String(written[0]?.happened_at),
    products: becameLow.map((line) => {
      const alert = numberOf.get(line.productId);
      if (alert === undefined) throw new ServerFault("An alert that was written has gone missing.");
      return { alert, sku: line.sku, name: line.name, unit: line.unit, on_hand: line.onHand, reorder_level: line.reorderLevel };
    }),
  };
}

/** What became of an email that was due. */
export type EmailOutcome = { state: "sent"; to: number } | { state: "failed"; note: string };

/** Writes what became of the email of a movement's alerts. How many alerts it was written on: 0 when it was written already. */
export async function noteEmail(db: Database, orgId: string, movement: number, outcome: EmailOutcome): Promise<number> {
  const params = outcome.state === "sent" ? [orgId, movement, "sent", outcome.to, null] : [orgId, movement, "failed", null, outcome.note.slice(0, 200)];
  return (await db(NOTE_EMAIL_SQL, params)).rows.length;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** One alert, as it is read back. */
export type Alert = {
  alert: number;
  happened_at: string;
  sku: string;
  name: string;
  unit: string;
  on_hand: number;
  reorder_level: number;
  /** The stock movement that caused it, and what kind of movement that was. */
  movement: number;
  kind: MovementKind;
  email: EmailState;
  email_to: number | null;
  email_note: string | null;
};

/** An alert with what is true of its product now. */
export type AlertNow = Alert & { on_hand_now: number; on_order_now: number; low_now: boolean };

const isEmailState = (state: string): state is EmailState => (EMAIL_STATES as readonly string[]).includes(state);

function alertOf(row: Record<string, unknown>): Alert {
  const email = String(row.email);
  if (!isEmailState(email)) throw new ServerFault("An alert holds an email state this server does not write.");
  return {
    alert: Number(row.alert_no),
    happened_at: String(row.happened_at),
    sku: String(row.sku),
    name: String(row.name),
    unit: String(row.unit),
    on_hand: Number(row.on_hand),
    reorder_level: Number(row.reorder_level),
    movement: Number(row.movement),
    kind: String(row.kind) as MovementKind,
    email,
    email_to: row.email_to === null || row.email_to === undefined ? null : Number(row.email_to),
    email_note: row.email_note === null || row.email_note === undefined ? null : String(row.email_note),
  };
}

/** The number of the company's newest alert: 0 before its first. */
export async function lastAlertOf(db: Database, orgId: string): Promise<number> {
  return Number((await db(LAST_ALERT_SQL, [orgId])).rows[0]?.last_no ?? 0);
}

export type AlertsRead = {
  alerts: Alert[];
  /** The number the next poll starts after. */
  through: number;
  hasMore: boolean;
  /** Alerts after the cursor were left out: they are older than the chat app asked for, or the cursor is ahead of the log. */
  truncated: boolean;
};

/** The alerts after a number, oldest first, as events/poll gives them. */
export async function alertsAfter(db: Database, orgId: string, query: { after: number; oldest: string | null; most: number }): Promise<AlertsRead> {
  const rows = (await db(POLL_ALERTS_SQL, [orgId, query.after, query.oldest, query.most + 1])).rows;
  const lastNo = Number(rows[0]?.last_no ?? 0);
  // A cursor ahead of the log: the log was replaced. It starts again from the newest alert, and says so.
  if (query.after > lastNo) return { alerts: [], through: lastNo, hasMore: false, truncated: true };
  const found = rows.filter((row) => row.alert_no !== null && row.alert_no !== undefined).map(alertOf);
  const hasMore = found.length > query.most;
  const alerts = found.slice(0, query.most);
  const last = alerts.at(-1);
  return {
    alerts,
    // With more to come, the next poll starts right after the last alert given. Otherwise everything up to the
    // newest was looked at, and the cursor moves on to it.
    through: hasMore && last ? last.alert : lastNo,
    hasMore,
    truncated: Number(rows[0]?.skipped ?? 0) > 0,
  };
}

/** The company's newest alerts of the last `days` days, newest first, with what is true of each product now. */
export async function recentAlerts(db: Database, orgId: string, days: number, most: number): Promise<AlertNow[]> {
  const rows = (await db(RECENT_ALERTS_SQL, [orgId, days, most])).rows;
  return rows.map((row) => ({ ...alertOf(row), on_hand_now: Number(row.on_hand_now), on_order_now: Number(row.on_order_now), low_now: Number(row.low_now) === 1 }));
}
