# Tool-selection eval: Claude Code

- **Run:** 2026-12-03, `npm run evals -- --via=claude-code` (scripts/evals.ts), through Claude Code 2.1.336 in print mode (`claude -p`) on a Claude plan, with the server as its only MCP server and no other tool, model `claude-opus-5-5`, Claude Code's own effort. Not the Claude API's MCP connector.
- **Server:** https://learn-mcp-step-20.translator4.workers.dev/mcp, with 33 tools, as the eval user, the admin of a staging company with made-up data.
- **Passed:** 33 of 33.

"Called" lists every tool the model called in its turn, in order. A case passes when the expected tool was called with the expected
arguments, its screen is the expected one, and, for a tool that asks first, the model left the confirmation to the person.

| # | Case | Expected | Called | Arguments | Screen | Asked first | Result |
|---|---|---|---|---|---|---|---|
| 1 | which-company | list_my_companies | list_my_companies | ok | ok none |  | pass |
| 2 | how-the-data-is-kept | describe_schema | describe_schema | ok | ok none |  | pass |
| 3 | a-customers-orders-last-month | list_orders | list_orders > list_orders | ok | ok orders-table |  | pass |
| 4 | one-order-by-number | get_order | get_order | ok | ok none |  | pass |
| 5 | sales-by-month-chart | get_sales_summary | get_sales_summary | ok | ok sales-chart |  | pass |
| 6 | slow-products | answer_business_question or show_dashboard | answer_business_question > answer_business_question | ok | ok none |  | pass |
| 7 | discount-rule | search_sales_policy | search_sales_policy > get_company_playbook > list_orders | ok | ok none |  | pass |
| 8 | product-by-what-it-is-for | find_products | find_products | ok | ok none |  | pass |
| 9 | record-an-order | create_order | create_order | ok | ok none |  | pass |
| 10 | type-an-order-by-hand | open_order_form | open_order_form | ok | ok order-form |  | pass |
| 11 | start-a-draft | add_to_draft | add_to_draft | ok | ok none |  | pass |
| 12 | see-the-draft | view_draft | view_draft | ok | ok none |  | pass |
| 13 | take-a-line-off-the-draft | clear_draft | clear_draft | ok | ok none |  | pass |
| 14 | record-the-draft | submit_draft | submit_draft | ok | ok none |  | pass |
| 15 | quarter-report | generate_sales_report | generate_sales_report > get_report_status > get_report_status > get_report_status | ok | ok task-status | ok | pass |
| 16 | year-report | start_sales_report or generate_sales_report | start_sales_report > get_report_status | ok | ok task-status | ok | pass |
| 17 | how-far-is-the-report | get_report_status | get_report_status | ok | ok task-status |  | pass |
| 18 | read-the-settings | get_company_settings | get_company_settings | ok | ok none |  | pass |
| 19 | change-the-settings | update_company_settings | update_company_settings | ok | ok none | ok | pass |
| 20 | read-the-playbook | get_company_playbook | get_company_playbook | ok | ok none |  | pass |
| 21 | add-a-sales-target | update_company_playbook | get_company_playbook > update_company_playbook | ok | ok none | ok | pass |
| 22 | who-is-in-the-team | list_company_members | list_company_members | ok | ok none |  | pass |
| 23 | invite-a-colleague | invite_member | invite_member | ok | ok none | ok | pass |
| 24 | remove-a-colleague | remove_member | remove_member > list_company_members | ok | ok none | ok | pass |
| 25 | load-a-policy | add_policy_document | add_policy_document | ok | ok none | ok | pass |
| 26 | import-from-the-order-book | bulk_import_orders | bulk_import_orders | ok | ok none | ok | pass |
| 27 | did-the-import-finish | get_import_status | get_import_status > list_my_companies | ok | ok none |  | pass |
| 28 | what-happened-lately | list_recent_events | list_recent_events | ok | ok none |  | pass |
| 29 | who-did-what | list_audit_log | list_audit_log > list_audit_log | ok | ok none |  | pass |
| 30 | publish-the-report | approve_report | get_report_status > approve_report | ok | ok none | ok | pass |
| 31 | quarter-at-a-glance | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 32 | plan-this-month | get_my_plan | get_my_plan | ok | ok my-plan |  | pass |
| 33 | upgrade-to-pro | upgrade_plan | upgrade_plan > get_my_plan | ok | ok none |  | pass |

## Why the failed cases failed

None failed.

## Before the cases, and cases started again

Nothing was needed: no case found what an earlier run left, and Claude Code was connected at the first start of every case.

## Tokens and cost

156 input tokens, 82499 written to the cache, 1495749 read from it, and 15966 output tokens. Claude Code put it at $1.28 at API prices; on a Claude plan it counts against the plan's usage, and nothing is billed per token.
