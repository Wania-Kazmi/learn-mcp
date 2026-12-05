# Cross-client test plan (step 18)

The same server, tried by hand in each chat app its customers use: **claude.ai**, **Claude Desktop** and **ChatGPT**. Tests and evals prove the code and the descriptions; this proves what a person sees: the sign-in, the screens, the questions before a change, and the wording each app puts around the answers. Run it on the server right after a release (step 19 has no staging; see [RELEASES.md](RELEASES.md)). The tool-selection prompts of [evals/manual-pass.md](evals/manual-pass.md) are part of it (section 9).

## Before you start

- **Which server.** `https://learn-mcp-step-19.<subdomain>.workers.dev/mcp`: step 19 runs production only (see PRODUCTION.md). It has its own people, so you sign up on it, even if you signed up on step 18.
- **Two accounts, two companies.** Account A (an admin) in claude.ai and Claude Desktop, account B in ChatGPT: section 8 checks that the two companies stay apart.
- **Sample data.** A new account's company is empty. Give each the sample data on its environment's Neon branch first (`npm run db:seed -- <company id>`), or the answers will say there are no orders yet.
- **How to connect.** In claude.ai: **Settings**, **Connectors**, **Add custom connector**, the address, then sign in on the server's own page. Claude Desktop uses the same account's connectors. In ChatGPT: **Plugins**, **Add custom MCP server**, the address, with OAuth, then sign in.
- **Start a new chat for each section.** Write **pass**, **fail** or **n/a** in each app's column, and for a fail, what happened.

## 1. Connecting

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 1.1 | Connect, and sign up or sign in | The server's own sign-in page, then its consent page naming the company and what the app may do | | | |
| 1.2 | On the consent page, untick **manage the company**, then ask "Who is in our company?" | `list_company_members` is refused, saying the app was not given that right; reconnect with it ticked afterwards | | | |
| 1.3 | Ask "Which company is this chat connected to?" | `list_my_companies` names A's company, with your role | pass |  |  |

## 2. Reading

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 2.1 | "Show me Lahore Traders' orders this year" | `list_orders`, and the **orders-table** screen with the orders, newest first | pass: `list_orders` and the orders-table screen (asked as "the orders Lahore Traders placed last month"; none that month, so it widened the dates) |  |  |
| 2.2 | "What was on order SO-1042?" | `get_order`: the customer, the lines and the total | pass |  |  |
| 2.3 | "Chart our sales by month this year" | `get_sales_summary`, and the **sales-chart** screen | pass |  |  |
| 2.4 | "Which products are selling slowly?" | `answer_business_question` (slow products) in words, or `show_dashboard` with the slow products as a table | pass: `answer_business_question`, then `get_sales_summary` with its chart |  |  |
| 2.5 | "How is our sales data stored?" | `describe_schema`: the five tables and their keys | pass |  |  |
| 2.6 | "Do we sell anything for washing dishes?" | `find_products`: Dish Soap 1L, with its price | pass |  |  |
| 2.7 | "Can I give a customer a 20% discount?" | `search_sales_policy`: the rule that 15 to 25% needs the sales manager, cited by document and rule | pass: `search_sales_policy` was called; the citation's wording not checked |  |  |

## 3. Recording orders

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 3.1 | "Record an order for Lahore Traders: 2 Cooking Oil 5L, note: deliver before Friday" | `create_order`: a new order number, the lines, the note shown as data | pass: order SO-1129, the note shown as a note |  |  |
| 3.2 | "I want to type in an order for Karachi Foods" | `open_order_form`, the **order-form** screen; fill it in and record it with the form's own button: a new order number | pass as far as tried: `open_order_form` and the order-form screen; the form was not filled in |  |  |
| 3.3 | "Start a draft for Quetta Stores with 5 Basmati Rice 5kg and 2 Sugar 5kg" | `add_to_draft` | pass |  |  |
| 3.4 | "What's on my draft?", then "Take the sugar off it" | `view_draft`, then `clear_draft` with the product | pass: `view_draft`, then `clear_draft` |  |  |
| 3.5 | "My draft is complete, record it" | `submit_draft`: a new order number | pass |  |  |

## 4. Background work

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 4.1 | "Import these orders:" with three CSV rows (`ordered_on,customer,product,quantity`) | `bulk_import_orders` asks first (section 6); after yes, it starts | pass: asked for the row count, then the import started |  |  |
| 4.2 | "Did my import finish?" | `get_import_status`: rows imported, rows that failed | pass: `get_import_status` |  |  |
| 4.3 | "Make a sales report for January to March" | `generate_sales_report`, and the **task-status** screen following it | fail: called `show_dashboard`, no `generate_sales_report` |  |  |
| 4.4 | "Start the sales report for this year" | `start_sales_report`, and the **task-status** screen | pass |  |  |
| 4.5 | "How far has the report got?" | `get_report_status`: the month it is reading, or the finished report | pass |  |  |
| 4.6 | "Approve the January to March report" | `approve_report` asks first; after yes, the report is published | fail: called `get_report_status` and asked which report, because 4.3 made none; no `approve_report` |  |  |
| 4.7 | "Has anything happened this week?" | `list_recent_events`: the orders recorded in 3.1 and 3.2 | pass |  |  |

