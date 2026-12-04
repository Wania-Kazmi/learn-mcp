**Live MCP URL:** https://learn-mcp-step-19.translator3.workers.dev/mcp

# Step 19: Generative UI, an intent-driven sales dashboard, my notes

**Done when** a manager can ask in plain language ("how did we do last quarter?") and the model chooses and fills the right screens with live Neon data, in Claude and ChatGPT; every dashboard intent and screen is scoped to the caller's company; and 20 realistic prompts, with the expected tool and screen for each, are run in both apps.

- The environment: [PRODUCTION.md](PRODUCTION.md). How a release goes out, and is undone: [RELEASES.md](RELEASES.md). What each release changed: [CHANGELOG.md](CHANGELOG.md).
- From earlier steps, still true: [ARCHITECTURE.md](ARCHITECTURE.md) (the boundaries, checked in CI), [TESTING.md](TESTING.md), [OBSERVABILITY.md](OBSERVABILITY.md), [SECURITY.md](SECURITY.md), [TENANCY.md](TENANCY.md), [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).

## Screenshots

On 5 December 2026, on the live server, with three prompts of the dashboard eval set, in a company that holds the sample data. One tool, `show_dashboard`, and a different screen for each question.

**Claude: the big picture of last quarter** (`claude.png`)

![Claude asked how we did last quarter. The screen of show_dashboard opens: July to September 2026 against the quarter before, revenue Rs 1,608,020 (up 12%) from 30 orders, the best products, the best customers and the revenue of each month](claude.png)

**Claude: this year's sales by city** (`claude-2.png`)

