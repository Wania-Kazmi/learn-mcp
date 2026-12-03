// Billing (step 20): the plan check on every call, Stripe's webhook, paying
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
//   - twenty tool calls at once cannot go past the month's units;
//   - a cancellation while an import or a report is queued stops the work at
//     its next check, instead of finishing on a plan the company no longer has.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as billing from "../src/billing";
import { checkoutLink, offersUpgrades } from "../src/billing-links";
import { PLAN_NO_LONGER_INCLUDES } from "../src/import-consumer";
import { nextPlanAfter } from "../src/plan-check";
import { PLANS, importUnits, isLargeShare, monthOf, reportUnits, resetDayOf } from "../src/plans";
import * as salesReports from "../src/sales-reports";
import { PLAN_ENDED_FOR_REPORTS } from "../src/sales-report-workflow";
import { isTestModeKey, verifiedEvent } from "../src/stripe";
import { tenantObjectName } from "../src/tenant";
import { type User, memberOf, userWithSampleData } from "./companies";
import { Browser } from "./connect";
import { deliver, takeQueued } from "./import-queue";
import { dataOf, mcpClient, textOf } from "./mcp";
import { withTheRealPlanCheck } from "./plan-check";
import { asOwnerAlone, sql } from "./sales-db";
import { checkoutCompleted, fakeStripe, sendStripeEvent, signatureHeader, stripeEvent, subscriptionEvent } from "./stripe-fake";
import stripeSetup from "../scripts/stripe-setup.ts?raw";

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
  it("are Free, Pro and Team, each with its units, and only the paid ones include the background work", () => {
    expect(PLANS.free).toMatchObject({ unitsAMonth: 300, backgroundWork: false, dollarsAMonth: 0 });
    expect(PLANS.pro).toMatchObject({ unitsAMonth: 5_000, backgroundWork: true, dollarsAMonth: 29 });
    expect(PLANS.team).toMatchObject({ unitsAMonth: 25_000, backgroundWork: true, dollarsAMonth: 99 });
    expect([nextPlanAfter("free"), nextPlanAfter("pro"), nextPlanAfter("team")]).toEqual(["pro", "team", null]);
  });

  it("price a report by its months and an import by its rows, and ask first for a large share of the month", () => {
    expect(reportUnits(12)).toBe(360);
    expect(reportUnits(1)).toBe(30);
    expect([importUnits(1), importUnits(10), importUnits(11), importUnits(500)]).toEqual([1, 1, 2, 50]);
    // A year's report is 7% of Pro's month: asked first. It is under 2% of Team's: not asked.
    expect(isLargeShare(360, "pro")).toBe(true);
    expect(isLargeShare(360, "team")).toBe(false);
    expect(isLargeShare(249, "pro")).toBe(false);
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
    expect((await client.callTool("get_sales_summary", { group_by: "month" })).result.isError).toBeFalsy();
    expect((await client.callTool("describe_schema", {})).result.isError).toBeFalsy();
    // A summary is 2 units and the schema 1.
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

  it("refuses a call past the month's units, saying when they start again, with the link for an admin", async () => {
    const admin = await userWithSampleData("Plan Used Up");
    await spendDirectly(admin.orgId, 300);
    const reply = await mcpClient(admin.accessToken).callTool("describe_schema", {});
    expect(reply.result.isError).toBe(true);
    const words = textOf(reply);
    expect(words).toContain("used 300 of the 300 units of its Free plan");
    expect(words).toContain(`The units start again on`);
    expect(words).toContain("upgrade to Pro");
    expect(words).toMatch(/http:\/\/localhost\/billing\/checkout\?company=/);
    // Refused calls spend nothing.
    expect(await unitsUsed(admin.orgId)).toBe(300);
  });

  it("tells a member that an admin can change the plan, with no link", async () => {
    const admin = await userWithSampleData("Plan Member Used Up");
    const member = await memberOf(admin, "Plan Member Used Up");
    await spendDirectly(admin.orgId, 300);
    const words = textOf(await mcpClient(member.accessToken).callTool("describe_schema", {}));
    expect(words).toContain("An admin of your company can change its plan.");
    expect(words).not.toContain("/billing/checkout");
  });

  it("lets twenty calls at once spend no more than the month's units: the company's object counts them one at a time", async () => {
    const admin = await userWithSampleData("Plan Twenty At Once");
    await spendDirectly(admin.orgId, 290);
    const client = mcpClient(admin.accessToken);
    const replies = await Promise.all(Array.from({ length: 20 }, () => client.callTool("describe_schema", {})));
    const refused = replies.filter((reply) => reply.result.isError);
    expect(replies.length - refused.length).toBe(10);
    for (const reply of refused) expect(textOf(reply)).toContain("units of its Free plan");
    expect(await unitsUsed(admin.orgId)).toBe(300);
  });

  it("refuses bulk imports and sales reports on Free, and says the plan does not include them", async () => {
    const admin = await userWithSampleData("Plan Free Reports");
    const client = mcpClient(admin.accessToken);
    for (const [tool, args] of [
      ["start_sales_report", { year: 2026 }],
      ["generate_sales_report", { from_month: "2026-01", to_month: "2026-03" }],
      ["bulk_import_orders", { csv: "ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1" }],
    ] as const) {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, tool).toBe(true);
      expect(textOf(reply), tool).toContain("Bulk imports and sales reports are not part of the Free plan, so nothing was done.");
    }
    expect(takeQueued()).toEqual([]);
    expect(await unitsUsed(admin.orgId)).toBe(0);
  });

  it("asks first about a report that is a large share of the month, says what it costs, and spends it once", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const admin = await userWithSampleData("Plan Report Cost");
      await putOn(admin.orgId, "pro");
      const client = mcpClient(admin.accessToken, { confirm: "ask" });
      const asked = await client.callTool("start_sales_report", { year: 2026 });
      expect(asked.result.isError).toBe(true);
      const question = asked.result.structuredContent as { confirmation_needed?: boolean; confirmation?: string; what_happens?: string };
      expect(question.confirmation_needed).toBe(true);
      expect(question.what_happens).toContain("This report covers the 12 months of 2026, and uses 360 of your company's 5,000 units");
      // Asking spent nothing: the call's own unit came back.
      expect(await unitsUsed(admin.orgId)).toBe(0);

      const done = await client.callTool("start_sales_report", { year: 2026, confirmation: question.confirmation });
      expect(done.result.isError, textOf(done)).toBeFalsy();
      // The call's unit and the report's 360.
      expect(await unitsUsed(admin.orgId)).toBe(361);
      const [run] = await reports.get();
      await run?.waitForStepResult({ name: "save the report" });
    } finally {
      await reports.dispose();
    }
  });

  it("does not ask on Team, where a year's report is a small share", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const admin = await userWithSampleData("Plan Report Team");
      await putOn(admin.orgId, "team");
      const reply = await mcpClient(admin.accessToken, { confirm: "ask" }).callTool("start_sales_report", { year: 2026 });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      expect(await unitsUsed(admin.orgId)).toBe(361);
      const [run] = await reports.get();
      await run?.waitForStepResult({ name: "save the report" });
    } finally {
      await reports.dispose();
    }
  });

  it("names an import's cost in its question, and spends it once the import is confirmed", async () => {
    const admin = await userWithSampleData("Plan Import Cost");
    await putOn(admin.orgId, "pro");
    const client = mcpClient(admin.accessToken, { confirm: "ask" });
    const csv = "ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1\n2026-11-03,Lahore Traders,Cooking Oil 5L,2";
    const asked = await client.callTool("bulk_import_orders", { csv });
    const question = asked.result.structuredContent as { confirmation?: string; what_happens?: string };
    expect(question.what_happens).toContain("The import uses 1 of your company's 5,000 units");
    expect(await unitsUsed(admin.orgId)).toBe(0);
    const done = await client.callTool("bulk_import_orders", { csv, confirmation: question.confirmation });
    expect(done.result.isError, textOf(done)).toBeFalsy();
    expect(await unitsUsed(admin.orgId)).toBe(2);
    takeQueued();
  });
});

