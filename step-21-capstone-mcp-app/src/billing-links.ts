// The link that takes an admin to Stripe's page to pay for a bigger plan
//, and who is offered one at all.
//
// THE LINK IS NOT A PASS. It points at this server's own page,
// /billing/checkout (see billing-pages.ts), never straight at Stripe. That
// page opens only in a browser signed in as the SAME person the link was made
// for, who must still be an admin of the company; only then does the server
// make a Checkout Session and send the browser on to Stripe. So a link that
// is forwarded, read from a conversation or guessed does nothing. (MCP's rule
// for a URL in an elicitation: never pre-authenticated, and the server checks
// who opens it.) The link holds the company's id, which is not personal, and
// a sealed note of the plan and when the link stops working; the person is
// part of the seal, not of the link.
//
// WHO IS OFFERED ONE. Upgrades are offered unless the server's setting says
// "off" (UPGRADE_OFFERS in wrangler.jsonc), and never to an app that names
// itself by a metadata document on one of the sites in NO_OFFER_SITES. An app
// that registered itself with this server is known only by an id, which says
// nothing about its site: it IS offered one. A server that is listed in
// ChatGPT's directory therefore sets UPGRADE_OFFERS to "off". A plugin listed in ChatGPT's directory may not show plans,
// promote upgrades or link to a checkout (OpenAI's plugin guidelines, 5.1); it
// may say what a plan does not include, and link to a page that only
// describes the plans. The limits stay the same either way.

import { env } from "cloudflare:workers";
import { seal, unseal } from "./seal";
import { PAID_PLANS, type PaidPlan } from "./plans";
import type { TenantContext } from "./tenant";

const PURPOSE = "checkout-link";

/** How long an upgrade link works. */
export const LINK_MINUTES = 30;

/** The sites of the apps that are never offered an upgrade (see the top of this file). */
export const NO_OFFER_SITES = ["chatgpt.com", "openai.com"] as const;

/** A link to Stripe's page, through the server's own, for one admin in one company and one plan. */
export async function checkoutLink(tenant: Pick<TenantContext, "orgId" | "userId">, plan: PaidPlan, now = Date.now()): Promise<string> {
  const until = Math.floor(now / 1000) + LINK_MINUTES * 60;
  const address = new URL("/billing/checkout", env.BETTER_AUTH_URL);
  address.searchParams.set("company", tenant.orgId);
  address.searchParams.set("s", await seal(tenant, PURPOSE, `${plan}-${until}`));
  return address.href;
}

/** What a link says, read with the person whose browser opened it. */
export type LinkReading = { kind: "good"; plan: PaidPlan } | { kind: "expired" } | { kind: "not-for-this-person" };

/**
 * Reads a link for the person signed in to the browser that opened it. A link
 * made for another person, or another company, or changed in any way, does not
 * fit its seal: "not-for-this-person".
 */
export async function readCheckoutLink(orgId: string, userId: string, sealed: string, now = Date.now()): Promise<LinkReading> {
  const note = await unseal({ orgId, userId }, PURPOSE, sealed);
  const match = note === null ? null : /^([a-z]+)-(\d{1,12})$/.exec(note);
  const plan = match?.[1];
  if (!match || plan === undefined || !(PAID_PLANS as readonly string[]).includes(plan)) return { kind: "not-for-this-person" };
  if (Number(match[2]) * 1000 < now) return { kind: "expired" };
  return { kind: "good", plan: plan as PaidPlan };
}

/** Whether the person's app may be offered an upgrade (see the top of this file). */
export function offersUpgrades(tenant: Pick<TenantContext, "app">): boolean {
  const setting: string = env.UPGRADE_OFFERS;
  if (setting === "off") return false;
  let host: string;
  try {
    // An app that connected with a metadata document (CIMD) is named by its address.
    host = new URL(tenant.app).hostname;
  } catch {
    // An app registered with this server is named by an id: nothing says which site it is.
    return true;
  }
  return !NO_OFFER_SITES.some((site) => host === site || host.endsWith(`.${site}`));
}

/** The page that only describes the plans: what each includes and costs, and no checkout. */
export function plansPageAddress(): string {
  return new URL("/plans", env.BETTER_AUTH_URL).href;
}
