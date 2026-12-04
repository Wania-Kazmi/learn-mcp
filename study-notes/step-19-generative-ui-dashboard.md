# Step 19: Generative UI, an Intent-Driven Sales Dashboard — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** a manager can ask in plain language (*"how did we do last quarter?"*) and the **model chooses** which views to show while the **server fills** every figure with live Neon data, in Claude and ChatGPT. One new read-only tool, `show_dashboard`, takes a title, a time and one to four views from a fixed catalog; the dashboard screen draws them from **five approved parts**. Every intent and screen is scoped to the caller's company, and 20 realistic prompts with the expected tool and screen are run as evals. Live at `https://learn-mcp-step-19.translator3.workers.dev/mcp` (production only).
>
> **Code:** [`step-19-generative-ui-dashboard/`](../step-19-generative-ui-dashboard/) — `src/dashboard-tool.ts`, `src/dashboard.ts`, `src/forecast.ts`, `src/periods.ts` (`previousOf`), `src/widget-contract.ts`, `widgets/parts/`, `widgets/screens/dashboard.tsx`, `evals/dashboard.json`, `skills/monthly-sales-review`.
>
> **Builds on:** [Step 9](step-09-generative-ui-mcp-apps.md) (screens through MCP Apps), [Step 10](step-10-skills-over-mcp.md) (skills), [Step 17](step-17-testing-and-observability.md) (evals), [Step 18](step-18-deploy-and-test.md) (releases).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **The server fills every figure:** the model can make mistakes with numbers, so it only chooses the views.
- **One transaction for the dashboard:** one connection is faster, and the company is set once.
- **Comparing like with like:** 3 days of December against all of November would look like a drop.
- **My rule:** a question may be answered in words; a request to see, such as "as a table", needs a screen.
- **Every value as text:** a name like `<b>BIG SALE</b>` shows as plain text, not bold.
- **Fixed form, generated dashboard:** a form does something; the dashboard is only for looking.

---

## Lesson 1: Generative UI — the model chooses, the server fills

**Until now (Step 9),** each tool had **one fixed screen**: `list_orders` always shows the orders table, `get_sales_summary` always shows the sales chart. But a manager asks for things **nobody can list in advance**: *"how did we do last quarter?"*, *"what needs my attention today?"*. No fixed screen holds every combination.

**Generative UI** = the **model decides at runtime** which screen to show, built from the person's **intent**, not from menus.

**The picture:** a **LEGO set**. The child (the model) **chooses** which bricks to put together and in what order, but can only use **bricks from the box** (approved parts). The bricks are made in the factory (the server), and the child can't melt plastic into a new shape.

**Three ways to let the AI design a screen** (book lesson 20.10, *Should the AI design the screen?*):

| Way | Who decides what | Risk |
| --- | --- | --- |
| **Fixed screen** | the developer, once; the model only picks the tool | safe, but can't fit every request |
| **Approved parts** ← this step | the **model chooses** which parts and views; the **server fills** every figure; the page draws **only parts it already knows** | the middle way |
| **Open screen** | the model **writes its own HTML** | the hardest to keep safe: the model's text becomes code on the page |

**The design** (`NOTES.md`, "The design"): *"the model chooses which views to show, the server fills every figure, and the page draws only parts it already knows. Nothing the model sends is drawn as it is, except its title, as text."*

**The five approved parts** (`widgets/parts/`), each with the same props (a title, a note, its data) and the chat app's theme:

| Part | Shows |
| --- | --- |
| `kpi-cards` | each figure with its **change against the period before** |
| `data-table` | a table |
| `bar-chart` | a chart; **estimated** bars are **hatched** and named "estimate" |
| `report` | a background job: its stage, progress and figures |
| `form` | the order form |

The dashboard uses the **first four**. The **form keeps its own screen**, because a form **acts** (it records an order), and a dashboard is only for looking.

The four older screens (orders table, sales chart, task status, order form) were **rebuilt from these parts**, and their markup is unchanged: `widgets/screens.test.tsx`, which checks it exactly, passes **without a single change**.

### My discussion

