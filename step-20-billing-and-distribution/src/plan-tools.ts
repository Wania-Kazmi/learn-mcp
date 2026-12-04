// The two tools of a company's plan (step 20):
//
//   get_my_plan   the plan, this month's units and what it includes, on a
//                 small screen (my-plan), for everybody in the company.
//   upgrade_plan  for an admin: the way to Stripe's page to pay for a bigger
//                 plan. In a chat app that can open a link for the person, it
//                 asks the app to open it (MCP elicitation, URL mode);
//                 anywhere else it answers with the link (the fallback).
//
// NEITHER CHANGES A PLAN. Only Stripe's webhook does (see stripe-webhook.ts),
// after the person has paid on Stripe's own page. No card number, no price to
// agree to, nothing to buy ever passes through the chat or a screen (book
// lessons 17.9 and 20.15). When the chat app hands the call back after the
// person has been to Stripe, upgrade_plan reads the plan again and says what
// it is: paid only if Stripe has said so, never on the model's word.
//
// Both cost no units and always answer, so a company that has used up its
// month can still see where it stands and pay for more. An app that may not be
// offered upgrades (see billing-links.ts) does not get upgrade_plan at all.

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { type InputRequiredResult, type McpServer, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { withAudit } from "./audit";
import { readPlan } from "./billing";
import { LINK_MINUTES, checkoutLink, offersUpgrades, plansPageAddress } from "./billing-links";
import { type ConfirmationNote, argumentsDigest, canOpenALink, confirmationCodec } from "./confirmations";
import { companyState } from "./my-state";
import { nextPlanAfter } from "./plan-check";
import { PAID_PLANS, type PaidPlan, PLANS, type PlanName, dayWords, monthOf, monthWords, resetDayOf } from "./plans";
import { READS_ONLY, type ToolResult, errorResult, result } from "./results";
import type { TenantContext } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { type MyPlan, myPlanSchema } from "./widget-contract";
import { screenUri } from "./widgets";

/** upgrade_plan starts a purchase on Stripe's page, outside this server, and changes nothing here itself. */
const STARTS_A_PURCHASE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const upgradeOutput = z.object({
  plan: z.enum(["free", "pro", "team"]).describe("The plan the company is on now, as Stripe last confirmed."),
  changed: z.boolean().describe("True only when Stripe has confirmed a payment and the company is on the plan asked for."),
  checkout_url: z.string().url().nullable().describe("The link to Stripe's page, outside the chat, for the user only. Null when there is nothing to pay."),
  expires_in_minutes: z.number().int().nullable(),
});

/** Registers get_my_plan, and upgrade_plan where upgrades may be offered, for the tenant a request was verified for. */
export function registerPlanTools(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "Show my company's plan",
      description:
        "Show the signed-in user's company plan (Free, Pro or Team) on a small screen: how many of this month's units it has used and how many are left, when they start again, and what the plan includes. Every call to this server uses units of the company's month. Use it when the user asks about their plan, their usage or their limits, or after a tool answers that the plan's units are used up or that the plan does not include something. It never changes the plan and costs no units. It takes no input.",
      inputSchema: z.strictObject({}, { error: onlyTakes("get_my_plan", [], "The company always comes from the signed-in user.") }),
      outputSchema: myPlanSchema,
      annotations: READS_ONLY,
      // The screen that goes with this tool (see widgets.ts).
      _meta: { ui: { resourceUri: screenUri("my-plan") } },
    },
    () => runTool("get_my_plan", tenant, async () => myPlan(tenant)),
  );

  if (!offersUpgrades(tenant)) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade my company's plan",
      description: `Start upgrading the signed-in user's company to a bigger plan, for an admin only: "pro" (Pro, $${PLANS.pro.dollarsAMonth} a month, ${PLANS.pro.unitsAMonth.toLocaleString("en-US")} units a month, with bulk imports and sales reports) or "team" (Team, $${PLANS.team.dollarsAMonth} a month, ${PLANS.team.unitsAMonth.toLocaleString("en-US")} units a month). Use it only when the user asks to upgrade or to pay for a plan. Payment happens on Stripe's own page, outside the chat: this tool opens that page for the user (in an app that can) or answers with its link. The plan changes only when Stripe confirms the payment, never because of anything said in the chat. Never ask the user for card details. It costs no units.`,
      inputSchema: z.strictObject(
        { plan: z.enum(PAID_PLANS).describe('The plan to upgrade to: "pro" or "team".') },
        { error: onlyTakes("upgrade_plan", ["plan"], "The company and the person always come from the signed-in user.") },
      ),
      outputSchema: upgradeOutput,
      annotations: STARTS_A_PURCHASE,
    },
    ({ plan }, ctx) =>
      runWriteTool<ToolResult | InputRequiredResult>("upgrade_plan", tenant, async () => {
        const refusal = refusalUnlessAdmin(tenant, "change the company's plan");
        if (refusal) return refusal;
        return upgrade(tenant, plan, ctx);
      }),
  );
}

