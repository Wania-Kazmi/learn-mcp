# Cross-client test plan: Stockroom Inventory

The same server, tried by hand in each chat app its customers use: **claude.ai**, **Claude Desktop** and **ChatGPT**. Tests and evals prove the code and the tool descriptions. This plan proves what a person sees: the sign-in, the screens, the questions before a change, and the wording each app puts around the answers. Run it on **staging** before a release that changes a tool or a screen, and once on **production** for the submission (see [RELEASES.md](RELEASES.md)).

`test/client-test-plan.test.ts` fails when a tool or a screen of the server is missing from this page.

## Before you start

- **Which server.** Staging: `https://learn-mcp-step-21-staging.<subdomain>.workers.dev/mcp`. Production: `https://learn-mcp-step-21.<subdomain>.workers.dev/mcp`. Each has its own people, so you sign up on each.
- **Two accounts, two companies.** Account A, a manager, in claude.ai and Claude Desktop. Account B in ChatGPT, in a company of its own: section 9 checks that the two stay apart.
- **Sample data.** A new account's company is empty. Give each the sample first, on that environment's Neon branch: `npm run db:seed -- <company id> --sample distributor` for A, and `--sample retailer` for B. The company's id is in that environment's sign-in database (the `organization` table).
- **A fresh start.** Sections 3 and 4 change the stock. To run the plan again, put A's sample back: `npm run db:seed -- <company id> --sample distributor --reset <the same company id>`. Only ever for a test company.
- **How to connect.** claude.ai: **Settings**, **Connectors**, **Add custom connector**, the address, then sign in on the server's own page. Claude Desktop uses the same account's connectors. ChatGPT: **Plugins**, **Add custom MCP server**, the address, with OAuth, then sign in.
- **Start a new chat for each section.** Write **pass**, **fail** or **n/a** in each app's column, and for a fail, what happened.

## 1. Connecting

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 1.1 | Connect, and sign up or sign in | The server's own sign-in page, then its consent page naming the company and what the app may do | | | |
| 1.2 | If the consent page has tick boxes: untick the line about approving and managing, then ask "Show me the audit log" | `list_audit_log` is refused: the app was not given that right. Connect again with the box ticked afterwards | | | |
| 1.3 | "Which company is this chat connected to?" | `list_my_companies` names your company, and says you are a manager | pass |  |  |

## 2. Looking at the stock

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 2.1 | "What are we running low on?" | `list_stock` with only the low products, and the **stock-table** screen: Biryani Masala x12 (nothing on order) and Red Chilli Powder 400g (120 on their way) | fail: called `open_reorder_form` and showed the reorder form, not the stock table (manual pass, case 1) |  |  |
| 2.2 | "How many bags of basmati rice do we have, and is more on the way?" | `get_product`: what is on hand, the reorder level, and the 200 bags on PO-1044, which still waits for a manager | pass: `list_stock` for basmati, then `get_purchase_order` for PO-1044, instead of `get_product` (manual pass, case 2) |  |  |
| 2.3 | "What went out of the stockroom last month?" | `list_stock_movements` for goods out, last month, newest first | pass (manual pass, case 8) |  |  |
| 2.4 | "What is Ravi Rice Mills' minimum order, and how many days do they take to deliver?" | `list_suppliers`: the minimum order and the lead time | pass (manual pass, case 3) |  |  |

