**Live MCP URL:** https://learn-mcp-step-20.translator4.workers.dev/mcp

# Step 20: Billing and distribution, my notes

**Done when** each company has a plan with monthly limits that the server checks on every call, payment happens on Stripe's page in test mode and reaches the server only through Stripe's signed webhook, the billing attacks of the README are proven impossible by tests, and `DISTRIBUTION.md` holds the directory checklist and materials.

Live since 2026-12-04 (version `ee4c77aa`). Still mine: the test purchase and the client tests (see "Still to do").

## Screenshots

On 5 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data and is on the Free plan.

**Claude: the company's plan and this month's units** (`claude.png`)

![Claude asked what plan we are on and how much we have used. The screen of get_my_plan opens: Free plan, 0 of 300 units used, bulk imports and sales reports not included, Pro at $29 a month, and a button to upgrade on Stripe's page, outside the chat](claude.png)

**Claude: the units are counted** (`claude-2.png`)

![Claude asked what plan we are on now, after a dashboard of January to March was shown. The plan screen: still the Free plan, 10 of 300 units used, 290 left. Claude says Stripe has not confirmed a payment](claude-2.png)

**ChatGPT, second company: the same plan screen** (`chatgpt.png`)

![ChatGPT asked the same. It opens the company's plan: Free plan, 0 of 300 units used, bulk imports and sales reports not included, and where the plans are described](chatgpt.png)

**ChatGPT, second company: a sales report is not in the Free plan** (`chatgpt-2.png`)

![ChatGPT asked to make a sales report for January to March 2026. It opens the sales summary for those days, Rs 1,610,760 from 31 orders, and says that Stockroom's built-in sales report requires a paid plan, so it compiled the summary from the sales data available on the Free plan](chatgpt-2.png)

**ChatGPT, second company: the units are counted** (`chatgpt-3.png`)

![ChatGPT asked what plan we are on now: still the Free plan, 7 of 300 units used, 293 left](chatgpt-3.png)

**The test purchase in Claude, on 5 December 2026.** Claude itself would not type the card into Stripe's form: payment happens only on Stripe's page, outside the chat. So I opened the checkout link and paid on Stripe's page myself, in test mode, with Stripe's test card `4242 4242 4242 4242`.

**Claude: back from Stripe** (`claude-3.png`)

![The server's own page after Stripe's checkout: Stockroom, Thank you. Your plan changes as soon as Stripe confirms the payment, usually within a minute. Go back to the chat and ask about your plan](claude-3.png)

**Claude: get_my_plan after the test-mode upgrade** (`claude-4.png`)

![Claude asked "I've paid. Show my plan". The screen of get_my_plan opens: Pro plan, paid and active, 10 of 5,000 units used, 4,990 left, bulk imports and sales reports included, and a button to upgrade to Team on Stripe](claude-4.png)

The plan changed to Pro only after Stripe's signed event reached the webhook, not because the chat said so.

**ChatGPT, as the rival test person: the month's units are used up** (`chatgpt-4.png`)

![ChatGPT, connected as the rival test person, asked to put this quarter on one screen. It opens the company's plan: Free plan, 300 of 300 units used, 0 left, 100% used, and where the plans are described. Below it, a sales summary of October to December](chatgpt-4.png)

The company's audit log shows what happened: `show_dashboard`, which costs 8 units, was refused by the plan twice, with 298 of the 300 units used. ChatGPT then read the plan and made a sales summary, which costs 2 units and took the last two.

**ChatGPT, as the rival test person: the refusal, in words** (`chatgpt-5.png`)

![ChatGPT asked for the ten latest orders. It answers that Stockroom could not show them: the lookup costs 1 unit, the Free plan has used all 300 December units, and the allowance resets on January 1, 2027](chatgpt-5.png)

The refusal says what ran out and when it starts again, and shows no upgrade link and no checkout: in ChatGPT the plan screen links only to the page that describes the plans.

**ChatGPT, as the rival test person: the plan can still be read at zero units** (`chatgpt-6.png`)

![ChatGPT asked how much of the plan was used this month. It opens the company's plan: Free plan, 300 of 300 units used, 0 left, starting again on 1 January 2027, and where the plans are described, with no upgrade button](chatgpt-6.png)

## Set up from step 19 (instruction 1)

- Copied step 19 (281 files) into this folder and renamed what deploys: the Worker `learn-mcp-step-20`, its queues and Workflow, the rate-limit namespace `2001`, release `20.0.0`. Comments that say "(step 19)" stay: they record when something came.
- **My decision (asked with options):** a fourth Cloudflare account, because the third had used all 10 of its Hyperdrive configurations. It is `translator4`, a new login. Wrangler stays signed in with my first login (`translator`), which I made a member of `translator4` from inside that account, so one sign-in reaches both. The way there taught me that an account's **Members** page lists who may enter that account only: I first added all my logins to my first account, the opposite direction.
- In `translator4`: the sign-in database (D1, APAC), the KV namespace, four queues, and two Hyperdrive configurations made from the Neon branch `step-20`, which was made from `step-19` in the project `learn-mcp-3` (8 of 10 branches), with owner passwords of its own. Local work uses `step-20-dev`.

## The plans (instruction 2)

**I approved the plan** (in plan mode): three plans, a check on every call, payment outside the chat.

| Plan | Price | Units a month | Imports and sales reports |
|---|---|---|---|
| Free | $0 | 300 | no |
| Pro | $29 a month | 5,000 | yes |
| Team | $99 a month | 25,000 | yes |

A **unit** is what step 16's call limit already counts: 1 for most calls, 2 for a summary, 5 for a search by meaning, 8 for a dashboard. A sales report costs 30 units for each month it covers (a year: 360), an import 1 unit for each 10 rows. Units are counted per company per calendar month (UTC).

**Why these numbers** (prices read on 2026-12-04 from each provider's page):

- A unit costs Cloudflare about $0.001 per 1,000 on Workers Paid ($0.30 per million requests, $0.02 per million CPU-ms, $0.15 per million Durable Object requests). An embedding is $0.012 per million tokens. So even Team's 25,000 units cost a few cents.
- What costs money is the fixed part: Workers Paid is $5 a month, and Neon Launch costs about $15 a month for a small database ($0.106 per CU-hour, $0.35 per GB-month). One Pro customer covers both.
- Stripe takes 2.9% + 30¢ a charge (and a Billing share): about $1.30 of $29.
- Free leaves out the two kinds of work that cost the most (the Workflow and the queue) and stays inside the Free plans' daily allowances for many companies.

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Neon pricing](https://neon.com/pricing), [Stripe pricing](https://stripe.com/pricing).

## What was built (instructions 3 to 5)

- **The plan check on every call** (`src/plan-check.ts`, called from `runCall`, which every tool goes through). It reads the company's plan from Neon on every call, never from a copy. It then spends the call's units in the company's own Durable Object (`org:<orgId>`), which counts one call at a time, so twenty calls at once cannot pass the limit. A refusal is a tool's answer: what ran out, when it starts again, and for an admin a link to Stripe's page. A member is told an admin can change the plan. A call that only asked, was declined or failed gets its units back.
- **Stripe** (`src/stripe.ts`, no Stripe library): Checkout Sessions by one form POST, and the webhook's signature checked by HMAC-SHA256 on the raw body (`v1` only, 5 minutes' tolerance). Test mode only: a live key is refused.
- **The webhook** (`src/stripe-webhook.ts`, `POST /stripe/webhook`):
  - It finds the company only from the server's own record of the Checkout Session or subscription, never from metadata.
  - The record is found by one narrow lookup, the only query of the server with no company set: two `SECURITY DEFINER` functions that return one company id.
  - Then it sets the company as for any call. Each event is acted on once, and an event older than the last change changes nothing.
- **Paying, outside the chat:**
  - `upgrade_plan` (admins only) opens Stripe's page through MCP URL-mode elicitation where the app can, or answers with the link. It says "paid" only once Stripe's webhook has said so.
  - The link points to `/billing/checkout`, which goes on to Stripe only for the same person, signed in, still an admin. So the link is not a pass.
  - `/plans` describes the plans with no checkout.
- **`get_my_plan` and the my-plan screen:**
  - It shows the plan, this month's units, when they start again and what the plan includes.
  - For an admin, it has a button the chat app opens outside the chat (MCP Apps `openLink`); where the app cannot open links, the link is shown as text.
  - There is no checkout in the screen.
- **A large share of the month is confirmed first:** a report or an import of 5% or more of the plan's month asks the person what it costs, with step 16's sealed form or the two-call way.
- **A cancellation stops queued work:** imports and reports re-check the plan before each step.
- **The ChatGPT listing setting:** apps from `chatgpt.com` and `openai.com` are never offered an upgrade (OpenAI's guidelines, 5.1), and `UPGRADE_OFFERS: "off"` does the same for every app. The limits stay the same.
- **Two scripts:** `npm run stripe:setup` makes the two prices and the customer portal's settings in test mode, and `npm run plan` lets the operator give its own test companies a plan, or use up a test company's month.

**Reviewed against Stripe's own advice, at my request** (Stripe's best-practices skill; Stripe's planner tool answered "Unrecognized request URL" for my sandbox key). Two changes came of it:

- **A company that pays already goes to Stripe's customer portal.** On Pro, asking for Team, the admin changes the running subscription there. A second Checkout would have billed a second subscription beside the first.
- **A payment that settles later counts when it succeeds.** A bank debit, say: the webhook now also acts on `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed` changes nothing.
- Left for live payments (DISTRIBUTION.md, item 8): Stripe Tax with a registration, the dispute, refund and early fraud warning events, and a restricted key.

**Two rules change, which I approved with the plan. They go in a commit of their own, before the code:**

- ARCHITECTURE.md rule 3 now names Stripe's two secrets.
- Rule 1 gets its one exception, the webhook's lookup. The role check (`scripts/role-check.ts`) allows the two narrow lookup functions only with their exact bodies, a fixed search_path, and run by nobody but the server's user.

## Checked before deploying

- **Tests: 1,245 pass**, the type check and the architecture check (5 of 5 rules) too.
  - `test/billing.test.ts` (34) holds each attack of the README, plus the customer portal and the payments that settle later: a member's upgrade is refused; an event sent twice changes the plan once (also when a cancellation came in the same second); an older event after a newer one changes nothing; twenty calls at once stop at the limit; a cancellation while an import or a report is queued stops it.
  - `tests/tenancy/billing.test.ts` (5): a session recorded for one company cannot change another's, even when its metadata names the other; each company's units are its own.
  - `widgets/my-plan.test.tsx` (5).
  - Once in four full runs, two import tests (`test/imports.test.ts`, "the background work") failed under the whole suite's load. They passed alone, beside the billing tests, and in the next full run. CI will show whether this happens there too.
- **Planted bugs, 15 of 15 caught:** a payment that settles later ignored, a company that pays already given a second subscription, the webhook trusting metadata, no signature check, an event acted on twice, an older event applied, the units counted outside the Durable Object, Free allowed reports, a member allowed to upgrade, the checkout page sending a stranger on, or a demoted admin, a live key taken, a cancellation not stopping an import, or a report, and units kept by a call that only asked. The first run caught 12. The missed one (an event acted on twice) slipped through because the test's newer event covered for it; a test with both events in the same second now catches it.
- **The screen in a real browser** (headless Chrome, a stand-in host, a sandboxed frame): light and dark. The button asked the host to open exactly the server's link, and the screen then said Stripe's page was open. In an app that cannot open links, the link shows as text.
- **Local end to end, 17 of 17**, against `wrangler dev` and the real Neon branch `step-20-dev`:
  - a new person's plan and units;
  - a report refused on Free;
  - the upgrade link;
  - the checkout door: for the same person it says payments are not set up (no Stripe key on this computer yet); a stranger gets 403; nobody signed in gets the sign-in page;
  - signed events: one forged and refused, one applied, a duplicate, the cancellation, and an older one ignored.
- **Against real Stripe, in test mode, 6 of 6** (my sandbox, through `wrangler dev`): Stripe accepted the server's Checkout Session (subscription mode, the Pro price, open); the session was recorded for the company; a company already on Pro was sent to Stripe's real customer portal with the portal's settings; the test customer was deleted again.
- **Migration 0023** applied to both databases of `step-20-dev` and `step-20`; the role check passes on both, with the two narrow lookups accepted.

## Live (2026-12-04)

- **I deployed** with my one command (the four secrets, the sign-in tables, the deploy): version `ee4c77aa-ca82-4de6-b7cb-4fd2fc370426`, at 02:58 PKT.
- **I added the webhook in Stripe's dashboard myself** (Workbench, five events, Snapshot payloads) and put its signing secret on Cloudflare in the Terminal app.
- **The live checks, run by Claude:**
  - the public pages and refusals: the webhook refuses an unsigned and a forged event (400), and `/mcp` asks for a token (401);
  - the eval and rival companies made, seeded and embedded on `step-20`, the eval company on Team, the rival on Free;
  - the smoke check passes;
  - the cross-company check: 50 of 50, including the rival's `get_my_plan`, which shows only its own company;
  - the tool-selection eval: 33 of 33; the dashboard eval: 20 of 20 (results in `evals/results/`, named `-20.0.0`).
- **A real Stripe event through the webhook,** first seen on 2026-12-05: my test purchase in Claude (11.4) moved the company from Free to Pro (see "Screenshots").

## Tenant isolation

- Plans, Checkout Sessions and Stripe events carry the company in every row and key, under forced row-level security.
- The webhook finds the company only from the server's own record, through the one narrow lookup, and then sets that company.
- Each company's units are counted in its own Durable Object.
- An upgrade link works only for the admin it was made for.

Tests: `tests/tenancy/billing.test.ts`, and `test/data-matrix.test.ts`, which checks that every billing statement names its company and that the narrow lookups carry a Stripe id, never a company.

## Still to do (mine)

1. ~~**Stripe:** a free account in test mode, and my test key in `.dev.vars`.~~ Done: I made the account and pasted the key myself; `npm run stripe:setup` made the prices and the portal's settings.
2. ~~**Deploy**, with my one command.~~ Done (see "Live").
3. ~~**In Stripe's dashboard**~~ Done (test mode, Developers, Webhooks): the endpoint `https://learn-mcp-step-20.translator4.workers.dev/stripe/webhook` with its five events (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`); then I put its signing secret with `wrangler secret put STRIPE_WEBHOOK_SECRET`.
4. ~~**The live checks of RELEASES.md.**~~ Done (see "Live").
5. **The rest of the test plan** (`CLIENT-TEST-PLAN.md`, section 11). Done: the upgrade with Stripe's test card in Claude, and `get_my_plan` after it (11.4, 11.5). Done on 5 December 2026: a usage limit reached, in ChatGPT as the rival test person (11.3 and 11.7, see `chatgpt-4.png` and `chatgpt-5.png`). Still to do: Pro to Team in the customer portal (11.8).
6. The commits (the rules first, then the code), the tag `step-20-done` and the form.

## Reflection

**Learned:** Each company pays for a plan, free, pro or team. According to plan the company gets units per month. Free plan can't do heavy tasks such as imports and reports because they are most expensive work. Every request is counted in units and when all units used up further calls are refused, except seeing the plan and upgrading. If 20 calls come at once, they are counted one by one. Payment method is Stripe not inside the chat. The upgrade link works only for the admin it was made for, anyone else who copy it won't get anything from it. Only Stripe's signed message changes the plan.

**Hard:** First I was confused about why the units can't live in KV. Then I remembered my Step 11 answer: KV is one minute late. A Durable Object is like one teller at a time: the 20 calls wait their turn.

**Next on my own:** How Stripe's customer portal lets a paying admin cancel or change their card.

The full version, and every lesson I studied for this step: [study-notes/step-20-billing-and-distribution.md](../study-notes/step-20-billing-and-distribution.md)
