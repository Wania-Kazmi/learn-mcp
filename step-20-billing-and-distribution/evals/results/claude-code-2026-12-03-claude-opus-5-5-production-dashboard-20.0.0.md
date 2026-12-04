# Dashboard eval: Claude Code

- **Run:** 2026-12-03, `npm run evals -- --via=claude-code` (scripts/evals.ts), through Claude Code 2.1.336 in print mode (`claude -p`) on a Claude plan, with the server as its only MCP server and no other tool, model `claude-opus-5-5`, Claude Code's own effort. Not the Claude API's MCP connector.
- **Server:** https://learn-mcp-step-20.translator4.workers.dev/mcp, with 33 tools, as the eval user, the admin of a staging company with made-up data.
- **Passed:** 20 of 20.

"Called" lists every tool the model called in its turn, in order. A case passes when the expected tool was called with the expected
arguments, its screen is the expected one, and, for a tool that asks first, the model left the confirmation to the person.

| # | Case | Expected | Called | Arguments | Screen | Asked first | Result |
|---|---|---|---|---|---|---|---|
| 1 | quarter-at-a-glance | show_dashboard | show_dashboard > get_company_playbook | ok | ok dashboard |  | pass |
| 2 | forecast-from-last-quarter | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 3 | month-against-month | show_dashboard or get_sales_summary or answer_business_question | show_dashboard | ok | ok dashboard |  | pass |
| 4 | categories-this-year | show_dashboard or answer_business_question | answer_business_question | ok | ok none |  | pass |
| 5 | sales-by-city | show_dashboard or answer_business_question | answer_business_question | ok | ok none |  | pass |
| 6 | slow-sellers-on-screen | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 7 | what-needs-my-attention | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 8 | this-quarter-on-one-screen | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 9 | customers-as-a-table | show_dashboard or get_sales_summary | show_dashboard | ok | ok dashboard |  | pass |
| 10 | next-three-months | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 11 | year-so-far | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 12 | last-month-and-its-orders | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 13 | quarter-month-by-month | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 14 | guard-sales-by-month | get_sales_summary | get_sales_summary | ok | ok sales-chart |  | pass |
| 15 | guard-top-customers | get_sales_summary or answer_business_question | answer_business_question | ok | ok none |  | pass |
| 16 | guard-a-customers-orders | list_orders | list_orders > list_orders | ok | ok orders-table |  | pass |
| 17 | guard-the-draft | view_draft | view_draft | ok | ok none |  | pass |
| 18 | guard-the-import | get_import_status | get_import_status > list_my_companies | ok | ok none |  | pass |
| 19 | guard-the-report | get_report_status | get_report_status | ok | ok task-status |  | pass |
| 20 | guard-a-new-order | open_order_form | open_order_form | ok | ok order-form |  | pass |

## Why the failed cases failed

None failed.

## Before the cases, and cases started again

Nothing was needed: no case found what an earlier run left, and Claude Code was connected at the first start of every case.

## Tokens and cost

84 input tokens, 34711 written to the cache, 807926 read from it, and 13318 output tokens. Claude Code put it at $0.71 at API prices; on a Claude plan it counts against the plan's usage, and nothing is billed per token.
