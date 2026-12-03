# Changelog

What changed in each release of the Stockroom sales server, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

## 21.0.0

**Not released, and nothing of it exists on Cloudflare or Neon yet.** Step 21 (the capstone) begins as a copy of 20.0.0, as a starting skeleton: the Worker's name is `learn-mcp-step-21`, its queues, Workflow and call counter are named after it, and every id of step 20's resources (the sign-in database, the cache, the Hyperdrive configurations, the Stripe prices and portal settings) is a placeholder, so nothing is shared with step 20. No feature has changed.

## 20.0.0

**Production:** version `ee4c77aa-ca82-4de6-b7cb-4fd2fc370426`, deployed 2026-12-04 (02:58 PKT), from the working copy before its first commit (every test, the type check and the architecture check passed on it). It is the Worker's first version: the one before it is the empty Worker that Wrangler made to hold the first secret, so there is nothing to roll back to.

Step 20 begins as a copy of 19.0.1, set up as a server of its own: the Worker `learn-mcp-step-20`, in a Cloudflare account of its own (`translator4`), with its own sign-in database, Neon branch (`step-20`, made from `step-19`), cache, queues, Workflow, call counter and secrets.

Plans, payment with Stripe in test mode, and a plan check on every call (step 20):

- **Three plans** (`src/plans.ts`): Free (300 units a month), Pro ($29, 5,000 units, with bulk imports and sales reports) and Team ($99, 25,000 units). A unit is what the call limit already counts (1 for most calls, 2 for a summary, 5 for a search by meaning, 8 for a dashboard); a sales report costs 30 units a month it covers, an import 1 unit for each 10 rows.
- **The plan check on every tool call** (`src/plan-check.ts`, in `runCall`): the company's plan, read from the database, and the call's units, spent in the company's own Durable Object one call at a time. A refusal is a tool's answer: what ran out, when it starts again, and for an admin a link to Stripe's page outside the chat. A call that only asked, was declined or failed gets its units back.
- **Two new tools and a screen:** `get_my_plan` (the plan, this month's units, what it includes, on the new **my-plan** screen, with an upgrade button that the chat app opens outside the chat) and `upgrade_plan` (admins only: MCP URL-mode elicitation to the server's checkout page, or the plain link). 33 tools, six screens.
- **Paying on Stripe's page:** `/billing/checkout` makes the Checkout Session only for the signed-in admin the link was made for, and records it for the company; `/stripe/webhook` checks Stripe's signature, finds the company only from that record (one narrow lookup, the only query with no company set), acts on each event once, and never lets an older event undo a newer one. `/plans` describes the plans with no checkout.
- **A large share of the month is confirmed first:** a sales report or an import that uses 5% or more of the plan's month asks the person, with what it costs (step 16's form, or the two-call way). `start_sales_report` and `generate_sales_report` take a `confirmation`.
- **A cancellation stops queued work:** imports and reports re-check the plan before each step.
- **A setting for a ChatGPT listing:** `UPGRADE_OFFERS` (`"on"`/`"off"`), and apps from `chatgpt.com` and `openai.com` are never offered an upgrade (OpenAI's plugin guidelines, 5.1). The limits stay the same.
- **Reviewed against Stripe's own advice** (its best-practices skill, read 2026-12-04), two changes: a company that pays already (Pro, asking for Team) is sent to **Stripe's customer portal** to change its running subscription, instead of a second Checkout that would bill a second subscription beside the first; and a payment that settles later (a bank debit, say) puts the company on its plan when **`checkout.session.async_payment_succeeded`** arrives, while `checkout.session.async_payment_failed` changes nothing.
- New secrets: `STRIPE_SECRET_KEY` (test mode only), `STRIPE_WEBHOOK_SECRET`. New settings: `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`, `STRIPE_PORTAL_CONFIGURATION`, `UPGRADE_OFFERS`. New scripts: `npm run stripe:setup` (the prices and the customer portal's settings, in test mode), `npm run plan`.
- Changed tool descriptions: `bulk_import_orders`, `start_sales_report` and `generate_sales_report` (their cost); the server's instructions gain one sentence about the plan's limits.
- Database migration `0023_billing.sql`: `company_plans`, `checkout_sessions`, `stripe_events`, and the two narrow lookup functions. ARCHITECTURE.md: Stripe's secrets join rule 3, and rule 1 gets its one exception.

## 19.0.1

**Production:** version `81f250f6-e3ff-4435-86eb-b578c8919957`, deployed 2026-12-03 (18:41 PKT), from the working copy before its first commit (every test, the type check and the architecture check passed on it). Its Worker code is the code of commit `0242171`, on which CI passed (run 47136519868). The version before it, for a rollback: `e793f0b7-3b7e-47cc-86f4-156b912699b0`.

What the first live run of the dashboard eval found: 16 of 20, below its floor of 18 (the 31 cases of the tool-selection set all passed).

- **A request to see something now gets a screen.** `answer_business_question`'s description says it answers in words and shows no screen, and names the tools that show one: `show_dashboard`, or `get_sales_summary` for one breakdown by month, product or customer. In the first run, "Show me our top 10 customers this year as a table" was answered in words with it.
- **The dashboard eval follows one rule,** chosen after that run: a request to see something, or for several things at once, gets a screen; a question with one answer may also be answered in words. Four questions now accept their answer in words too, and "a list I can look through" no longer does. Each case says which kind of request it is, and a test holds the set to the rule.
- Changed tool description: `answer_business_question`. No database migration, and no change to any tool's name, input or output.

## 19.0.0

**Production:** version `e793f0b7-3b7e-47cc-86f4-156b912699b0`, deployed 2026-12-03 (17:27 PKT), from the working copy before its first commit (every test, the type check and the architecture check passed on it; CI runs when it is pushed).

The intent-driven sales dashboard (step 19):

- **A new tool, `show_dashboard`, and a new screen, the dashboard.** The model describes a dashboard (a title, a time, and one to four views from a fixed list); the server fills every view with the company's own figures, in one database transaction; the screen draws each with one of the approved parts. Views: totals (with the change against the period before), by month, product, customer, category and city (a chart or a table), a 3-month forecast (an estimate, and said to be one), slow products, newest orders, the person's draft, their newest import, the newest report and recent events.
- **Two new periods for every sales tool:** `this_quarter` and `last_quarter`, calendar quarters.
- **The screens rebuilt from five approved parts** (KPI cards, table, chart, report, form), with the same markup as before for the four older screens.
- **The skill `monthly-sales-review` 1.2.0:** one dashboard instead of three charts, for a month or a quarter; never a forecast.
- **Evals:** a 31st case for `show_dashboard` (floor 30 of 31), and a set of 20 for the dashboard (`--set=dashboard`, floor 18).
- A server of its own, `learn-mcp-step-19`, on production only (the Cloudflare account has no Hyperdrive left for a staging), with Wrangler 4.170.0 so that its compatibility date is the day it was made.
- Changed tool descriptions: `answer_business_question` and the period of every sales tool now name the quarters.
- Database migrations: none new (the last is `0022`).

## 18.0.0

**Production:** version `ca7e7c4a-2112-43b0-be11-207d9fbfa9d0`, deployed 2026-12-03 (03:47 PKT), the same code that passed staging. **Staging:** version `b5142cad-9dff-406d-8a52-3e27223f2ff8`, deployed 2026-12-03 (02:22 PKT).

The first release with environments (step 18):

- Staging and production run as two Workers that share nothing: each has its own sign-in database, Neon branch, cache, queues, Workflow, Durable Object, call counter and secrets (see [PRODUCTION.md](PRODUCTION.md)).
- The queues are routed by what they are for, so each environment's own queues reach the same code.
- The Durable Object class is declared under `migrations`, so a release can go out gradually.
- The server says which release it is when a chat app connects (`18.0.0`).
- Tools, their names, descriptions and screens: unchanged from step 17.
- Database migrations: none new (the last is `0022`).
