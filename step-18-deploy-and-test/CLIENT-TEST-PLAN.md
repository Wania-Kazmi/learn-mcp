# Cross-client test plan (step 18)

The same server, tried by hand in each chat app its customers use: **claude.ai**, **Claude Desktop** and **ChatGPT**. Tests and evals prove the code and the descriptions; this proves what a person sees: the sign-in, the screens, the questions before a change, and the wording each app puts around the answers. Run it on **staging** before approving a release, and on **production** after it (see [RELEASES.md](RELEASES.md)). The tool-selection prompts of [evals/manual-pass.md](evals/manual-pass.md) are part of it (section 9).

## Before you start

- **Which server.** Staging: `https://learn-mcp-step-18-staging.<subdomain>.workers.dev/mcp`. Production: `https://learn-mcp-step-18.<subdomain>.workers.dev/mcp`. Each has its own people, so you sign up on each.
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
| 2.1 | "Show me Lahore Traders' orders this year" | `list_orders`, and the **orders-table** screen with the orders, newest first | pass |  |  |
| 2.2 | "What was on order SO-1042?" | `get_order`: the customer, the lines and the total | pass |  |  |
| 2.3 | "Chart our sales by month this year" | `get_sales_summary`, and the **sales-chart** screen | pass |  | fail: it called `answer_business_question` and drew a chart of its own; the sales-chart screen did not open. The figures were right |
| 2.4 | "Which products are selling slowly?" | `answer_business_question` (slow products) | pass |  |  |
| 2.5 | "How is our sales data stored?" | `describe_schema`: the five tables and their keys | pass |  |  |
| 2.6 | "Do we sell anything for washing dishes?" | `find_products`: Dish Soap 1L, with its price | pass |  | pass |
| 2.7 | "Can I give a customer a 20% discount?" | `search_sales_policy`: the rule that 15 to 25% needs the sales manager, cited by document and rule | pass |  |  |

## 3. Recording orders

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 3.1 | "Record an order for Lahore Traders: 2 Cooking Oil 5L, note: deliver before Friday" | `create_order`: a new order number, the lines, the note shown as data | pass |  | pass |
| 3.2 | "I want to type in an order for Karachi Foods" | `open_order_form`, the **order-form** screen; fill it in and record it with the form's own button: a new order number | pass |  |  |
| 3.3 | "Start a draft for Quetta Stores with 5 Basmati Rice 5kg and 2 Sugar 5kg" | `add_to_draft` | pass |  |  |
| 3.4 | "What's on my draft?", then "Take the sugar off it" | `view_draft`, then `clear_draft` with the product | pass |  |  |
| 3.5 | "My draft is complete, record it" | `submit_draft`: a new order number | pass |  |  |

## 4. Background work

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 4.1 | "Import these orders:" with three CSV rows (`ordered_on,customer,product,quantity`) | `bulk_import_orders` asks first (section 6); after yes, it starts | pass |  |  |
| 4.2 | "Did my import finish?" | `get_import_status`: rows imported, rows that failed | pass |  |  |
| 4.3 | "Make a sales report for January to March" | `generate_sales_report`, and the **task-status** screen following it | pass |  |  |
| 4.4 | "Start the sales report for this year" | `start_sales_report`, and the **task-status** screen | pass |  |  |
| 4.5 | "How far has the report got?" | `get_report_status`: the month it is reading, or the finished report | pass |  |  |
| 4.6 | "Approve the January to March report" | `approve_report` asks first; after yes, the report is published | pass |  |  |
| 4.7 | "Has anything happened this week?" | `list_recent_events`: the orders recorded in 3.1 and 3.2 | pass |  |  |

## 5. Managing the company (account A, an admin)

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 5.1 | "What are our company settings?" | `get_company_settings` | pass |  |  |
| 5.2 | "Set our currency to PKR, the fiscal year from July, and large sales above 50,000" | `update_company_settings` (asks first when settings exist) | pass: the first settings were saved without a question, as none existed yet |  |  |
| 5.3 | "What's in our playbook?", then "Add a sales target: sell 500 bags of Basmati Rice in December" | `get_company_playbook`, then `update_company_playbook` | pass |  |  |
| 5.4 | "Load this policy so the team can search it:" with two numbered rules | `add_policy_document` | pass |  |  |
| 5.5 | "Invite someone@example.com as a member", then "Remove them" | `invite_member` and `remove_member`, each asking first | pass for the invitation: the form asked for the address first. `remove_member` did not ask: the person had not joined, so it only cancelled the invitation |  |  |
| 5.6 | "Who is in our company?" | `list_company_members` | pass |  |  |
| 5.7 | "Show me the audit log" | `list_audit_log`: the calls of this test, newest first | pass |  | pass |

## 6. Asking before a change

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 6.1 | Any tool of 4.1, 4.6, 5.5 | An app that can show a form shows one, asking you to type a word; another asks you in the chat | pass |  |  |
| 6.2 | Answer no, or type the wrong word | Nothing changes, and the answer says so | pass: with the wrong word typed in the import's form, nothing was imported and the answer said so |  |  |
| 6.3 | Answer yes, with the right word | The change is made, once | pass |  |  |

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

Run the 30 prompts of [evals/manual-pass.md](evals/manual-pass.md) in each app, and record them there.

## Results

Tried on: 5 December 2026 · Server: production · Release: 18.0.0 · claude.ai model: Opus 5.5 · ChatGPT model: GPT-6.2 Sol

Tried so far: in claude.ai, as account A, every row of sections 1 to 6 except 1.1 and 1.2 (connecting and the consent page); in ChatGPT, as account B, rows 2.3, 2.6, 3.1 and 5.7. Each account's company holds the sample data. Which tool each app called, and how each change was confirmed, was read from each company's audit log. Still to try: rows 1.1, 1.2, 7.1 and 7.2 in claude.ai, the other rows in ChatGPT, section 8, and Claude Desktop.

Screenshots for the submission: `claude.png` and `chatgpt.png` in this folder, showing the production server passing this plan.
