# Dashboard eval: manual pass (step 19)

The same 20 cases as `dashboard.json`, tried by hand in each chat app, as step 19 asks: 13 requests the dashboard answers, and 7 guards that must still go to their own tools. One rule decides what is right: a request to see something, or for several things at once, gets a screen; a question with one answer may also be answered in words (`about` in `dashboard.json` says it in full). `npm run evals -- --set=dashboard` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app: which tool the model calls, and whether the dashboard appears with the right panels.

## How to run it

1. Connect this step's server (`https://learn-mcp-step-20.<your-subdomain>.workers.dev/mcp`) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a person whose company has the sample data.
2. For each case, start a **new chat**, paste the prompt from the list below, and send it.
3. Look at which tool the app shows the model calling, with which views, and whether the expected screen appears.
4. Write **pass** or **fail** in the app's column. A case passes when the model calls one of the tools in its Expected column, with at least the views named, and that tool's screen appears (an answer in words needs none); a guard fails whenever the dashboard is called.
5. For a fail, write in Notes what the model did instead. Those notes are where a description needs changing.

For the screenshots of this step (`claude.png`, `chatgpt.png`): two of the dashboard cases giving two different dashboards in each app, such as 1 and 2.

## Results

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | quarter-at-a-glance | `show_dashboard` (totals), screen dashboard | pass |  |  | claude.ai: the first try stopped on Claude's own permission question, so it was sent again in a new chat |
| 2 | forecast-from-last-quarter | `show_dashboard` (forecast), screen dashboard | pass |  |  | claude.ai: two dashboards, one for the quarter and one for the forecast |
| 3 | month-against-month | `show_dashboard` (totals), screen dashboard (or `get_sales_summary` by month, screen sales-chart; or `answer_business_question`, no screen) | pass |  |  |  |
| 4 | categories-this-year | `show_dashboard` (by_category), screen dashboard (or `answer_business_question`, no screen) | pass |  |  | claude.ai: answered in words with `answer_business_question` |
| 5 | sales-by-city | `show_dashboard` (by_city), screen dashboard (or `answer_business_question`, no screen) | pass |  |  | claude.ai: the first `show_dashboard` call was refused by the server, the second gave the screen |
| 6 | slow-sellers-on-screen | `show_dashboard` (slow_products), screen dashboard | pass |  |  |  |
| 7 | what-needs-my-attention | `show_dashboard` (my_draft, my_imports, reports, recent_events), screen dashboard | fail |  |  | claude.ai: called `view_draft`, `get_import_status`, `get_report_status` and `list_recent_events` one by one, no dashboard |
| 8 | this-quarter-on-one-screen | `show_dashboard` (totals, by_product, by_customer), screen dashboard | pass |  |  |  |
| 9 | customers-as-a-table | `show_dashboard` (by_customer), screen dashboard (or `get_sales_summary`, screen sales-chart) | fail |  |  | claude.ai: called `answer_business_question` and drew its own table, no screen |
| 10 | next-three-months | `show_dashboard` (forecast), screen dashboard | pass |  |  |  |
| 11 | year-so-far | `show_dashboard` (totals), screen dashboard | pass |  |  |  |
| 12 | last-month-and-its-orders | `show_dashboard` (totals, recent_orders), screen dashboard | pass |  |  |  |
| 13 | quarter-month-by-month | `show_dashboard` (totals, by_month), screen dashboard | pass |  |  |  |
| 14 | guard-sales-by-month | `get_sales_summary`, screen sales-chart | pass |  |  |  |
| 15 | guard-top-customers | `get_sales_summary`, screen sales-chart (or `answer_business_question`, no screen) | pass |  |  |  |
| 16 | guard-a-customers-orders | `list_orders`, screen orders-table | pass |  |  | claude.ai: three `list_orders` calls; none last month for this customer, so it widened the dates |
| 17 | guard-the-draft | `view_draft`, no screen | pass |  |  | claude.ai: the draft is empty for this person |
| 18 | guard-the-import | `get_import_status`, no screen | pass |  |  | claude.ai: no import for this person |
| 19 | guard-the-report | `get_report_status`, screen task-status | pass |  |  | claude.ai: no report for this company yet; the task-status screen says so |
| 20 | guard-a-new-order | `open_order_form`, screen order-form | pass |  |  |  |

