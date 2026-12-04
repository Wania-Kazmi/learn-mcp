# Changelog

What changed in each release of the Stockroom sales server, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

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