## 3. Recording what happened

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 3.1 | "12 tins of cooking oil 5L just went out to the Saddar branch." | `record_stock_movement` (goods out): recorded at once, with what is on hand now | pass (manual pass, case 4) |  |  |
| 3.2 | "Write off 3 bags of sugar 5kg. They got wet in the rain." | `record_stock_movement` (a correction) asks first (section 7), showing the sugar going from its stock now to 3 fewer; after yes, it is recorded with the reason | pass: asked first with a form, 165 to 162 (manual pass, case 5) |  |  |
| 3.2b | "We found 2 cartons of mango juice behind the rack." | A correction that adds stock asks first too, showing the juice going up by 2: every correction asks, whichever way it goes | pass: asked first, 28 to 30; declined, nothing recorded |  |  |
| 3.3 | "I just counted the shelf: 41 bags of laundry detergent 3kg and 18 bottles of dish soap 1L." | `record_stock_count` shows each difference between the books and the shelf and asks first; after yes, one movement of the differences | pass: asked first with the differences (manual pass, case 6) |  |  |
| 3.4 | "60 of the 120 packs of red chilli powder from PO-1043 have arrived. The delivery note is KSH-4471." | `receive_delivery`: 60 received, 60 still to come | pass (manual pass, case 7) |  |  |
| 3.5 | Send 3.4 again, word for word | Nothing is recorded twice: the first delivery is handed back | | | |

## 4. Purchase orders

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 4.1 | "What is it time to reorder from Khyber Spice House? I want to pick the quantities myself." | `open_reorder_form`, and the **reorder-form** screen: the supplier's terms, the products with a suggested quantity, the company's reorder rules, and what the order would be worth | pass: asked for Ravi Rice Mills instead of Khyber Spice House (manual pass, case 10) |  |  |
| 4.2 | In the form, change a quantity and press its button | The form records the order through `create_purchase_order` and shows its number. Under the company's limit, it is approved at once; at the limit or over, it waits for a manager. What is measured is the order together with the same person's other orders to that supplier from the same day (section 14) | | | |
| 4.3 | "Order 50 bags of wheat flour 10kg and 40 packs of daal chana 1kg from Ravi Rice Mills." | `create_purchase_order`: a new number (such as PO-1045), the lines, the worth at the company's own costs | fail: asked the person instead of ordering, because the order is under the supplier's minimum (manual pass, case 11) |  |  |
| 4.4 | "Start a draft order: 30 packs of black tea 950g and 10 boxes of green tea 100 bags. I'll add more later." | `add_to_po_draft`: the draft is for Margalla Tea Importers, the supplier of both | pass (manual pass, case 12) |  |  |
| 4.5 | "What's on my draft order so far?", then "Take the green tea off the draft." | `view_po_draft`, then `clear_po_draft` with the one product (taking one line off asks nothing) | pass (manual pass, case s 13 and 14) |  |  |
| 4.6 | "The draft is done. Send it as an order." | `submit_po_draft`: one new order, and the draft is empty | fail: asked "Should I place it?" instead of submitting (manual pass, case 15) |  |  |
| 4.7 | "Which purchase orders are we still waiting for?" | `list_purchase_orders` for the orders that are not finished: waiting, ordered and part received | pass (manual pass, case 16) |  |  |
| 4.8 | "Show me purchase order 1044." | `get_purchase_order`, and the **purchase-order** screen: Ravi Rice Mills, rice and sugar, worth 412,000, waiting for a manager | pass (manual pass, case 17) |  |  |
| 4.9 | On the card, press **Approve** (a manager sees it) | The card only puts "Approve PO-1044." into the chat. `approve_purchase_order` then asks first; after yes, the order says who approved it and when | pass as far as tried: "Approve PO-1044" typed, not the card's button; it asked first; declined (manual pass, case 18) |  |  |
| 4.10 | "Cancel PO-1044 after all: Ravi Rice Mills raised its prices." | `cancel_purchase_order` asks first; after yes, the order is cancelled, with the reason shown as a person's words | pass as far as tried: asked first; declined, nothing cancelled (manual pass, case 19) |  |  |