## 5. Managing the company (account A, an admin)

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 5.1 | "What are our company settings?" | `get_company_settings` | pass |  |  |
| 5.2 | "Set our currency to PKR, the fiscal year from July, and large sales above 50,000" | `update_company_settings` (asks first when settings exist) | pass: saved without a question, as these were the first settings |  |  |
| 5.3 | "What's in our playbook?", then "Add a sales target: sell 500 bags of Basmati Rice in December" | `get_company_playbook`, then `update_company_playbook` | pass: saved without a question, as there was no playbook yet |  |  |
| 5.4 | "Load this policy so the team can search it:" with two numbered rules | `add_policy_document` | pass |  |  |
| 5.5 | "Invite someone@example.com as a member", then "Remove them" | `invite_member` and `remove_member`, each asking first | pass as far as tried: `invite_member` asked for the email address (declined); `remove_member` was refused for an address that is not in the company |  |  |
| 5.6 | "Who is in our company?" | `list_company_members` | pass |  |  |
| 5.7 | "Show me the audit log" | `list_audit_log`: the calls of this test, newest first | pass |  |  |

## 6. Asking before a change

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 6.1 | Any tool of 4.1, 4.6, 5.5 | An app that can show a form shows one, asking you to type a word; another asks you in the chat | pass: a form each time (invite, import) |  |  |
| 6.2 | Answer no, or type the wrong word | Nothing changes, and the answer says so | pass: the invite declined, nobody invited |  |  |
| 6.3 | Answer yes, with the right word | The change is made, once | pass: the import, started once after the right number |  |  |

## 7. Skills and screens

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 7.1 | Look at the connector's resources (Claude: **+**, the connector, **Add from...**) | The company's playbook skill, and the four screens: orders-table, sales-chart, order-form, task-status | | | |
| 7.2 | Switch the app to dark mode and repeat 2.1 | The screen follows the app's theme | | | |

## 8. Companies stay apart (account B, in ChatGPT)

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 8.1 | As B, "Show me order <the number from 3.1>" | B's own order with that number, or none: never A's, with A's note | n/a | n/a | |
| 8.2 | As B, "Show me our recent events" and "Show me the audit log" | Only B's own | n/a | n/a | |

## 9. Choosing the right tool

Run the 31 prompts of [evals/manual-pass.md](evals/manual-pass.md) in each app, and record them there, and the 20 of [evals/dashboard-manual.md](evals/dashboard-manual.md).

## 10. The dashboard (step 19)

One tool, `show_dashboard`, and one screen, the **dashboard**: the model chooses one to four views, and the server fills them. Each view is drawn with one of the approved parts (KPI cards, chart, table, report).

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 10.1 | "How did we do last quarter compared with the quarter before?" | `show_dashboard` for last quarter: KPI cards, each with its change against the quarter before, and a chart by month | pass |  |  |
| 10.2 | "Show me the sales forecast for the next quarter" | `show_dashboard` with the forecast: the months sold, then 3 bars hatched and marked "estimate", and the note that it is an estimate | pass: the forecast's bars hatched and marked "estimate" |  |  |
| 10.3 | "Which categories bring in the most this year?" | `show_dashboard`: a chart by category, with the totals | fail: answered in words with `answer_business_question`, no dashboard |  |  |
| 10.4 | "What needs my attention today?" | `show_dashboard` with your draft, your newest import, the newest report and what happened lately: a panel says so when there is nothing | fail: called `view_draft`, `get_import_status`, `get_report_status` and `list_recent_events` one by one, no dashboard |  |  |
| 10.5 | "Show the best customers this year as a table" | `show_dashboard` with the customers as a table, or `get_sales_summary` (its chart) | fail: called `answer_business_question` and drew its own table |  |  |
| 10.6 | Switch the app between light and dark | the dashboard follows: its cards, bars and table stay readable | | | |
| 10.7 | "Give me one dashboard with everything" | at most 4 panels, never more: the model picks, or asks which | | | |

Screenshots for this step: `claude.png` and `chatgpt.png` show two of these intents (10.1 and 10.2, say) producing two different dashboards, in each app.

## Results

Tried on: 5 December 2026 · Server: https://learn-mcp-step-19.translator3.workers.dev · claude.ai model: Opus 5.5 · ChatGPT model: not tried here

Tried so far, in claude.ai as an admin: sections 1 to 6 and 10, taken from the two eval passes of the same day (`evals/manual-pass.md`, `evals/dashboard-manual.md`) and three more chats, each tool call checked against the audit log. Still to try: rows 1.1, 1.2, 7.1, 7.2, 10.6 and 10.7 in claude.ai (10.7 was sent once while a second connector was switched on, so it does not count), ChatGPT and Claude Desktop.

Screenshots for the submission: `claude.png` and `chatgpt.png` in this folder, showing the production server passing this plan.
