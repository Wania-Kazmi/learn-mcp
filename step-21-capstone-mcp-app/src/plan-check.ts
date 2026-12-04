// The plan check: on every tool call, after the token and before the tool does
// anything, the server decides whether the company's plan allows it.
//
// WHERE IT RUNS. In runCall (see tool-call.ts), which every tool goes through,
// so no tool can be added without it. Not in a screen, a skill or a tool's
// description: anybody can read those, and a model can be wrong (book lesson
// 17.9, "the server checks who has paid, on every call").
//
// WHAT IT CHECKS, for the company the token names:
//   1. Its plan, read from the database now (see billing.ts): a plan that
//      ended a minute ago no longer counts.
//   2. The call's units (see plans.ts), spent in the company's own Durable
//      Object, which counts one call at a time: twenty calls at once cannot go
//      past the month's units between them (see user-state.ts).
//
// A REFUSAL IS A TOOL'S ANSWER, NOT AN HTTP ERROR: what ran out, when it starts
// again, and the one thing that fixes it. For a manager whose app may be
// offered one, that is a link to Stripe's page, outside the chat; staff are
// told a manager can change the plan; an app that may not be offered upgrades
// gets the page that only describes the plans (see billing-links.ts). The
// model can pass that on; nothing else gets the call through.
//
// WHAT HAPPENED IS ALWAYS RECORDED. A delivery that arrived, goods that went
// out and a count of the shelf are facts. A stockroom whose books stop being
// true on the 25th of the month, because a plan ran out, is worse than no
// stockroom. So the three tools that record them are counted like any other
// call, and never refused: the plan's limit holds back asking and looking,
// never the truth about the stock (see ALWAYS_RECORDED).
//
// A call that only asked the person to confirm, was declined, or failed on the
// server's side gets its units back (see runCall): it did no work.

import { unitsOf } from "./call-limit";
import { readPlan } from "./billing";
import { checkoutLink, LINK_MINUTES, offersUpgrades, plansPageAddress } from "./billing-links";
import { companyState } from "./my-state";
import { type PaidPlan, PLANS, type PlanName, dayWords, monthOf, monthWords, resetDayOf } from "./plans";
import type { TenantContext } from "./tenant";

/** Tools that always answer and cost nothing: a person can always see the plan, and a manager can always pay for a bigger one. */
export const NOT_COUNTED: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan"]);

/** Tools that record what happened to the stock. They use units like any call, and are never refused for want of them. */
export const ALWAYS_RECORDED: ReadonlySet<string> = new Set(["record_stock_movement", "record_stock_count", "receive_delivery"]);

/** An allowance nothing can reach: how a call that is always recorded is counted without ever being refused. */
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** The words when the plan or the count could not be read: nothing is done on a guess. */
export const PLAN_NOT_CHECKED = "The server could not check your company's plan just now. Nothing was done. Try again in a moment.";

/** Units a call spent, so that they can be given back if it did no work. */
export type Spent = Readonly<{ month: string; units: number }>;

export type PlanVerdict = { go: true; spent: Spent | null } | { go: false; message: string };

/** Decides whether a tool call may go ahead on the company's plan, and spends its units. */
export async function checkPlan(tenant: TenantContext, tool: string, now = new Date()): Promise<PlanVerdict> {
  if (NOT_COUNTED.has(tool)) return { go: true, spent: null };
  const { plan } = await readPlan(tenant.orgId);
  return spend(tenant, plan, unitsOf(tool), now, ALWAYS_RECORDED.has(tool));
}

/** Gives back the units of a call that did no work. */
export async function giveBack(tenant: TenantContext, spent: Spent | null): Promise<void> {
  if (spent) await companyState(tenant).companyGiveBackUnits(tenant.orgId, spent.month, spent.units);
}

/** Spends units of the company's month in its Durable Object. A call that is always recorded spends them whatever the count. */
async function spend(tenant: TenantContext, plan: PlanName, units: number, now: Date, always: boolean): Promise<PlanVerdict> {
  const month = monthOf(now);
  const answer = await companyState(tenant).companySpendUnits(tenant.orgId, month, units, always ? NO_LIMIT : PLANS[plan].unitsAMonth);
  if (answer.spent) return { go: true, spent: { month, units } };
  return { go: false, message: await usedUp(tenant, plan, month, answer.used, units) };
}

/** The words of a call that would go past the month's units. */
async function usedUp(tenant: TenantContext, plan: PlanName, month: string, used: number, units: number): Promise<string> {
  const allowance = PLANS[plan].unitsAMonth;
  return [
    `Your company has used ${used.toLocaleString("en-US")} of the ${allowance.toLocaleString("en-US")} units of its ${PLANS[plan].title} plan for ${monthWords(month)}, and this needs ${units.toLocaleString("en-US")}. Nothing was done.`,
    `The units start again on ${dayWords(resetDayOf(month))}.${await nextStep(tenant, plan)}`,
  ].join(" ");
}

/** The plan to offer next: the next one up, or none above the largest. */
export function nextPlanAfter(plan: PlanName): PaidPlan | null {
  return plan === "free" ? "pro" : plan === "pro" ? "team" : null;
}

/** The one thing that fixes it, for this person in this app (see the top of this file). */
async function nextStep(tenant: TenantContext, plan: PlanName): Promise<string> {
  const next = nextPlanAfter(plan);
  if (next === null) return ` ${PLANS[plan].title} is the largest plan.`;
  if (!offersUpgrades(tenant)) return ` The plans are described at ${plansPageAddress()}.`;
  if (tenant.role !== "admin") return " A manager of your company can change its plan.";
  const { title, dollarsAMonth, unitsAMonth } = PLANS[next];
  return ` A manager can upgrade to ${title} ($${dollarsAMonth} a month, ${unitsAMonth.toLocaleString("en-US")} units a month) on Stripe's page, outside the chat: ${await checkoutLink(tenant, next)} (it works for ${LINK_MINUTES} minutes, for you only). The plan changes when Stripe confirms the payment.`;
}
