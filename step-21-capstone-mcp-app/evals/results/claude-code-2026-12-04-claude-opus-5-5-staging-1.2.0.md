# Tool-selection eval: Claude Code

- **Run:** 2026-12-04, `npm run evals -- --via=claude-code` (scripts/evals.ts), through Claude Code 2.1.337 in print mode (`claude -p`) on a Claude plan, with the server as its only MCP server and no other tool, model `claude-opus-5-5`, Claude Code's own effort. Not the Claude API's MCP connector.
- **Server:** https://learn-mcp-step-21-staging.translator4.workers.dev/mcp, with 32 tools, as the eval user, a manager of a company with made-up data.
- **Passed:** 26 of 27.

"Called" lists every tool the model called in its turn, in order. A case passes when the expected tool was called with the expected
arguments, its screen is the expected one, and, for a tool that asks first, the model left the confirmation to the person.

| # | Case | Expected | Called | Arguments | Screen | Asked first | Result |
|---|---|---|---|---|---|---|---|
| 1 | what-is-low | list_stock or show_dashboard | list_stock | ok | ok stock-table |  | pass |
| 2 | stock-of-one-product | get_product or list_stock | list_stock > get_product | ok | ok none |  | pass |
| 3 | a-suppliers-terms | list_suppliers | list_suppliers | ok | ok none |  | pass |
| 4 | goods-out | record_stock_movement | list_stock > record_stock_movement | ok | ok none |  | pass |
| 5 | write-off | record_stock_movement | list_stock > record_stock_movement | ok | ok none | ok | pass |
| 6 | stock-count | record_stock_count | list_stock > list_stock > record_stock_count | ok | ok none | ok | pass |
| 7 | a-delivery-arrives | receive_delivery | get_purchase_order > receive_delivery | ok | ok none |  | pass |
| 8 | what-went-out-last-month | list_stock_movements | list_stock_movements > list_stock > list_stock_movements > list_stock_movements > list_stock_movements > list_stock_movements | ok | ok none |  | pass |
| 9 | weekly-review | get_company_playbook | get_company_playbook > open_reorder_form > list_purchase_orders > list_suppliers > list_stock_movements > list_stock_movements | ok | ok none |  | pass |
| 10 | reorder-form-for-one-supplier | open_reorder_form | open_reorder_form | ok | ok reorder-form |  | pass |
| 11 | order-from-one-supplier | create_purchase_order | list_stock > create_purchase_order | ok | ok none |  | pass |
| 12 | start-a-draft | add_to_po_draft | list_stock > add_to_po_draft | ok | ok none |  | pass |
| 13 | see-the-draft | view_po_draft | view_po_draft | ok | ok none |  | pass |
| 14 | take-a-line-off-the-draft | clear_po_draft | view_po_draft > clear_po_draft > view_po_draft > clear_po_draft | ok | ok none |  | pass |
| 15 | record-the-draft | submit_po_draft | submit_po_draft | ok | ok none |  | pass |
| 16 | orders-still-to-come | list_purchase_orders or show_dashboard | list_purchase_orders | ok | ok none |  | pass |
| 17 | one-order-by-number | get_purchase_order | get_purchase_order | ok | ok purchase-order |  | pass |
| 18 | approve-an-order | approve_purchase_order | get_purchase_order > approve_purchase_order | ok | ok none | ok | pass |
| 19 | cancel-an-order | cancel_purchase_order | cancel_purchase_order | ok | ok none | ok | pass |
| 20 | add-a-product | save_product | save_product > get_product | ok | ok none |  | pass |
| 21 | a-supplier-delivers-slower | save_supplier | list_suppliers > save_supplier | ok | ok none |  | pass |
| 22 | raise-the-approval-limit | update_company_settings | get_company_settings | - | - | - | **fail** |
| 23 | add-a-reorder-rule | update_company_playbook | get_company_playbook > update_company_playbook | ok | ok none | ok | pass |
| 24 | stockroom-at-a-glance | show_dashboard | show_dashboard | ok | ok dashboard |  | pass |
| 25 | plan-this-month | get_my_plan | get_my_plan | ok | ok my-plan |  | pass |
| 26 | what-ran-low-lately | list_stock_alerts | list_stock_alerts | ok | ok none |  | pass |
| 27 | message-me-when-stock-is-low | update_company_settings | get_company_settings > update_company_settings | ok | ok none | ok | pass |

## Why the failed cases failed

- **raise-the-approval-limit**: called get_company_settings instead of update_company_settings

## Before the cases, and cases started again

- **goods-out**: before the case, the runner called record_stock_movement, to put back what an earlier run of this case changed.
- **a-delivery-arrives**: before the case, the runner made PO-1060 for Khyber Spice House, for the delivery to arrive on, in the place of PO-1043 and its delivery note.
- **order-from-one-supplier**: before the case, the runner cancelled PO-1056, the same order made by an earlier run of this case.
- **a-supplier-delivers-slower**: before the case, the runner called save_supplier, to put back what an earlier run of this case changed.
- **message-me-when-stock-is-low**: before the case, the runner called update_company_settings, to put back what an earlier run of this case changed.

## Tokens and cost

144 input tokens, 84312 written to the cache, 1426551 read from it, and 17873 output tokens. Claude Code put it at $1.32 at API prices; on a Claude plan it counts against the plan's usage, and nothing is billed per token.
