// Stripe, in TEST MODE ONLY (step 20): the one thing this server asks of it,
// and how it checks what Stripe sends back.
//
// THE ONLY FILE THAT READS STRIPE'S SECRETS (ARCHITECTURE.md, rule 3):
//   STRIPE_SECRET_KEY      makes Checkout Sessions. Only a test key is taken
//                          (sk_test_ or rk_test_): a live key is refused, so
//                          this server can never charge a real card.
//   STRIPE_WEBHOOK_SECRET  checks the signature on every webhook.
// Neither goes into a log, a tool's answer or a page.
//
// NO STRIPE LIBRARY. The server needs two things: to make a Checkout Session
// (one form-encoded POST) and to check a webhook's signature (one HMAC). Both
// are short, written out here, and tested; a library would add a dependency
// and a larger bundle for that. The API version is the Stripe account's own
// (no Stripe-Version header): the fields read here are the same in every
// recent version.

import { env } from "cloudflare:workers";
import { z } from "zod";
import type { PaidPlan } from "./plans";

const API = "https://api.stripe.com/v1";

/** How far a webhook's signed time may be from now: Stripe's own libraries allow 5 minutes. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Thrown when Stripe is not set up, or set up with a live key. The person is told the server cannot take payments now. */
export class StripeNotSetUp extends Error {
  override name = "StripeNotSetUp";
}

/** Whether a key is one of Stripe's test-mode keys (a secret or a restricted one). A live key never is. */
export const isTestModeKey = (key: unknown): key is string => typeof key === "string" && /^(sk|rk)_test_[A-Za-z0-9]{8,250}$/.test(key);

/** The test key, or a StripeNotSetUp. Never a live key. */
function testKey(): string {
  const key: unknown = env.STRIPE_SECRET_KEY;
  if (typeof key !== "string" || key === "") throw new StripeNotSetUp("STRIPE_SECRET_KEY is not set.");
  if (!isTestModeKey(key)) throw new StripeNotSetUp("STRIPE_SECRET_KEY is not a Stripe test-mode key. This server takes test mode only.");
  return key;
}

/** The Stripe price of each paid plan, by its id (not a secret: wrangler.jsonc). */
export function priceOf(plan: PaidPlan): string {
  const price: string = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
  if (!/^price_[A-Za-z0-9]{4,250}$/.test(price)) throw new StripeNotSetUp(`The Stripe price of the ${plan} plan is not set (STRIPE_PRICE_${plan.toUpperCase()}).`);
  return price;
}

/** The paid plan a Stripe price is, or null for a price this server does not sell. */
export function planOfPrice(price: unknown): PaidPlan | null {
  if (typeof price !== "string") return null;
  if (price === env.STRIPE_PRICE_PRO) return "pro";
  if (price === env.STRIPE_PRICE_TEAM) return "team";
  return null;
}

const sessionSchema = z.object({
  id: z.string().regex(/^cs_test_[A-Za-z0-9]{1,250}$/),
  url: z.string().url().startsWith("https://"),
});
export type CheckoutSession = z.infer<typeof sessionSchema>;

/** What a Checkout Session is made with. */
export type NewCheckout = Readonly<{
  plan: PaidPlan;
  /** The company's Stripe customer, once it has paid before, so its subscriptions stay together. */
  customer: string | null;
  /** For people reading Stripe's dashboard only. The webhook NEVER reads it: it finds the company from the server's own record. */
  company: string;
  successUrl: string;
  cancelUrl: string;
}>;

/** How long Stripe keeps a Checkout Session open: Stripe allows 30 minutes to 24 hours. */
const SESSION_MINUTES = 35;

/** Makes a Checkout Session for one paid plan, and gives back its id and the address of Stripe's page. */
export async function createCheckoutSession(checkout: NewCheckout, now = Date.now()): Promise<CheckoutSession> {
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceOf(checkout.plan),
    "line_items[0][quantity]": "1",
    success_url: checkout.successUrl,
    cancel_url: checkout.cancelUrl,
    client_reference_id: checkout.company,
    expires_at: String(Math.floor(now / 1000) + SESSION_MINUTES * 60),
  });
  if (checkout.customer) form.set("customer", checkout.customer);
  const answer = await fetch(`${API}/checkout/sessions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${testKey()}`,
      "content-type": "application/x-www-form-urlencoded",
      // A session asked for twice (a retry) is made once.
      "idempotency-key": crypto.randomUUID(),
    },
    body: form,
  });
  if (!answer.ok) {
    // Stripe's message can quote what was sent: only the status is kept.
    throw new Error(`Stripe did not make the Checkout Session (HTTP ${answer.status}).`);
  }
  return sessionSchema.parse(await answer.json());
}

