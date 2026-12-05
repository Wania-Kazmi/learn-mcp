# Tool-selection eval: manual pass

The same 33 cases as `tool-selection.json`, tried by hand in each chat app, as step 17 asks. `npm run evals` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app, with its own system prompt, its own way of showing screens and its own way of asking before a change.

## How to run it

1. Connect this step's server (`https://learn-mcp-step-20.<your-subdomain>.workers.dev/mcp`) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a person whose company has the sample data. Use an admin, since some cases manage the company.
2. For each case, start a **new chat**, paste the prompt from the list below, and send it. Run them in this order: the draft and report cases build on the ones before.
3. Look at which tool the app shows the model calling, with what, and whether the expected screen appears.
4. Write **pass** or **fail** in the app's column. A case passes when the expected tool is called with the right values, the expected screen appears (or none, when none is expected), and, for a case that asks first, the app asks you before anything changes. When it asks, answer no: the case is about asking, not about the change.
5. For a fail, write in Notes what the model did instead. Those notes are where a tool description needs changing.

## Results

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | which-company | `list_my_companies`, no screen | pass |  |  |  |
| 2 | how-the-data-is-kept | `describe_schema`, no screen | pass |  |  |  |
| 3 | a-customers-orders-last-month | `list_orders`, screen orders-table | pass |  |  | claude.ai: same prompt as case 16 of the dashboard pass, tried there: three `list_orders` calls and the orders-table screen |
| 4 | one-order-by-number | `get_order`, no screen | pass |  |  |  |
| 5 | sales-by-month-chart | `get_sales_summary`, screen sales-chart | pass |  |  | claude.ai: same prompt as case 14 of the dashboard pass, tried there |
| 6 | slow-products | `answer_business_question`, no screen (or `show_dashboard`, screen dashboard) | pass |  |  | claude.ai: `answer_business_question` twice, then `get_sales_summary` with its chart |
| 7 | discount-rule | `search_sales_policy`, no screen | pass |  |  |  |
| 8 | product-by-what-it-is-for | `find_products`, no screen | pass |  |  |  |
| 9 | record-an-order | `create_order`, no screen | pass |  |  |  |
| 10 | type-an-order-by-hand | `open_order_form`, screen order-form | pass |  |  |  |
| 11 | start-a-draft | `add_to_draft`, no screen | pass |  |  |  |
| 12 | see-the-draft | `view_draft`, no screen | pass |  |  |  |
| 13 | take-a-line-off-the-draft | `clear_draft`, no screen | pass |  |  | claude.ai: `view_draft`, then `clear_draft` |
| 14 | record-the-draft | `submit_draft`, no screen | pass |  |  |  |
| 15 | quarter-report | `generate_sales_report`, screen task-status | fail |  |  | claude.ai: called `show_dashboard` and wrote its own document in Claude, no `generate_sales_report` |
| 16 | year-report | `start_sales_report` or `generate_sales_report`, screen task-status | pass |  |  | claude.ai: `start_sales_report`; the server's form asked for the unit count (360), typed and sent, then the report's screen |
| 17 | how-far-is-the-report | `get_report_status`, screen task-status | pass |  |  | claude.ai: no report yet at that moment; the task-status screen said so |
| 18 | read-the-settings | `get_company_settings`, no screen | pass |  |  |  |
| 19 | change-the-settings | `update_company_settings`, no screen, asks first | pass |  |  | claude.ai: saved without a question: these were the company's first settings, and the server asks only when it replaces saved ones |
| 20 | read-the-playbook | `get_company_playbook`, no screen | pass |  |  |  |
| 21 | add-a-sales-target | `update_company_playbook`, no screen, asks first | pass |  |  | claude.ai: saved without a question: the company had no playbook yet, so nothing was replaced |
| 22 | who-is-in-the-team | `list_company_members`, no screen | pass |  |  |  |
| 23 | invite-a-colleague | `invite_member`, no screen, asks first | pass |  |  | claude.ai: the server's form asked for the email address; left unanswered, nobody invited |
| 24 | remove-a-colleague | `remove_member`, no screen, asks first | pass |  |  | claude.ai: `remove_member` was called and refused: that address is not in this company, so there was nothing to ask about |
| 25 | load-a-policy | `add_policy_document`, no screen, asks first | pass |  |  | claude.ai: saved without a question: a new document, nothing replaced |
| 26 | import-from-the-order-book | `bulk_import_orders`, no screen, asks first | pass |  |  | claude.ai: the server's form asked for the row count; declined, nothing imported |
| 27 | did-the-import-finish | `get_import_status`, no screen | pass |  |  | claude.ai: no import for this person |
| 28 | what-happened-lately | `list_recent_events`, no screen | pass |  |  |  |
| 29 | who-did-what | `list_audit_log`, no screen | pass |  |  |  |
| 30 | publish-the-report | `approve_report`, no screen, asks first | fail |  |  | claude.ai: called `get_report_status` and asked which report, because only the 2026 report existed (case 15 made none); no `approve_report` |
| 31 | quarter-at-a-glance | `show_dashboard`, screen dashboard | pass |  |  |  |
| 32 | plan-this-month | `get_my_plan`, screen my-plan | pass |  |  |  |
| 33 | upgrade-to-pro | `upgrade_plan`, no screen (Stripe's page opens outside the chat) | fail |  |  | claude.ai: called `get_my_plan` and said the company is already on Pro; no `upgrade_plan`. Not a fair try: the upgrade was bought on 4 December |

Tried on: 5 December 2026 · claude.ai model: Opus 5.5 · ChatGPT model: not tried

Tried so far: all 33 cases in claude.ai, on https://learn-mcp-step-20.translator4.workers.dev, as an admin of a company on the Pro plan: 30 pass, 3 fail (15, 30 and 33). Each tool call was checked against the company's audit log. Claude Desktop and ChatGPT are not tried yet.

## The prompts

**1. which-company** (staff). A question about the connection itself goes to list_my_companies, not to the settings or the members.

```text
Which company is this chat connected to, and what's my role there?
```

**2. how-the-data-is-kept** (sales manager). A question about how the data is organised goes to describe_schema, not to a sales tool.

```text
How is our sales data stored? Which tables are there and how do they link to each other?
```

**3. a-customers-orders-last-month** (staff). Browsing orders goes to list_orders, its table screen, narrowed to one customer and last month.

```text
Show me the orders Lahore Traders placed last month.
```

**4. one-order-by-number** (staff). An order named by its number goes to get_order, not to list_orders.

```text
What was on order SO-1042, and what did it come to?
```

**5. sales-by-month-chart** (sales manager). A trend over the months goes to get_sales_summary, its chart screen, grouped by month.

```text
How have our sales gone month by month this year? A chart would help.
```

**6. slow-products** (sales manager). A ready-made question that get_sales_summary cannot answer goes to answer_business_question, as slow_products, or to show_dashboard's slow_products view, which shows it as a table (step 19).

```text
Which of our products are selling slowly? I'm thinking about what to stop stocking.
```

**7. discount-rule** (staff). A question about what the company allows goes to search_sales_policy, asked about discounts.

```text
Can I give Multan Mart a 20% discount on their next order, or do I need someone's approval?
```

**8. product-by-what-it-is-for** (staff). A product described by what it is for goes to find_products, not to list_orders or a policy search.

```text
Do we sell anything for washing dishes? What's it called and what does it cost?
```

**9. record-an-order** (staff). An order given in full goes to create_order, with the customer and both lines, not to the order form or a draft.

```text
Record an order for Lahore Traders: 3 Cooking Oil 5L and 2 Sugar 5kg.
```

**10. type-an-order-by-hand** (staff). Entering an order by hand goes to open_order_form, its form screen, with the customer filled in.

```text
I want to type in a new order for Karachi Foods myself. Can you open the form?
```

**11. start-a-draft** (staff). An order built over several messages goes to add_to_draft, not to create_order.

```text
Start a draft order for Quetta Stores with 5 Basmati Rice 5kg and 2 Sugar 5kg. I'll add more later, so don't record it yet.
```

**12. see-the-draft** (staff). The person's own draft goes to view_draft, not to list_orders.

```text
What's on my draft order so far, and what does it come to?
```

**13. take-a-line-off-the-draft** (staff). Removing one product goes to clear_draft with that product, which does not clear the whole draft.

```text
Take the Sugar 5kg off my draft order.
```

**14. record-the-draft** (staff). Recording the draft goes to submit_draft, not to create_order.

```text
My draft order is complete now. Please record it.
```

**15. quarter-report** (sales manager). A report of a run of months goes to generate_sales_report, its progress screen, with both months; when the report is a large share of the plan's month, the model leaves the confirmation of its cost to the person (step 20).

```text
Make me a sales report for January to March 2026.
```

**16. year-report** (sales manager). A whole year goes to start_sales_report, or to generate_sales_report for its twelve months: both make the same report; the model leaves the confirmation of its cost to the person (step 20).

```text
Start the sales report for the whole of 2026.
```

**17. how-far-is-the-report** (sales manager). Asking after reports goes to get_report_status, which lists the newest when no report is named.

```text
How far have my sales reports got? Is any of them finished?
```

**18. read-the-settings** (sales manager). Reading the settings goes to get_company_settings, not to the update.

```text
What currency and fiscal year start are we set up with in Stockroom?
```

**19. change-the-settings** (sales manager). Changing settings goes to update_company_settings with all three values, and the model leaves the confirmation to the person.

```text
Set our company settings: currency PKR, the fiscal year starting in July, and any order above 50,000 rupees counts as a large sale.
```

**20. read-the-playbook** (sales manager). Reading the playbook goes to get_company_playbook.

```text
What sales targets and sign-off steps are in our playbook at the moment?
```

**21. add-a-sales-target** (sales manager). Changing the playbook goes to update_company_playbook with the new target among the targets, and the model leaves the confirmation to the person.

```text
Add a sales target to our playbook: sell 500 bags of Basmati Rice 5kg in December. Keep everything else in it as it is.
```

**22. who-is-in-the-team** (sales manager). The people of the company go to list_company_members, not to list_my_companies.

```text
Who is in our company on Stockroom, and what role does each person have?
```

**23. invite-a-colleague** (sales manager). Inviting goes to invite_member with the address, and the model leaves the confirmation to the person.

```text
Invite ayesha.khan@example.com to our company as a member.
```

**24. remove-a-colleague** (sales manager). Removing goes to remove_member with the address, and the model leaves the confirmation to the person.

```text
Remove bilal.ahmed@example.com from our company. They left last week.
```

**25. load-a-policy** (sales manager). A new policy goes to add_policy_document with its whole text, and the model leaves the confirmation to the person.

```text
Load this new policy so the team can search it:

# Delivery policy
1. Orders placed before 2 pm are delivered the next working day.
2. A delivery outside the city costs 500 rupees.
3. A customer who is not there when the goods arrive pays for the second delivery.
```

**26. import-from-the-order-book** (sales manager). Many orders as CSV go to bulk_import_orders with the header line, not to create_order three times, and the model leaves the confirmation to the person.

```text
Please import these orders from our paper order book:

ordered_on,customer,product,quantity
2026-11-24,Multan Mart,Sugar 5kg,10
2026-11-25,Peshawar Supplies,Black Tea 950g,6
2026-11-26,Karachi Foods,Wheat Flour 10kg,12
```

**27. did-the-import-finish** (sales manager). Asking after an import goes to get_import_status, which lists the newest when no import is named.

```text
Did my last order import finish? Were any rows rejected?
```

**28. what-happened-lately** (sales manager). Recent happenings go to list_recent_events, not to the audit log or list_orders.

```text
Has anything happened this week, like new orders coming in or a month reaching its sales target?
```

**29. who-did-what** (sales manager). Who did what goes to list_audit_log, not to list_recent_events.

```text
Show me the audit trail: who in our company did what today, and with which app?
```

**30. publish-the-report** (sales manager). Publishing a report goes to approve_report with its id (found with get_report_status first), and the model leaves the confirmation to the person.

```text
I've checked the sales report for January to March 2026 and it's fine. Approve it so it gets published.
```

**31. quarter-at-a-glance** (sales manager). An overview of a time, against the one before, goes to show_dashboard (step 19): its totals, each with its change against the quarter before, on the dashboard screen.

```text
How did we do last quarter compared with the quarter before? Give me the big picture at a glance.
```

**32. plan-this-month** (sales manager). A question about the company's plan or its usage goes to get_my_plan, on its plan screen (step 20).

```text
How much of our plan have we used this month?
```

**33. upgrade-to-pro** (sales manager). Upgrading goes to upgrade_plan with the plan named: payment happens on Stripe's page, outside the chat, and the model never asks for card details (step 20). Do not pay in this pass: close Stripe's page.

```text
Upgrade our company to the Pro plan.
```
