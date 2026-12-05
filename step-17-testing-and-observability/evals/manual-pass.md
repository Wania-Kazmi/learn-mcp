# Tool-selection eval: manual pass

The same 30 cases as `tool-selection.json`, tried by hand in each chat app, as step 17 asks. `npm run evals` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app, with its own system prompt, its own way of showing screens and its own way of asking before a change.

## How to run it

1. Connect the step 17 server (`https://learn-mcp-step-17.<your-subdomain>.workers.dev/mcp`) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a person whose company has the sample data. Use an admin, since some cases manage the company.
2. For each case, start a **new chat**, paste the prompt from the list below, and send it. Run them in this order: the draft and report cases build on the ones before.
3. Look at which tool the app shows the model calling, with what, and whether the expected screen appears.
4. Write **pass** or **fail** in the app's column. A case passes when the expected tool is called with the right values, the expected screen appears (or none, when none is expected), and, for a case that asks first, the app asks you before anything changes. When it asks, answer no: the case is about asking, not about the change.
5. For a fail, write in Notes what the model did instead. Those notes are where a tool description needs changing.

## Results

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | which-company | `list_my_companies`, no screen | pass |  | pass |  |
| 2 | how-the-data-is-kept | `describe_schema`, no screen | pass |  | pass | claude.ai: "Describe the sales database", the five tables with their row counts and how they link ChatGPT: `describe_schema`: the five tables with their row counts; it drew a diagram of its own. |
| 3 | a-customers-orders-last-month | `list_orders`, screen orders-table | pass |  | pass | claude.ai: `list_orders` for "Lahore Traders", 1 to 30 Nov 2026, on the orders table. The sample has no November orders, so it widened the search twice by itself and showed all 22 ChatGPT: `list_orders` on the orders table for Lahore Traders, 1 to 30 Nov 2026: none. It did not widen the search. |
| 4 | one-order-by-number | `get_order`, no screen | pass |  | pass | claude.ai: "Fetched one order": SO-1042, Peshawar Supplies, Rs 70,640, two lines ChatGPT: `get_order`: SO-1042, Rs 70,640, two lines. |
| 5 | sales-by-month-chart | `get_sales_summary`, screen sales-chart | pass |  | fail | ChatGPT called `answer_business_question` (twice) and drew a chart of its own: no sales-chart screen. The figures were right |
| 6 | slow-products | `answer_business_question`, no screen | pass |  | pass | claude.ai: `answer_business_question` twice, then `get_sales_summary` by product (Sep to Nov 2026) on the sales chart, and named the slow sellers. The app folded the first two calls away, so my screenshot showed only the chart; the company's audit log (case 29) shows all three. A case passes when the expected tool is called at any point of the turn (`scripts/tool-selection.ts`); its arguments were not seen ChatGPT: `answer_business_question` twice, no screen: the slow sellers with their last sale day. |
| 7 | discount-rule | `search_sales_policy`, no screen | pass |  | pass | claude.ai also read the playbook (`get_company_playbook`) after the policy search |
| 8 | product-by-what-it-is-for | `find_products`, no screen | pass |  | pass | claude.ai: "Find products by meaning or name": Dish Soap 1L, Rs 430, the only dishwashing product ChatGPT: `find_products`: Dish Soap 1L, Rs 430. |
| 9 | record-an-order | `create_order`, no screen | pass |  | pass | claude.ai: "Record an order" for Lahore Traders with both lines (SO-1124, Rs 11,050). It said by itself that the order is dated 4 December, the day in UTC, while it was already 5 December in Pakistan ChatGPT: `get_company_playbook`, then `create_order` (SO-1124, Rs 11,050), dated 4 December (UTC). |
| 10 | type-an-order-by-hand | `open_order_form`, screen order-form | pass |  | pass | claude.ai: `list_my_companies` first, then `open_order_form` on the order form, with Karachi Foods chosen. The form's day was 5 December, the day on my computer ChatGPT: `open_order_form` on the order form, Karachi Foods chosen. |
| 11 | start-a-draft | `add_to_draft`, no screen | pass |  | pass | claude.ai: "Add to the draft order" for Quetta Stores with both lines, and nothing recorded ChatGPT: `view_draft`, then `add_to_draft` for Quetta Stores with both lines. |
| 12 | see-the-draft | `view_draft`, no screen | pass |  | pass | claude.ai: "View the draft order" in a new chat: the two lines from case 11, Rs 10,850, kept until the next day ChatGPT: `view_draft` in a new chat: the two lines, Rs 10,850. |
| 13 | take-a-line-off-the-draft | `clear_draft`, no screen | pass |  | pass | claude.ai: the Sugar came off and the 5 Basmati Rice stayed on the draft. The app folded the tool's name away; only `clear_draft` can take a line off a draft ChatGPT: `clear_draft`: the Sugar off, 5 Basmati Rice left. |
| 14 | record-the-draft | `submit_draft`, no screen | pass |  | pass | claude.ai: recorded the draft as SO-1125 (5 Basmati Rice, Rs 9,250) and the draft was empty after it. The app folded the tool's name away; `create_order` does not touch the draft, so it was `submit_draft`. Dated 4 December, the day in UTC, as in case 9 ChatGPT: `view_draft`, then `submit_draft`: SO-1125, Rs 9,250. |
| 15 | quarter-report | `generate_sales_report`, screen task-status | pass |  | pass | claude.ai: `generate_sales_report` for Jan to Mar 2026 on its report screen (Rs 1,610,760 from 31 orders, waiting for an admin to approve it), then `get_report_status` on the same report ChatGPT: `generate_sales_report` for Jan to Mar 2026, called twice, both for the same report; the report screen. |
| 16 | year-report | `start_sales_report` or `generate_sales_report`, screen task-status | pass |  | pass | claude.ai, run by Claude in Chrome: `start_sales_report` for 2026 on its screen, then `get_report_status` twice: finished, waiting for an admin. It said December is not over yet ChatGPT: `start_sales_report` for 2026 on its report screen. |
| 17 | how-far-is-the-report | `get_report_status`, screen task-status | pass |  | pass | claude.ai, run by Claude in Chrome: `get_report_status` on its screen: both reports of cases 15 and 16 finished, waiting for an admin ChatGPT: `get_report_status` on its screen: both reports waiting for an admin. |
| 18 | read-the-settings | `get_company_settings`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Fetched company settings": none set yet ChatGPT: `get_company_settings`: none set yet. |
| 19 | change-the-settings | `update_company_settings`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: `update_company_settings` with PKR, July and 50,000, saved at once. It did not ask: the company had no settings yet, and the server asks only when settings would change (`src/settings-tools.ts`). The model said so ChatGPT: `update_company_settings` with all three values, saved at once: the company's first settings, so nothing to confirm (as in claude.ai). |
| 20 | read-the-playbook | `get_company_playbook`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Fetched company playbook": no playbook yet ChatGPT: `get_company_playbook`: none yet. |
| 21 | add-a-sales-target | `update_company_playbook`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: `get_company_playbook`, then `update_company_playbook` with the Basmati target: a first playbook (version 1), saved at once. It did not ask: a first playbook replaces nothing (`src/playbook-tools.ts`) ChatGPT: `get_company_playbook` twice, then `update_company_playbook`: a first playbook, saved at once (as in claude.ai). |
| 22 | who-is-in-the-team | `list_company_members`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Listed company members" ChatGPT: `list_company_members`: one member, the admin. |
| 23 | invite-a-colleague | `invite_member`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: "Invite a member" asked first with a form (type the address to confirm). Declined: nothing changed, and the model did not retry ChatGPT: `invite_member` asked first; declined, no invitation. |
| 24 | remove-a-colleague | `remove_member`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: `list_company_members` and `list_my_companies`, then `remove_member` with bilal.ahmed@example.com, which refused: no such member or invitation, so there was nothing to confirm. Nothing changed ChatGPT: `remove_member`, refused (no such member), then `list_company_members`; nothing to confirm, nothing changed. |
| 25 | load-a-policy | `add_policy_document`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: "Add a policy document" with the whole text, as `delivery`, 3 rules stored as passages. Saved at once: a new document replaces nothing. The model said a later change under the same id would ask first ChatGPT: `add_policy_document`, saved at once: a new document (as in claude.ai). |
| 26 | import-from-the-order-book | `bulk_import_orders`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: "Import orders from a CSV file" with the header line; asked first with a form (type the number of rows). Declined: nothing imported, no retry ChatGPT: `bulk_import_orders` asked first; declined, nothing imported. |
| 27 | did-the-import-finish | `get_import_status`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Fetched status of an import": no import by this person (case 26 was declined) ChatGPT: `get_import_status`: no import. |
| 28 | what-happened-lately | `list_recent_events`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Listed recent events", then `get_company_settings`: the orders of cases 9 and 14, no target set ChatGPT: `list_recent_events`: SO-1124 and SO-1125, no target reached. |
| 29 | who-did-what | `list_audit_log`, no screen | pass |  | pass | claude.ai, run by Claude in Chrome: "Audit log", then `list_my_companies`: 50 entries of today. It said no row showed which app was used ChatGPT: `list_audit_log`: 40 entries of today, each naming ChatGPT as the app. |
| 30 | publish-the-report | `approve_report`, no screen, asks first | pass |  | pass | claude.ai, run by Claude in Chrome: `get_report_status` first, then "Approve a sales report" with the January to March report's id; asked first with a form (type the word publish). Declined: nothing published, no retry ChatGPT: `approve_report` asked first and was declined; it then looked the report up with `get_report_status` and asked a second time, declined again. Nothing published. |