// ---------------------------------------------------------------------------
// Stripe's webhook
// ---------------------------------------------------------------------------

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
  it("refuses a member who is not an admin", async () => {
    const admin = await userWithSampleData("Upgrade Member");
    const member = await memberOf(admin, "Upgrade Member");
    const reply = await mcpClient(member.accessToken).callTool("upgrade_plan", { plan: "pro" });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toMatch(/admin/i);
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
      expect(await anonymous.text()).toContain("Sign in as the admin who asked to upgrade");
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
      expect(await demoted.text()).toContain("Only an admin can change the plan");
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
    expect(page).toContain("Pro</strong>: $29 a month, 5,000 units a month, with bulk imports and sales reports");
    expect(page).not.toMatch(/checkout|<form|<button/i);
  });
});

// ---------------------------------------------------------------------------
// A cancellation stops queued work
// ---------------------------------------------------------------------------

describe("a cancellation while work is queued", () => {
  it("stops an import at its next message", async () => {
    const admin = await userWithSampleData("Cancel Import");
    const subscription = await putOn(admin.orgId, "pro");
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    const started = await mcpClient(admin.accessToken).callTool("bulk_import_orders", { csv: "ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1" });
    expect(started.result.isError, textOf(started)).toBeFalsy();
    const importId = dataOf<{ import: { import_id: string } }>(started).import.import_id;
    const messages = takeQueued();
    expect(messages.length).toBeGreaterThan(0);

    // The subscription ends before the queue delivers the rows.
    expect((await sendStripeEvent(subscriptionEvent("deleted", subscription, "canceled", env.STRIPE_PRICE_PRO))).status).toBe(200);
    await deliver(messages);

    expect(await sql("select state, stopped_why from imports where org_id = $1 and import_id = $2::uuid", [admin.orgId, importId])).toEqual([{ state: "refused", stopped_why: PLAN_NO_LONGER_INCLUDES }]);
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("stops a report at its next step", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    const admin = await userWithSampleData("Cancel Report");
    await putOn(admin.orgId, "team");
    // The plan ends once the report's first month is read: from then on the database says Free.
    let ended = false;
    const realRead = salesReports.readMonth;
    const reads = vi.spyOn(salesReports, "readMonth").mockImplementation(async (...args) => {
      const read = await realRead(...args);
      if (args[1] === admin.orgId) ended = true;
      return read;
    });
    const realPlan = billing.readPlan;
    const plans = vi.spyOn(billing, "readPlan").mockImplementation(async (orgId) => (ended && orgId === admin.orgId ? { plan: "free", status: "canceled", customer: null } : realPlan(orgId)));
    try {
      await reports.modifyAll(async (m) => {
        await m.disableRetryDelays();
      });
      const reply = await mcpClient(admin.accessToken).callTool("start_sales_report", { year: 2026 });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      const reportId = dataOf<{ report: { report_id: string } }>(reply).report.report_id;
      const [run] = await reports.get();
      await run?.waitForStatus("complete");
      expect(await sql("select stage, stopped_why, months_read from sales_reports where org_id = $1 and report_id = $2::uuid", [admin.orgId, reportId])).toEqual([
        { stage: "refused", stopped_why: PLAN_ENDED_FOR_REPORTS, months_read: 1 },
      ]);
    } finally {
      reads.mockRestore();
      plans.mockRestore();
      await reports.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// The narrow lookups, as the role check sees them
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