> **Question:** why does the server **fill every figure** itself, instead of letting the model write the numbers onto the dashboard?
>
> **My answer:** "because the model can make mistakes with numbers"
>
> **Feedback:** Right. A model can **add up wrong**, or **guess** a figure that looks believable. The server reads every figure **from the database**, the source of truth, inside the company's own row-level security. The tool's description even says it to the model: *"Every figure comes from the database, never from you."* (`src/dashboard-tool.ts`). There's a safety side too: if the model wrote the numbers, a planted line in the data (Step 16's prompt injection) could steer **what the manager sees**.

---

## Lesson 2: `show_dashboard` — one tool, a menu of views

**The picture:** ordering at a restaurant with a **fixed menu**. You (the model) choose **up to four dishes** from the menu and say **for which day**. You can't walk into the kitchen and cook, and you can't order a dish that isn't on the menu. The kitchen (the server) cooks everything and brings it on one tray.

**What the model sends** (`src/dashboard-tool.ts`; `src/dashboard.ts:4`): *"The model writes a short description: a title, a time, and one to four views from the catalog. It never sends a figure, a query or a piece of a page."*

| Field | What it is |
| --- | --- |
| `title` | 1 to 60 characters, plain text on one line (drawn as **text**, never as markup) |
| time | `period` (such as `last_quarter`, `this_quarter`, `last_month`, `this_year`), **or** `from_date` and `to_date` |
| `panels` | **1 to 4** views (`MOST_PANELS = 4`: four fit on a screen, and in a model's reply) |

**The catalog: 13 views** (`DASHBOARD_VIEWS`, `src/widget-contract.ts:263`):

| Group | Views |
| --- | --- |
| Sales figures | `totals` (revenue, orders, units, average order, each with its change), `by_month`, `by_product`, `by_customer`, `by_category`, `by_city`, `forecast` |
| Lists | `slow_products`, `recent_orders` |
| My work | `my_draft`, `my_imports`, `reports`, `recent_events` |

Six of them (`by_month` … `forecast`) can be a **chart or a table**: the model chooses with `as`. A panel shows at most **12 rows**.

**It only reads** (`src/dashboard-tool.ts:11`): recording an order, approving a report or importing stay with their own tools and their own checks. *"A dashboard is for looking."*

**How it's filled** (`src/dashboard.ts:10`), with **at most one database transaction**:
1. **Before it:** the person's draft, from their own **Durable Object** (only for `my_draft`), so the transaction never waits on it.
2. **One `forTenant` transaction** for every view that reads the sales database: one connection, the company set **once**, every query inside RLS. They succeed or fail **together**.
3. **After it:** the newest report's job, from its **Workflow** (only for `reports`).

A Durable Object or Workflow that can't be reached turns **its own panel into a notice**; the other panels are still drawn.

**"What needs my attention today?"** shows why this is powerful: one dashboard brings together a **Durable Object** (the draft), a **queue** (the imports), a **Workflow** (the reports) and **Neon** (events), from Steps 11 to 15.

### The ten intents, and where the line falls (`NOTES.md`, "The design")

| # | The manager asks | Goes to |
| --- | --- | --- |
| 1 | "How did we do last quarter?" | `show_dashboard`: totals, by month, best customers |
| 2 | "Show me the sales forecast for next quarter" | `show_dashboard`: forecast, totals |
| 3 | "Compare last month with the month before" | `show_dashboard`: totals with changes |
| 4 | "Which products are selling slowly?" | `show_dashboard`: slow products |
| 5 | "Which categories bring in the most this year?" | `show_dashboard`: by category, totals |
| 6 | "Who are our top customers this year?" | `get_sales_summary` (**one** breakdown) |
| 7 | "Show me Lahore Traders' orders from last month" | `list_orders` (browsing) |
| 8 | "What needs my attention today?" | `show_dashboard`: my draft, my imports, reports, recent events |
| 9 | "Is my year-end report ready?" | `get_report_status` (one job) |
| 10 | "Record an order for Lahore Traders" | `open_order_form` (acting) |

**The line:** *one breakdown, or orders to browse, keeps its own tool and screen; an overview, a comparison, a forecast, a breakdown by category or city, or several views at once go to the dashboard; acting keeps its own screen.*

The tool's description tells the model this line too: *"Do not use it for one breakdown by month, by product or by customer: get_sales_summary draws that chart. To browse orders use list_orders…"*

### My discussion

> **Question:** the dashboard fills up to four database views in **one** transaction, not one transaction per view. Why? (Think back to Step 17's `postgres connect` span, and Step 6's company note.)
>
> **My answer:** "one connection is faster, and the company is set once"
>
> **Feedback:** Right on both. Connecting to Postgres is the slow part (Step 17's `postgres connect` span), so four transactions would mean up to four connections. And one transaction means the company note is set **once**, and every query runs inside row-level security through `forTenant` (my rule 1). One more consequence (`src/dashboard.ts:16`): the database panels **succeed or fail together**, because a failed statement ends the whole transaction. That's also why the draft (Durable Object) is read **before** the transaction and the report (Workflow) **after** it: the transaction never waits on them.

---

## Lesson 3: The server does the maths — the period before, and the forecast

### The period before

**The picture:** a cricket match. After **10 overs**, you compare your score with the other team's score **after 10 overs**, not with their **full 50-over** total. Otherwise you'd always look like you're losing badly.

The `totals` view shows each figure with its **change against the period before** (*"revenue up 12%"*). The **model only chooses** `totals` and a time; the **server** works out which period to compare with, and every change (`previousOf`, `src/periods.ts:114`):

| The time asked for | Compared with |
| --- | --- |
| A **complete** period (`last_month`, `last_quarter`, `last_year`) | the one just before it, of the same kind |
| A period **still going on** (`this_month`, `this_quarter`, `this_year`) | the **same number of days** of the period before: *"three days of December against the first three of November, never against all of November"* |
| Two dates | the same number of days just before them |
| All time, or dates open at one end | nothing (no change shown) |

So **no figure on the screen depends on the model's arithmetic** (`NOTES.md`, "Where generative UI worked").

**Checked on my computer:** last quarter showed revenue **up 12%** and orders **down 6%** against the quarter before.

**A quirk of the sample data** (`NOTES.md`, "How it differs from the README"): it runs from 1 December 2025 to 27 November 2026, so "this year so far" compares with only 1 to 3 December 2025, and shows **very large** changes. They're right for these figures.

### The forecast

**The picture:** drawing a **straight line with a ruler** through the last 12 points on a graph, then carrying it on for 3 more. Anyone can follow it, and it doesn't pretend to know more than it does.

`src/forecast.ts:1`: a straight line (the **least squares** line: *"the one that misses the months by the least, all told"*) through the monthly revenue of up to the last **12 complete months**, carried on for **3** more. *"It is simple on purpose: a manager can follow it, and it claims nothing it cannot back. It cannot know a season, a lost customer or a price rise, so it is an ESTIMATE, and every place that shows it says so."*

**The rules:**
- A month with **no orders counts as 0** (the database just leaves it out).
- The month **not over yet** is **never** part of the history.
- Months **before the company's first sale** are left out.
- At least **3 months** of history; with fewer, no forecast, and the answer says why.
- A forecast **never goes below 0**.
- On the chart, estimated bars are **hatched** and named **"estimate"**.

It's a **pure function**: no database and no clock, so its tests (`test/forecast.test.ts`, 9 tests) can pin every number.

**The README's example**, *"show me last quarter's sales forecast"*, is read as a forecast of the **months to come**, with last quarter beside it: *"a forecast of a quarter already over would only be a guess at what is already known."*

### The skill, updated

`monthly-sales-review` **1.2.0** (Step 10's skill): **one dashboard** instead of three charts, for a month or a quarter, and **never a forecast**, because *"a review never estimates."*

### My discussion

> **Question:** on **3 December**, the manager asks for **this month**. Why does the server compare it with the **first 3 days of November**, not all of November?
>
> **My answer:** "because 3 days vs 30 days would look like a drop"
>
> **Feedback:** Exactly: about a **90% drop** that isn't real. A manager seeing that on 3 December might panic, or make a bad decision, over a number that only means "the month has just started". Comparing like with like (3 days with 3 days) is the cricket rule: 10 overs against 10 overs.

---

## Lesson 4: Testing the dashboard with evals, and my rule — words or a screen

**The picture:** a **waiter**. If you ask *"what's the soup today?"*, he can just **tell** you. If you say *"show me the menu"*, he **brings the menu**. Both are good service, as long as he knows which one you asked for.

### The dashboard's own eval set

- **`evals/dashboard.json`: 20 prompts**, each with the expected tool and screen: **13** that need the dashboard, and **7 guards** that must **still go to their own tools** (browsing orders, one breakdown, one report, the draft, an import, a new order). Floor: **18 of 20**. Run with `npm run evals -- --set=dashboard`.
- A **31st case** in the tool-selection set (floor 30 of 31).
- A sheet for the manual pass: `evals/dashboard-manual.md`.

### The first live run (`19.0.0`), through Claude Code (`NOTES.md`, "Live checks")

- The 31 tool-selection cases: **31 of 31**.
- The dashboard's 20: **16 of 20, below the floor of 18.**
  - **All 7 guards passed**: the dashboard never took another tool's request.
  - The **4 misses went the other way**: the model answered **correctly, in words with a markdown table**, where the set expected a **screen** (*"Which product categories bring in the most money this year?"*, *"Break this year down by city"*, …).

**What the run showed:** `answer_business_question` has ready-made questions named `revenue_by_category`, `revenue_by_city` and `best_customers`, and **its description never said that it shows no screen**. So the model took the closest name and answered in words, even after *"show me … as a table"*. And the set **contradicted itself**: *"a list I can look through"* accepted words, *"as a table"* didn't.

### My rule (`NOTES.md`, "What I decided")

> **A question may be answered in words; a request to see something** ("show me", "as a table", "on screen", "a list I can look through") **gets a screen, and so does a request for several things at once.**

So in **`19.0.1`**:
- `answer_business_question`'s description says it **answers in words and shows no screen**, and names the tools that show one;
- the dashboard set follows the rule: each case says which kind of request it is, four questions accept words too, *"a list I can look through"* no longer does, and a **test holds the set to the rule**;
- the first run's results are kept in `evals/results/` under their release, `19.0.0`.

**`19.0.1` live:** the dashboard's 20: **20 of 20**. *"As a table"* and *"a list I can look through"* both got the dashboard, the plain questions about categories and cities were answered in words as the rule allows, and all 7 guards held.

### Fixing the eval runner, not the server

The 31 cases on `19.0.1` first scored **28 of 31**, but **none of the misses came from the release**:
- Claude Code began **two cases before its link to the server was up** ("pending"), so the model had no tools at all;
- *"add a sales target"* found its target **already saved** in the eval company's playbook by the first run of the day, so there was nothing to ask about.

**What I decided: fix the runner** (`scripts/evals.ts`, `scripts/tool-selection.ts`):
- a case that Claude Code began **unconnected**, with no call made, is **started again**, up to three times;
- a case can say what to **put right** in the eval company first: before *"add a sales target"*, the runner takes the target out of the playbook through the server, as the eval user, confirming with Step 16's two calls;
- both are **reported** in the results, and **neither is graded**;
- writing it found one more gap: `tsc` accepted code that Node refused when running the scripts, so `erasableSyntaxOnly` in `tsconfig.json` now makes the type check refuse it too.

**With the fixed runner: 31 of 31.** Every run's results are in `evals/results/`, named by release and by what the run was.

**The lesson:** when an eval fails, first ask **what** failed: the server, the descriptions, the **eval set itself**, or the **runner**. Here the first was the descriptions and the set; the second was the runner.

### My discussion

> **Question:** under my rule, a manager types *"Which product categories bring in the most money this year?"* and the model answers **in words** with exact figures. Pass or fail? And what if they type *"Show me our categories **as a table**"*?
>
> **My answer:** "pass because it's a question, table one needs screen"
>
> **Feedback:** Exactly my rule. A question has one answer, and words are **quicker to read** than a screen; they also work in a chat app that shows no screens at all. But *"as a table"* is a request to **see**, so it must get the dashboard. In `19.0.1` that's what happened in every run.

---

## Lesson 5: Safe by design, and keeping companies apart

**The picture:** a **shop's display case**. The shopkeeper chooses which items go in, but everything is **behind glass**: people can **look**, not touch, and nothing put inside can change the case itself.

### Safe by construction (`widgets/screens/dashboard.tsx:1`)

*"This page draws exactly those parts and nothing else. It runs no code it was sent, and writes every value as text: the title is the model's words, and a customer's or a product's name is whatever somebody typed in."*

| Lock | What it stops |
| --- | --- |
| Only **five approved parts** | the model can't invent a new kind of screen |
| **Every value drawn as text** (React escapes it) | a customer named `<script>…</script>` is shown as those characters, not run (Step 16, R13) |
| The **title**: 1 to 60 characters of plain text on one line | markup or line tricks in the title |
| **Tight input**: views only from the catalog, at most 4, **no view twice**, `as` only where there's a choice, a **strict** object (rule 5) | anything outside the menu is refused |
| A panel the page **can't read** becomes a **notice**, and the others are still drawn | one bad panel blanking the whole dashboard; and guessing at unknown data |
| The page **makes no calls of its own**: to change the dashboard, the person asks in the chat | the screen acting behind the person's back |

**Planted bugs: 15 of 15 caught** (`NOTES.md`, "Checked before deploying"), among them: the totals reading **another company's** figures, the period before forgotten or wrong, a forecast **below 0** or **not marked as an estimate**, a fifth panel, a view twice, a panel quietly dropping a field, **a table cell drawn as markup**, a panel opening a **second transaction**, the change worked out the wrong way round, a month without orders left out, a **fall drawn as a rise**.

**The browser check:** the real built page, in a sandboxed frame with a **block-everything content policy**, handed a real answer by a stand-in host (the MCP Apps library's own `AppBridge`), drawn in headless Chrome, **light and dark**. It drew every part, the estimated bars hatched, with no error. It also found that the line under the title **had no dates**; it now reads *"last quarter, 1 Jul 2026 to 30 Sep 2026, compared with the quarter before, …"*.

### Keeping companies apart (`NOTES.md`, "Tenant isolation")

- The dashboard takes **no company and no person**: both come from the token, every view reads inside the caller's own transaction, and no input schema has a company or person field (**rule 5, checked in CI**).
- `tests/tenancy/dashboard.test.ts`: **every view** of the catalog, for a company on the shared tables **and** one with its **own database**, never shows the other's marks; each company's revenue is its own **to the rupee**; the enterprise company's dashboards open **only its own database**, once per call; the same holds **with row-level security out of the way**; and a colleague sees **only their own draft**.
- **The live cross-company check** now snapshots the **rival's dashboard** too: **46 of 46**, and `show_dashboard` **refused** a company sent as `org_id`, `orgId` or `company_id`.

### Production only

**My choice** (`NOTES.md`, "Set up from step 18"): the Cloudflare Free plan allows **10 Hyperdrive configurations**; steps 16 to 18 use 8, and staging would need 2 more than were left. So Step 19 runs **production only**, and the live checks run on the server **right after a release** instead. Its two Hyperdrive configurations fill the account: **10 of 10**.

### My discussion

> **Question:** a customer's name in the data is `<b>BIG SALE</b>`. What does the dashboard's table show, and why?
>
> **My answer:** "it shows `<b>BIG SALE</b>` as plain text, not bold"
>
> **Feedback:** Right. **Why:** the page writes **every value as text** (React escapes it), so `<b>` is just three characters to look at, never an instruction to the browser. A name is *"whatever somebody typed in"* (`widgets/screens/dashboard.tsx:7`), so it's treated like Step 16's order note: **data to show, never code to run**. A planted bug that drew a table cell as markup was caught by a test.

---

## Lesson 6: Where generative UI works, where a fixed screen is better, and decision cards

**The picture:** a **buffet** and a **set meal**. A buffet is great when everyone wants a different mix. But for some things you want the **set meal**: the same, reliable, every time.

### Where generative UI worked well (`NOTES.md`, "Where generative UI worked")

- **An overview, a comparison, several things at once.** *"How did we do last quarter?"*, *"Put this quarter so far on one screen"*, *"What needs my attention today?"*: in every run the model chose and combined the right views. *"No fixed screen could hold every combination a manager asks for."*
- **The model chooses, the server counts.** For *"last quarter, compared with the quarter before"* the model only chose `totals` and a time; the server worked out the period before and every change.
- **Safe by construction** (Lesson 5).
- **It didn't take over the fixed screens:** all 7 guards passed in every run.

### Where a fixed screen, or words, was better

| Case | Why |
| --- | --- |
| **Acting** (recording an order) | the fixed form has its own checks and its own confirmation; *"a generated form would have to be trusted to ask for the right fields every time"* |
| **One breakdown, or browsing** | the sales chart has buttons to split the same days another way; the orders table **pages through every order**, while a dashboard panel shows at most 12 rows |
| **Following one long job** | the report's progress screen follows one run through its stages; a dashboard is a **snapshot** of one moment |
| **A plain question** | words with exact figures are **quicker to read**, and work in a chat app with no screens (my rule) |
| **Predictability** | a fixed screen looks the same every time; a generated one depends on how the model reads the descriptions. *"Compare last month with the month before"* went to the sales chart in one run and to the dashboard in the next two: both right, but not the same |

**In short** (`NOTES.md`): *generative UI for the requests nobody can list in advance; fixed screens for acting, browsing and following one job; words for a plain question.*

### Still to do (`NOTES.md`, "Still to do")

- **The manual pass** in claude.ai, Claude Desktop and ChatGPT (`evals/dashboard-manual.md`), with `claude.png` and `chatgpt.png` showing **two intents giving two different dashboards** in each app.
- The commit, the `step-19-done` tag and the submission form.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **69** | **An approved-parts screen**: the model chooses views, the server fills every figure, the page draws only **five known parts**; the **form keeps its own screen** | 📘 Bootcamp (Step 19 README and book lesson 20.10: fixed, approved-parts and open screens); 🤖 the five parts, and the older screens rebuilt from them | Fits requests nobody can list in advance, and stays safe | Less predictable than a fixed screen |
| **70** | **One read-only `show_dashboard`**: a title, a time and 1 to 4 views from a catalog of 13, filled in **one transaction** | 🤖 the design (instruction 2) | The model never sends a figure, a query or a piece of a page; one connection, the company set once | At most 4 panels and 12 rows a panel |
| **71** | **The server does the maths**: the period before compared like for like; a **straight-line forecast**, always called an **estimate** | 🤖 | No figure depends on the model's arithmetic; a forecast anyone can follow | It can't know a season, a lost customer or a price rise |
| **72** | **My rule: a question may be answered in words; a request to see gets a screen**, and so do several things at once (`19.0.1`) | **Me** (`NOTES.md`, "What I decided") | Words are quicker for one answer and work everywhere; "show me" means show | The same request can get different, but right, answers |
| **73** | **Fix the eval runner, not the server**, when a miss isn't the release's: restart a case begun unconnected, reset the eval company first; reported, never graded | **Me** (`NOTES.md`, "What I decided: fix the eval runner") | An eval must measure the server, not the test's own accidents | More code in the runner |
| **74** | **Production only**, for the Free plan's 10 Hyperdrive configurations; live checks right after a release | **Me** (`NOTES.md`: "My choice") | Step 19 still runs, with its own resources | No staging to try a release on first |

### My discussion

> **Question:** why does **recording an order** keep its own **fixed form**, instead of becoming a panel on the dashboard?
>
> **My answer:** "because a form does something, the dashboard is only for looking"
>
> **Feedback:** Exactly the line the code draws: `show_dashboard` is **read-only** (*"a dashboard is for looking"*, `src/dashboard-tool.ts:11`). A form **writes**: it records an order, with its own checks and the write limit behind it. Keeping it fixed means it asks for the **same fields, the same way, every time**, instead of trusting the model to build a form right on each request.

---

## My reflection (in my own words)

**Learned:** Since step 9 we had 1 fixed screen for each tool which showed a table or a chart but what if we asked something that the person who builds the screens can't plan in advance, fixed screen will fail there so Generative UI is what the model decides at runtime that what to show. Model fills the description, title, time etc but never numbers because model can make mistakes in case of numbers. The screen is built from the approved parts and every value is shown as text, because a customer's name could contain code. It does not run any code. The company is taken from the sign-in token. A form does something, the dashboard is only for looking.

**Hard:** At first I didn't understand evals: why the first run passed only 16 of 20 even though the model's answers were correct. The waiter picture and my words-or-screen rule helped me understand it.

**Next on my own:** Trying the dashboard myself in claude.ai and ChatGPT to see whether two different requests really give two different dashboards.