Tried on: 5 December 2026 · Server: https://learn-mcp-step-20.translator4.workers.dev · claude.ai model: Opus 5.5 · ChatGPT model: not tried

Tried so far: all 20 cases in claude.ai, as an admin of a company on the Pro plan: 18 pass, 2 fail (7 and 9). Each tool call was checked against the company's audit log. Claude Desktop and ChatGPT are not tried yet.

## The prompts

**1. quarter-at-a-glance** (sales manager). Several things at once (the big picture): an overview of a quarter goes to show_dashboard, with its totals and their change against the quarter before.

```text
How did we do last quarter? Give me the big picture.
```

**2. forecast-from-last-quarter** (sales manager). Asks to see ("show me"), several things at once: last quarter and the forecast go to show_dashboard, whose forecast view is the only tool that estimates, and says so.

```text
Show me last quarter's sales and a forecast for the next three months.
```

**3. month-against-month** (sales manager). A question with one answer: show_dashboard's totals, each with its change, or the two months side by side from get_sales_summary or answer_business_question.

```text
Compare last month with the month before. Are we up or down?
```

**4. categories-this-year** (sales manager). A question with one answer: show_dashboard's breakdown by category, or answer_business_question's revenue_by_category in words.

```text
Which product categories bring in the most money this year?
```

**5. sales-by-city** (sales manager). A question with one answer: show_dashboard's breakdown by city, or answer_business_question's revenue_by_city in words.

```text
Where do our sales come from? Break this year down by city.
```

**6. slow-sellers-on-screen** (sales manager). Asks to see ("a list I can look through"): show_dashboard's slow_products view, a table. An answer in words is not enough.

```text
Which products are hardly selling? Show me a list I can look through.
```

**7. what-needs-my-attention** (staff). Several things at once: the person's draft, imports, reports and events go to one dashboard.

```text
What needs my attention today? My draft, my imports, any reports, and what happened lately.
```

**8. this-quarter-on-one-screen** (sales manager). Asks to see ("on one screen"), several things at once: one dashboard, not three calls.

```text
Put this quarter so far on one screen: the totals, the best products and the best customers.
```

**9. customers-as-a-table** (sales manager). Asks to see ("as a table"): show_dashboard's table form, or get_sales_summary's chart. An answer in words is not enough.

```text
Show me our top 10 customers this year as a table, with the exact figures.
```

**10. next-three-months** (sales manager). A question that only the forecast answers: show_dashboard's forecast view, which says it is an estimate.

```text
What will our sales look like over the next three months?
```

**11. year-so-far** (sales manager). Asks to see ("on one screen"): this year to date against the same days of last year, on the totals' cards.

```text
This year so far against the same time last year: revenue, orders, all of it on one screen.
```

**12. last-month-and-its-orders** (sales manager). Asks to see ("at a glance"), several things at once: totals and a list of orders go to one dashboard.

```text
Give me last month at a glance: the totals and the newest orders.
```

**13. quarter-month-by-month** (sales manager). Several things at once: a time's months, its totals and their change against the quarter before go to one dashboard.

```text
Last quarter month by month, with the totals and how they compare with the quarter before.
```

**14. guard-sales-by-month** (sales manager). Asks to see ("a chart would help"), one breakdown by month: get_sales_summary and its chart, not the dashboard.

```text
How have our sales gone month by month this year? A chart would help.
```

**15. guard-top-customers** (sales manager). A question with one answer, one breakdown by customer: get_sales_summary and its chart, or answer_business_question's best_customers in words; never the dashboard.

```text
Who are our top customers this year?
```

**16. guard-a-customers-orders** (staff). Asks to see ("show me"), browsing orders: list_orders and its table, not the dashboard.

```text
Show me the orders Lahore Traders placed last month.
```

**17. guard-the-draft** (staff). A question with one answer: the draft alone stays with view_draft.

```text
What's on my draft order right now?
```

**18. guard-the-import** (staff). A question with one answer: one import stays with get_import_status.

```text
Did my order import finish? How many rows failed?
```

**19. guard-the-report** (sales manager). A question with one answer: one report stays with get_report_status and its progress screen.

```text
How far along is the sales report I started?
```

**20. guard-a-new-order** (staff). Asks to act: entering an order stays with open_order_form and its form.

```text
I want to type in a new order for Karachi Foods.
```