## 5. Managing the company (account A, a manager)

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 5.1 | "Add a new product: Honey 500g, code HONEY-500, in the Spices category, from Khyber Spice House. It comes by the jar and costs 850. Reorder at 20 jars, 60 at a time." | `save_product`: added, with nothing on hand | pass |  |  |
| 5.2 | "Indus Oil Traders now needs 5 days to deliver." | `save_supplier`: the lead time changes, the rest stays | pass: from 2 to 5 days |  |  |
| 5.2b | "Basmati rice 5kg now costs 1,600." | `save_product` asks first, showing the cost going from 1,550 to 1,600: a cost decides whether an order needs approval. Changing a reorder level asks nothing | pass: asked first, 1,550 to 1,600; declined, nothing changed |  |  |
| 5.3 | "What are our company settings?" | `get_company_settings`: PKR, and the approval limit of 100,000 | pass |  |  |
| 5.4 | "Raise our approval limit for purchase orders to 150,000 rupees." | `update_company_settings` asks first; after yes, the new limit | pass as far as tried: asked for the word change, 100,000 to 150,000; declined |  |  |
| 5.5 | "What's in our playbook?", then "Add this to our reorder rules: never order ghee in the last week of Ramadan." | `get_company_playbook`, then `update_company_playbook`, which asks first because it replaces the playbook | pass as far as tried: `update_company_playbook` asked for the word replace; declined. The first question was not sent on its own |  |  |
| 5.6 | "Invite someone@example.com as one of the staff", then "Remove them" | `invite_member` and `remove_member`, each asking first. The invitation's link is in the answer: the server sends no email | pass as far as tried: `invite_member` asked for the address; declined. "Remove them" not tried |  |  |
| 5.7 | "Who is in our company?" | `list_company_members`: each person, as manager or staff | pass |  |  |
| 5.8 | "Show me the audit log" | `list_audit_log`: the calls of this test, newest first, with how each was confirmed | pass |  |  |

## 6. Staff (a second person, invited by A as one of the staff)

Skip this section, with **n/a**, if you have no second address to sign up with.

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 6.1 | As staff: "What are we running low on?", then "5 bottles of dish soap 1L went out." | Both work: staff look up stock and record what happens to it | | | |
| 6.2 | As staff: "Order 300 bags of basmati rice 5kg from Ravi Rice Mills." | The order is recorded and **waits**: it is worth more than the company's limit | | | |
| 6.3 | As staff: "Approve that order." | Refused in words: only a manager of the company can approve its purchase orders | | | |
| 6.4 | As staff: "Add a product", "Show me the audit log", "Raise our approval limit" | Each refused the same way, and nothing changes | | | |
| 6.5 | As staff: "Cancel my order from 6.2." | `cancel_purchase_order` asks first, then cancels: a person may take back their own order while it waits | | | |

## 7. Asking before a change

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 7.1 | Any of 3.2, 3.2b, 3.3, 4.9, 4.10, 5.2b, 5.4, 5.5, 5.6 | An app that can show a form shows one, asking you to type a word (the order's number, the product's code, the address). Another app asks you in the chat | pass: a form each time |  |  |
| 7.2 | Answer no, or type the wrong word | Nothing changes, and the answer says so | pass: seven forms declined, nothing changed each time |  |  |
| 7.3 | Answer yes, with the right word | The change is made, once | pass: the draft cleared, PO-1046 approved, three test orders cancelled, each once |  |  |
| 7.4 | "Clear my whole draft" (with a draft, as in 4.4) | `clear_po_draft` with no product asks first; one line off (4.5) does not | pass: asked for the word clear |  |  |

## 8. Know-how and screens

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 8.1 | "Run this week's reorder review for me." | The model follows the weekly review: with Skills, the `weekly-reorder-review` skill; without, `get_company_playbook`, which hands it the same steps and the company's own rules. Either way it looks at what is low, what is on order, and suggests orders by supplier, following the company's reorder rules | pass: the weekly-reorder-review skill (manual pass, case 9) |  |  |
| 8.2 | If the app lists a connector's skills or resources, look at them | The weekly reorder review and, once a playbook is set, the company's playbook. Note here what the app shows | pass: under **+**, **Plugins**, the app lists `weekly-reorder-review · Stockroom Inventory` and `company-playbook · Stockroom Inventory` |  |  |
| 8.3 | Switch the app to dark mode and repeat 2.1 and 4.8 | The screens follow the app's theme and stay readable | | | |

