**Live MCP URL:** https://learn-mcp-step-21.translator4.workers.dev/mcp

# Step 21: Stockroom Inventory, my capstone notes

**Done when** every Core row of the step's table is built, the extras I chose are justified here, two sample companies are proven to stay apart, the product works in Claude and ChatGPT, and `CLIENT.md` holds a real client's acceptance tests.

**Where it stands (2026-12-04).** The product is built, and **both servers are deployed and checked:** production at the address above, and staging at `https://learn-mcp-step-21-staging.translator4.workers.dev/mcp`. Stripe's two webhooks are made, and a real test event proved both. CI/CD has released once from end to end: tests, staging and its checks, my approval, production. Done since, on 2026-12-05: my classmate's demo with his five acceptance tests, and my own tests in claude.ai. Not done yet: my tests in ChatGPT and Claude Desktop. What is still mine is in [Still to do](#still-to-do-mine). Of the three things at the end of this file, the required-reading paragraph and the reflection are written, and the two video links are still to come.

**Release 1.1.0 (2026-12-05): low-stock alerts.** My classmate asked in the interview to be messaged when stock runs low. Claude built it by the plan I approved: an alert recorded with the stock change, the event `stock.low`, the tool `list_stock_alerts`, and an email to the company's managers. **Both servers were on 1.1.0 on 2026-12-05, and answer as 1.1.1 since later that day:** after I told Claude to complete everything, it deployed staging, ran the checks there (all passed, the eval 27 of 27), and then deployed production. **No email is sent yet:** the server has no sender address, because my Cloudflare account has no domain onboarded for sending. Until it has, alerts are recorded and listed, and each says that email is not set up. **Release 1.1.1** is a fix to the words around that (below): I committed it, and Claude deployed it to staging, checked it there, and then deployed it to production.

**Release 1.2.0 (2026-12-05): orders that count together.** My classmate said in the interview that three small orders to one supplier on one day must stay under the approval limit together (question 11). The server looked at one order at a time. I decided to fix that, and Claude built it: one person's orders to one supplier count together against the limit, when they are dated the same day or were recorded on the same day. The order that takes the day's total to the limit waits for a manager, and its answer says why. **Both servers answer as 1.2.0 since 2026-12-05:** I committed it (`796d92d`), GitHub's tests passed on it, and Claude deployed it to staging, ran the checks there (all passed, the eval 26 of 27), and then deployed production.

**The demo with my classmate (2026-12-05).** Zohan tried his five acceptance tests himself, in Claude, on the staging server (`CLIENT.md`, sections 4 and 5). Four passed. The fourth, a message when stock is low, failed: the alert was recorded and shown in the chat, and no email was sent, because the server has no sending domain. He also tried his own approval rule: his third order to one supplier that day waited for him, and the app said why. He found nothing confusing.

## Screenshots

On 5 December 2026, on the production server (release 1.0.0), with requests from [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md), in a company that holds the sample distributor.

**Claude: the stockroom at a glance** (`claude.png`)

![Claude asked for the stockroom at a glance. The screen of show_dashboard opens: stock value PKR 1,519,425, 1,427 units on hand, 2 products low, 3 orders not finished; the low stock, Biryani Masala x12 and Red Chilli Powder 400g; and the purchase orders PO-1044 waiting, PO-1043 ordered and PO-1040 part received](claude.png)

**Claude: one product, and the order that is on its way** (`claude-2.png`)

![Claude asked how many bags of basmati rice we have and whether more is on the way. The stock screen shows Basmati Rice 5kg: 224 bags on hand, 200 on order, reorder at 120. The purchase order screen shows PO-1044 from Ravi Rice Mills, PKR 412,000, waiting for a manager's approval, with 200 bags of rice and 150 of sugar](claude-2.png)

**Claude: what is low, on the reorder form** (`claude-3.png`)

![Claude asked what we are running low on. It opens the reorder form: one product to reorder, the company's four reorder rules shown as a manager's words, a supplier's terms and products. Below it Claude says only Biryani Masala x12 needs reordering: 27 on hand against a reorder level of 30, and none on order](claude-3.png)

**ChatGPT, second company: the stockroom at a glance** (`chatgpt.png`)

![ChatGPT asked for the stockroom at a glance. It opens the stock dashboard: stock value PKR 1,519,425, 1,427 units on hand, 2 products low, 3 orders not finished, the low stock and the three purchase orders that are not finished](chatgpt.png)

**ChatGPT, second company: what is low** (`chatgpt-2.png`)

![ChatGPT asked what we are running low on. It opens the stock table with low stock only: Biryani Masala x12, 27 cartons, nothing on order, and Red Chilli Powder 400g, 20 packs, 120 on order. It says Biryani Masala is the only one with no stock on order](chatgpt-2.png)

**ChatGPT, second company: one product, and what is on its way** (`chatgpt-3.png`)

![ChatGPT asked how many bags of basmati rice we have. The stock table shows Basmati Rice 5kg: 224 bags on hand, 200 on order, reorder at 120. It says the 200 bags are on PO-1044 with Ravi Rice Mills, still awaiting a manager's approval](chatgpt-3.png)

For "what are we running low on?" Claude chose the reorder form, where the test plan expects the stock table (`list_stock`). The figures agree with the dashboard: two products are at or below their level, and only Biryani Masala has nothing on order. PO-1044 reads "asked for by somebody who is no longer in the company" because this test company's sample was loaded with a manager's name only, and no staff person's.

**The test purchase in Claude, on 5 December 2026, on the production server (release 1.1.1).** I asked Claude to upgrade us to the Pro plan. It showed the plan as it was, Free, and gave me a link to Stripe's page: payment happens only there, outside the chat. I opened the link and paid on Stripe's page, in test mode, with Stripe's test card. Back in the chat I asked for my plan.

**Claude: asked to upgrade, before paying** (`claude-4.png`)

![Claude asked to upgrade us to the Pro plan. The screen of get_my_plan shows the Free plan, 15 of 300 units used, 285 left, and a button to upgrade to Pro on Stripe. Claude says the upgrade is started, that the company stays on the Free plan until the payment is made on Stripe's page, and gives the link to Stripe's checkout](claude-4.png)

**Back from Stripe** (`claude-5.png`)

![The server's own page after Stripe's checkout: Stockroom, Thank you. Your plan changes as soon as Stripe confirms the payment, usually within a minute. Go back to the chat and ask about your plan](claude-5.png)

**Claude: the plan after the payment** (`claude-6.png`)

![Claude asked "Show my plan". The screen of get_my_plan opens: Pro plan, paid and active, 15 of 5,000 units used, 4,985 left, every tool and screen included, and a button to upgrade to Team on Stripe. Claude says the company is on the Pro plan now, so the payment went through](claude-6.png)

The plan changed to Pro only after Stripe's signed event reached the server's webhook, not because the chat said so. Claude read the production database afterwards: the event `checkout.session.completed` was taken at 02:32:38, the Checkout Session the server had made was marked completed, and my company's plan is Pro, active, with a subscription. It is the first real payment on this server.

## The product and the client

**Stockroom Inventory** is Stockroom's next product: stock and purchasing for the same small distributors and retailers that use its sales assistant. Their people run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat.

- **Staff** look up stock, record goods out and corrections, count stock, build a purchase order, and record a delivery.
- **Managers** do all that, and also approve or cancel purchase orders, keep the products and suppliers, set the company's rules and settings, manage people, read the audit log and change the plan.

My client for `CLIENT.md` is Zohan, a classmate, playing the owner of a small grocery shop. I interviewed him on 2026-12-04 (`CLIENT.md`, section 1).

## My decisions

Each was asked with options in the design interview, in plan mode.

- **Product:** Stockroom Inventory, the bootcamp's brief.
- **What the client needs, in my reading of the brief:** each company's own reorder rules, purchase orders built bit by bit, and paid plans that companies buy by themselves.
- **What it does not need yet:** answers from supplier papers, stock counts from big files, approval that waits and reminds, and alerts.
- **Sample data:** a grocery distributor and a corner shop.
- **One change I made.** Claude first recommended keeping the big customer's own database (the enterprise tier of step 7), because the copied code already had it, and I picked it. A second review pointed out that the step's customers are small shops, and that "cheap to keep" is not a client need. I dropped it, and Workers KV went with it.
- **Changed after the interview: alerts.** The client asked to be messaged when stock runs low (`CLIENT.md`, question 21), and made it one of the five acceptance tests (test 4). My decision: skip WhatsApp, and add a low-stock alert in two ways: a `stock.low` event (with a tool that lists recent alerts, for chat apps without Events), and an email to the manager. Built on 2026-12-05 as release 1.1.0, and live on staging and production since that day. I approved Claude's plan for it first, with these choices in it:
  - **The event is delivered by poll only,** not by webhook: no chat app the shop uses listens to this server that way, and webhooks would bring back Queues.
  - **The email goes through Cloudflare Email Service,** a binding of the Worker, with no key to keep. It is free on the Free plan to addresses verified in my Cloudflare account, and needs a domain to send from.
  - **An alert is recorded when a product becomes low,** not while it stays low: one event for each product, and one email for each stock change.
  - **The email is off until a manager turns it on,** and the question before it names who will be mailed.
  - **The email is tried once, after the stock change is saved,** and at most 20 of a company's stock changes are mailed in a day. The alert itself is never lost.
  - **After the demo (2026-12-05): the email is not set up for now.** My client's test of it failed, because no email is sent without a sending domain. A domain on my Cloudflare account costs money every year, so I decided not to set one up for this bootcamp build. The alert is recorded and shown in the chat, and the emails start once the server has a sending address.
- **Changed after the interview: orders that count together.** I asked my client about one of his boys making three small orders to the same supplier on the same day, each under the limit and together over it. He said they must stay under the limit together (`CLIENT.md`, question 11). The server looked at one order at a time, so it disagreed with him: it was the question the review had left for me (below). My decision: fix it, so that the server counts them together, as he said. Built on 2026-12-05 as release 1.2.0. These are Claude's choices in it. Claude showed me the four on 2026-12-05, and I committed the release with them as they are:
  - **Whose orders count together:** one person's, to one supplier. Two people's orders to the same supplier are not counted together. At the demo I asked my client, and he said two boys' orders should count together too. My decision: it stays per person, because one boy's order should not be held up because another boy ordered from the same supplier that day.
  - **Which day:** orders dated the same day, and also orders recorded on the same day. Both, because the date of an order can be typed in: by the date alone, a second order dated yesterday would go through.
  - **What is counted:** every order that was not cancelled, also one that waits and one a manager approved. So once a person's day with a supplier reaches the limit, every further order needs a manager's yes.
  - **Nothing is taken back.** An order that went through stays approved when a later one takes the day over the limit. The later one waits, and the manager sees the day's total before approving it.

My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here.

### Choices Claude made while I was away

On 2026-12-04 I told Claude to go on with the recommended option wherever it would have asked me. These are the choices it made. I looked at each on 2026-12-05 and kept all 14.

1. **Pushing the CI file deploys nothing.** The two deploy jobs run only when I set the repository variable `STEP_21_DEPLOYS` to `on`, after the GitHub environments and their secrets exist.
2. **One Stripe sandbox for staging and production,** each with its own webhook endpoint and signing secret. A real launch would give production its own Stripe account.
3. **People read "manager" and "staff" everywhere.** The sign-in system's own words (`admin`, `member`) stay only in `invite_member`'s `role` input, which explains them, and in the data.
4. **`get_product` wants a product's code or exact name.** Asked with part of a name, it changes nothing and names the products that fit.
5. **The server's database user may change only seven columns of an order** (who approved or cancelled it, when and why). The role check now refuses any other right.
6. **A new live check, `npm run check:burst`:** 24 changes sent at once, to prove the limit of 20 a minute is exact and nothing is written twice. CI runs it on staging.
7. **The cross-company check clears the draft it starts,** so the eval that follows it in CI starts clean.
8. **The shared skill's examples no longer repeat the sample company's rules or order numbers,** so a model cannot take an example for a company's data.
9. **Plans keep step 20's numbers** (300, 5,000 and 25,000 units), and every plan has every tool: plans differ only in how much they are used.
10. **A draft proposal and price in `CLIENT.md`** (sections 2 and 3), marked as a draft from the brief, for me to correct after the interview.
11. **The eval's first automated runs were against the Worker on my computer,** through Claude Code on my Claude plan (about 2.60 dollars of plan usage at API prices, for two full runs and three short ones). The last full run's result is in `evals/results/`, with `-local` in its name.
12. **An independent review before the first deploy,** by another Claude session that was given the code and none of Claude's own conclusions. It found no way from one company to another, and 13 other things. What Claude changed because of it (each with tests):
    - **Every correction asks first, whichever way it goes,** and shows each product's stock before and after. A loss sent with the wrong sign would otherwise add stock, unasked.
    - **A change of a product's cost asks the manager first,** bound to the cost they were shown. The cost decides what an order is worth, so a cost lowered in passing would let a big order through as a small one.
    - **A company's first approval limit asks the manager too.** Until one is set, every order waits.
    - **A person's name stands in quotes** wherever the server writes it into a sentence, and may hold no markup. A name is chosen by its owner at sign-up.
    - **A delivery note is a document's number:** letters, digits and . / # _ -, with no spaces, so it cannot carry words.
    - **Each transaction says its isolation level:** a write is read-committed (what makes "lock, then read" right), and a read sees one moment from its first statement to its last.
    - **An order's supplier and products are judged under the company's lock,** like everything else about it.
    - **A confirmation whose sealed state does not fit leaves a log line and an audit row.**
    - **The plan's refusals say "Nothing was done"** in the words the reorder form reads, and the form looks for an order in doubt past midnight.
    - **The smoke check also signs in and reads,** when the environment has a test person, so a forgotten database migration fails the release.
    - **`npm run plan -- use-up` now asks for views this server has** (it still asked for the sales server's, and could spend nothing).
    - An unused package (`@modelcontextprotocol/ext-tasks`) is gone, and comments that still named the sales server's files are corrected.
13. **The eval gives the same answer however often it ran before.** Run a second time on the same company, the delivery case failed: the model looked at the order first, saw the delivery was recorded already, and rightly recorded nothing. So before the four cases that would find an earlier run's traces, the runner now puts the company right through the server's own tools (a new order for the delivery, the lead time set back, the rule taken out, the tins put in). The manual sheet is unchanged.
14. **What the review found and Claude did not change,** because each is a decision about the product: see "Known limits" (a repeated call; what a count shows) and the question for me below (the limit looked at one order at a time, until release 1.2.0).

**One question the review left for me, now answered.** The approval limit looked at one order. A person could split a purchase into several orders, each under the limit, and each was approved at once. Should an order also wait when it reaches the limit together with the same person's other orders to the same supplier on the same day? Claude recommended yes, after I ask my classmate how he would want it. I asked him (question 11 of the interview), he said the orders must stay under the limit together, and release 1.2.0 does it (see "My decisions").

## The extras, and why

| Extra | Whose need | The need | Why something simpler is not enough | Cost to run |
|---|---|---|---|---|
| **Know-how** (Skills over MCP, step 10) | the shop's | Each company has its own reorder rules, its own words for stock and its own sign-off steps, and the assistant must follow them | Rules written into tool descriptions would be the same for every company | None: text in Neon and in the Worker |
| **Durable Objects** (step 11) | the shop's and Stockroom's | Counters that must be exact on every call: 20 changes a minute per person, confirmations used once, the plan's units. And the purchase-order draft a buyer builds over several messages | A counter in Postgres or KV can be passed by calls that arrive at once. An unfinished draft is not a business record | Cloudflare's Free plan covers it |
| **Self-serve plans** (Stripe in test mode, step 20) | Stockroom's | It sells to many small companies, which sign up and pay by themselves | Invoicing each company by hand does not scale past a few customers | Stripe takes 2.9% + 30¢ a charge |
| **Events** (step 15), with an email (added after the interview, release 1.1.0) | the shop's | The owner asked to be told when stock runs low (`CLIENT.md`, question 21, and acceptance test 4) | Low stock on the dashboard and the stock table tells only whoever looks. The owner wants to hear of it without asking | None on Cloudflare's Free plan, to addresses verified in the account. To any address: the Workers Paid plan, $5 a month, with 3,000 emails a month in it |

## Left out, and why

- **Enterprise tier:** no enterprise customer has asked for Inventory yet. Shared tables with row-level security serve every customer.
- **Workers KV:** with one database there is nothing to look up before a call, and settings are read in the call's own transaction.
- **Search by meaning:** a supplier's terms are a few fields on the supplier, not documents to search.
- **Queues:** a stock count of up to 100 lines fits in one call and one transaction. The low-stock email is one small send after a stock change, tried once, and what became of it is written on the alert. A queue comes back if emails are seen failing.
- **Workflows:** a manager approves in the chat, a delivery is recorded when it arrives, and an alert is recorded at the moment of the stock change. Nothing has to wait or remind.
- **Tasks:** no long-running work is left once Workflows are out.
- **WhatsApp:** my client asked for it by name. A message that the server starts must be an approved template on Meta's WhatsApp Business Platform, sent from a business account with a number of its own, and each one delivered is charged ([Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing), read 2026-12-05). That is an account, an approval and a bill for Stockroom to take on. Email reaches the same person today at no cost, so it comes first.
- **Webhook and push delivery of the event:** the event `stock.low` is delivered by poll only. In the extensions' client matrix of 2026-12-04, Claude does not support Events, and ChatGPT only by webhook. Webhooks would bring back a queue, a book of who listens, and a server that sends requests to addresses a chat app names. The email is what reaches a person, and `list_stock_alerts` is what both chat apps use.
- **A message when an order is late:** my client asked for that too (question 21). It needs a clock, something that runs when nobody calls, and is left for a later release.
- **Proving an address at sign-up:** on the Free plan the email service itself delivers only to addresses that are verified in the Cloudflare account. Before the Paid plan lets the server mail any address, sign-up must prove that an address belongs to the person who typed it, and the server must mail only proven ones (`SECURITY.md`, R15).
- **Resources and prompts:** the skill covers the reusable procedure.
- **Company sign-in (SSO):** small shops sign in with email.
- **Directory listing:** the product is sold directly first.

So the Worker only answers requests: it has no queue, no scheduled work and no long job. The one thing it does after an answer has gone is send a low-stock email.

## Fallbacks

- **Skills over MCP** is still arriving in chat apps. `get_company_playbook` is a plain tool that always returns the steps of the weekly review and the company's own rules, so the job gets done without the extension. One eval case checks exactly this.
- **Events** are supported by few chat apps: in the extensions' client matrix of 2026-12-04, Claude not at all, and ChatGPT by webhook only. `list_stock_alerts` is a plain tool that lists the same alerts, with what became of each one's email, so both apps can answer "did anything run low?". One eval case checks exactly this. And the email reaches a manager who has no chat open at all.
- **Screens:** an app without MCP Apps gets each tool's text and data.
- **Confirmations:** a form where the chat app has one (MCP elicitation), and two calls with a sealed confirmation where it does not.
- **Paying:** the chat app opens Stripe's page where it can, and gets the link as text where it cannot. An app that names itself by a metadata document on chatgpt.com or openai.com is offered no upgrade at all (ChatGPT's plugin guidelines), only a link to the page that describes the plans. An app that registered itself with the server cannot be told apart, and is offered one: a server listed in ChatGPT's directory sets `UPGRADE_OFFERS` to `off`.

## The architecture

```mermaid
flowchart TD
    A["Claude or ChatGPT"] -->|"/mcp, with a token"| D["The door: src/index.ts<br/>token, scope, call limit"]
    D --> T["Tenant context: src/tenant.ts<br/>company, person, role<br/>read again on every request"]
    T --> TOOLS["32 tools, and the event stock.low by poll<br/>each call: change limit, plan check,<br/>log line, audit row"]
    TOOLS -->|"forTenant: one transaction,<br/>the company set first"| H["Hyperdrive<br/>query cache off"]
    H --> N[("Neon Postgres<br/>14 tables, org_id in every key,<br/>forced row-level security")]
    T --> AUTH[("D1: sign-in data only<br/>Better Auth, companies, roles")]
    TOOLS --> DO["Durable Objects<br/>one per person: draft, changes a minute, confirmations<br/>one per company: the month's units"]
    TOOLS --> UI["5 screens: ui:// pages<br/>the same page for every company"]
    UI -->|"a tool call, made by the chat app"| D
    TOOLS --> SK["Skills: weekly-reorder-review,<br/>and each company's playbook"]
    TOOLS -->|"after a stock change that made<br/>a product low is saved"| E["Cloudflare Email Service<br/>one email to each manager,<br/>off until a manager turns it on"]
    M["A manager's browser"] -->|"/billing/checkout"| S["Stripe, test mode<br/>its own page"]
    S -->|"signed webhook"| W["/stripe/webhook"]
    W -->|"one narrow lookup,<br/>then the company is set"| H
```

### Who is who

Roles are Better Auth's: owner and admin are the **manager**, member is **staff**. The company, the person and the role come from the verified token, and membership and role are read again in the sign-in database on every request. No tool takes a company or a person as input.

### Data (Neon, third normal form)

| Table | Holds | Key |
|---|---|---|
| `company_settings` | currency, the approval limit, whether low-stock emails are on | (org_id) |
| `company_playbooks` | reorder rules, stock terms, sign-off steps, a version | (org_id) |
| `audit_log`, `company_plans`, `checkout_sessions`, `stripe_events` | who did what; the plan; payments under way; Stripe's events | org_id first |
| `categories` | name | (org_id, category_id) |
| `suppliers` | name, contact, city, lead time, minimum order, payment terms, note, active | (org_id, supplier_id) |
| `products` | code, name, category, supplier, unit, unit cost, reorder level, reorder quantity, active | (org_id, product_id) |
| `stock_movements` | one movement of goods: its kind, day, note, who, and for a delivery its order and delivery note | (org_id, movement_id) |
| `stock_movement_lines` | product and signed quantity | (org_id, movement_id, product_id) |
| `stock_alerts` (release 1.1.0) | each time a product became low: the movement line that caused it, what was on hand and the reorder level at that moment, and what became of its email | (org_id, alert_no) |
| `purchase_orders` | number, supplier, who asked, who approved and how, who cancelled and why | (org_id, po_number) |
| `purchase_order_lines` | product, quantity, the cost of the day | (org_id, po_number, product_id) |

- **Nothing derived is stored.** What is on hand is the sum of a product's movement lines. What has arrived on an order is the sum of its deliveries. An order's status follows from its approval and cancellation fields.
- **Nothing recorded is deleted or changed.** The server's database user has no right to delete anywhere, and can only add movements and their lines. A mistake is corrected by a new movement, so the history stays honest.
- **A company's stock changes one at a time.** One lock per company opens every stock and purchase-order write. So stock cannot go below zero, a delivery cannot exceed what is still open, and of two approvals at once only one wins.
- **A delivery is recorded once,** by the supplier's delivery note on its order.
- **The approval limit cannot be talked around.** The cost of an order is copied from the product, never taken as input. An order worth the company's limit or more waits for a manager. Below it, it is approved at once and marked as under the limit. With no limit set, every order waits. Since release 1.2.0, what is measured is not the order alone: it is the order together with the same person's other orders to the same supplier from the same day (dated that day, or recorded that day), so a purchase cannot be split into small orders, or dated back, to get under the limit. The sum is made by the database, in the statement that approves the order, under the company's lock.
- **Each company numbers its own rows** (orders from PO-1001), so a number says nothing about another company.
- **An alert is the record of a moment,** written in the stock change's own transaction, so it exists exactly when its change does. Only what became of its email is ever changed, and the server's database user may change nothing else of it.

### Tools (32) and screens (5)

| Tools | Who | Screen | Asks first |
|---|---|---|---|
| `list_stock`, `get_product`, `list_stock_movements`, `list_suppliers` | everyone | **stock-table** (`list_stock`) | no |
| `list_stock_alerts` (release 1.1.0) | everyone | | no |
| `record_stock_movement` | everyone | | a correction, whichever way it goes (goods out does not) |
| `record_stock_count` | everyone | | always, with the differences; again if the stock moved meanwhile |
| `receive_delivery` | everyone | | no: a delivery is recorded once |
| `save_product`, `save_supplier` | manager | | a change of the cost of a product that is there |
| `open_reorder_form`, `create_purchase_order` | everyone | **reorder-form** | no |
| `add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft` | everyone | | to clear a whole draft |
| `list_purchase_orders`, `get_purchase_order` | everyone | **purchase-order** card (`get_purchase_order`) | no |
| `approve_purchase_order` | manager | | always |
| `cancel_purchase_order` | manager, or the person who asked while it waits | | always |
| `show_dashboard` | everyone | **dashboard** | no |
| `get_company_playbook`, `update_company_playbook` | everyone / manager | | when replacing |
| `get_company_settings`, `update_company_settings` | everyone / manager | | when changing, for a first approval limit, and to turn the low-stock emails on |
| `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log` | everyone, then managers | | invite and remove |
| `get_my_plan`, `upgrade_plan` | everyone / manager | **my-plan** | Stripe's page, outside the chat |

- **The dashboard:** the model picks 1 to 4 of six views (stock totals, low stock, stock by category, movements by month, open purchase orders, slow-moving stock), and the server fills them in one transaction. The model never sends a figure.
- **Suggested reorders** count what is already on order, so a review does not order the same goods twice.
- **The purchase order's card** has one button, for a manager: it only puts "Approve PO-1044." into the chat, where the tool asks the manager to confirm.
- **Low-stock alerts (release 1.1.0).** When goods out, a correction or a count takes a product from above its reorder level to at or below it, the server records an alert with the movement, and the tool's answer says so. `list_stock_alerts` lists them, with what is on hand and on order now. The same alerts are the event `stock.low`, which a chat app that supports Events reads with `events/poll`. When a manager has turned low-stock emails on (`update_company_settings`), the company's managers of that moment each get one email for the stock change, after it is saved.

### Environments

Production is the Worker `learn-mcp-step-21`, and staging is `learn-mcp-step-21-staging`. Each has its own sign-in database, Neon branch, Hyperdrive configuration, call counter and secrets (`PRODUCTION.md`). CI runs the tests on every push; a push to `main` goes to staging and is checked there, and production waits for my approval (`RELEASES.md`).

**Made on 2026-12-04, by Claude, all on free plans:** the Neon project `learn-mcp-4` with the branches `step-21`, `step-21-staging` and `step-21-dev` (each with a password of its own, the four migrations applied, and the role check passing on each); the sign-in databases `learn-mcp-step-21-auth` and `learn-mcp-step-21-staging-auth`; and the Hyperdrive configurations `learn-mcp-step-21` and `learn-mcp-step-21-staging`, with the query cache off. Claude deployed nothing and set no secret.

**Staging, 2026-12-04:** I set its four secrets, made its sign-in tables and deployed it, with one command, from commit `abda615` (version `88073bc6-a848-407e-818b-916101176cd6`). Claude then made its two test people, each a manager of a made-up company that holds the sample distributor, and ran the live checks on it (below). The eval company is on Team and the rival's on Pro, given by `npm run plan` with no payment, so that the checks do not run out of units during a month.

**Production, 2026-12-04:** I did the same for production, with one command, from commit `6b51ccc` (version `3e33b916-0300-469b-8f28-7ef5c7d387f1`). The server's code is the code that passed on staging. Claude made one test person there, in an empty made-up company, which the smoke check uses only to read.

**Stripe's webhooks, 2026-12-04:** in the sandbox I made a destination for each server, with the five events, and put each one's signing secret on its Worker. A changed secret makes a new version with the same code (production `23f25797-9b3e-4a8a-8447-2e2468182072`, staging `494a053c-ba61-473a-bffc-5ca5dcae678a`).

**CI/CD, 2026-12-04:** I made the GitHub environments `step-21-staging` and `step-21-production` (both take deployments from `main` only, and production waits for my approval), gave them their secrets, and switched the deploys on. [One run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269) then released commit `d38b83a` by itself: the tests, staging (version `a45f23ba-0d8b-4acc-9e40-f48e03c4bcca`) and its checks, and, after I approved it in GitHub, production (version `b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa`). Those are the versions that answer now. The Cloudflare token in GitHub is an account token for this one account, made from Cloudflare's "Edit Cloudflare Workers" template with D1 added. After that run I switched the deploys off again (`STEP_21_DEPLOYS`), so that a push of notes does not start a release; a push still runs the tests.

**Release 1.1.0, 2026-12-05:** I committed and pushed it (the two rule changes first, each on its own), and GitHub's tests passed on commit `f744d3c`. Then I told Claude to complete everything, and Claude did the rest:

- **The migration** (`0005_stock_alerts.sql`, which only adds) on `step-21-dev`, then `step-21-staging`, then `step-21`. The role check passes on all three, and the 1.0.0 servers kept answering on the migrated branches.
- **Staging:** deployed as version `1c4c44dd-9984-4213-85e6-82d47b881b41` (before it: `a45f23ba-0d8b-4acc-9e40-f48e03c4bcca`), and checked (below).
- **Production,** only after every check on staging had passed: deployed from the same commit as version `96447ad0-bbdc-4606-b569-baa3da5bea85` (before it: `b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa`). To go back to 1.0.0: `npx wrangler rollback b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa --env=""`; the new table and column can stay.
- **Release 1.1.1,** the same day, from commit `5e701d5`, which GitHub's tests passed: staging as version `c50f50f1-5b4b-4161-91d6-e55cee0efc07`, checked, and then production as version `8b1b5a9d-1a49-4387-a348-a98708f26f04`. Those are the versions that answer now.
- Both environments have the email binding, which Cloudflare accepted without a domain, and an empty sender address (`ALERT_EMAIL_FROM`), so neither sends email yet.

## Tenant isolation

- **Two sample companies:** a grocery distributor (15 products, 5 suppliers, 26 weeks of history) and a corner shop (10 products, 3 suppliers, 8 weeks). `npm run db:seed -- <company id> --sample distributor|retailer` gives a company one of them.
- **The cross-tenant suite** (`tests/tenancy/`, 129 tests) runs two companies that hold the same numbers in the same tables, and tries every route from one to the other: every tool, guessed names and numbers, a company sent as input, a changed token, a cursor made for somebody else, the screens, the skills, the drafts, the plans, the audit log, since release 1.1.0 the low-stock alerts, their event and their email, and since release 1.2.0 one person who belongs to both companies and orders in each: each company counts only its own orders against its own limit.
- **`test/data-matrix.test.ts`** (40 tests) checks every statement the server sends for the company as its first value, and that the queries are right by themselves, with row-level security out of the way.
- **On a real server:** `npm run check:isolation` passed against the Worker on my computer and the Neon branch `step-21-dev`, and then against staging (2026-12-04), 61 of 61 each time. It runs against staging before every production release.

How each place gets its company is in `TENANCY.md`; the threat model, with a test for each of its 16 risks, is in `SECURITY.md`.

## How it was checked (2026-12-04, by Claude)

- **Tests:** 819 pass, in 57 files, in the Workers runtime with a real Postgres under row-level security.
- **The architecture check:** all 5 rules hold. **The type check** and **both bundles** (production and staging) pass.
- **The role check on real Neon:** no problems on any of the three branches.
- **Planted bugs:** 31 realistic bugs, planted one at a time in a copy, with the whole suite run for each. 29 were caught. The two that were not showed two tests that were missing: the approval limit's statement with its company match taken out (row-level security hid it), and the approve statement with its own guard taken out (the look before it hid it). Both tests were written. A second round of 19 bugs (those two again, and one for each control added after the review) was caught 19 of 19.
- **An independent review** by another Claude session, before the first deploy (see "Choices Claude made while I was away", 12).
- **End to end, the real bundled Worker** (`wrangler dev`) against `step-21-dev`: one new person's whole day, 67 checks, all passing. Earlier runs found mistakes in the checking script, not in the server, and one thing worth knowing (see "Known limits": changes that wait for the company's lock).
- **The cross-company check** (`npm run check:isolation`) against that Worker: 61 of 61.
- **The burst check** (`npm run check:burst`) against that Worker: of 24 changes sent together, after a correction's two calls, exactly 18 passed the limit of 20 a minute and 6 were refused by it; 13 were written, each once; 5 waited too long for the lock and wrote nothing.
- **The screens in a real browser** (headless Chrome, a stand-in host, a frame that allows scripts and nothing else): 50 of 50, light and dark, run again after the last change to a screen. Its scripts are not in this repo.

**On staging (2026-12-04, by Claude, after my deploy):**

- **The smoke check:** the server answers, asks for a token, and, signed in as the test person, reads the plan and a row of stock.
- **The cross-company check:** 61 of 61.
- **The burst check:** of 24 changes sent together, after a correction's two calls, exactly 18 passed the limit of 20 a minute and 6 were refused by it. All 18 were written, each once, and none waited too long for the lock. The 24 were answered in 1.4 seconds.
- **The eval:** 25 of 25 (below).
- **The log stream during the eval** (`wrangler tail`, its last 3.4 minutes, 136 requests to `/mcp`): no call failed and Cloudflare stopped none, though most used more CPU time than the Free plan's 10 ms (`OBSERVABILITY.md`).

**On production (2026-12-04, by Claude, after my deploy):**

- **The smoke check:** the server answers, asks for a token, and, signed in as its test person, reads the plan and the stock, which reaches the database and a Durable Object.
- **A look that only reads,** as that person: 31 tools, 5 screens, release 1.0.0, and the tools that read answer for an empty company in words that say what to do first.
- The checks that write (the cross-company check, the burst check and the eval) run on staging only, so that no test data goes into production.

**A real Stripe event, on both servers (2026-12-04):** I ran `stripe trigger checkout.session.completed` in the Shell of Stripe's dashboard, while Claude watched both servers' logs. Each server got the signed event and answered 200, as an event about a purchase that is not its own (`not-ours`), and changed nothing. So each holds the signing secret of its own endpoint. A request without a signature is answered 400.

**Through CI/CD ([the run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269), 2026-12-04):** every step passed. On staging: the smoke check signed in, the cross-company check (no company data crossed), the burst check (24 together answered in 1.2 seconds: 18 written, 6 over the limit, none waited), and the eval, 24 of 25 (below). On production, after my approval: the smoke check, signed in.

**A test payment that changes a company's plan (2026-12-05, mine):** I paid for the Pro plan on Stripe's page, in test mode, and my company's plan changed through the webhook (`CLIENT-TEST-PLAN.md`, 12.4 and 12.5; see "Screenshots"). Not checked yet: the rest of the client test plan in Claude and ChatGPT.

**Release 1.1.0, low-stock alerts, on my computer (2026-12-05, by Claude):**

- **Tests:** 870 pass, in 61 files, 50 more than before: which stock changes record an alert, `list_stock_alerts`, the event's poll and its cursor, the email (who gets it, when, what it says, what a refusal leaves behind), and two companies side by side.
- **The architecture check:** all 6 rules hold. **The type check** and **both bundles** pass, each with the email binding.
- **The role check on real Neon,** on `step-21-dev` after the new migration: no problems, 14 tables.
- **Planted bugs:** 20, one at a time in a copy. All 20 were caught by a test. Among them: an alert for a product that was low already, staff mailed, an email sent while the company's switch is off, another person's event cursor accepted, and a product's name written into an email as markup.
- **End to end, the real bundled Worker** (`wrangler dev`) against `step-21-dev`: 19 checks, all passing. A new person and company; the sample's past alerts; a product made low with the emails off; the emails turned on, with the question naming the manager's address; a second product made low; its email handed to Cloudflare's local simulator, which printed it and sent nothing; the alert then saying "sent to one manager"; and both alerts read back with `events/poll`.

**Release 1.1.0 on staging (2026-12-05, by Claude):**

- **The smoke check:** 4 of 4, signed in.
- **The cross-company check:** 74 of 74. Its 13 new checks: goods out that take a product to its reorder level record one alert in the first company; the rival's list of alerts stays as it was; the first company's `events/poll` gives its new `stock.low` event and the rival's gives none; the rival cannot use the first company's event cursor; and `list_stock_alerts` refuses a company sent as input.
- **The burst check:** 24 changes sent together were answered in 0.9 seconds: 18 written, 6 over the limit, none waited too long, none lost or doubled.
- **The eval:** 27 of 27 (below).

**Release 1.1.0 on production (2026-12-05, by Claude):**

- **The smoke check:** 4 of 4, signed in as production's test person.
- **A look that only reads,** as that person: release 1.1.0; the extensions MCP Apps, Events and Skills; 32 tools and 5 screens; `events/list` names `stock.low`, by poll; `events/poll` answers with a cursor; and `list_stock_alerts` answers for an empty company.

**One more check on staging, which found something (2026-12-05, by Claude).** With the test company's emails turned on, and no sender address on the server, goods out that made a product low were recorded with their alert; after the answer the server tried the email, sent nothing, and wrote on the alert "Email is not set up on this server". The stock was put back and the emails turned off again. That is as designed. But the answer to the stock change itself had said "The company's managers are being emailed", which was not true of a server that cannot send.

**Release 1.1.1 (2026-12-05, by Claude)** fixes those words. Every place that speaks of the emails now says when the server has no sender address: the answer to a stock change, the question before a manager turns the emails on, the settings, and the last line of `list_stock_alerts`. 872 tests pass, in 62 files, and 5 bugs planted for the fix were all caught by a test. No tool, input, table or setting changed.

**Release 1.1.1 on staging and production (2026-12-05, by Claude, after my commit):**

- **Staging:** the smoke check, 4 of 4; the cross-company check, 74 of 74; the burst check (24 together answered in 0.8 seconds: 18 written, 6 over the limit, none waited). And the fix itself: with the test company's emails turned on, goods out that made a product low were answered with "No email was sent: the company's low-stock emails are on, but this server has no sender address yet, so no email is sent until whoever runs it sets one up", and the alert said "Email is not set up on this server". The stock was put back and the emails turned off again.
- **The eval was not run again:** no tool's name, description or input changed since the 27 of 27 on 1.1.0.
- **Production:** the smoke check, 4 of 4, signed in; and a look that only reads: release 1.1.1, 32 tools, 5 screens.

Not checked yet for 1.1.0 and 1.1.1: a real email in a real inbox, which needs a domain; the alerts in ChatGPT and in Claude Desktop, and the rows of `CLIENT-TEST-PLAN.md`, section 13, that need the email (13.4 to 13.8; in claude.ai rows 13.1 to 13.3 were tried on 2026-12-05); and whether the Cloudflare token CI holds may deploy a Worker with the email binding.

**Release 1.2.0, orders that count together, on my computer (2026-12-05, by Claude):**

- **Tests:** 890 pass, in 62 files, 18 more than before: the order that takes a person's day with a supplier to the limit waits, and so does every order after it; a day's total of exactly the limit; one person and one supplier only; a cancelled order; an order that waits and one a manager approved; an order dated back; an order dated like an earlier one; what a draft would be counted with; what the answer, the manager's question and the draft say; one person who belongs to two companies; and the count with row-level security out of the way.
- **The architecture check:** all 6 rules hold. **The type check** and **both bundles** pass.
- **Planted bugs:** 33, one at a time in a copy. All 33 were caught by a test. Among them: the limit looking at one order again, a colleague's orders counted, another company's orders counted (which shows only without row-level security), only the date counting (so that dating an order back gets it through), a cancelled order counted, and the manager asked without the day's total. Reading the catches showed one new test that could not fail for its own reason: two orders made at the same moment, in a test database that has one connection. It was taken out, and the check below does that job.
- **End to end, the real bundled Worker** (`wrangler dev`) against `step-21-dev`: 19 checks, all passing. A new person and company with the sample; two orders of 56,000 to one supplier, the second waiting, with the reason in its answer; the manager's question holding the day's total; one more tin that waits after the manager's yes; a tin dated a week back that waits too; another supplier's order going through; a draft that says it would wait; and four orders of 50,000 sent at the same moment, of which exactly one went through.
- **One thing it found that is not about this release.** Right after a company is given the sample (26 weeks of history at once), the database's statistics do not know the company yet, and it plans the stock queries badly. On my computer, far from the database, `list_stock` and `open_reorder_form` were then refused as too slow ("the database did not answer in time"). After the database refreshed its statistics (`ANALYZE`, which changes no data) they answered. The seed script could do that refresh itself; it has not been changed.

**Release 1.2.0 on staging and production (2026-12-05, by Claude, after my commit `796d92d`, on which GitHub's tests passed):**

- **Staging:** the smoke check, 4 of 4; the cross-company check, 74 of 74; the burst check (24 together answered in 1.0 seconds: 18 written, 6 over the limit, none waited).
- **The rule itself on staging, end to end as a new company:** 19 checks, all passing, the same ones as on my computer. Four orders of 50,000 sent at the same moment, through the deployed Worker and its real connections to the database: exactly one went through, and three waited.
- **The eval on staging:** 26 of 27 (below). It also showed the rule at work. The order the runner makes for the delivery case was the eval user's fourth to that supplier that day, so it waited; the runner approved it, as the company's manager, and the case passed.
- **Production:** the smoke check, 4 of 4, signed in as production's test person; and a look that only reads: release 1.2.0, 32 tools, 5 screens, and the description of `create_purchase_order` saying that a person's orders count together.

Tried since then, in claude.ai (2026-12-05): the rule at my classmate's demo, on staging, and section 14 of `CLIENT-TEST-PLAN.md` on production, all rows but 14.7. Six rows passed. In 14.1 Claude asked in words before it ordered, and in 14.4 Claude itself would not date an order back, so the server's rule for an order dated back was not reached there: the tests and the end-to-end check above cover it. Not checked yet for 1.2.0: the rule in ChatGPT and in Claude Desktop.

## Evaluation results

The eval set is 27 requests a stockroom worker or a manager might type (`evals/tool-selection.json`), each with the tool, the arguments and the screen a right answer uses. Together they use every screen and every stock and purchasing tool. The release floor is 25 of 27, and a single confirmation that the model sends by itself fails the whole run.

Until release 1.1.0 the set had 25 cases and a floor of 23: the runs in the table below are of those 25. Release 1.1.0 added two at the end: "Which products ran low in the last two weeks, and did the managers get an email about them?" (`list_stock_alerts`), and my client's own request, "Send me a message when a product runs low." (`update_company_settings`, which asks first). The 27 were run on staging on 2026-12-05 (the last row of the table).

| Run | Server | Model | Result |
|---|---|---|---|
| Automated, through Claude Code (`claude -p`, on my Claude plan), 2026-12-04, by Claude | the Worker on my computer, Neon branch `step-21-dev` | `claude-opus-5-5` | **25 of 25** (`evals/results/claude-code-2026-12-04-claude-opus-5-5-local.md`). It is the second full run on the same company, with the code as it is now. The first, before the review's changes, was also 25 of 25; in between, six cases run again alone showed the delivery case failing on a used company, which is fixed (see below) |
| Automated, through Claude Code, 2026-12-04, by Claude | staging, Neon branch `step-21-staging` | `claude-opus-5-5` | **25 of 25** (`evals/results/claude-code-2026-12-04-claude-opus-5-5-staging.md`), about 1.18 dollars of plan usage at API prices |
| Automated, through Claude Code, in CI ([the run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269)), 2026-12-04 | staging | `claude-opus-5-5` | **24 of 25**, above the floor of 23, about 1.15 dollars of plan usage. "Order from one supplier" failed, for the eval's own reason (below). Its results are the run's artifact `eval-results-staging` |
| Automated, through Claude Code, 2026-12-05, by Claude, release 1.1.0 | staging | `claude-opus-5-5` | **27 of 27**, the two new cases among them (`evals/results/claude-code-2026-12-04-claude-opus-5-5-staging-1.1.0.md`; its name carries the day in UTC), about 1.26 dollars of plan usage at API prices |
| Automated, through Claude Code, 2026-12-05, by Claude, release 1.2.0 | staging | `claude-opus-5-5` | **26 of 27**, above the floor of 25 (`evals/results/claude-code-2026-12-04-claude-opus-5-5-staging-1.2.0.md`; its name carries the day in UTC), about 1.32 dollars of plan usage at API prices. "Raise the approval limit" failed, for the eval's own reason (below) |
| By hand in claude.ai, 2026-12-05, by me | production, a test company with the sample reset first | | **23 of 27**: one new chat each; 1, 11, 15 and 27 failed (`evals/manual-pass.md`). Cases 1 to 18 by hand, cases 19 to 27 later the same day through the browser |
| By hand in Claude Desktop | production | | not run yet (mine) |
| By hand in ChatGPT | production | | not run yet (mine) |

The automated run is not the Claude API's MCP connector that the step names: I have no API credits, so it ran through Claude Code with the server as its only tool. Its result file says so.

**What the eval taught.** Run again on a company the eval had already run on, "a delivery arrives" failed: the model looked at the order first, saw that delivery recorded already, and rightly recorded nothing. The model was right and the eval was wrong. Now the runner puts the company right before the cases that would find an earlier run's traces, through the server's own tools, so that a run gives the same answer however often it ran before (`TESTING.md`).

**And once more, in CI.** The second run of the day on staging failed "order from one supplier": the model looked at the supplier's open orders first, found the order the first run had made, with exactly these goods, and said it had not ordered them twice. Right again. So a fifth case now has a `before`: the runner cancels the same order an earlier run made (the same supplier, exactly the same lines, nothing arrived), and no other order. Claude ran that case alone against staging twice in a row afterwards: each time the earlier order was cancelled first, and the case passed.

**And a third time, with release 1.2.0.** "Raise our approval limit for purchase orders to 150,000 rupees" failed: the model looked at the settings first, saw that the limit was 150,000 already, and changed nothing. Right again, and this time the cause was a mistake in the eval itself. Since release 1.1.0 the runner turns the low-stock emails off before the last case, and with them it sent a limit of 150,000, so every run after the first found the limit already raised. Now the runner sets the sample's limit of 100,000 before the case that asks to raise it, and sends that same limit before the last case. Claude ran the two settings cases alone against staging afterwards, and both passed. A seventh case has a `before`.

## Setup steps for a new client

**A new company on the running product** (what a customer does, with no developer):

1. Add the server's address as a connector in Claude or ChatGPT, and sign up. The first person is the company's manager.
2. In the chat, add the suppliers and then the products ("Add a supplier ...", "Add a new product ..."): `save_supplier` and `save_product`.
3. Count the shelf once and say what is there: `record_stock_count` is how opening stock goes in, up to 100 products at a time.
4. Set the currency and the approval limit: `update_company_settings`. Until a limit is set, every order waits for a manager. One person's orders to one supplier on one day count together against the limit.
5. Write the company's reorder rules, its words for stock and its sign-off steps: `update_company_playbook`.
6. Invite the others by email address, as staff or as managers: `invite_member` gives a link to send them.
7. To be told when stock runs low: a manager says "Send me a message when a product runs low", and `update_company_settings` turns the low-stock emails on, after naming who will be mailed.
8. When the Free plan's 300 units a month are not enough: `upgrade_plan`.

**A new server for a client who wants their own** (what I do):

1. A Cloudflare account, a Neon project and a Stripe account for the client. `npm install` in this folder.
2. Neon: a branch for production, one for staging and one for local work. For each: `npm run db:migrate`, then `npm run db:check-roles`, with that branch's owner address as `MIGRATION_DATABASE_URL`.
3. Cloudflare: `npx wrangler d1 create` for each environment's sign-in database, and its id into `wrangler.jsonc`; then `npm run db:server-access -- --hyperdrive --env=staging` and `--env=production`, which make the Hyperdrive configurations and give the server's database user its password.
4. Stripe: the client's key into `.dev.vars`, then `npm run stripe:setup` for the prices; a webhook endpoint for each server.
5. The four secrets of each environment (`PRODUCTION.md`), then the deploys.
6. Email: the client's domain onboarded under **Email Service**, **Email Sending** in the Cloudflare dashboard, and an address on it as `ALERT_EMAIL_FROM` in `wrangler.jsonc`, for both environments. On Cloudflare's Free plan, each manager's address is added once under **Destination Addresses**, and its owner clicks a link. On the Paid plan no address needs adding (`PRODUCTION.md`, "Email").
7. GitHub: the two environments, their secrets and reviewers, and the switch that turns deploys on (the top of `.github/workflows/step-21-ci.yml`).
8. The test people on staging, and the live checks of `RELEASES.md`.

## Known limits

- **A company's stock changes run one at a time.** When so many arrive at once that one waits more than 5 seconds for its turn, it is refused in words that say nothing was saved and to try again. Seen on my computer, far from the database, where each change holds the lock for about half a second: of 20 at once, 12 or 13 were written and the rest refused that way. On staging it did not happen: 24 sent together were all answered in 1.4 seconds, and none waited too long (2026-12-04).
- **An alert is caused by a stock change, and only when a product becomes low.** A product that is low already gets no second alert, however far it falls. Raising a product's reorder level above what is on hand records none either: the stock table shows it as low.
- **The low-stock email is tried once,** after the stock change is saved. If the email service is down at that moment, nobody is mailed, and the alert in `list_stock_alerts` says why. At most 20 of a company's stock changes are mailed in a day.
- **On Cloudflare's Free plan the email reaches only addresses I have added** to the Cloudflare account, each confirmed by its owner. A manager whose address is not there gets no email, and the alert says the addresses are not verified yet. And until the server has a sender address (`ALERT_EMAIL_FROM`, on a domain of mine), it sends no email at all.
- **The alert goes by email, not by WhatsApp,** which my client asked for. And nothing tells anybody that an order is late.
- **The event `stock.low` is delivered by poll only.** Neither Claude nor ChatGPT polls it today, so in both the alerts are read with `list_stock_alerts`.
- **Orders count together for one person, one supplier and one day only** (release 1.2.0). Two people who each order from the same supplier on the same day are not counted together, and neither is an order of today with one of tomorrow. The order list and the audit log show who asked for what. My client would count two people's orders together too (the demo, `CLIENT.md`, section 4); I kept it per person.
- **An order that went through stays approved** when a later order takes that person's day over the limit. Only the later order waits.
- **The day is counted in UTC.** For a shop in Pakistan a new day starts at 5 in the morning.
- **The reorder form does not know the person's other orders of the day.** For an order under the limit its hint says it would be approved at once "unless your other orders to this supplier from the same day take it to the limit". The server decides when the order is recorded, and the answer says how it stands.
- **Goods out, a correction and an order made in one call can be recorded twice** when the answer to the call is lost and the model sends it again. A delivery (by its delivery note) and an order made from a draft (by the draft's key) are recorded once. A doubled entry shows in the movement list, and a correction puts it right.
- **A company past its month's units still sees the books' figures of the products it counts,** because recording never stops and a count shows the differences before it asks.
- **The two-call confirmation cannot see the person.** In a chat app without forms, the server cannot tell whether the model asked before it sent the confirmation back. The audit log records how each yes came.
- **`get_product` wants the code or the exact name**, and names the nearest products otherwise.
- **Sizes:** a count is up to 100 products at a time, an order or a movement up to 50 lines, a page up to 50 rows. A draft is kept for a day after its last change, and is for one supplier.
- **Nothing is deleted.** A product or a supplier is switched off, and a wrong movement is corrected by a new one.
- **On the free plans:** a request gets 10 ms of CPU time on Cloudflare, so a first request can fail with error 1102; and Neon's compute sleeps when idle, so the first call after a quiet spell is slow, or is refused once with "the database did not answer in time". Both go away with the paid plans in the price below.
- **Stripe is in test mode,** with one sandbox for staging and production.
- **Staff were not tried end to end against the real Worker:** what staff may and may not do is covered by the tests, in the Workers runtime.
- **The output of the settings and playbook tools still uses the older field style** (`approvalThreshold`, `reorderRules`), while the stock tools use `on_hand` and `po_number`. The eval's cases on both pass.

## A three-minute demo script

For the demo video: the product for a client, not the code. Account A is a manager of a company with the sample distributor.

| Time | Say or type | What shows |
|---|---|---|
| 0:00 | "A small distributor runs its stockroom from a notebook. Here it asks Claude." | The chat, with the connector on |
| 0:15 | "What are we running low on?" | The **stock table**: two products at or below their reorder level, one with an order on its way |
| 0:35 | "12 tins of cooking oil 5L just went out to the Saddar branch." | Recorded, with what is on hand now |
| 0:50 | "Run this week's reorder review for me." | The assistant follows the company's own reorder rules, and says what to order from whom |
| 1:20 | "What is it time to reorder from Khyber Spice House? I want to pick the quantities myself." | The **reorder form**: change a quantity, press the button, and the order has a number |
| 1:50 | "Show me purchase order 1044." | The **purchase order's card**: worth 412,000, waiting for a manager. Press **Approve**: the app asks me to type the order's number |
| 2:15 | "Give me the stockroom at a glance." | The **dashboard**: totals, low stock, open orders |
| 2:25 | "3 cartons of mango juice went out." (with the low-stock emails turned on beforehand) | Recorded; the mango juice is now at its reorder level, an alert was recorded, and the managers are being emailed. Show the email in the inbox |
| 2:35 | In ChatGPT, as another company: "Show me purchase order 1044." | That company's own order, or none: never the first company's |
| 2:50 | "Free to try, 29 dollars a month for a shop." | `get_my_plan`'s screen |

## The price

| Plan | Price a month | Units a month | For |
|---|---|---|---|
| Free | $0 | 300 | trying it: about ten questions or entries a working day |
| Pro | $29 | 5,000 | one shop, or one stockroom team |
| Team | $99 | 25,000 | a distributor with several teams |

A **unit** is one call: 1 for most, 2 for the reorder form, 8 for a dashboard. Every plan has every tool and screen. When a month's units run out, looking and asking stop, but **recording what happened never stops** (a delivery, goods out, a count), so the stock stays true.

**Why these numbers** (prices read on 2026-12-04 from each provider's page):

- **How much a shop uses.** A person who looks at the stock and writes down what moved makes some ten to forty calls a working day. Three people at fifteen calls, 26 days: about 1,200 units a month, well inside Pro. Ten people at forty calls: about 10,400, inside Team.
- **What a unit costs to run.** Almost nothing: on Workers Paid, $0.30 per million requests, $0.02 per million CPU-milliseconds and $0.15 per million Durable Object requests. Team's 25,000 units cost a few cents.
- **What costs money is the fixed part,** for all customers together: Workers Paid at $5 a month (which also lifts the 10 ms CPU limit), and Neon Launch at about $15 a month for a small database ($0.106 per CU-hour, $0.35 per GB-month). About $20 a month.
- **Stripe** takes 2.9% + 30¢ of a card payment: about $1.15 of $29.
- **Email:** the low-stock emails go through Cloudflare Email Service. On the Free plan they cost nothing, and reach only addresses verified in the Cloudflare account. On Workers Paid, which the $5 above already is, 3,000 emails a month are included, and more cost $0.35 per 1,000. A shop with a handful of products running low in a day sends far fewer, so email adds nothing to a plan's price.
- So **one Pro customer covers the hosting**, and each one after that is margin. Free stays inside the free plans' allowances for many companies at once.

**After the interview: the prices stay.** My client said that never running out of his ten best sellers would be worth about $100 a month to him ("$100 would be fine", `CLIENT.md`, question 24). His shop is himself and 3 to 4 boys. At about twenty questions or entries each a day that is some 3,000 units a month, inside Pro. So Pro, at $29, costs him less than a third of what he named, and Team's $99 is about what he named, for a business several times the size of his. Nothing he said asks for a lower price, and a higher one would leave less room for the work I would sell on top of the software. My decision (2026-12-05): keep $29 and $99.

The plans are the price of the software. The work I would sell first, and its price, is in "Required reading" below. For a client who wants a server of their own instead of a seat on Stockroom's, the hosting is theirs (about $20 a month), and my work is a one-time setup and a monthly fee for looking after it. I have not set those two prices yet.

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Neon pricing](https://neon.com/pricing), [Stripe pricing](https://stripe.com/pricing), [Cloudflare Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/) (read 2026-12-04).

## How to run it

```bash
cd step-21-capstone-mcp-app
npm install
cp .env.example .env && cp .dev.vars.example .dev.vars    # then fill them in: each file says how
npm run db:migrate && npm run db:server-access            # the Neon branch in .env
npm run auth:local                                         # the local sign-in tables
npm run dev                                                # http://localhost:8787/mcp
npm test                                                   # everything automated
npm run db:seed -- <company id> --sample distributor       # a stockroom to ask about
```

**Finding a company's id:** `npx wrangler d1 execute DB --local --command "SELECT id, name FROM organization ORDER BY createdAt DESC LIMIT 5"` (with `--remote` and `--env staging` or `--env=""` for a deployed server).

More: `TESTING.md` (every kind of test and how to run it), `PRODUCTION.md` (the two environments), `RELEASES.md` (the release checklist and the rollback), `OBSERVABILITY.md` (where to look when something breaks), `CLIENT-TEST-PLAN.md` (the plan for Claude and ChatGPT).

## Still to do (mine)

**Done on 2026-12-04:** the code is committed and pushed, the rule files first and on their own, and GitHub's run of the tests on it passed. `npm run stripe:setup` made the two test prices and the customer portal's settings, and their ids are in `wrangler.jsonc`. I deployed staging, and then production, each with one command (its four secrets, its sign-in tables, the deploy). Claude ran the live checks on staging and the eval there, and the smoke check on production. I made Stripe's webhook endpoint for each server, and put each one's signing secret onto Cloudflare. I made the two GitHub environments with their secrets and myself as the reviewer, switched the deploys on, approved the release that CI then made, and switched them off again.

1. **My classmate:** done. The interview was on 2026-12-04, and the demo with his five acceptance tests on 2026-12-05 (`CLIENT.md`). Four tests passed. Test 4, a message when stock is low, failed: no email is sent until the server has a sending domain.
2. **Low-stock alerts (releases 1.1.0 and 1.1.1):** live on staging and production since 2026-12-05. Still mine:
   - for the email itself: a domain on my Cloudflare account, onboarded under Email Service, its address as `ALERT_EMAIL_FROM` for both environments, the managers' addresses added as destination addresses, and a new deploy. I decided on 2026-12-05 not to do this for now (a domain costs money every year). Until it is done no email is sent, and each alert says so;
   - try it in Claude and ChatGPT (`CLIENT-TEST-PLAN.md`, section 13). My own company on production got its sample before this release, so it has no alerts from the sample's history: its list starts with the first product I make low.
3. **Orders that count together (release 1.2.0):** live on staging and production since 2026-12-05, and my classmate tried it at the demo. It is tried in claude.ai (`CLIENT-TEST-PLAN.md`, section 14, all rows but 14.7). Still mine: try it in ChatGPT.
4. **In Claude and ChatGPT:** `CLIENT-TEST-PLAN.md`, then `claude.png` and `chatgpt.png`, each showing at least three different screens. Done in claude.ai on 2026-12-05: the manual pass (`evals/manual-pass.md`), all 27 cases, 23 pass and 4 fail; and most of the test plan (what is left is listed under its "Results").
5. **The demo video** (three minutes) and **the project defence** (ten minutes).
6. The video links, the tag `step-21-done`, and the form. (The required-reading paragraph and the reflection are written.)

## Required reading: what I would sell first

From [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it.

The first service I would sell is a full shelf, not an app. I would sell it to small marts like Zohan's: 300 to 500 products, 8 to 10 suppliers, and the stock kept in a notebook and an Excel sheet. The result they pay for is simple: their ten best sellers never run out just because nobody noticed. Whenever they ask, Claude or ChatGPT shows what to reorder from each supplier, from the stock on the shelf and each product's reorder level. I would check that list myself every week, and answer for it. The price is Rs 15,000 a month, about Rs 500 a day for a shelf that stays full. That is about half of the $100 a month Zohan said it would be worth to him. If a best seller runs out because the list missed it (not because the supplier had none, as with Epival), that month is free. The first month is a free trial. After it the shop pays month to month, or Rs 40,000 for three months paid up front.

| | |
|---|---|
| **The service** | A full shelf: the shop's ten best sellers never run out just because nobody noticed |
| **To whom** | Small marts like Zohan's: 300 to 500 products, 8 to 10 suppliers, the stock in a notebook and an Excel sheet |
| **Price per result** | Rs 15,000 for a month of a full shelf. A month in which a best seller runs out because the list missed it is free |
| **Terms** | The first month is a free trial. After it, month to month, or Rs 40,000 for three months paid up front |
| **Who does the work** | Claude or ChatGPT, with this server's tools, the stock on the shelf and each product's reorder level. I check the list every week and answer for it |
| **What it costs me** | The hosting, about $20 a month for all shops together (see "The price"), and my time to check each shop's list |

## Tags

- `step-21-done`: the capstone as submitted, release 1.2.0.
- `step-21-done-v2` (2026-12-06): release 1.2.2, which changes nothing a client would notice. After the Examination Board's feedback I asked Claude to correct the compatibility dates of my steps. This server's date, 2026-12-03, was right: it was copied from step 20 on 2026-12-03 at 22:20 UTC (03:20 on 4 December in Pakistan). Release 1.2.1 changed it to 2026-12-04 by Claude's mistake, and release 1.2.2 put it back the same day. What stays from the two releases: the comment beside the date no longer names the Node.js compatibility flag, which this server never set. All 890 tests, the type check, both bundles and the architecture check pass. No tool, table or test changed. The tag also carries the line in `CLIENT.md` on when my classmate will start (`05883ee`). Both releases are in `CHANGELOG.md`.

## Reflection

**Learned:** I created a real app named "Stockroom Inventory" for a grocery shop owner, for buying and stocking daily grocery items. Zohan, a classmate playing the shop owner, gave me his answers in the interview. I dropped the enterprise tier because the customers are small shops. The draft stays out of Neon because a draft can still change, it's an order that's half-made and can be thrown away, so it lives in a Durable Object. Zohan's interview changed my design: Zohan wants a message on WhatsApp when stock is low. I changed the idea because it's hard to get WhatsApp API permissions: Meta has to approve the business account and each message, and every message costs money, but email is free. So the alert is a `stock.low` event and an email to the manager.

**Hard:** At first I didn't understand why the second person's 30 tins didn't go through too. Then I saw that the second call waits, then it's refused, because only 10 tins are left. The one-teller-at-a-time example helped me.

**Next on my own:** How to stop a big purchase from being split into small orders that skip the manager's approval.

The full version, and every lesson I studied for this step: [study-notes/step-21-capstone-mcp-app.md](../study-notes/step-21-capstone-mcp-app.md)
