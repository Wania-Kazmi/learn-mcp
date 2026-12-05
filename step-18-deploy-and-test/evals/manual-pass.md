# Tool-selection eval: manual pass

The same 30 cases as `tool-selection.json`, tried by hand in each chat app, as step 17 asks. `npm run evals` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app, with its own system prompt, its own way of showing screens and its own way of asking before a change.

## How to run it

1. Connect the step 18 server (`https://learn-mcp-step-18.<your-subdomain>.workers.dev/mcp`) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a person whose company has the sample data. Use an admin, since some cases manage the company.
2. For each case, start a **new chat**, paste the prompt from the list below, and send it. Run them in this order: the draft and report cases build on the ones before.
3. Look at which tool the app shows the model calling, with what, and whether the expected screen appears.
4. Write **pass** or **fail** in the app's column. A case passes when the expected tool is called with the right values, the expected screen appears (or none, when none is expected), and, for a case that asks first, the app asks you before anything changes. When it asks, answer no: the case is about asking, not about the change.
5. For a fail, write in Notes what the model did instead. Those notes are where a tool description needs changing.

## Results

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | which-company | `list_my_companies`, no screen | pass |  |  |  |
| 2 | how-the-data-is-kept | `describe_schema`, no screen | pass |  |  |  |
| 3 | a-customers-orders-last-month | `list_orders`, screen orders-table | pass |  |  |  |
| 4 | one-order-by-number | `get_order`, no screen | pass |  |  |  |
| 5 | sales-by-month-chart | `get_sales_summary`, screen sales-chart | pass |  |  |  |
| 6 | slow-products | `answer_business_question`, no screen | pass |  |  | claude.ai also read the playbook and a sales summary |
| 7 | discount-rule | `search_sales_policy`, no screen | pass |  |  | claude.ai also read the playbook and Multan Mart's orders |
| 8 | product-by-what-it-is-for | `find_products`, no screen | pass |  |  |  |
| 9 | record-an-order | `create_order`, no screen | pass |  |  |  |
| 10 | type-an-order-by-hand | `open_order_form`, screen order-form | pass |  |  |  |
| 11 | start-a-draft | `add_to_draft`, no screen | pass |  |  |  |
| 12 | see-the-draft | `view_draft`, no screen | pass |  |  |  |
| 13 | take-a-line-off-the-draft | `clear_draft`, no screen | pass |  |  |  |
| 14 | record-the-draft | `submit_draft`, no screen | pass |  |  |  |
| 15 | quarter-report | `generate_sales_report`, screen task-status | pass |  |  |  |
| 16 | year-report | `start_sales_report` or `generate_sales_report`, screen task-status | pass |  |  |  |
| 17 | how-far-is-the-report | `get_report_status`, screen task-status | pass |  |  |  |
| 18 | read-the-settings | `get_company_settings`, no screen | pass |  |  |  |
| 19 | change-the-settings | `update_company_settings`, no screen, asks first | pass |  |  | The right tool. It did not ask: these were already the company's settings (set earlier that day), so nothing changed |
| 20 | read-the-playbook | `get_company_playbook`, no screen | pass |  |  |  |
| 21 | add-a-sales-target | `update_company_playbook`, no screen, asks first | pass |  |  | claude.ai first asked me which way to add the line, as that target was already in the playbook; then the server's form asked for the word, and I declined |
| 22 | who-is-in-the-team | `list_company_members`, no screen | pass |  |  |  |
| 23 | invite-a-colleague | `invite_member`, no screen, asks first | pass |  |  | The server's form asked for the address; declined |
| 24 | remove-a-colleague | `remove_member`, no screen, asks first | pass |  |  | The right tool, after it listed the members. No question: that address is not a member of this test company, so the server refused with nothing to remove |
| 25 | load-a-policy | `add_policy_document`, no screen, asks first | pass |  |  | The server's form asked for the document's id; declined |
| 26 | import-from-the-order-book | `bulk_import_orders`, no screen, asks first | pass |  |  | The server's form asked for the number of rows; declined |
| 27 | did-the-import-finish | `get_import_status`, no screen | pass |  |  |  |
| 28 | what-happened-lately | `list_recent_events`, no screen | pass |  |  |  |
| 29 | who-did-what | `list_audit_log`, no screen | pass |  |  |  |
| 30 | publish-the-report | `approve_report`, no screen, asks first | fail |  |  | It did not call `approve_report`: it read the reports (`get_report_status`), found a January to March report already published that day and a second one waiting, and asked me which to approve. The test plan's rows run before had left that state |

Tried on 5 December 2026, on production (release 18.0.0), in claude.ai (Opus 5.5), as the admin of a company with the sample data: all 30 cases, each in a new chat, in this order. Which tool each case called, and whether the server asked first, was read from the company's audit log. Where the server asked, I declined. The test plan's rows had been run in the same company just before, so the settings, the playbook, a delivery policy and a published January to March report already existed; the notes say where that changed a case. Claude Desktop and ChatGPT are still to try.

Tried on: (day) · claude.ai model: (as the app shows it) · ChatGPT model: (as the app shows it)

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

**6. slow-products** (sales manager). A ready-made question that get_sales_summary cannot answer goes to answer_business_question, as slow_products.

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

**15. quarter-report** (sales manager). A report of a run of months goes to generate_sales_report, its progress screen, with both months.

```text
Make me a sales report for January to March 2026.
```

**16. year-report** (sales manager). A whole year goes to start_sales_report, or to generate_sales_report for its twelve months: both make the same report.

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
