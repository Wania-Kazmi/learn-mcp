// The pages of paying (step 20), outside the chat:
//
//   /billing/checkout    the door to Stripe's page, behind an upgrade link (see billing-links.ts)
//   /billing/done        where Stripe sends the person back after paying
//   /billing/cancelled   where Stripe sends the person back when they go back without paying
//   /plans               what each plan includes and costs, with no checkout on it
//
// THE DOOR TO STRIPE checks, in this order, before it asks Stripe for
// anything (a company that pays already goes to Stripe's customer portal
// instead, to change its running subscription): the link is whole; the browser is signed in (if not, the sign-in
// page, and then this same link again); the signed-in person is the one the
// link was made for, in the company it names (the seal holds both); the link
// has not run out; and that person is an admin of the company RIGHT NOW. Only
// then does the server make a Checkout Session, record it for the company,
// and send the browser to Stripe. The record is what the webhook finds the
// company by (see stripe-webhook.ts).
//
// A PAGE IS NEVER A PROOF OF PAYMENT. /billing/done says the plan changes when
// Stripe confirms; it changes nothing itself. Anyone could open it.

import { createAuth } from "./auth";
import { readPlan, recordCheckoutSession } from "./billing";
import { readCheckoutLink } from "./billing-links";
import { currentRole } from "./companies";
import { safeToLog } from "./failures";
import { messagePage, plansPage, signInPage } from "./pages";
import { PLANS, PLAN_NAMES } from "./plans";
import { StripeNotSetUp, createCheckoutSession, createPortalSession } from "./stripe";
import { tenantKey } from "./tenant";

/** What a company id may look like (the same rule as tenant.ts). */
const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** GET /billing/checkout: the door to Stripe's page (see the top of this file). */
export async function showCheckout(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const company = url.searchParams.get("company") ?? "";
  const sealed = url.searchParams.get("s") ?? "";
  if (!COMPANY_ID.test(company) || !/^[A-Za-z0-9._-]{10,400}$/.test(sealed)) {
    return messagePage("This upgrade link is not complete", "Ask for a new one in the chat.");
  }

  // The sign-in server is built only now, when it is about to be used (see showInvitation in index.ts).
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return signInPage({ forUpgrade: true });

  const link = await readCheckoutLink(company, session.user.id, sealed);
  if (link.kind === "not-for-this-person") {
    return messagePage("This upgrade link was made for someone else", "Sign in as the admin who asked for it, or ask for a new link in the chat.", 403);
  }
  if (link.kind === "expired") return messagePage("This upgrade link has run out", "Ask for a new one in the chat: a link works for 30 minutes.");
  // An admin when the link was made may not be one now.
  if ((await currentRole(env.DB, company, session.user.id)) !== "admin") {
    return messagePage("Only an admin can change the plan", "Ask an admin of your company to upgrade it.", 403);
  }

  const current = await readPlan(company);
  if (current.plan === link.plan || (current.plan === "team" && link.plan === "pro")) {
    return messagePage(`Your company is on ${PLANS[current.plan].title} already`, "Nothing to pay. Go back to the chat.", 200);
  }

  // A company that pays already (Pro, asking for Team) changes its running subscription in Stripe's customer portal:
  // a new Checkout would start a second subscription, billed beside the first. The plan changes when Stripe's
  // customer.subscription.updated event says so, as for every change.
  if (current.customer !== null && (current.status === "active" || current.status === "past_due")) {
    try {
      const portal = await createPortalSession(current.customer, new URL("/billing/done", url.origin).href);
      console.log(JSON.stringify({ event: "portal_opened", tenant: tenantKey({ orgId: company }), plan: link.plan }));
      return Response.redirect(portal.url, 303);
    } catch (error) {
      console.error(JSON.stringify({ event: "portal_not_opened", ...safeToLog(error) }));
      return error instanceof StripeNotSetUp
        ? messagePage("Payments are not set up on this server", "Whoever runs it must give it a Stripe test-mode key. Nothing was changed.", 503)
        : messagePage("Stripe's customer portal could not be opened", "Nothing was changed. Whoever runs Stockroom must save the portal's settings in Stripe's dashboard, or try again in a moment.", 503);
    }
  }

  let checkout: Awaited<ReturnType<typeof createCheckoutSession>>;
  try {
    checkout = await createCheckoutSession({
      plan: link.plan,
      customer: current.customer,
      company,
      successUrl: new URL("/billing/done", url.origin).href,
      cancelUrl: new URL("/billing/cancelled", url.origin).href,
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "checkout_not_made", ...safeToLog(error) }));
    return error instanceof StripeNotSetUp
      ? messagePage("Payments are not set up on this server", "Whoever runs it must give it a Stripe test-mode key and the plans' prices. Nothing was charged.", 503)
      : messagePage("Stripe could not be reached just now", "Nothing was charged. Open the link again in a moment.", 503);
  }
  // The record the webhook finds the company by. Without it, the session's payment would change nothing, so the
  // person is sent to Stripe only once it is saved.
  await recordCheckoutSession(company, checkout.id, link.plan, session.user.id);
  console.log(JSON.stringify({ event: "checkout_started", tenant: tenantKey({ orgId: company }), plan: link.plan }));
  return Response.redirect(checkout.url, 303);
}

/** GET /billing/done. */
export function checkoutDone(): Response {
  return messagePage("Thank you", "Your plan changes as soon as Stripe confirms the payment, usually within a minute. Go back to the chat and ask about your plan.", 200);
}

/** GET /billing/cancelled. */
export function checkoutCancelled(): Response {
  return messagePage("Nothing was paid", "Your plan stays as it was. Go back to the chat.", 200);
}

/** GET /plans. */
export function showPlans(): Response {
  return plansPage(PLAN_NAMES.map((name) => PLANS[name]));
}
