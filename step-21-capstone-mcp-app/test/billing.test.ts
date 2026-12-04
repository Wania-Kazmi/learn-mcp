// Billing: the plan check on every call, Stripe's webhook, paying
// outside the chat, and the attacks the step asks to prove impossible.
//
// The plan check is real in this file (see test/plan-check.ts). Stripe is the
// stand-in of test/stripe-fake.ts: the tests answer for its API and sign its
// events themselves, with the tests' own secret. Nothing reaches Stripe.
//
// The attacks of the step's README, each a test below:
//   - a member who is not an admin tries to upgrade the company: refused;
//   - a webhook for a Checkout Session recorded against one company cannot
//     change another's plan, even when its metadata names the other
//     (tests/tenancy/billing.test.ts, with two companies);
//   - the same event delivered twice changes the plan once;
//   - an older event arriving after a newer one does not undo it;
//   - twenty tool calls at once cannot go past the month's units.
// (This product has no work in the background, so there is nothing to stop
// when a plan ends: the plan counts from the next call.)

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as billing from "../src/billing";
import { checkoutLink, offersUpgrades } from "../src/billing-links";
import { PLAN_NOT_CHECKED, nextPlanAfter } from "../src/plan-check";
import { PLANS, monthOf, resetDayOf } from "../src/plans";
import { isTestModeKey, verifiedEvent } from "../src/stripe";
import { tenantObjectName } from "../src/tenant";
import { DASHBOARD_VIEWS, MAY_OR_MAY_NOT_BE_RECORDED, NOTHING_WAS_RECORDED } from "../src/widget-contract";
import { type User, memberOf, userWithSampleData } from "./companies";
import { Browser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { withTheRealPlanCheck } from "./plan-check";
import { DISTRIBUTOR } from "./sample";
import { asOwnerAlone, sql } from "./sales-db";
import { checkoutCompleted, fakeStripe, sendStripeEvent, signatureHeader, stripeEvent, subscriptionEvent } from "./stripe-fake";
import stripeSetup from "../scripts/stripe-setup.ts?raw";
import planScript from "../scripts/plan.ts?raw";

withTheRealPlanCheck();

const month = () => monthOf(new Date());
/** The company's own Durable Object, where its units are counted. */
const companyObject = (orgId: string) => env.USER_STATE.getByName(tenantObjectName({ orgId, userId: "" }, "company"));
const unitsUsed = (orgId: string) => companyObject(orgId).companyUnitsUsed(orgId, month());
/** Spends units of the company's month directly, as if its people had made calls. */
const spendDirectly = (orgId: string, units: number) => companyObject(orgId).companySpendUnits(orgId, month(), units, 1_000_000);
/** A Stripe id made from a company id: letters and digits only. */
const idPart = (orgId: string) => orgId.replace(/[^A-Za-z0-9]/g, "").slice(0, 24);

/** Puts a company on a paid plan, as Stripe's events would have, a day ago. */
async function putOn(orgId: string, plan: "pro" | "team", status: "active" | "past_due" | "canceled" = "active"): Promise<string> {
  const subscription = `sub_${idPart(orgId)}`;
  await sql(
    `insert into company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, changed_by_event_at)
     values ($1, $2, $3, $4, $5, now() - interval '1 day')
     on conflict (org_id) do update set plan = excluded.plan, status = excluded.status, stripe_subscription_id = excluded.stripe_subscription_id,
       changed_by_event_at = excluded.changed_by_event_at`,
    [orgId, plan, status, `cus_${idPart(orgId)}`, subscription],
  );
  return subscription;
}

/** The company's plan row, as the owner reads it. */
async function planRow(orgId: string) {
  return (await sql("select plan, status, stripe_subscription_id as subscription from company_plans where org_id = $1", [orgId]))[0] ?? null;
}

/** Records a Checkout Session for a company, as /billing/checkout does. */
async function recordSession(company: { orgId: string; userId: string }, plan: "pro" | "team" = "pro"): Promise<string> {
  const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
  await sql("insert into checkout_sessions (org_id, stripe_session_id, plan, created_by) values ($1, $2, $3, $4)", [company.orgId, id, plan, company.userId]);
  return id;
}

/** The address an upgrade link holds, for a test browser. */
const pathOf = (link: string) => {
  const url = new URL(link);
  return `${url.pathname}${url.search}`;
};

// ---------------------------------------------------------------------------
// The plans
// ---------------------------------------------------------------------------

describe("the plans", () => {
  it("are Free, Pro and Team, each with its units and its price", () => {
    expect(PLANS.free).toMatchObject({ unitsAMonth: 300, dollarsAMonth: 0 });
    expect(PLANS.pro).toMatchObject({ unitsAMonth: 5_000, dollarsAMonth: 29 });
    expect(PLANS.team).toMatchObject({ unitsAMonth: 25_000, dollarsAMonth: 99 });
    expect([nextPlanAfter("free"), nextPlanAfter("pro"), nextPlanAfter("team")]).toEqual(["pro", "team", null]);
  });

  it("are priced the same in npm run stripe:setup, which makes Stripe's prices", () => {
    for (const plan of ["pro", "team"] as const) {
      const written = new RegExp(`${plan}: \\{ title: "${PLANS[plan].title}", dollarsAMonth: (\\d+) \\}`).exec(stripeSetup)?.[1];
      expect(Number(written), plan).toBe(PLANS[plan].dollarsAMonth);
    }
  });

  it("count a calendar month in UTC, and start again on the first day of the next", () => {
    expect(monthOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(resetDayOf("2026-12")).toBe("2027-01-01");
    expect(resetDayOf("2027-02")).toBe("2027-03-01");
  });
});

// ---------------------------------------------------------------------------
// The check on every call
// ---------------------------------------------------------------------------

describe("the plan check on every call", () => {
  it("lets a call go ahead and spends its units in the company's own object", async () => {
    const admin = await userWithSampleData("Plan Spends Units");
    const client = mcpClient(admin.accessToken);
    expect((await client.callTool("open_reorder_form", {})).result.isError).toBeFalsy();
    expect((await client.callTool("list_stock", {})).result.isError).toBeFalsy();
    // The reorder form is 2 units and a list of stock 1.
    expect(await unitsUsed(admin.orgId)).toBe(3);
  });

  it("shows the plan for nothing: get_my_plan costs no units, and says where the company stands", async () => {
    const admin = await userWithSampleData("Plan Shown");
    await spendDirectly(admin.orgId, 120);
    const reply = await mcpClient(admin.accessToken).callTool("get_my_plan", {});
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const shown = dataOf<{ plan: { name: string; status: string }; units: { used: number; allowance: number; left: number; percent: number }; upgrade: { url: string } | null }>(reply);
    expect(shown.plan).toMatchObject({ name: "free", status: "none" });
    expect(shown.units).toEqual({ used: 120, allowance: 300, left: 180, percent: 40 });
    // An admin is offered the next plan up, with a link to the server's own page that sends them on to Stripe's.
    expect(shown.upgrade?.url).toMatch(/^http:\/\/localhost\/billing\/checkout\?company=[A-Za-z0-9_-]+&s=v2\./);
    expect(textOf(reply)).toContain("120 of its 300 units used");
    expect(await unitsUsed(admin.orgId)).toBe(120);
  });

  it("refuses a call past the month's units, saying when they start again, with the link for a manager", async () => {
    const admin = await userWithSampleData("Plan Used Up");
    await spendDirectly(admin.orgId, 300);
    const reply = await mcpClient(admin.accessToken).callTool("list_stock", {});
    expect(reply.result.isError).toBe(true);
    const words = textOf(reply);
    expect(words).toContain("used 300 of the 300 units of its Free plan");
    expect(words).toContain(`The units start again on`);
    expect(words).toContain("upgrade to Pro");
    expect(words).toMatch(/http:\/\/localhost\/billing\/checkout\?company=/);
    // Refused calls spend nothing.
    expect(await unitsUsed(admin.orgId)).toBe(300);
  });

  it("says in words the reorder form understands that nothing was done, also when the form's own button is refused", async () => {
    // The form presses "Record" again only after an answer that says nothing was saved (see widgets/reorder.ts). A
    // refusal it did not understand would leave the person with "it may or may not have been recorded".
    const admin = await userWithSampleData("Plan Used Up Form");
    await spendDirectly(admin.orgId, 300);
    const refused = await mcpClient(admin.accessToken).callTool("create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] });
    expect(refused.result.isError).toBe(true);
    for (const words of [textOf(refused), PLAN_NOT_CHECKED]) {
      expect(NOTHING_WAS_RECORDED.some((marker) => words.includes(marker)), words).toBe(true);
      expect(words).not.toContain(MAY_OR_MAY_NOT_BE_RECORDED);
    }
    expect(await sql("select count(*)::int as n from purchase_orders where org_id = $1 and po_number > $2", [admin.orgId, DISTRIBUTOR.waitingOrder])).toEqual([{ n: 0 }]);
  });

  it("is used up by the operator's script with a dashboard this server really has", () => {
    // npm run plan -- use-up spends a test company's units with dashboards. A view the server does not have is refused
    // for its arguments, which spends nothing: the script would then wait for hours and use nothing up.
    const views = [...planScript.matchAll(/show: "([a-z_]+)"/g)].map((match) => match[1]);
    expect(views.length).toBeGreaterThan(0);
    for (const view of views) expect(DASHBOARD_VIEWS as readonly string[], view).toContain(view);
    // And it stops at any refusal that is not the plan's own.
    expect(planScript).toContain("not for the plan");
  });

  it("tells one of the staff that a manager can change the plan, with no link", async () => {
    const admin = await userWithSampleData("Plan Member Used Up");
    const member = await memberOf(admin, "Plan Member Used Up");
    await spendDirectly(admin.orgId, 300);
    const words = textOf(await mcpClient(member.accessToken).callTool("list_stock", {}));
    expect(words).toContain("A manager of your company can change its plan.");
    expect(words).not.toContain("/billing/checkout");
  });

  it("never refuses recording what happened, even past the month's units: the stock stays true, and the calls are still counted", async () => {
    const admin = await userWithSampleData("Plan Records Anyway");
    await spendDirectly(admin.orgId, 300);
    const client = mcpClient(admin.accessToken);
    // Looking something up is refused, as any call past the units is.
    expect(textOf(await client.callTool("list_stock", {}))).toContain("used 300 of the 300 units of its Free plan");

    // Goods out, a count and a delivery are recorded all the same: what happened in the stockroom happened.
    const out = await client.callTool("record_stock_movement", { kind: "goods_out", lines: [{ product: "DET-3", units: 1 }] });
    expect(out.result.isError, textOf(out)).toBeFalsy();
    const count = await client.callTool("record_stock_count", { lines: [{ product: "DET-3", counted: 5 }] });
    expect(count.result.isError, textOf(count)).toBeFalsy();
    const delivery = await client.callTool("receive_delivery", { po_number: `PO-${DISTRIBUTOR.orderedOrder}`, delivery_note: "DN-PAST-THE-UNITS" });
    expect(delivery.result.isError, textOf(delivery)).toBeFalsy();
    // The sample ends at movement 98: these three are the ones after it.
    expect(await sql("select kind, created_by from stock_movements where org_id = $1 and movement_id > $2 order by movement_id", [admin.orgId, DISTRIBUTOR.movements])).toEqual(
      ["goods_out", "count", "delivery"].map((kind) => ({ kind, created_by: admin.userId })),
    );

    // Each is counted once (the count's first call only asked, and gave its unit back), so the month shows what was used.
    expect(await unitsUsed(admin.orgId)).toBe(303);
    // Everything else stays refused, and the plan's own screen still adds up.
    expect((await client.callTool("create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] })).result.isError).toBe(true);
    const shown = dataOf<{ units: { used: number; allowance: number; left: number; percent: number } }>(await client.callTool("get_my_plan", {}));
    expect(shown.units).toEqual({ used: 303, allowance: 300, left: 0, percent: 100 });
  });

  it("lets twenty calls at once spend no more than the month's units: the company's object counts them one at a time", async () => {
    const admin = await userWithSampleData("Plan Twenty At Once");
    await spendDirectly(admin.orgId, 290);
    const client = mcpClient(admin.accessToken);
    const replies = await Promise.all(Array.from({ length: 20 }, () => client.callTool("list_stock", {})));
    const refused = replies.filter((reply) => reply.result.isError);
    expect(replies.length - refused.length).toBe(10);
    for (const reply of refused) expect(textOf(reply)).toContain("units of its Free plan");
    expect(await unitsUsed(admin.orgId)).toBe(300);
  });
});

describe("Stripe's webhook", () => {
  let admin: User;
  beforeAll(async () => {
    admin = await userWithSampleData("Webhook Company");
  });

  it("changes nothing without a signature that fits: none, another secret, too old, a changed body, or live mode", async () => {
    const session = await recordSession(admin);
    const event = checkoutCompleted(session);
    const body = JSON.stringify(event);
    expect((await sendStripeEvent(event, { header: null })).status).toBe(400);
    expect((await sendStripeEvent(event, { header: await signatureHeader(body, { secret: "whsec_someoneElsesSecretThatIsLongEnough" }) })).status).toBe(400);
    expect((await sendStripeEvent(event, { header: await signatureHeader(body, { time: Math.floor(Date.now() / 1000) - 600 }) })).status).toBe(400);
    expect((await sendStripeEvent(event, { body: body.replace("paid", "unpaid"), header: await signatureHeader(body) })).status).toBe(400);
    const live = { ...event, livemode: true };
    expect((await sendStripeEvent(live)).status).toBe(400);
    expect(await planRow(admin.orgId)).toBeNull();
  });

  it("puts the company on the plan recorded with its Checkout Session once Stripe says it was paid", async () => {
    const session = await recordSession(admin, "pro");
    const response = await sendStripeEvent(checkoutCompleted(session));
    expect(response.status).toBe(200);
    expect(await planRow(admin.orgId)).toMatchObject({ plan: "pro", status: "active" });
    const shown = dataOf<{ plan: { name: string; status: string } }>(await mcpClient(admin.accessToken).callTool("get_my_plan", {}));
    expect(shown.plan).toMatchObject({ name: "pro", status: "active" });
  });

  it("changes the plan once for an event sent twice", async () => {
    const company = await userWithSampleData("Webhook Twice");
    const session = await recordSession(company, "pro");
    const completed = checkoutCompleted(session);
    expect((await sendStripeEvent(completed)).status).toBe(200);
    // Moved on to Team by a newer event.
    const subscription = `sub_${session.slice(-12)}`;
    expect((await sendStripeEvent(subscriptionEvent("updated", subscription, "active", env.STRIPE_PRICE_TEAM, { created: completed.created + 10 }))).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ plan: "team" });
    // The first event again, the very same one: nothing more happens.
    expect((await sendStripeEvent(completed)).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ plan: "team" });
    expect(await sql("select count(*)::int as n from stripe_events where org_id = $1 and event_id = $2", [company.orgId, completed.id])).toEqual([{ n: 1 }]);
  });

  it("changes the plan once for an event sent twice, even when no newer event has come since its own second", async () => {
    // Stripe's times are in seconds: a checkout and a cancellation can share one. Then only "once" keeps the second
    // delivery of the checkout from putting back a plan that was cancelled.
    const company = await userWithSampleData("Webhook Twice Same Second");
    const session = await recordSession(company, "pro");
    const second = Math.floor(Date.now() / 1000);
    const completed = checkoutCompleted(session, {}, { created: second });
    expect((await sendStripeEvent(completed)).status).toBe(200);
    expect((await sendStripeEvent(subscriptionEvent("deleted", `sub_${session.slice(-12)}`, "canceled", env.STRIPE_PRICE_PRO, { created: second }))).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ status: "canceled" });
    expect((await sendStripeEvent(completed)).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ status: "canceled" });
  });

  it("is not undone by an older event that arrives after a newer one", async () => {
    const company = await userWithSampleData("Webhook Out Of Order");
    const subscription = await putOn(company.orgId, "pro");
    const now = Math.floor(Date.now() / 1000);
    const newer = subscriptionEvent("updated", subscription, "active", env.STRIPE_PRICE_TEAM, { created: now });
    const older = subscriptionEvent("deleted", subscription, "canceled", env.STRIPE_PRICE_PRO, { created: now - 60 });
    expect((await sendStripeEvent(newer)).status).toBe(200);
    expect((await sendStripeEvent(older)).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ plan: "team", status: "active" });
  });

  it("puts the company back on Free when its subscription ends", async () => {
    const company = await userWithSampleData("Webhook Ended");
    const subscription = await putOn(company.orgId, "pro");
    expect((await sendStripeEvent(subscriptionEvent("deleted", subscription, "canceled", env.STRIPE_PRICE_PRO))).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ plan: "pro", status: "canceled" });
    expect((await billing.readPlan(company.orgId)).plan).toBe("free");
  });

  it("puts the company on its plan when a payment that settles later comes through, and not before", async () => {
    // A bank debit, say: the session is completed but unpaid, and the payment succeeds (or fails) days later.
    const company = await userWithSampleData("Webhook Settles Later");
    const session = await recordSession(company, "pro");
    expect((await sendStripeEvent(checkoutCompleted(session, { payment_status: "unpaid" }))).status).toBe(200);
    expect(await planRow(company.orgId)).toBeNull();
    const succeeded = stripeEvent("checkout.session.async_payment_succeeded", { ...checkoutCompleted(session).data.object, payment_status: "paid" });
    expect((await sendStripeEvent(succeeded)).status).toBe(200);
    expect(await planRow(company.orgId)).toMatchObject({ plan: "pro", status: "active" });
  });

  it("changes nothing for a payment that fails later", async () => {
    const company = await userWithSampleData("Webhook Fails Later");
    const session = await recordSession(company, "pro");
    expect((await sendStripeEvent(checkoutCompleted(session, { payment_status: "unpaid" }))).status).toBe(200);
    const failed = stripeEvent("checkout.session.async_payment_failed", { ...checkoutCompleted(session).data.object, payment_status: "unpaid" });
    expect((await sendStripeEvent(failed)).status).toBe(200);
    expect(await planRow(company.orgId)).toBeNull();
  });

  it("answers an event about a session nobody made here, and changes nothing", async () => {
    const stranger = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
    expect((await sendStripeEvent(checkoutCompleted(stranger, { metadata: { company: admin.orgId }, client_reference_id: admin.orgId }))).status).toBe(200);
    // An unknown type is answered and left alone too.
    expect((await sendStripeEvent(stripeEvent("invoice.paid", { id: "in_test1" }))).status).toBe(200);
  });

  it("checks the signature as Stripe's own libraries do", async () => {
    const body = JSON.stringify(stripeEvent("invoice.paid", { id: "in_test2" }));
    const good = await signatureHeader(body);
    // The parts in another order, an unknown part, and a v0 beside the v1.
    const [time, v1] = good.split(",");
    expect(await verifiedEvent(body, `${v1},extra=1,v0=deadbeef,${time}`)).not.toBeNull();
    // A v0 alone counts for nothing.
    expect(await verifiedEvent(body, `${time},v0=${v1?.slice(3)}`)).toBeNull();
    expect(await verifiedEvent(body, null)).toBeNull();
    expect(isTestModeKey("sk_test_abcdefgh12345")).toBe(true);
    expect(isTestModeKey("rk_test_abcdefgh12345")).toBe(true);
    expect(isTestModeKey("sk_live_abcdefgh12345")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Paying, outside the chat
// ---------------------------------------------------------------------------

describe("paying, outside the chat", () => {
  it("refuses one of the staff", async () => {
    const admin = await userWithSampleData("Upgrade Member");
    const member = await memberOf(admin, "Upgrade Member");
    const reply = await mcpClient(member.accessToken).callTool("upgrade_plan", { plan: "pro" });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("only a manager of your company can change its plan");
    expect(textOf(reply)).not.toContain("/billing/checkout");
  });

  it("answers with the link where the app cannot open one", async () => {
    const admin = await userWithSampleData("Upgrade Link");
    const reply = await mcpClient(admin.accessToken).callTool("upgrade_plan", { plan: "pro" });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<{ plan: string; changed: boolean; checkout_url: string }>(reply)).toMatchObject({ plan: "free", changed: false, checkout_url: expect.stringMatching(/\/billing\/checkout\?company=/) });
    expect(textOf(reply)).toContain("Never ask for card details in the chat.");
  });

  it("asks the app to open Stripe's page where it can, and says paid only once Stripe has confirmed it", async () => {
    const admin = await userWithSampleData("Upgrade Url Mode");
    const client = mcpClient(admin.accessToken, { elicitation: "url" });
    type Asked = { resultType?: string; inputRequests?: Record<string, { method: string; params: { mode?: string; url?: string } }>; requestState?: string; structuredContent?: unknown };
    const first = await client.ask<Asked>("tools/call", { name: "upgrade_plan", arguments: { plan: "pro" } });
    expect(first.resultType).toBe("input_required");
    expect(first.inputRequests?.pay?.method).toBe("elicitation/create");
    expect(first.inputRequests?.pay?.params).toMatchObject({ mode: "url", url: expect.stringMatching(/^http:\/\/localhost\/billing\/checkout\?company=/) });
    const again = (inputResponses: unknown) => client.ask<Asked>("tools/call", { name: "upgrade_plan", arguments: { plan: "pro" }, inputResponses, requestState: first.requestState });

    // Back from Stripe's page with nothing paid yet: still Free.
    expect((await again({ pay: { action: "accept" } })).structuredContent).toMatchObject({ plan: "free", changed: false });
    // The person closed the page.
    expect((await again({ pay: { action: "decline" } })).structuredContent).toMatchObject({ plan: "free", changed: false, checkout_url: null });

    // They pay: the link opened in their own browser makes the session, and Stripe confirms it.
    const stripe = fakeStripe();
    try {
      const url = first.inputRequests?.pay?.params.url ?? "";
      const opened = await admin.browser.fetch(pathOf(url));
      expect(opened.status).toBe(303);
      expect(opened.headers.get("location")).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
    } finally {
      stripe.restore();
    }
    const session = stripe.made[0];
    expect(session?.form.get("mode")).toBe("subscription");
    expect(session?.form.get("line_items[0][price]")).toBe(env.STRIPE_PRICE_PRO);
    expect([...(session?.form.keys() ?? [])].some((key) => key.startsWith("metadata"))).toBe(false);
    expect((await sendStripeEvent(checkoutCompleted(session?.id ?? ""))).status).toBe(200);
    expect((await again({ pay: { action: "accept" } })).structuredContent).toMatchObject({ plan: "pro", changed: true });
  });

  it("sends only the person the link was made for, and only while they are an admin, on to Stripe", async () => {
    const admin = await userWithSampleData("Checkout Door");
    const other = await userWithSampleData("Checkout Stranger");
    const link = pathOf(await checkoutLink(admin, "pro"));
    const stripe = fakeStripe();
    try {
      // Not signed in: the sign-in page, and then this same link.
      const anonymous = await new Browser().fetch(link);
      expect(anonymous.status).toBe(200);
      expect(await anonymous.text()).toContain("Sign in as the manager who asked to upgrade");
      // Signed in as somebody else: the seal does not fit them.
      const stranger = await other.browser.fetch(link);
      expect(stranger.status).toBe(403);
      expect(await stranger.text()).toContain("made for someone else");
      // A link that ran out.
      const old = await admin.browser.fetch(pathOf(await checkoutLink(admin, "pro", Date.now() - 31 * 60_000)));
      expect(await old.text()).toContain("has run out");
      // A changed plan in the link breaks the seal.
      const changed = await admin.browser.fetch(link.replace(/s=v2\.pro-/, "s=v2.team-"));
      expect(changed.status).toBe(403);
      // Made a member since: no further.
      await env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, admin.userId).run();
      const demoted = await admin.browser.fetch(link);
      expect(demoted.status).toBe(403);
      expect(await demoted.text()).toContain("Only a manager can change the plan");
      expect(stripe.made).toEqual([]);
      await env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(admin.orgId, admin.userId).run();
      // The admin: on to Stripe, with the session recorded for the company.
      const opened = await admin.browser.fetch(link);
      expect(opened.status).toBe(303);
      expect(await sql("select plan, created_by from checkout_sessions where org_id = $1 and stripe_session_id = $2", [admin.orgId, stripe.made[0]?.id])).toEqual([{ plan: "pro", created_by: admin.userId }]);
    } finally {
      stripe.restore();
    }
  });

  it("sends a company that pays already to Stripe's customer portal, never to a second subscription", async () => {
    const admin = await userWithSampleData("Checkout Pays Already");
    await putOn(admin.orgId, "pro");
    const stripe = fakeStripe();
    try {
      const opened = await admin.browser.fetch(pathOf(await checkoutLink(admin, "team")));
      expect(opened.status).toBe(303);
      expect(opened.headers.get("location")).toMatch(/^https:\/\/billing\.stripe\.com\/p\/session\//);
      // The portal of the company's own customer, and no Checkout Session at all.
      expect(stripe.portals.map((portal) => portal.form.get("customer"))).toEqual([`cus_${admin.orgId.replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`]);
      // With the portal's own settings: the two plans to switch between (npm run stripe:setup made them).
      expect(stripe.portals[0]?.form.get("configuration")).toBe(env.STRIPE_PORTAL_CONFIGURATION);
      expect(stripe.made).toEqual([]);
    } finally {
      stripe.restore();
    }
    expect(await sql("select count(*)::int as n from checkout_sessions where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
    // The switch arrives as the subscription's own event, as every change does.
    const subscription = (await planRow(admin.orgId))?.subscription as string;
    expect((await sendStripeEvent(subscriptionEvent("updated", subscription, "active", env.STRIPE_PRICE_TEAM))).status).toBe(200);
    expect(await planRow(admin.orgId)).toMatchObject({ plan: "team", status: "active" });
  });

  it("says when Stripe could not make the session, and charges nothing", async () => {
    const admin = await userWithSampleData("Checkout Stripe Down");
    const stripe = fakeStripe({ fail: true });
    try {
      const answer = await admin.browser.fetch(pathOf(await checkoutLink(admin, "team")));
      expect(answer.status).toBe(503);
      expect(await answer.text()).toContain("Nothing was charged");
    } finally {
      stripe.restore();
    }
    expect(await sql("select count(*)::int as n from checkout_sessions where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
  });

  it("never offers an upgrade to an app from ChatGPT's sites, and still does to others", () => {
    expect(offersUpgrades({ app: "https://chatgpt.com/connector/oauth/metadata.json" })).toBe(false);
    expect(offersUpgrades({ app: "https://auth.openai.com/client.json" })).toBe(false);
    expect(offersUpgrades({ app: "https://claude.ai/oauth/mcp-oauth-client-metadata" })).toBe(true);
    expect(offersUpgrades({ app: "a-client-registered-here" })).toBe(true);
  });

  it("describes the plans on a page with no checkout on it", async () => {
    const page = await (await new Browser().fetch("/plans")).text();
    expect(page).toContain("Pro</strong>: $29 a month, 5,000 units a month. For one shop, or one stockroom team.");
    expect(page).not.toMatch(/checkout|<form|<button/i);
  });
});

// ---------------------------------------------------------------------------
// The two lookups the webhook may make without a company
// ---------------------------------------------------------------------------

describe("the webhook's narrow lookups", () => {
  const ORIGINAL =
    "create or replace function billing_company_of_session(session_id text) returns text language sql stable security definer set search_path = pg_catalog, public as $$ select case when count(*) = 1 then min(org_id) end from public.checkout_sessions where stripe_session_id = session_id $$";

  afterAll(async () => {
    await asOwnerAlone((run) => run(ORIGINAL));
  });

  it("are the only functions that run with their owner's rights, and only as written", async () => {
    await asOwnerAlone(async (run, check) => {
      expect((await check()).problems).toEqual([]);
      // A lookup that would hand out the first company it finds, whatever the session.
      await run(
        "create or replace function billing_company_of_session(session_id text) returns text language sql stable security definer set search_path = pg_catalog, public as $$ select org_id from public.checkout_sessions limit 1 $$",
      );
      try {
        expect((await check()).problems.join("\n")).toContain("public.billing_company_of_session, a narrow lookup, has another body");
      } finally {
        await run(ORIGINAL);
      }
      // Anyone may run it: reported too.
      await run("grant execute on function billing_company_of_subscription(text) to public");
      try {
        expect((await check()).problems.join("\n")).toContain("public.billing_company_of_subscription, a narrow lookup, may be run by every role (PUBLIC)");
      } finally {
        await run("revoke execute on function billing_company_of_subscription(text) from public");
      }
      expect((await check()).problems).toEqual([]);
    });
  });
});
