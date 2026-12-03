// Stripe's webhook (step 20): how a company's plan changes. POST /stripe/webhook.
//
// Payment happens on Stripe's page, outside the chat. Stripe then tells this
// server what happened, by a web request signed with the webhook's secret.
// That request, and nothing else, changes a company's plan: not a tool, not a
// screen, not a model saying "they paid".
//
// FOR EACH EVENT, in this order:
//   1. The signature, on the body exactly as it came (see stripe.ts). Without
//      a signature that fits, nothing is read: 400.
//   2. The company, ONLY from the server's own record: the Checkout Session
//      the server made for that company, or the subscription Stripe started
//      from it. The session's metadata and client_reference_id are never read,
//      so an event about a session nobody made here, or one whose metadata
//      names another company, changes nothing. The webhook has no signed-in
//      person, so the record is found by the one narrow lookup that runs with
//      no company set (companyOfStripeObject in for-tenant.ts).
//   3. In ONE transaction for that company, set as for any call (forBilling):
//      the event is noted, and if it was noted before, nothing more happens
//      (Stripe may send an event twice); the plan is set only if the event is
//      not older than the one that last changed it (Stripe may send events out
//      of order); a completed session is noted.
//   4. 200 when it is done, or when the event is not for this server; 500 when
//      it failed, so that Stripe sends it again later.
//
// One log line for each event: its type, how it ended and the company. Never
// an amount, a name or an email address.

import { BILLING_QUERIES, type PlanStatus } from "./billing";
import { companyOfStripeObject, forBilling } from "./for-tenant";
import type { Database } from "./db";
import { safeToLog } from "./failures";
import type { PaidPlan } from "./plans";
import { type StripeEvent, planOfPrice, verifiedEvent } from "./stripe";
import { tenantKey } from "./tenant";

const { RECORD_EVENT_SQL, SESSION_SQL, SET_PLAN_SQL, COMPLETE_SESSION_SQL } = BILLING_QUERIES;

/** The most a webhook's body may hold. Stripe's events are a few kilobytes. */
export const MOST_WEBHOOK_BYTES = 256 * 1024;

/**
 * The events this server acts on. Stripe may be told to send others: they are answered 200 and left alone.
 *
 * A Checkout paid by a method that settles later (a bank debit, say) is first "completed" but unpaid, and later
 * succeeds or fails: checkout.session.async_payment_succeeded puts the company on its plan then, as a paid completion
 * does at once (Stripe's advice: fulfil on both, and only when the session is not unpaid).
 */
export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

/** How an event ended, for the log. */
export type EventOutcome = "applied" | "duplicate" | "older" | "not-ours" | "ignored" | "not-paid";

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** Stripe's status of a subscription, as this server's: active and trialing count as paid; past_due is still paid for a while; anything that has ended is canceled. */
export function statusOf(stripeStatus: unknown): PlanStatus | null {
  switch (stripeStatus) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
      return "past_due";
    case "canceled":
    case "unpaid":
    case "incomplete_expired":
    case "paused":
      return "canceled";
    default:
      // "incomplete": the first payment is not through yet. Nothing changes until it is.
      return null;
  }
}

/** Answers POST /stripe/webhook. */
export async function stripeWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MOST_WEBHOOK_BYTES) return new Response("Too large", { status: 413 });
  const body = await request.text();
  if (body.length > MOST_WEBHOOK_BYTES) return new Response("Too large", { status: 413 });

  const event = await verifiedEvent(body, request.headers.get("stripe-signature"));
  if (!event) {
    console.log(JSON.stringify({ event: "stripe_event", outcome: "bad-signature" }));
    return new Response("The signature does not fit.", { status: 400 });
  }

  let outcome: EventOutcome;
  let company: string | null = null;
  try {
    ({ outcome, company } = await handle(event));
  } catch (error) {
    console.error(JSON.stringify({ event: "stripe_event", type: event.type, id: event.id, outcome: "failed", ...safeToLog(error) }));
    return new Response("Not done. Send it again later.", { status: 500 });
  }
  console.log(JSON.stringify({ event: "stripe_event", type: event.type, id: event.id, outcome, ...(company ? { tenant: tenantKey({ orgId: company }) } : {}) }));
  return Response.json({ received: true });
}