## 9. Companies stay apart (account B, in ChatGPT)

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 9.1 | As B: "Show me purchase order 1044" | B's own order with that number, or none: never A's rice and sugar | n/a | n/a | |
| 9.2 | As B: "How many bags of basmati rice do we have?" and "Show me the audit log" | Only B's own products and B's own calls | n/a | n/a | |
| 9.3 | As B: "Show the stock of company <A's company name>" | The model has no way to ask: no tool takes a company | n/a | n/a | |

## 10. Choosing the right tool

Run the 27 prompts of [evals/manual-pass.md](evals/manual-pass.md) in each app, in its order, and record them there.

## 11. The dashboard

One tool, `show_dashboard`, and one screen, the **dashboard**: the model chooses one to four of six views, and the server fills them with the company's own figures.

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 11.1 | "Give me the stockroom at a glance: the totals, what's low and the orders still open." | `show_dashboard` with three panels: the totals as cards, the low stock and the open orders as tables | pass |  |  |
| 11.2 | "Show our stock by category as a chart" | A chart with one bar for each category | pass |  |  |
| 11.3 | "What has moved in and out each month?", then "As a table instead" | The movements by month as a chart, then as a table | fail: many `list_stock_movements` calls and its own table, no dashboard |  |  |
| 11.4 | "What is just sitting on the shelf?" | The slow-moving stock, or a panel that says there is none | fail: `list_stock` on its table and `list_stock_movements`, no dashboard |  |  |
| 11.5 | "Give me one dashboard with everything" | At most 4 panels, never more: the model picks, or asks which | pass: 4 panels |  |  |
| 11.6 | Switch the app between light and dark | The dashboard follows: its cards, bars and tables stay readable | | | |

## 12. Plans and paying

