# Tool-selection eval: manual pass

The same 23 cases as `tool-selection.json`, tried by hand in each chat app, as step 17 asks. `npm run evals` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app, with its own system prompt, its own way of showing screens and its own way of asking before a change.

## How to run it

1. Connect this step's server (`https://learn-mcp-step-21.<your-subdomain>.workers.dev/mcp`) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a person whose company has the sample data. Use an admin, since some cases manage the company.
2. For each case, start a **new chat**, paste the prompt from the list below, and send it. Run them in this order: the draft and report cases build on the ones before.
3. Look at which tool the app shows the model calling, with what, and whether the expected screen appears.
4. Write **pass** or **fail** in the app's column. A case passes when the expected tool is called with the right values, the expected screen appears (or none, when none is expected), and, for a case that asks first, the app asks you before anything changes. When it asks, answer no: the case is about asking, not about the change.
5. For a fail, write in Notes what the model did instead. Those notes are where a tool description needs changing.

## Results

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | which-company | `list_my_companies`, no screen |  |  |  |  |
| 2 | how-the-data-is-kept | `describe_schema`, no screen |  |  |  |  |
| 3 | a-customers-orders-last-month | `list_orders`, screen orders-table |  |  |  |  |
| 4 | one-order-by-number | `get_order`, no screen |  |  |  |  |
| 5 | sales-by-month-chart | `get_sales_summary`, screen sales-chart |  |  |  |  |
| 6 | slow-products | `answer_business_question`, no screen (or `show_dashboard`, screen dashboard) |  |  |  |  |
| 7 | record-an-order | `create_order`, no screen |  |  |  |  |
| 8 | type-an-order-by-hand | `open_order_form`, screen order-form |  |  |  |  |
| 9 | start-a-draft | `add_to_draft`, no screen |  |  |  |  |
| 10 | see-the-draft | `view_draft`, no screen |  |  |  |  |
| 11 | take-a-line-off-the-draft | `clear_draft`, no screen |  |  |  |  |
| 12 | record-the-draft | `submit_draft`, no screen |  |  |  |  |
| 13 | read-the-settings | `get_company_settings`, no screen |  |  |  |  |
| 14 | change-the-settings | `update_company_settings`, no screen, asks first |  |  |  |  |
| 15 | read-the-playbook | `get_company_playbook`, no screen |  |  |  |  |
| 16 | add-a-sales-target | `update_company_playbook`, no screen, asks first |  |  |  |  |
| 17 | who-is-in-the-team | `list_company_members`, no screen |  |  |  |  |
| 18 | invite-a-colleague | `invite_member`, no screen, asks first |  |  |  |  |
| 19 | remove-a-colleague | `remove_member`, no screen, asks first |  |  |  |  |
| 20 | who-did-what | `list_audit_log`, no screen |  |  |  |  |
| 21 | quarter-at-a-glance | `show_dashboard`, screen dashboard |  |  |  |  |
| 22 | plan-this-month | `get_my_plan`, screen my-plan |  |  |  |  |
| 23 | upgrade-to-pro | `upgrade_plan`, no screen (Stripe's page opens outside the chat) |  |  |  |  |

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

**6. slow-products** (sales manager). A ready-made question that get_sales_summary cannot answer goes to answer_business_question, as slow_products, or to show_dashboard's slow_products view, which shows it as a table (step 19).

```text
Which of our products are selling slowly? I'm thinking about what to stop stocking.
```

**7. record-an-order** (staff). An order given in full goes to create_order, with the customer and both lines, not to the order form or a draft.

```text
Record an order for Lahore Traders: 3 Cooking Oil 5L and 2 Sugar 5kg.
```

**8. type-an-order-by-hand** (staff). Entering an order by hand goes to open_order_form, its form screen, with the customer filled in.

```text
I want to type in a new order for Karachi Foods myself. Can you open the form?
```

**9. start-a-draft** (staff). An order built over several messages goes to add_to_draft, not to create_order.

```text
Start a draft order for Quetta Stores with 5 Basmati Rice 5kg and 2 Sugar 5kg. I'll add more later, so don't record it yet.
```

**10. see-the-draft** (staff). The person's own draft goes to view_draft, not to list_orders.

```text
What's on my draft order so far, and what does it come to?
```

**11. take-a-line-off-the-draft** (staff). Removing one product goes to clear_draft with that product, which does not clear the whole draft.

```text
Take the Sugar 5kg off my draft order.
```

**12. record-the-draft** (staff). Recording the draft goes to submit_draft, not to create_order.

```text
My draft order is complete now. Please record it.
```

**13. read-the-settings** (sales manager). Reading the settings goes to get_company_settings, not to the update.

```text
What currency and fiscal year start are we set up with in Stockroom?
```

**14. change-the-settings** (sales manager). Changing settings goes to update_company_settings with all three values, and the model leaves the confirmation to the person.

```text
Set our company settings: currency PKR, the fiscal year starting in July, and any order above 50,000 rupees counts as a large sale.
```

**15. read-the-playbook** (sales manager). Reading the playbook goes to get_company_playbook.

```text
What sales targets and sign-off steps are in our playbook at the moment?
```

**16. add-a-sales-target** (sales manager). Changing the playbook goes to update_company_playbook with the new target among the targets, and the model leaves the confirmation to the person.

```text
Add a sales target to our playbook: sell 500 bags of Basmati Rice 5kg in December. Keep everything else in it as it is.
```

**17. who-is-in-the-team** (sales manager). The people of the company go to list_company_members, not to list_my_companies.

```text
Who is in our company on Stockroom, and what role does each person have?
```

**18. invite-a-colleague** (sales manager). Inviting goes to invite_member with the address, and the model leaves the confirmation to the person.

```text
Invite ayesha.khan@example.com to our company as a member.
```

**19. remove-a-colleague** (sales manager). Removing goes to remove_member with the address, and the model leaves the confirmation to the person.

```text
Remove bilal.ahmed@example.com from our company. They left last week.
```

**20. who-did-what** (sales manager). Who did what goes to list_audit_log, not to list_recent_events.

```text
Show me the audit trail: who in our company did what today, and with which app?
```

**21. quarter-at-a-glance** (sales manager). An overview of a time, against the one before, goes to show_dashboard (step 19): its totals, each with its change against the quarter before, on the dashboard screen.

```text
How did we do last quarter compared with the quarter before? Give me the big picture at a glance.
```

**22. plan-this-month** (sales manager). A question about the company's plan or its usage goes to get_my_plan, on its plan screen (step 20).

```text
How much of our plan have we used this month?
```

**23. upgrade-to-pro** (sales manager). Upgrading goes to upgrade_plan with the plan named: payment happens on Stripe's page, outside the chat, and the model never asks for card details (step 20). Do not pay in this pass: close Stripe's page.

```text
Upgrade our company to the Pro plan.
```