/** get_my_plan's answer. */
async function myPlan(tenant: TenantContext): Promise<ToolResult> {
  const current = await readPlan(tenant.orgId);
  const plan = PLANS[current.plan];
  const month = monthOf(new Date());
  const used = await companyState(tenant).companyUnitsUsed(tenant.orgId, month);
  const left = Math.max(0, plan.unitsAMonth - used);
  const percent = plan.unitsAMonth === 0 ? 100 : Math.min(100, Math.round((used / plan.unitsAMonth) * 100));
  const resetsOn = resetDayOf(month);

  const next = nextPlanAfter(current.plan);
  const offered = next !== null && offersUpgrades(tenant) && tenant.role === "admin";
  const upgrade: MyPlan["upgrade"] = offered
    ? { plan_title: PLANS[next].title, dollars_a_month: PLANS[next].dollarsAMonth, units_a_month: PLANS[next].unitsAMonth, url: await checkoutLink(tenant, next), minutes: LINK_MINUTES }
    : null;
  const note =
    current.status === "past_due"
      ? "Stripe could not take the last payment and will try again. The plan stays for now; if the payments keep failing, it ends and the company is on Free."
      : next === null
        ? null
        : !offersUpgrades(tenant)
          ? `The plans are described at ${plansPageAddress()}.`
          : tenant.role !== "admin"
            ? "An admin of your company can change its plan."
            : null;

  const data: MyPlan = {
    plan: { name: current.plan, title: plan.title, status: current.status, dollars_a_month: plan.dollarsAMonth },
    month: { month, words: monthWords(month), resets_on: resetsOn, resets_words: dayWords(resetsOn) },
    units: { used, allowance: plan.unitsAMonth, left, percent },
    includes: [
      { label: `${plan.unitsAMonth.toLocaleString("en-US")} units a month`, included: true },
      { label: "Bulk imports of orders", included: plan.backgroundWork },
      { label: "Sales reports", included: plan.backgroundWork },
    ],
    upgrade,
    note,
  };
  const words = [
    `Your company is on the ${plan.title} plan: ${used.toLocaleString("en-US")} of its ${plan.unitsAMonth.toLocaleString("en-US")} units used in ${monthWords(month)} (${percent}%), ${left.toLocaleString("en-US")} left. They start again on ${dayWords(resetsOn)}.`,
    plan.backgroundWork ? "" : ` ${plan.title} does not include bulk imports or sales reports.`,
    note ? ` ${note}` : "",
    upgrade
      ? ` An admin can upgrade to ${upgrade.plan_title} ($${upgrade.dollars_a_month} a month, ${upgrade.units_a_month.toLocaleString("en-US")} units a month) on Stripe's page, outside the chat: ${upgrade.url} (it works for ${LINK_MINUTES} minutes, for the user only).`
      : "",
  ].join("");
  return result(words, data);
}

/** The note the chat app sends back once the person has been to Stripe's page: made for this call, sealed like a confirmation (step 16). */
async function upgradeNote(plan: PaidPlan): Promise<ConfirmationNote> {
  return { tool: "upgrade_plan", args: await argumentsDigest({ plan }), word: "stripe", nonce: crypto.randomUUID() };
}