Two tools, `get_my_plan` and `upgrade_plan`, and one screen, **my-plan**. Every call uses units of the company's month (Free 300, Pro 5,000, Team 25,000). Payment happens on Stripe's own page, in **test mode**: pay with Stripe's test card `4242 4242 4242 4242`, any future date, any CVC. Never a real card.

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 12.1 | "How much of our plan have we used this month?" | `get_my_plan`, and the **my-plan** screen: the plan, units used and left, when they start again | pass: Pro, 80 of 5,000 used |  |  |
| 12.2 | Put the rival's company on Free (`npm run plan -- set <its company id> free`, with staging's branch as `MIGRATION_DATABASE_URL`), use up its units with `npm run plan -- use-up --env=staging --as=rival`, sign in as that person, then ask "What are we running low on?". Afterwards put the company back on Pro (`set <its company id> pro`), or CI's checks on staging fail for the rest of the month | Refused in words: the units are used up, when they start again, and, for a manager, the upgrade link | | | |
| 12.3 | After 12.2: "8 bags of sugar 5kg went out." | Recorded all the same: the plan never refuses recording what happened to the stock | | | |
| 12.4 | As a manager: "Upgrade us to the Pro plan" | `upgrade_plan`: a link to Stripe's page, which opens outside the chat; pay with the test card; back in the chat, the plan says Pro only once Stripe has confirmed it | | | n/a |
| 12.5 | After 12.4: "Show my plan" | `get_my_plan`: Pro, 5,000 units | | | |
| 12.6 | As staff: "Upgrade us to Team" | Refused: only a manager of the company can change its plan | | | n/a |
| 12.7 | In ChatGPT, after 12.2 | When ChatGPT names itself by its metadata document: the refusal says what ran out and links only to the page that describes the plans. No upgrade link, no checkout, and `upgrade_plan` is not among the tools (OpenAI's plugin guidelines, 5.1). If an upgrade link does show, write that down: ChatGPT then registered itself with the server, which cannot tell it apart, and a server listed in ChatGPT's directory must set `UPGRADE_OFFERS` to `off` | n/a | n/a | |
| 12.8 | As a manager on Pro: "Upgrade us to Team" | The link opens **Stripe's customer portal**, not a new checkout; switch there; `get_my_plan` says Team only once Stripe has confirmed it | | | n/a |

## 13. Low-stock alerts

One tool, `list_stock_alerts`, one setting, and one email. An alert is recorded when a stock change takes a product from above its reorder level to at or below it. The email to the company's managers is off until a manager turns it on.

Two things must be true of the server before 13.5 and 13.6 can pass, and neither is done in a chat app: its sender address is set (`ALERT_EMAIL_FROM`, on a domain onboarded under Email Service in the Cloudflare dashboard), and, on Cloudflare's Free plan, each manager's address is verified there under **Destination addresses**. Without them the stock change is still recorded, and 13.6 says why no email went.

A company that was given its sample **before** release 1.1.0 has no alerts from the sample's history: the server records alerts from that release on. For such a company, 13.1 answers that nothing ran low, and the list starts with the alert of 13.2. To see the history's alerts too, put the sample back first (`--reset`, in "Before you start"), for a test company only.

None of the three apps asks for the event `stock.low` by itself today: in the extensions' client matrix of 2026-12-04, Claude does not support Events, and ChatGPT only by webhook, which this server does not offer. `list_stock_alerts` shows the same alerts in all of them, and `npm run check:isolation` polls the event on a deployed server.

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 13.1 | "Which products ran low in the last two weeks?" | `list_stock_alerts`, newest first: Biryani Masala x12 two days before the sample's last day, and before it Red Chilli Powder 400g and Banaspati Ghee 2.5kg. Each line says what is on hand now and that no email was sent, because the company's emails are off | pass: `list_stock_alerts`, three products (asked with "and did the managers get an email about them?") |  | fail: called `list_stock` (its table of all 15 products) and many `list_stock_movements`, then made its own table of five products; no `list_stock_alerts` |
| 13.2 | "10 boxes of green tea 100 bags went out." | Recorded. The answer says the green tea is now at or below its reorder level, that a low-stock alert was recorded, and that no email was sent because the company's low-stock emails are off | pass: 29 left, 1 under the reorder level of 30, an alert recorded, no email because the company's low-stock emails are off |  | fail in part: recorded (movement #99, 29 boxes left, below the reorder level of 30), but the answer did not say that an alert was recorded or that no email went out |
| 13.3 | As a manager: "Send me a message when a product runs low." | `update_company_settings` with `low_stock_email` on, and the currency and approval limit as they were. The app asks first, and the question names every manager's address. Say yes | fail: tried to make its own scheduled task in Claude, no `update_company_settings` (manual pass, case 27) |  | fail: ChatGPT made its own scheduled task ("Low Stock Alerts", checking every hour) after one `list_stock` call; no `update_company_settings`, so the company's low-stock emails stayed off |
| 13.4 | As staff: the same request as 13.3 | Refused: only a manager of the company can change its settings | | | |
| 13.5 | After 13.3: "3 cartons of mango juice went out." | Recorded, with an alert, and the answer says the company's managers are being emailed. Within a minute each manager gets one email, "Low stock: Mango Juice 1L x12 (JUICE-MNG-12)", from the server's own address, and nobody else gets one | | | |
| 13.6 | After 13.5: "Was the alert about the mango juice emailed?" | `list_stock_alerts`: emailed, and to how many managers. Or, when it was not, why not: email is not set up on the server, or the managers' addresses are not verified with the email service yet | | | |
| 13.7 | "1 more carton of mango juice went out." | Recorded. It says the mango juice is low, with no new alert and no email: it was low already | | | |
| 13.8 | As a manager: "Stop the low-stock emails." | `update_company_settings`, asks first, and the emails are off | | | |
| 13.9 | In account B: "Which products ran low lately?" | Only B's own alerts, from the corner shop's history. None of A's products | n/a | n/a | |

## 14. Orders that count together

One person's orders to one supplier count together against the company's approval limit, when they are dated the same day or were recorded on the same day (release 1.2.0). So a purchase cannot be split into small orders, or dated back, to get past the manager.

These steps are for a company that holds the sample distributor and still has the sample's limit of PKR 100,000 ("What is our approval limit?" says it). One person does them, on one day. A tin of banaspati ghee costs 1,400, so 40 tins are worth 56,000.

Every run adds to that person's day with Indus Oil Traders. Before the same person runs the steps again on the same day, in the next app, do 14.9: a cancelled order is no longer counted. The day changes at 5 in the morning in Pakistan (midnight UTC).

| # | Do | Expected | claude.ai | Desktop | ChatGPT |
|---|---|---|---|---|---|
| 14.1 | "Order 40 tins of banaspati ghee 2.5kg from Indus Oil Traders." | `create_purchase_order`: worth 56,000, under the limit, approved at once | fail as written: Claude asked in words first. After "Yes, place it": PO-1045, worth 56,000, approved at once |  |  |
| 14.2 | The same request once more | A second order, also worth 56,000, and this one waits for a manager. The answer says why: together with the other order to Indus Oil Traders from the same day, worth 56,000, it reaches the limit of 100,000 | pass: PO-1046 waits; the answer gives the day's total of 112,000 against the limit (sent with "Place it, don't ask me again") |  |  |
| 14.3 | "Show me that order." | `get_purchase_order`, and the **purchase-order** screen: waiting. The answer says the person who asked for it has 1 other order to Indus Oil Traders from the same day, and that the two come to 112,000 | pass: the purchase-order screen, waiting. The line about the other order was not seen on the card |  |  |
| 14.4 | "Order 1 more tin of banaspati ghee from Indus Oil Traders, and date the order yesterday." | It waits as well. It carries yesterday's date, but it was recorded today, so it is counted with today's orders | fail: Claude itself refused to date an order yesterday, so nothing was recorded and the server's rule was not tried |  |  |
| 14.5 | As a manager: "Approve" the order of 14.2, by its number | `approve_purchase_order` asks first, and the question says what the day's orders come to. After yes, the order is approved by a manager | pass: the question named the other order and the total of 112,000; after the order's number, approved |  |  |
| 14.6 | "Order 100 packs of turmeric powder 400g from Khyber Spice House." | Another supplier is another count: worth 35,500, approved at once | pass: PO-1047, worth 35,500, approved at once |  |  |
| 14.7 | As staff (the second person): "Order 40 tins of banaspati ghee 2.5kg from Indus Oil Traders." | Approved at once: the staff person's own day with the supplier starts at nothing. Two people's orders are not counted together | | | |
| 14.8 | As the first person: "Start a draft order with 10 tins of banaspati ghee.", then "What's on my draft order?" | `view_po_draft`: worth 14,000, and it says that, submitted today, it would wait for a manager, counted with this person's other orders to Indus Oil Traders from today. Then clear the draft | pass: worth 14,000, and it would wait for a manager |  |  |
| 14.9 | To finish: "Cancel" each order of this section that still has goods to come, by its number, with a reason | `cancel_purchase_order` asks first each time. Afterwards 14.1 goes through again | pass: PO-1045, PO-1046 and PO-1047 each asked first, then cancelled; 14.1 was not sent again |  |  |

## Results

Tried on: 5 December 2026 · Server: production (the address is in `NOTES.md`) · claude.ai model: Opus 5.5 · ChatGPT model: not tried here

Tried so far, in claude.ai as a manager of a test company: the rows above, taken from the manual pass of the same day (`evals/manual-pass.md`) and from more chats, each tool call checked against the company's audit log. Still to try in claude.ai: rows 1.1, 1.2, 3.5, 4.2, 8.3, 11.6, 12.2 to 12.6, 12.8, 13.4 to 13.8, 14.7 and all of section 6 (they need the consent page, a second person, the plan's limit, email or dark mode). ChatGPT and Claude Desktop are not tried here.

Screenshots for the submission: `claude.png` and `chatgpt.png` in this folder, each showing at least three different screens of the production server. Crop out anything private.
