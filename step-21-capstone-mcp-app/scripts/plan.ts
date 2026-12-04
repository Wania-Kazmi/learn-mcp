// npm run plan -- set <company id> <free|pro|team>            gives a company a plan, as its operator
// npm run plan -- use-up --env=production [--as=eval|rival]   spends a test person's company's units of the month
//
// TWO TOOLS FOR THE OPERATOR, NEVER FOR A CUSTOMER.
//
// "set" gives a company a plan without Stripe: for the companies Stockroom
// runs itself (the eval and rival companies of the live checks, a directory
// reviewer's test company), which pay nothing. It writes the company's row in
// company_plans as the database's owner, on the Neon branch MIGRATION_DATABASE_URL
// names, and records no Stripe customer or subscription, so no Stripe event
// can ever change it. "free" takes the row away. A paying company's plan is
// Stripe's: change it at Stripe, never here.
//
// "use-up" spends the rest of a test company's units of this month, through
// the server itself, the way calls do: it signs in as the eval user or the
// rival (EVAL_* or RIVAL_* in .dev.vars, made by npm run evals:user) and asks
// for dashboards until the plan refuses one. Then that person, connected in
// Claude or ChatGPT, sees what a customer sees when the month's units are
// gone (CLIENT-TEST-PLAN.md, 11.3). It waits between calls, so that it stays
// under the limit on all of a person's calls (120 units a minute). It prints
// no password or token.

import { setTimeout as wait } from "node:timers/promises";
import { ownerAddress, asOwner } from "./owner.ts";
import { type Connection, callMcp, connect, environmentName, readDevVars, serverOrStop } from "./staging.ts";

const [command, ...rest] = process.argv.slice(2);
const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

if (command === "set") {
  const [companyId = "", plan = ""] = rest.filter((part) => !part.startsWith("--"));
  if (!COMPANY_ID.test(companyId) || !["free", "pro", "team"].includes(plan)) {
    console.error("Usage: npm run plan -- set <company id> <free|pro|team>");
    process.exit(1);
  }
  await asOwner(async (db) => {
    if (plan === "free") {
      await db.query("delete from company_plans where org_id = $1 and stripe_subscription_id is null", [companyId]);
    } else {
      await db.query(
        `insert into company_plans (org_id, plan, status, changed_by_event_at) values ($1, $2, 'active', now())
         on conflict (org_id) do update set plan = excluded.plan, status = 'active', changed_by_event_at = now(), updated_at = now()
         where company_plans.stripe_subscription_id is null`,
        [companyId, plan],
      );
    }
    const row = (await db.query("select plan, status, (stripe_subscription_id is not null) as paid_at_stripe from company_plans where org_id = $1", [companyId])).rows[0] as
      | { plan: string; status: string; paid_at_stripe: boolean }
      | undefined;
    if (row?.paid_at_stripe) console.log(`The company pays at Stripe (${row.plan}, ${row.status}): nothing was changed here. Change it at Stripe.`);
    else console.log(row ? `The company is on ${row.plan} (${row.status}), given by its operator.` : "The company is on Free.");
  }, ownerAddress());
} else if (command === "use-up") {
  const who = rest.find((part) => part.startsWith("--as="))?.slice(5) ?? "eval";
  if (who !== "eval" && who !== "rival") {
    console.error("--as must be eval or rival.");
    process.exit(1);
  }
  const vars = readDevVars(["EVAL_EMAIL", "EVAL_PASSWORD", "EVAL_CLIENT_ID", "EVAL_ENV", "EVAL_SERVER_URL", "RIVAL_EMAIL", "RIVAL_PASSWORD"]);
  const { url: serverUrl, environment } = serverOrStop(rest, vars.EVAL_SERVER_URL);
  if (vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment)) {
    console.error(`The people in .dev.vars were made on ${vars.EVAL_ENV}, not on ${environmentName(environment)}.`);
    process.exit(1);
  }
  const base = new URL(serverUrl).origin;
  const person = who === "eval" ? { email: vars.EVAL_EMAIL ?? "", password: vars.EVAL_PASSWORD ?? "" } : { email: vars.RIVAL_EMAIL ?? "", password: vars.RIVAL_PASSWORD ?? "" };
  let as: Connection = await connect(base, person, "stockroom:read", vars.EVAL_CLIENT_ID ?? "");
  console.log(`Spending this month's units of the ${who} person's company on ${base} ...`);
  const DASHBOARD = { panels: [{ show: "stock_totals" }, { show: "low_stock" }] };
  for (let call = 1; call <= 4_000; call++) {
    // A token lasts 10 minutes: a long run connects again.
    if (call % 60 === 0) as = await connect(base, person, "stockroom:read", vars.EVAL_CLIENT_ID ?? "");
    const reply = await callMcp<{ isError?: boolean; content?: { text?: string }[] }>(serverUrl, as.accessToken, "tools/call", { name: "show_dashboard", arguments: DASHBOARD });
    const text = (reply.result?.content ?? []).map((part) => part.text ?? "").join(" ");
    if (reply.result?.isError && /units of its \w+ plan/.test(text)) {
      console.log(`Done after ${call - 1} dashboards: the plan now refuses, as a customer would see it:\n  ${text.replace(/https?:\/\/\S+/g, "<the upgrade link>")}`);
      process.exit(0);
    }
    // Any other refusal means this script and the server no longer fit (a view the server does not have, say). A
    // call that is refused for its arguments spends nothing, so going on would wait for hours and use nothing up.
    if (reply.result?.isError || reply.error) {
      console.error(`The server refused the dashboard, and not for the plan: ${(text || reply.error?.message || `HTTP ${reply.status}`).slice(0, 300)}`);
      process.exit(1);
    }
    if (reply.status === 429) await wait(60_000);
    // 8 units a dashboard, at most 120 units a minute: one every 4.5 seconds stays under it.
    else await wait(4_500);
  }
  console.error("The plan never refused: is this company on a plan with more units than this script spends?");
  process.exit(1);
} else {
  console.error("Usage: npm run plan -- set <company id> <free|pro|team>, or npm run plan -- use-up --env=production [--as=eval|rival]");
  process.exit(1);
}