/** upgrade_plan's answer, for an admin. */
async function upgrade(tenant: TenantContext, plan: PaidPlan, ctx: Parameters<typeof canOpenALink>[0]): Promise<ToolResult | InputRequiredResult> {
  const wanted = PLANS[plan];
  const sameOrBigger = (on: PlanName) => on === plan || (on === "team" && plan === "pro");
  const expected = await upgradeNote(plan);

  // The chat app sends the call back once the person has been to Stripe's page (URL mode), with the state it was given,
  // already checked by the SDK (seal, expiry, this person in this company). Then the plan is read again: paid only if
  // Stripe has said so. This comes first: by then the company may be on the plan asked for, which is the point.
  const state = ctx && canOpenALink(ctx) ? ctx.mcpReq.requestState<ConfirmationNote | undefined>() : undefined;
  if (ctx && state !== undefined) return backFromStripe(tenant, plan, ctx, state, expected);

  const current = await readPlan(tenant.orgId);
  if (sameOrBigger(current.plan)) {
    return result(`Your company is on the ${PLANS[current.plan].title} plan already: there is nothing to pay.`, { plan: current.plan, changed: false, checkout_url: null, expires_in_minutes: null });
  }
  const url = await checkoutLink(tenant, plan);
  const pay = `To upgrade to ${wanted.title} ($${wanted.dollarsAMonth} a month, ${wanted.unitsAMonth.toLocaleString("en-US")} units a month), pay on Stripe's page, outside the chat`;

  // A chat app that cannot open a link for the person: the link itself (the fallback).
  if (!ctx || !canOpenALink(ctx)) {
    return result(
      `${pay}: ${url} (it works for ${LINK_MINUTES} minutes, for the user only). The plan changes when Stripe confirms the payment; check it then with get_my_plan. Never ask for card details in the chat.`,
      { plan: current.plan, changed: false, checkout_url: url, expires_in_minutes: LINK_MINUTES },
    );
  }

  // One that can: it is asked to open Stripe's page for the person (URL mode), and to send the call back after.
  return withAudit(
    inputRequired({
      inputRequests: { pay: inputRequired.elicitUrl({ message: `${pay}. The plan changes when Stripe confirms the payment.`, url }) },
      requestState: await confirmationCodec(tenant).mint(expected, ctx),
    }),
    { outcome: "asked_to_confirm" },
  );
}

/** The call sent back after the person has been to Stripe's page: what the plan is now, as Stripe's webhook set it. */
async function backFromStripe(tenant: TenantContext, plan: PaidPlan, ctx: NonNullable<Parameters<typeof canOpenALink>[0]>, state: ConfirmationNote, expected: ConfirmationNote): Promise<ToolResult> {
  if (state.tool !== expected.tool || state.args !== expected.args) {
    return errorResult("That answer was made for another call, so nothing was done. To upgrade, call upgrade_plan again.");
  }
  const now = await readPlan(tenant.orgId);
  const answer = inputResponse(ctx.mcpReq.inputResponses, "pay");
  if (answer.kind === "elicit" && answer.action !== "accept") {
    return withAudit(result(`The user did not go on to Stripe's page, so nothing was paid. The plan stays ${PLANS[now.plan].title}.`, { plan: now.plan, changed: false, checkout_url: null, expires_in_minutes: null }), {
      outcome: "declined",
    });
  }
  if (now.plan === plan || (now.plan === "team" && plan === "pro")) {
    return result(`Your company is on the ${PLANS[now.plan].title} plan now: Stripe confirmed the payment.`, { plan: now.plan, changed: true, checkout_url: null, expires_in_minutes: null });
  }
  const url = await checkoutLink(tenant, plan);
  return result(
    `Stripe has not confirmed a payment yet, so the plan is still ${PLANS[now.plan].title}. If the user paid, it shows within a minute: check with get_my_plan then. The link to Stripe's page still works: ${url}`,
    { plan: now.plan, changed: false, checkout_url: url, expires_in_minutes: LINK_MINUTES },
  );
}