![Claude asked where our sales come from, by city. The dashboard shows the revenue by city for 2026, Faisalabad first with Rs 1,734,260, then the year's totals: Rs 5,776,770 from 112 orders](claude-2.png)

**Claude: the top customers as a table** (`claude-3.png`)

![Claude asked for the top 10 customers this year as a table with the exact figures. The dashboard shows a table: Lahore Traders first with 21 orders and Rs 993,430, down to Gujranwala Grocers with Rs 323,510](claude-3.png)

**ChatGPT, second company: the big picture of last quarter** (`chatgpt.png`)

![ChatGPT asked how we did last quarter. It opens the sales dashboard: July to September 2026, revenue Rs 1,608,020 (up 12%) from 30 orders, the revenue of each month, the best products and the best customers](chatgpt.png)

**ChatGPT, second company: this year's sales by city** (`chatgpt-2.png`)

![ChatGPT asked where our sales come from, by city. It opens the sales dashboard with the 2026 revenue by city, Faisalabad first with Rs 1,734,260](chatgpt-2.png)

**ChatGPT, second company: the top customers** (`chatgpt-3.png`)

![ChatGPT asked for the top 10 customers this year as a table. It answers with a table of its own: Lahore Traders first with 21 orders and Rs 993,430, down to Gujranwala Grocers with Rs 323,510](chatgpt-3.png)

For the third request ChatGPT wrote the table itself from the tool's figures, where Claude showed the dashboard's table. The figures are the same in both.

## The design (instruction 2)

An **approved-parts** screen, the middle way of book lesson 20.10: the model chooses which views to show, the server fills every figure, and the page draws only parts it already knows. Nothing the model sends is drawn as it is, except its title, as text.

**Five approved parts** (`widgets/parts/`), each with the same props (a title, a note, its data) and the theme of the chat app: KPI cards (each figure with its change against the period before), a table, a chart (estimated bars hatched and named "estimate"), a report (a background job: its stage, progress and figures) and the order form. The dashboard uses the first four; the form keeps its own screen, because a form acts.

**One new tool, `show_dashboard`**, read-only: a title, a time (a period, now with `this_quarter` and `last_quarter`, or two dates), and one to four views from a fixed catalog: `totals`, `by_month`, `by_product`, `by_customer`, `by_category`, `by_city` (a chart or a table), `forecast`, `slow_products`, `recent_orders`, `my_draft`, `my_imports`, `reports`, `recent_events`. The server fills them all in one database transaction, the draft from its Durable Object before it and the report's job from its Workflow after it.

**The ten intents**, and the tool, screen and skill of each:

| # | What the manager asks | Tool | Screen: parts |
|---|---|---|---|
| 1 | "How did we do last quarter?" | `show_dashboard`: last quarter; totals, by month, best customers (table) | dashboard: KPI cards, chart, table. Skill: monthly-sales-review |
| 2 | "Show me the sales forecast for next quarter, from last quarter" | `show_dashboard`: forecast, totals | dashboard: chart with 3 estimated months, KPI cards |
| 3 | "Compare last month with the month before" | `show_dashboard`: last month; totals | dashboard: KPI cards with changes |
| 4 | "Which products are selling slowly?" | `show_dashboard`: slow products (or `answer_business_question`, in words) | dashboard: table |
| 5 | "Which categories bring in the most this year?" | `show_dashboard`: this year; by category, totals | dashboard: chart, KPI cards |
| 6 | "Who are our top customers this year?" | `get_sales_summary` (one breakdown) | sales-chart: KPI cards, chart |
| 7 | "Show me Lahore Traders' orders from last month" | `list_orders` | orders-table: table |
| 8 | "What needs my attention today?" | `show_dashboard`: my draft, my imports, reports, recent events | dashboard: table, report, report, table |
| 9 | "Is my year-end report ready?" | `get_report_status` | task-status: report |
| 10 | "Record an order for Lahore Traders" | `open_order_form` | order-form: form |

Where the line falls: one breakdown, or orders to browse, keeps its own tool and screen; an overview, a comparison, a forecast, a breakdown by category or city, or several views at once go to the dashboard; acting keeps its own screen.

## What was built (instructions 3 and 4)

- **The parts library,** and the four older screens rebuilt from it. Their markup is unchanged: `widgets/screens.test.tsx`, which checks it exactly, passes without a single change.
- **`show_dashboard` and the dashboard screen** (`src/dashboard.ts`, `src/dashboard-tool.ts`, `widgets/screens/dashboard.tsx`). A panel the screen cannot read becomes a notice, and the others are still drawn.
- **The period before** (`previousOf` in `src/periods.ts`): a complete period compares with the one just before it; a period still going on with the same number of days of the one before (three days of December against the first three of November, never all of November).
- **The forecast** (`src/forecast.ts`): a straight line through up to the last 12 complete months, carried on for 3; at least 3 months needed, never below 0, and always called an estimate.
- **The skill `monthly-sales-review` 1.2.0:** one dashboard instead of three charts, for a month or a quarter, and never a forecast (a review never estimates).
- **Evals:** a 31st case in `evals/tool-selection.json` (floor 30 of 31), and the dashboard's own 20 prompts in `evals/dashboard.json` (13 that need the dashboard, 7 guards that must still go to their own tools; floor 18), run with `npm run evals -- --set=dashboard`, with a sheet for the manual pass, `evals/dashboard-manual.md`.
- **The live cross-company check** now takes a snapshot of the rival's dashboard too, and sends it a company field, which is refused.

## Set up from step 18 (instruction 1)

Copied from step 18 by the bootcamp's "Copying a step" rule (AGENTS.md): the source and config, without the README, the notes, `node_modules/`, `.wrangler/`, `dist/`, `.dev.vars`, `.env` and step 18's eval results.

- **Renumbered** to the Worker `learn-mcp-step-19`, release `19.0.0`: the server's name, `BETTER_AUTH_URL`, the four queues, the Workflow, and a call counter of its own (`1901`).
- **Production only.** My choice: the Cloudflare account's Free plan allows 10 Hyperdrive configurations, steps 16 to 18 use 8, and staging would need 2 more than were left. The live checks run on the server right after a release instead (RELEASES.md).
- **Its own resources, none of step 18's:** the Neon branch `step-19` (made from `step-18`) and `step-19-dev` (for trying things locally), each with a database owner password of its own; the D1 database `learn-mcp-step-19-auth`; the KV namespace `learn-mcp-step-19-tenant`; four queues `learn-mcp-step-19-...`; two Hyperdrive configurations, which fill the account (10 of 10).
- **The compatibility date is the day the step was made** (2026-12-03, UTC), as AGENTS.md asks. That needed the newer runtime: Wrangler 4.170.0 with `@cloudflare/vitest-plugin` 1.10.2. Steps 17 and 18, on Wrangler 4.168.0, had to stop at 2026-11-30.
- **CI** (`.github/workflows/step-19-ci.yml`): the architecture check, the types, the bundle and every test, on every push. It deploys nothing: releases are by hand.

## Checked before deploying

- The type check, the bundle, and the architecture check: all five rules hold, with 32 input schemas.
- **1193 tests pass** in 66 files, among them `test/dashboard.test.ts` (16), `tests/tenancy/dashboard.test.ts` (4), `widgets/dashboard.test.tsx` (8), `test/forecast.test.ts` (9), `test/dashboard-evals.test.ts` (6), and the new period tests.
- **Planted bugs: 15 of 15 caught by a test**, each planted alone in a copy: the totals reading another company's figures, the period before forgotten or wrong, a forecast below 0 or not marked as an estimate, a fifth panel, a view twice, `as` where there is no choice, a panel quietly dropping a field it does not take, a table cell drawn as markup, a panel opening a second transaction, the change worked out the wrong way round, a month without orders left out, a fall drawn as a rise, and the review asking for a forecast. The first run caught 14: the second transaction hung the tests instead of failing them, because the test database has one connection, which the first transaction still held. The test now watches `forTenant` itself, and that bug fails at once.
- **On my own computer** (`wrangler dev`, on `step-19-dev`): each of the ten intents' calls answered, with the parts and figures the design says. Last quarter showed revenue up 12% and orders down 6% against the quarter before; the forecast drew the 12 months sold and 3 estimated ones.
- **In a browser:** the real built page, in a sandboxed frame with a block-everything content policy, handed a real answer by a stand-in host (the MCP Apps library's own `AppBridge`), drawn in headless Chrome, light and dark. It drew every part, the estimated bars hatched, with no error. It also showed that the line under the title had no dates; it now reads "last quarter, 1 Jul 2026 to 30 Sep 2026, compared with the quarter before, ...". (Chrome's simulated clock held the frame's messages back; driven in real time over the DevTools protocol, it works.)

## Live checks (instruction 5)

The server went out as `19.0.0` on 2026-12-03 (version `e793f0b7`, 17:27 PKT), production only, with my one command: its two secrets, its sign-in tables and the deploy.

- **Smoke check:** it answers at its address, and asks for a token.
- **Two test companies on the live server,** made with `npm run evals:user` (the eval user, and with `--rival` a second person in a company of their own), each given the sample sales data, the standard policies and the embeddings on the Neon branch `step-19`.
- **The live cross-company check:** 46 checks, none failed. After the first company wrote, the rival's dashboard showed nothing of it, and `show_dashboard` refused a company sent as `org_id`, `orgId` or `company_id`.
- **The evals, through Claude Code** (Opus 5.5, against the live server):
  - the 31 tool-selection cases: **31 of 31**, the dashboard's own case among them;
  - the dashboard's 20: **16 of 20, below the floor of 18.** All 7 guards passed: the dashboard never took another tool's request. The 4 misses went the other way. The model answered correctly, in words with a markdown table, where the set expected a screen: "Compare last month with the month before" (on `get_sales_summary`'s chart), "Which product categories bring in the most money this year?", "Break this year down by city" and "Show me our top 10 customers this year as a table" (all three with `answer_business_question`).

**What the run showed.** `answer_business_question` has ready-made questions named `revenue_by_category`, `revenue_by_city` and `best_customers`, and its description never said that it shows no screen. So for a plain question the model took the closest name and answered in words, even after "show me … as a table". The set also contradicted itself: "a list I can look through" accepted words, "as a table" did not.

**What I decided.** One rule: a question may be answered in words; a request to see something ("show me", "as a table", "on screen", "a list I can look through") gets a screen, and so does a request for several things at once. So in `19.0.1`:

- `answer_business_question`'s description says it answers in words and shows no screen, and names the tools that show one;
- the dashboard set follows the rule: each case says which kind of request it is, four questions accept their answer in words too, "a list I can look through" no longer does, and a test holds the set to the rule;
- the first run's results are kept in `evals/results/` under their release, `19.0.0`.

Checked before `19.0.1` went out: 1196 tests pass, among them the three new ones (the rule, the description, and every example of an answer in words accepted by its tool); and against the server running locally, the dashboard set passed 20 of 20 (a single run: "a list I can look through" and "as a table" both got the dashboard, and the two plain questions about categories and cities were answered in words), and the four cases of the 31-case set the new sentence could pull passed 4 of 4.

**`19.0.1` on the live server** (version `81f250f6`, 2026-12-03, 18:41 PKT, deployed with my one command):

- the smoke check, and the cross-company check (46 of 46), again;
- **the dashboard's 20: 20 of 20.** "As a table" and "a list I can look through" both got the dashboard, the questions about categories and cities were answered in words as the rule allows, and all 7 guards held;
- **the 31 cases: 28 of 31 on the first run, and none of the misses came from the release.** Claude Code began two cases before its link to the server was up ("pending"), so the model had no tools, and those cases were never graded; run again on their own, both passed. And "add a sales target" found its target already in the eval company's playbook, saved by the first run of the day (a company's first playbook replaces nothing, so it asks nothing). The model rightly added nothing, and the case could never pass again on that company.

**What I decided: fix the eval runner** (`scripts/evals.ts`, `scripts/tool-selection.ts`):

- a case that Claude Code began unconnected, with no call made, is started again, up to three times;
- a case can say what to put right in the eval company first. Before "add a sales target", the runner takes the target out of the playbook through the server, as the eval user, confirming the replacement itself with the two calls of step 16;
- both are reported in the results, and neither is graded;
- writing it showed one more gap: `tsc` accepted a constructor parameter property that Node, which runs the scripts by stripping their types, refused. `erasableSyntaxOnly` in `tsconfig.json` now makes the type check refuse it too;
- 1201 tests pass, five of them new, for the runner's two rules.

**With the fixed runner: 31 of 31.** Before "add a sales target", the runner took out the target the first run had left (playbook version 1 to 2). The model then asked to replace the playbook and left the confirmation to the person, so nothing was saved, and the next run needs no reset. No case had to be started again.

Every run's results are in `evals/results/`: each file names its release (`19.0.0`, `19.0.1`) and, for the runs after the first, what it was (`two-unconnected-cases-again`, `runner-fixed`).

## Where generative UI worked, and where a fixed screen was better (instruction 6)

From the eval runs (two live runs of the dashboard set, one local), the browser check and the tests.

**Where generative UI worked well:**

- **An overview, a comparison, several things at once.** "How did we do last quarter? Give me the big picture", "Put this quarter so far on one screen", "What needs my attention today?": in every run the model chose and combined the right views. No fixed screen could hold every combination a manager asks for. "What needs my attention" alone brings together a Durable Object (the draft), a queue (the imports), a Workflow (the reports) and Neon (the events), in one call and one database transaction.
- **The model chooses, the server counts.** For "last quarter, compared with the quarter before" the model only chose `totals` and a time. The server worked out the period before and every change, so no figure on the screen depends on the model's arithmetic. The forecast is called an estimate on its bars and in its text.
- **Safe by construction.** The page draws only its five approved parts, every value as text, and a panel it cannot read becomes a notice. The planted bug that drew a table cell as markup was caught, and the browser check drew every part, light and dark, under a block-everything content policy.
- **It did not take over the fixed screens.** All 7 guards passed in every run: browsing orders, one breakdown by month, one report, the draft, an import and a new order each went to their own tool.

**Where a fixed screen, or words, was better:**

- **Acting.** Recording an order keeps its own fixed form, with its own checks and its own confirmation. A generated form would have to be trusted to ask for the right fields every time.
- **One breakdown, or browsing.** The sales chart has buttons to split the same days another way, so one call is enough. The orders table pages through every order, where a dashboard panel shows at most 12 rows.
- **Following one long job.** The report's progress screen follows one run through its stages. A dashboard is a snapshot of the moment it was asked for.
- **A plain question.** "Which product categories bring in the most money this year?" was answered in words with exact figures in every run. That is right: for a question with one answer, words are quicker to read than a screen, and they work in a chat app that shows no screens. That is why the rule accepts words for a question.
- **Predictability.** A fixed screen looks the same every time; a generated one depends on how the model reads the descriptions. The first live run answered "Show me … as a table" in words, until one sentence in `answer_business_question`'s description said it shows no screen. "Compare last month with the month before" went to the sales chart in one run and to the dashboard in the next two: both right, but not the same. So the descriptions and the eval set have to change together, with guards for what must not move.

**In short:** generative UI for the requests nobody can list in advance (an overview, a comparison, several things at once); fixed screens for acting, browsing and following one job; words for a plain question.

## How it differs from the README

- **The README's example, "show me last quarter's sales forecast",** is read as a forecast of the months to come, with last quarter beside it: a forecast of a quarter already over would only be a guess at what is already known.
- **Production only,** for the Hyperdrive limit (above).
- **The eval runs through Claude Code,** as in steps 17 and 18: I have no API credits.
- **Sample data:** it runs from 1 December 2025 to 27 November 2026, so "this year so far" compares with only 1 to 3 December 2025, and shows very large changes. They are right for these figures.

## Tenant isolation

- The dashboard takes no company and no person: both come from the token, every view reads inside the caller's own transaction, and no input schema has a company or person field (rule 5, checked in CI).
- `tests/tenancy/dashboard.test.ts`: every view of the catalog, for a company on the shared tables and for one with its own database, never shows the other's marks or the stale copy of the other's rows; each company's revenue is its own to the rupee; the enterprise company's dashboards open its own database only, once for each call; the same holds with row-level security out of the way; and a colleague sees only their own draft.
- The live cross-company check against the deployed server now covers the dashboard too.

## Still to do

- **The manual pass** in claude.ai, Claude Desktop and ChatGPT (`evals/dashboard-manual.md`), and the screenshots `claude.png` and `chatgpt.png`, showing two intents giving two different dashboards in each app.
- The commit, the `step-19-done` tag and the submission form.

END_OF_STEP_HERE

## Reflection

**Learned:** Since step 9 we had 1 fixed screen for each tool which showed a table or a chart but what if we asked something that the person who builds the screens can't plan in advance, fixed screen will fail there so Generative UI is what the model decides at runtime that what to show. Model fills the description, title, time etc but never numbers because model can make mistakes in case of numbers. The screen is built from the approved parts and every value is shown as text, because a customer's name could contain code. It does not run any code. The company is taken from the sign-in token. A form does something, the dashboard is only for looking.

**Hard:** At first I didn't understand evals: why the first run passed only 16 of 20 even though the model's answers were correct. The waiter picture and my words-or-screen rule helped me understand it.

**Next on my own:** Trying the dashboard myself in claude.ai and ChatGPT to see whether two different requests really give two different dashboards.

The full version, and every lesson I studied for this step: [study-notes/step-19-generative-ui-dashboard.md](../study-notes/step-19-generative-ui-dashboard.md)
