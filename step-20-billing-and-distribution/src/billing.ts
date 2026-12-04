// What the server knows about a company's plan (step 20), and the queries
// that read and change it.
//
// WHERE. On the SHARED database, for every company, through forBilling (see
// for-tenant.ts): what Stockroom knows about a customer, kept like the tenants
// table. The tables are in db/migrations/0023_billing.sql, under the same
// forced policies as every other table with company data.
//
// WHO CHANGES IT. Only Stripe's webhook (see stripe-webhook.ts), after it has
// checked Stripe's signature and found the company from the server's own
// record. No tool changes a plan: a tool can only give an admin a link to
// Stripe's page. So a model cannot talk a company into a plan it has not paid
// for, and a page in the chat cannot either.
//
// THE PLAN DECIDES ON EVERY CALL, so it is read from the database on every
// call (see plan-check.ts), never from a copy: settings.ts's rule, a copy is
// for showing, not for deciding.

import type { Database } from "./db";
import { forBilling } from "./for-tenant";
import { PAID_PLANS, type PaidPlan, type PlanName } from "./plans";

/** How a paid plan stands, as Stripe last said. */
export const STATUSES = ["active", "past_due", "canceled"] as const;
export type PlanStatus = (typeof STATUSES)[number];

/** A company's plan, as it decides calls now. */
export type CompanyPlan = Readonly<{
  /** The plan that counts now: Free for a company that never paid, or whose subscription ended. */
  plan: PlanName;
  /** How its paid plan stands; "none" for a company that never paid. */
  status: PlanStatus | "none";
  /** The company's customer at Stripe, once it has paid: its next Checkout uses the same one. */
  customer: string | null;
}>;

export const PLAN_SQL = `
  select plan, status, stripe_customer_id as customer
  from company_plans
  where org_id = $1`;

// A Checkout Session the server made, for one company, one plan and the admin who asked.
export const RECORD_SESSION_SQL = `
  insert into checkout_sessions (org_id, stripe_session_id, plan, created_by)
  values ($1, $2, $3, $4)`;

export const SESSION_SQL = `
  select plan, created_by
  from checkout_sessions
  where org_id = $1 and stripe_session_id = $2`;

export const COMPLETE_SESSION_SQL = `
  update checkout_sessions
     set completed_at = now()
   where org_id = $1 and stripe_session_id = $2 and completed_at is null`;

// An event is noted the first time it comes, and only then gives back its id: the second time, nothing more happens.
export const RECORD_EVENT_SQL = `
  insert into stripe_events (org_id, event_id, event_type, made_at)
  values ($1, $2, $3, to_timestamp($4))
  on conflict (org_id, event_id) do nothing
  returning event_id`;

// The plan, as an event says. An event made EARLIER than the one that last changed the row changes nothing (the
// where clause), so an older event that arrives late cannot undo a newer one: it gives back no row.
export const SET_PLAN_SQL = `
  insert into company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, changed_by_event_at)
  values ($1, $2, $3, $4, $5, to_timestamp($6))
  on conflict (org_id) do update
     set plan                   = excluded.plan,
         status                 = excluded.status,
         stripe_customer_id     = coalesce(excluded.stripe_customer_id, company_plans.stripe_customer_id),
         stripe_subscription_id = coalesce(excluded.stripe_subscription_id, company_plans.stripe_subscription_id),
         changed_by_event_at    = excluded.changed_by_event_at,
         updated_at             = now()
   where company_plans.changed_by_event_at <= excluded.changed_by_event_at
  returning plan`;

export const BILLING_QUERIES = { PLAN_SQL, RECORD_SESSION_SQL, SESSION_SQL, COMPLETE_SESSION_SQL, RECORD_EVENT_SQL, SET_PLAN_SQL };

const isPaidPlan = (value: unknown): value is PaidPlan => typeof value === "string" && (PAID_PLANS as readonly string[]).includes(value);
const isStatus = (value: unknown): value is PlanStatus => typeof value === "string" && (STATUSES as readonly string[]).includes(value);

/** A company's plan from its row: Free with no row, and Free again once its subscription has ended. */
export function planOf(row: Readonly<Record<string, unknown>> | null | undefined): CompanyPlan {
  if (!row) return { plan: "free", status: "none", customer: null };
  // A row the code does not understand counts as an ended plan: a call is never given more than was paid for.
  const status = isStatus(row.status) ? row.status : "canceled";
  const plan = isPaidPlan(row.plan) && status !== "canceled" ? row.plan : "free";
  return { plan, status, customer: typeof row.customer === "string" ? row.customer : null };
}

/** Reads a company's plan in a transaction of the database work given. */
export async function planIn(db: Database, orgId: string): Promise<CompanyPlan> {
  return planOf((await db(PLAN_SQL, [orgId])).rows[0]);
}

/** Reads a company's plan, now, from the database. */
export function readPlan(orgId: string): Promise<CompanyPlan> {
  return forBilling(orgId, (db) => planIn(db, orgId));
}

/** Records a Checkout Session the server made for a company. */
export async function recordCheckoutSession(orgId: string, sessionId: string, plan: PaidPlan, userId: string): Promise<void> {
  await forBilling(orgId, (db) => db(RECORD_SESSION_SQL, [orgId, sessionId, plan, userId]), "write");
}