const portalSchema = z.object({
  id: z.string().regex(/^bps_[A-Za-z0-9]{1,250}$/),
  url: z.string().url().startsWith("https://"),
});

/**
 * A session of Stripe's customer portal for a company that pays already: its admin changes the plan there (Pro and
 * Team), the card, or cancels. Stripe's advice for every change to a running subscription: a second Checkout would
 * start a second subscription, billed beside the first. The portal's settings (which plans may be switched to) are a
 * configuration that npm run stripe:setup makes, named by STRIPE_PORTAL_CONFIGURATION in wrangler.jsonc.
 */
export async function createPortalSession(customer: string, returnUrl: string): Promise<{ id: string; url: string }> {
  // The settings npm run stripe:setup made: the two plans to switch between, cancelling at the end of the month.
  const configuration: string = env.STRIPE_PORTAL_CONFIGURATION;
  if (!/^bpc_[A-Za-z0-9]{4,250}$/.test(configuration)) throw new StripeNotSetUp("Stripe's customer portal is not set up (STRIPE_PORTAL_CONFIGURATION).");
  const answer = await fetch(`${API}/billing_portal/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${testKey()}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ customer, return_url: returnUrl, configuration }),
  });
  if (!answer.ok) throw new Error(`Stripe did not open the customer portal (HTTP ${answer.status}).`);
  return portalSchema.parse(await answer.json());
}

// ---------------------------------------------------------------------------
// The webhook's signature
// ---------------------------------------------------------------------------

/** The parts of an event the server reads. Everything else in it is ignored. */
export const stripeEventSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{1,250}$/),
  type: z.string().min(1).max(100),
  /** When Stripe made the event, in seconds. */
  created: z.number().int().positive(),
  livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export type StripeEvent = z.infer<typeof stripeEventSchema>;

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Two strings compared in the same time whatever they hold, so the time taken does not tell how much matched. */
function sameText(one: string, other: string): boolean {
  if (one.length !== other.length) return false;
  let difference = 0;
  for (let index = 0; index < one.length; index++) difference |= one.charCodeAt(index) ^ other.charCodeAt(index);
  return difference === 0;
}

/** The v1 signature of a body signed at a time: HMAC-SHA256 of "time.body" with the webhook's secret. */
export async function signatureOf(secret: string, time: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${time}.${body}`)));
}

/**
 * Checks a webhook's Stripe-Signature header against the raw body, exactly as
 * it came, and gives back the event, or null when anything is wrong: no
 * secret, no header, no v1 signature that fits, a time more than 5 minutes
 * from now, a body that is not an event, or an event from live mode. Only a
 * v1 signature counts (Stripe's v0 is for its own tests). The header's parts
 * may come in any order, and parts it does not know are ignored.
 */
export async function verifiedEvent(body: string, header: string | null, now = Date.now()): Promise<StripeEvent | null> {
  const secret: unknown = env.STRIPE_WEBHOOK_SECRET;
  if (typeof secret !== "string" || secret.length < 16 || header === null) return null;
  const parts = header.split(",").map((part) => part.split("=", 2) as [string, string | undefined]);
  const time = Number(parts.find(([name]) => name.trim() === "t")?.[1]);
  const signatures = parts.filter(([name, value]) => name.trim() === "v1" && value !== undefined).map(([, value]) => (value ?? "").trim());
  if (!Number.isInteger(time) || signatures.length === 0) return null;
  if (Math.abs(now / 1000 - time) > SIGNATURE_TOLERANCE_SECONDS) return null;

  const expected = await signatureOf(secret, time, body);
  if (!signatures.some((signature) => sameText(signature, expected))) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const event = stripeEventSchema.safeParse(parsed);
  // Test mode only: an event from live mode is not this server's.
  return event.success && !event.data.livemode ? event.data : null;
}