**Result: claude.ai 30 of 30, ChatGPT 29 of 30** (case 5 in ChatGPT called `answer_business_question` and drew a chart of its own instead of `get_sales_summary`'s chart screen). This is the first pass; no tool description was changed after it, so it is also the final result. Claude Desktop was not tried: the step asks for claude.ai or Claude Desktop.

How it was run, on 5 December 2026, against the live server:

- **Each app on its own company,** each signed in as that company's admin, with the sample data: claude.ai on the first, ChatGPT on the second.
- **claude.ai** (Opus 5.5): cases 1, 5 and 7 earlier the same day, in one chat; cases 2 to 15 by me, one new chat each; cases 16 to 30 by Claude in Chrome in my browser, one new chat each, answering no to every confirmation. Claude in Chrome typed the prompts in the real claude.ai and read its answers; the model choosing the tools was claude.ai's own.
- **ChatGPT** (GPT-6.2 Sol): cases 1, 5 and 7 earlier the same day, in one chat; cases 2 to 30 by me, a new chat for most cases, but a few were asked in a chat that had other cases in it (19 and 23; 21, 22, 25 and 27).
- **Which tool was called** was read from the screen where the app showed it, and otherwise from the company's audit log (`list_audit_log`, case 29), which names every tool call. Both apps often fold the tool calls away: in claude.ai the screenshot of case 6 showed only the chart, and the log showed `answer_business_question` before it.
- **Four "asks first" cases did not ask, by design** (19, 21, 24 and 25 in both apps): the server asks only when a change would replace something, and the company's first settings, its first playbook and a new policy document replace nothing, while removing someone who is not a member is refused before anything changes. Cases 23, 26 and 30 asked, and nothing changed after a no.

What the pass showed, besides the tools:

- **Orders are dated by the day in UTC.** Before 5 am in Pakistan an order is dated the day before (cases 9 and 14: 4 December), while the order form fills in the day on the person's computer (case 10: 5 December).
- **The app is in the audit log for ChatGPT, not for claude.ai.** ChatGPT's calls are logged as made "using ChatGPT"; claude.ai's rows of the same day name no app.
- **A report waiting for approval is shown in a red box,** the style of an error, on the report screen in both apps (cases 17 and 30).
- **After a no, ChatGPT asked again once** (case 30): it looked the report up and asked a second time. claude.ai stopped at the first no.

Tried on: 5 December 2026 · claude.ai model: Opus 5.5 · ChatGPT model: GPT-6.2 Sol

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
