// Stripe, as the tests see it (step 20): no key, no network.
//
// The server talks to Stripe in two ways (see src/stripe.ts): it asks for a
// Checkout Session, and it receives signed events at /stripe/webhook. The
// tests answer the first with a made-up session, and send the second
// themselves, signed with the tests' own webhook secret (vitest.config.ts),
// exactly as Stripe signs them. Nothing here reaches Stripe.

import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import { signatureOf } from "../src/stripe";

/** One Checkout Session the server asked the stand-in for, with what it sent. */
export type MadeSession = { id: string; form: URLSearchParams; headers: Headers };

/**
 * Answers the server's calls to Stripe's API until restore(). Every other
 * address goes on as before: the tests reach their own database by fetch too.
 * Any other call to Stripe is a mistake of the test.
 */
export function fakeStripe(options: { fail?: boolean } = {}) {
  const made: MadeSession[] = [];
  /** The customer portal sessions asked for, with what was sent. */
  const portals: { form: URLSearchParams }[] = [];
  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
    if (options.fail) return Response.json({ error: { message: "made-up failure" } }, { status: 500 });
    if (request.url === "https://api.stripe.com/v1/billing_portal/sessions") {
      portals.push({ form: new URLSearchParams(await request.text()) });
      const id = `bps_${crypto.randomUUID().replaceAll("-", "")}`;
      return Response.json({ id, object: "billing_portal.session", url: `https://billing.stripe.com/p/session/test_${id.slice(4)}` });
    }
    if (request.url !== "https://api.stripe.com/v1/checkout/sessions") throw new Error(`The tests answer only for Checkout Sessions and the customer portal, not ${request.url}`);
    const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
    made.push({ id, form: new URLSearchParams(await request.text()), headers: request.headers });
    return Response.json({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}` });
  });
  return { made, portals, restore: () => spy.mockRestore() };
}

let nextEvent = 1;

/** A Stripe event, as Stripe would send it. `created` is in seconds. */
export function stripeEvent(type: string, object: Record<string, unknown>, options: { id?: string; created?: number; livemode?: boolean } = {}) {
  return {
    id: options.id ?? `evt_test${Date.now()}${nextEvent++}`,
    object: "event",
    type,
    created: options.created ?? Math.floor(Date.now() / 1000),
    livemode: options.livemode ?? false,
    data: { object },
  };
}

/** The Stripe-Signature header of a body, signed now (or at `time`) with the tests' webhook secret, or another. */
export async function signatureHeader(body: string, options: { time?: number; secret?: string } = {}): Promise<string> {
  const time = options.time ?? Math.floor(Date.now() / 1000);
  return `t=${time},v1=${await signatureOf(options.secret ?? env.STRIPE_WEBHOOK_SECRET, time, body)}`;
}

/** Sends an event to the Worker's webhook, signed as Stripe signs it, unless the test gives its own header. */
export async function sendStripeEvent(event: unknown, options: { header?: string | null; body?: string } = {}): Promise<Response> {
  const body = options.body ?? JSON.stringify(event);
  const header = options.header === undefined ? await signatureHeader(body) : options.header;
  return exports.default.fetch(
    new Request("http://localhost/stripe/webhook", { method: "POST", body, headers: { Host: "localhost", "content-type": "application/json", ...(header === null ? {} : { "stripe-signature": header }) } }),
  );
}

/** A completed Checkout Session's event: paid, with the customer and the subscription Stripe made. */
export function checkoutCompleted(sessionId: string, more: Record<string, unknown> = {}, options: { created?: number; id?: string } = {}) {
  const suffix = sessionId.slice(-12);
  return stripeEvent(
    "checkout.session.completed",
    { id: sessionId, object: "checkout.session", mode: "subscription", payment_status: "paid", status: "complete", customer: `cus_${suffix}`, subscription: `sub_${suffix}`, ...more },
    options,
  );
}

/** A subscription's event: updated (to a price and a status) or deleted. */
export function subscriptionEvent(kind: "updated" | "deleted", subscriptionId: string, status: string, price: string, options: { created?: number; id?: string } = {}) {
  return stripeEvent(`customer.subscription.${kind}`, { id: subscriptionId, object: "subscription", status, customer: `cus_${subscriptionId.slice(4)}`, items: { data: [{ price: { id: price } }] } }, options);
}