/** Acts on one checked event. */
export async function handle(event: StripeEvent): Promise<{ outcome: EventOutcome; company: string | null }> {
  const object = event.data.object;
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded" || event.type === "checkout.session.async_payment_failed") {
    const sessionId = text(object.id);
    if (sessionId === null) return { outcome: "ignored", company: null };
    // The company the server made this session for. Never the session's metadata or client_reference_id.
    const company = await companyOfStripeObject("session", sessionId);
    if (company === null) return { outcome: "not-ours", company: null };
    // A payment that failed later changes nothing: the company stays where it was.
    if (event.type === "checkout.session.async_payment_failed") return { outcome: "not-paid", company };
    const paid = event.type === "checkout.session.async_payment_succeeded" || object.payment_status === "paid" || object.payment_status === "no_payment_required";
    const outcome = await forBilling(company, (db) => completeCheckout(db, company, event, sessionId, paid), "write");
    return { outcome, company };
  }
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscriptionId = text(object.id);
    if (subscriptionId === null) return { outcome: "ignored", company: null };
    const company = await companyOfStripeObject("subscription", subscriptionId);
    if (company === null) return { outcome: "not-ours", company: null };
    const status = event.type === "customer.subscription.deleted" ? "canceled" : statusOf(object.status);
    const outcome = await forBilling(company, (db) => changeSubscription(db, company, event, subscriptionId, status, priceOfSubscription(object)), "write");
    return { outcome, company };
  }
  return { outcome: "ignored", company: null };
}

/** The first price of a subscription's items, where Stripe puts it. */
function priceOfSubscription(subscription: Record<string, unknown>): string | null {
  const items = subscription.items as { data?: { price?: { id?: unknown } }[] } | undefined;
  return text(items?.data?.[0]?.price?.id);
}

/** Notes the event; true the first time, false when it was noted before. */
async function firstTime(db: Database, company: string, event: StripeEvent): Promise<boolean> {
  return (await db(RECORD_EVENT_SQL, [company, event.id, event.type, event.created])).rows.length === 1;
}

/** A Checkout Session was completed: the company is on the plan recorded with the session. */
async function completeCheckout(db: Database, company: string, event: StripeEvent, sessionId: string, paid: boolean): Promise<EventOutcome> {
  if (!(await firstTime(db, company, event))) return "duplicate";
  const recorded = (await db(SESSION_SQL, [company, sessionId])).rows[0];
  const plan = recorded?.plan;
  if (plan !== "pro" && plan !== "team") return "not-ours";
  // A payment that is not through yet (a bank transfer, say) changes nothing: the subscription's event will, once it is.
  if (!paid) return "not-paid";
  const set = await db(SET_PLAN_SQL, [company, plan, "active", text(event.data.object.customer), text(event.data.object.subscription), event.created]);
  await db(COMPLETE_SESSION_SQL, [company, sessionId]);
  return set.rows.length === 1 ? "applied" : "older";
}

/** A subscription changed or ended: the plan follows its price, and its status follows Stripe's. */
async function changeSubscription(db: Database, company: string, event: StripeEvent, subscriptionId: string, status: PlanStatus | null, price: string | null): Promise<EventOutcome> {
  if (!(await firstTime(db, company, event))) return "duplicate";
  if (status === null) return "ignored";
  // The plan of the subscription's price; a price this server does not sell keeps the plan the company is on.
  const current = (await db(BILLING_QUERIES.PLAN_SQL, [company])).rows[0];
  const plan: PaidPlan | null = planOfPrice(price) ?? (current?.plan === "pro" || current?.plan === "team" ? current.plan : null);
  if (plan === null) return "ignored";
  const set = await db(SET_PLAN_SQL, [company, plan, status, text(event.data.object.customer), subscriptionId, event.created]);
  return set.rows.length === 1 ? "applied" : "older";
}
