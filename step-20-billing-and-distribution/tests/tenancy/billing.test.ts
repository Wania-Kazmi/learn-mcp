// Billing (step 20), across companies: can one company's payment, plan or
// units ever reach another's?
//
// Two companies, A and B. Stripe's webhook has no signed-in person, so it
// finds the company only from the server's own record of the Checkout
// Session, or of the subscription Stripe started from it: never from the
// event's metadata or client_reference_id, which say whatever the event says.
// And each company's units are counted in its own Durable Object.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { monthOf } from "../../src/plans";
import { tenantObjectName } from "../../src/tenant";
import { type User, userWithSampleData } from "../../test/companies";
import { dataOf, mcpClient } from "../../test/mcp";
import { withTheRealPlanCheck } from "../../test/plan-check";
import { sql } from "../../test/sales-db";
import { checkoutCompleted, sendStripeEvent, subscriptionEvent } from "../../test/stripe-fake";

withTheRealPlanCheck();

const plan = async (orgId: string) => (await sql("select plan, status from company_plans where org_id = $1", [orgId]))[0] ?? null;
const sessionFor = async (company: User, kind: "pro" | "team") => {
  const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
  await sql("insert into checkout_sessions (org_id, stripe_session_id, plan, created_by) values ($1, $2, $3, $4)", [company.orgId, id, kind, company.userId]);
  return id;
};
const units = (orgId: string) => env.USER_STATE.getByName(tenantObjectName({ orgId, userId: "" }, "company")).companyUnitsUsed(orgId, monthOf(new Date()));

let a: User;
let b: User;
beforeAll(async () => {
  [a, b] = await Promise.all([userWithSampleData("Billing Company A"), userWithSampleData("Billing Company B")]);
});

describe("billing across companies", () => {
  it("changes only the company a Checkout Session was recorded for, even when its metadata names another", async () => {
    const session = await sessionFor(a, "pro");
    const event = checkoutCompleted(session, { metadata: { company: b.orgId, org_id: b.orgId }, client_reference_id: b.orgId });
    expect((await sendStripeEvent(event)).status).toBe(200);
    expect(await plan(a.orgId)).toMatchObject({ plan: "pro", status: "active" });
    expect(await plan(b.orgId)).toBeNull();
  });

  it("changes nobody for a session nobody made here, whatever company its metadata names", async () => {
    const stranger = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
    expect((await sendStripeEvent(checkoutCompleted(stranger, { metadata: { company: b.orgId }, client_reference_id: b.orgId }))).status).toBe(200);
    expect(await plan(b.orgId)).toBeNull();
  });

  it("finds a subscription's company by the subscription the server recorded, and changes only that one", async () => {
    const subscription = `sub_${(await sessionFor(a, "pro")).slice(-12)}`;
    // A's first completed checkout recorded its subscription; this one is A's own too.
    const session = await sessionFor(a, "pro");
    expect((await sendStripeEvent(checkoutCompleted(session))).status).toBe(200);
    const own = `sub_${session.slice(-12)}`;
    expect((await sendStripeEvent(subscriptionEvent("updated", own, "active", env.STRIPE_PRICE_TEAM))).status).toBe(200);
    expect(await plan(a.orgId)).toMatchObject({ plan: "team" });
    // A subscription the server never recorded, named in an event: nobody changes.
    expect((await sendStripeEvent(subscriptionEvent("deleted", subscription, "canceled", env.STRIPE_PRICE_PRO))).status).toBe(200);
    expect(await plan(a.orgId)).toMatchObject({ plan: "team", status: "active" });
    expect(await plan(b.orgId)).toBeNull();
  });

  it("counts each company's units in its own object, so one company's calls never count against another", async () => {
    const before = await units(b.orgId);
    for (let call = 0; call < 3; call++) await mcpClient(a.accessToken).callTool("get_sales_summary", { group_by: "month" });
    expect(await units(b.orgId)).toBe(before);
    const shown = dataOf<{ plan: { name: string }; units: { used: number } }>(await mcpClient(b.accessToken).callTool("get_my_plan", {}));
    expect(shown.plan.name).toBe("free");
    expect(shown.units.used).toBe(before);
  });

  it("never shows one company's plan or link to another", async () => {
    const shown = JSON.stringify(dataOf(await mcpClient(b.accessToken).callTool("get_my_plan", {})));
    expect(shown).not.toContain(a.orgId);
    expect(shown).toContain(`company=${b.orgId}`);
  });
});
