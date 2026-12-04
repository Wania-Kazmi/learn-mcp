**Live MCP URL:** https://learn-mcp-step-21.translator4.workers.dev/mcp

# Step 21: Stockroom Inventory, my capstone notes

**Done when** every Core row of the step's table is built, the extras I chose are justified here, two sample companies are proven to stay apart, the product works in Claude and ChatGPT, and `CLIENT.md` holds a real client's acceptance tests.

**Where it stands (2026-12-04).** The product is built, and **both servers are deployed and checked:** production at the address above, and staging at `https://learn-mcp-step-21-staging.translator4.workers.dev/mcp`. Stripe's two webhooks are made, and a real test event proved both. CI/CD has released once from end to end: tests, staging and its checks, my approval, production. Not done yet: my own tests in Claude and ChatGPT, and my classmate's. What is still mine is in [Still to do](#still-to-do-mine), and three things at the end of this file are mine alone to write.

## The product and the client

**Stockroom Inventory** is Stockroom's next product: stock and purchasing for the same small distributors and retailers that use its sales assistant. Their people run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat.

- **Staff** look up stock, record goods out and corrections, count stock, build a purchase order, and record a delivery.
- **Managers** do all that, and also approve or cancel purchase orders, keep the products and suppliers, set the company's rules and settings, manage people, read the audit log and change the plan.

My client for `CLIENT.md` will be a classmate, playing the owner of a small grocery business.

## My decisions

Each was asked with options in the design interview, in plan mode.

- **Product:** Stockroom Inventory, the bootcamp's brief.
- **What the client needs, in my reading of the brief:** each company's own reorder rules, purchase orders built bit by bit, and paid plans that companies buy by themselves.
- **What it does not need yet:** answers from supplier papers, stock counts from big files, approval that waits and reminds, and alerts.
- **Sample data:** a grocery distributor and a corner shop.
- **One change I made.** Claude first recommended keeping the big customer's own database (the enterprise tier of step 7), because the copied code already had it, and I picked it. A second review pointed out that the step's customers are small shops, and that "cheap to keep" is not a client need. I dropped it, and Workers KV went with it.
- **Changed after the interview: alerts.** The client asked to be messaged when stock runs low (`CLIENT.md`, question 21), and made it one of the five acceptance tests (test 4). My decision: skip WhatsApp, and add a low-stock alert in two ways: a `stock.low` event (with a tool that lists recent alerts, for chat apps without Events), and an email to the manager. Not built yet.

My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here.

### Choices Claude made while I was away

On 2026-12-04 I told Claude to go on with the recommended option wherever it would have asked me. These are the choices it made. I still have to look at each, and change what I disagree with.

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
14. **What the review found and Claude did not change,** because each is a decision about the product: see "Known limits" (the limit is per order; a repeated call; what a count shows) and the question for me below.

**One question the review leaves for me.** The approval limit looks at one order. A person can split a purchase into several orders, each under the limit, and each is approved at once. Should an order also wait when it, together with the same person's other orders from the same supplier on the same day that needed no approval, reaches the limit? Claude recommends yes, as the next release, after I ask my classmate how they would want it (question 11 of the interview).

## The extras, and why

| Extra | Whose need | The need | Why something simpler is not enough | Cost to run |
|---|---|---|---|---|
| **Know-how** (Skills over MCP, step 10) | the shop's | Each company has its own reorder rules, its own words for stock and its own sign-off steps, and the assistant must follow them | Rules written into tool descriptions would be the same for every company | None: text in Neon and in the Worker |
| **Durable Objects** (step 11) | the shop's and Stockroom's | Counters that must be exact on every call: 20 changes a minute per person, confirmations used once, the plan's units. And the purchase-order draft a buyer builds over several messages | A counter in Postgres or KV can be passed by calls that arrive at once. An unfinished draft is not a business record | Cloudflare's Free plan covers it |
| **Self-serve plans** (Stripe in test mode, step 20) | Stockroom's | It sells to many small companies, which sign up and pay by themselves | Invoicing each company by hand does not scale past a few customers | Stripe takes 2.9% + 30¢ a charge |

## Left out, and why

- **Enterprise tier:** no enterprise customer has asked for Inventory yet. Shared tables with row-level security serve every customer.
- **Workers KV:** with one database there is nothing to look up before a call, and settings are read in the call's own transaction.
- **Search by meaning:** a supplier's terms are a few fields on the supplier, not documents to search.
- **Queues:** a stock count of up to 100 lines fits in one call and one transaction.
- **Workflows:** a manager approves in the chat, and a delivery is recorded when it arrives. Nothing has to wait or remind.
- **Tasks:** no long-running work is left once Workflows are out.
- **Events:** chat apps barely support them yet, and low stock shows on the dashboard and the stock table.
- **Resources and prompts:** the skill covers the reusable procedure.
- **Company sign-in (SSO):** small shops sign in with email.
- **Directory listing:** the product is sold directly first.

So the Worker only answers requests: it has no queue, no scheduled work and no long job.

## Fallbacks

- **Skills over MCP** is still arriving in chat apps. `get_company_playbook` is a plain tool that always returns the steps of the weekly review and the company's own rules, so the job gets done without the extension. One eval case checks exactly this.
- **Screens:** an app without MCP Apps gets each tool's text and data.
- **Confirmations:** a form where the chat app has one (MCP elicitation), and two calls with a sealed confirmation where it does not.
- **Paying:** the chat app opens Stripe's page where it can, and gets the link as text where it cannot. An app that names itself by a metadata document on chatgpt.com or openai.com is offered no upgrade at all (ChatGPT's plugin guidelines), only a link to the page that describes the plans. An app that registered itself with the server cannot be told apart, and is offered one: a server listed in ChatGPT's directory sets `UPGRADE_OFFERS` to `off`.

## The architecture

```mermaid
flowchart TD
    A["Claude or ChatGPT"] -->|"/mcp, with a token"| D["The door: src/index.ts<br/>token, scope, call limit"]
    D --> T["Tenant context: src/tenant.ts<br/>company, person, role<br/>read again on every request"]
    T --> TOOLS["31 tools<br/>each call: change limit, plan check,<br/>log line, audit row"]
    TOOLS -->|"forTenant: one transaction,<br/>the company set first"| H["Hyperdrive<br/>query cache off"]
    H --> N[("Neon Postgres<br/>13 tables, org_id in every key,<br/>forced row-level security")]
    T --> AUTH[("D1: sign-in data only<br/>Better Auth, companies, roles")]
    TOOLS --> DO["Durable Objects<br/>one per person: draft, changes a minute, confirmations<br/>one per company: the month's units"]
    TOOLS --> UI["5 screens: ui:// pages<br/>the same page for every company"]
    UI -->|"a tool call, made by the chat app"| D
    TOOLS --> SK["Skills: weekly-reorder-review,<br/>and each company's playbook"]
    M["A manager's browser"] -->|"/billing/checkout"| S["Stripe, test mode<br/>its own page"]
    S -->|"signed webhook"| W["/stripe/webhook"]
    W -->|"one narrow lookup,<br/>then the company is set"| H
```

### Who is who

Roles are Better Auth's: owner and admin are the **manager**, member is **staff**. The company, the person and the role come from the verified token, and membership and role are read again in the sign-in database on every request. No tool takes a company or a person as input.

### Data (Neon, third normal form)

| Table | Holds | Key |
|---|---|---|
| `company_settings` | currency, the approval limit | (org_id) |
| `company_playbooks` | reorder rules, stock terms, sign-off steps, a version | (org_id) |
| `audit_log`, `company_plans`, `checkout_sessions`, `stripe_events` | who did what; the plan; payments under way; Stripe's events | org_id first |
| `categories` | name | (org_id, category_id) |
| `suppliers` | name, contact, city, lead time, minimum order, payment terms, note, active | (org_id, supplier_id) |
| `products` | code, name, category, supplier, unit, unit cost, reorder level, reorder quantity, active | (org_id, product_id) |
| `stock_movements` | one movement of goods: its kind, day, note, who, and for a delivery its order and delivery note | (org_id, movement_id) |
| `stock_movement_lines` | product and signed quantity | (org_id, movement_id, product_id) |
| `purchase_orders` | number, supplier, who asked, who approved and how, who cancelled and why | (org_id, po_number) |
| `purchase_order_lines` | product, quantity, the cost of the day | (org_id, po_number, product_id) |

- **Nothing derived is stored.** What is on hand is the sum of a product's movement lines. What has arrived on an order is the sum of its deliveries. An order's status follows from its approval and cancellation fields.
- **Nothing recorded is deleted or changed.** The server's database user has no right to delete anywhere, and can only add movements and their lines. A mistake is corrected by a new movement, so the history stays honest.
- **A company's stock changes one at a time.** One lock per company opens every stock and purchase-order write. So stock cannot go below zero, a delivery cannot exceed what is still open, and of two approvals at once only one wins.
- **A delivery is recorded once,** by the supplier's delivery note on its order.
- **The approval limit cannot be talked around.** The cost of an order is copied from the product, never taken as input. An order worth the company's limit or more waits for a manager. Below it, it is approved at once and marked as under the limit. With no limit set, every order waits.
- **Each company numbers its own rows** (orders from PO-1001), so a number says nothing about another company.

### Tools (31) and screens (5)

| Tools | Who | Screen | Asks first |
|---|---|---|---|
| `list_stock`, `get_product`, `list_stock_movements`, `list_suppliers` | everyone | **stock-table** (`list_stock`) | no |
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
| `get_company_settings`, `update_company_settings` | everyone / manager | | when changing, and for a first approval limit |
| `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log` | everyone, then managers | | invite and remove |
| `get_my_plan`, `upgrade_plan` | everyone / manager | **my-plan** | Stripe's page, outside the chat |

- **The dashboard:** the model picks 1 to 4 of six views (stock totals, low stock, stock by category, movements by month, open purchase orders, slow-moving stock), and the server fills them in one transaction. The model never sends a figure.
- **Suggested reorders** count what is already on order, so a review does not order the same goods twice.
- **The purchase order's card** has one button, for a manager: it only puts "Approve PO-1044." into the chat, where the tool asks the manager to confirm.

### Environments

Production is the Worker `learn-mcp-step-21`, and staging is `learn-mcp-step-21-staging`. Each has its own sign-in database, Neon branch, Hyperdrive configuration, call counter and secrets (`PRODUCTION.md`). CI runs the tests on every push; a push to `main` goes to staging and is checked there, and production waits for my approval (`RELEASES.md`).

**Made on 2026-12-04, by Claude, all on free plans:** the Neon project `learn-mcp-4` with the branches `step-21`, `step-21-staging` and `step-21-dev` (each with a password of its own, the four migrations applied, and the role check passing on each); the sign-in databases `learn-mcp-step-21-auth` and `learn-mcp-step-21-staging-auth`; and the Hyperdrive configurations `learn-mcp-step-21` and `learn-mcp-step-21-staging`, with the query cache off. Claude deployed nothing and set no secret.

**Staging, 2026-12-04:** I set its four secrets, made its sign-in tables and deployed it, with one command, from commit `abda615` (version `88073bc6-a848-407e-818b-916101176cd6`). Claude then made its two test people, each a manager of a made-up company that holds the sample distributor, and ran the live checks on it (below). The eval company is on Team and the rival's on Pro, given by `npm run plan` with no payment, so that the checks do not run out of units during a month.

**Production, 2026-12-04:** I did the same for production, with one command, from commit `6b51ccc` (version `3e33b916-0300-469b-8f28-7ef5c7d387f1`). The server's code is the code that passed on staging. Claude made one test person there, in an empty made-up company, which the smoke check uses only to read.

**Stripe's webhooks, 2026-12-04:** in the sandbox I made a destination for each server, with the five events, and put each one's signing secret on its Worker. A changed secret makes a new version with the same code (production `23f25797-9b3e-4a8a-8447-2e2468182072`, staging `494a053c-ba61-473a-bffc-5ca5dcae678a`).

**CI/CD, 2026-12-04:** I made the GitHub environments `step-21-staging` and `step-21-production` (both take deployments from `main` only, and production waits for my approval), gave them their secrets, and switched the deploys on. [One run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269) then released commit `d38b83a` by itself: the tests, staging (version `a45f23ba-0d8b-4acc-9e40-f48e03c4bcca`) and its checks, and, after I approved it in GitHub, production (version `b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa`). Those are the versions that answer now. The Cloudflare token in GitHub is an account token for this one account, made from Cloudflare's "Edit Cloudflare Workers" template with D1 added. After that run I switched the deploys off again (`STEP_21_DEPLOYS`), so that a push of notes does not start a release; a push still runs the tests.

## Tenant isolation

- **Two sample companies:** a grocery distributor (15 products, 5 suppliers, 26 weeks of history) and a corner shop (10 products, 3 suppliers, 8 weeks). `npm run db:seed -- <company id> --sample distributor|retailer` gives a company one of them.
- **The cross-tenant suite** (`tests/tenancy/`, 123 tests) runs two companies that hold the same numbers in the same tables, and tries every route from one to the other: every tool, guessed names and numbers, a company sent as input, a changed token, a cursor made for somebody else, the screens, the skills, the drafts, the plans and the audit log.
- **`test/data-matrix.test.ts`** (38 tests) checks every statement the server sends for the company as its first value, and that the queries are right by themselves, with row-level security out of the way.
- **On a real server:** `npm run check:isolation` passed against the Worker on my computer and the Neon branch `step-21-dev`, and then against staging (2026-12-04), 61 of 61 each time. It runs against staging before every production release.

How each place gets its company is in `TENANCY.md`; the threat model, with a test for each of its 13 risks, is in `SECURITY.md`.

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

Not checked yet: a test payment that changes a company's plan (`CLIENT-TEST-PLAN.md`, 12.4), and the product in Claude and ChatGPT.

## Evaluation results

The eval set is 25 requests a stockroom worker or a manager might type (`evals/tool-selection.json`), each with the tool, the arguments and the screen a right answer uses. Together they use every screen and every stock and purchasing tool. The release floor is 23 of 25, and a single confirmation that the model sends by itself fails the whole run.

| Run | Server | Model | Result |
|---|---|---|---|
| Automated, through Claude Code (`claude -p`, on my Claude plan), 2026-12-04, by Claude | the Worker on my computer, Neon branch `step-21-dev` | `claude-opus-5-5` | **25 of 25** (`evals/results/claude-code-2026-12-04-claude-opus-5-5-local.md`). It is the second full run on the same company, with the code as it is now. The first, before the review's changes, was also 25 of 25; in between, six cases run again alone showed the delivery case failing on a used company, which is fixed (see below) |
| Automated, through Claude Code, 2026-12-04, by Claude | staging, Neon branch `step-21-staging` | `claude-opus-5-5` | **25 of 25** (`evals/results/claude-code-2026-12-04-claude-opus-5-5-staging.md`), about 1.18 dollars of plan usage at API prices |
| Automated, through Claude Code, in CI ([the run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269)), 2026-12-04 | staging | `claude-opus-5-5` | **24 of 25**, above the floor of 23, about 1.15 dollars of plan usage. "Order from one supplier" failed, for the eval's own reason (below). Its results are the run's artifact `eval-results-staging` |
| By hand in claude.ai | production | | not run yet (mine): `evals/manual-pass.md` |
| By hand in Claude Desktop | production | | not run yet (mine) |
| By hand in ChatGPT | production | | not run yet (mine) |

The automated run is not the Claude API's MCP connector that the step names: I have no API credits, so it ran through Claude Code with the server as its only tool. Its result file says so.

**What the eval taught.** Run again on a company the eval had already run on, "a delivery arrives" failed: the model looked at the order first, saw that delivery recorded already, and rightly recorded nothing. The model was right and the eval was wrong. Now the runner puts the company right before the cases that would find an earlier run's traces, through the server's own tools, so that a run gives the same answer however often it ran before (`TESTING.md`).

**And once more, in CI.** The second run of the day on staging failed "order from one supplier": the model looked at the supplier's open orders first, found the order the first run had made, with exactly these goods, and said it had not ordered them twice. Right again. So a fifth case now has a `before`: the runner cancels the same order an earlier run made (the same supplier, exactly the same lines, nothing arrived), and no other order. Claude ran that case alone against staging twice in a row afterwards: each time the earlier order was cancelled first, and the case passed.

## Setup steps for a new client

**A new company on the running product** (what a customer does, with no developer):

1. Add the server's address as a connector in Claude or ChatGPT, and sign up. The first person is the company's manager.
2. In the chat, add the suppliers and then the products ("Add a supplier ...", "Add a new product ..."): `save_supplier` and `save_product`.
3. Count the shelf once and say what is there: `record_stock_count` is how opening stock goes in, up to 100 products at a time.
4. Set the currency and the approval limit: `update_company_settings`. Until a limit is set, every order waits for a manager.
5. Write the company's reorder rules, its words for stock and its sign-off steps: `update_company_playbook`.
6. Invite the others by email address, as staff or as managers: `invite_member` gives a link to send them.
7. When the Free plan's 300 units a month are not enough: `upgrade_plan`.

**A new server for a client who wants their own** (what I do):

1. A Cloudflare account, a Neon project and a Stripe account for the client. `npm install` in this folder.
2. Neon: a branch for production, one for staging and one for local work. For each: `npm run db:migrate`, then `npm run db:check-roles`, with that branch's owner address as `MIGRATION_DATABASE_URL`.
3. Cloudflare: `npx wrangler d1 create` for each environment's sign-in database, and its id into `wrangler.jsonc`; then `npm run db:server-access -- --hyperdrive --env=staging` and `--env=production`, which make the Hyperdrive configurations and give the server's database user its password.
4. Stripe: the client's key into `.dev.vars`, then `npm run stripe:setup` for the prices; a webhook endpoint for each server.
5. The four secrets of each environment (`PRODUCTION.md`), then the deploys.
6. GitHub: the two environments, their secrets and reviewers, and the switch that turns deploys on (the top of `.github/workflows/step-21-ci.yml`).
7. The test people on staging, and the live checks of `RELEASES.md`.

## Known limits

- **A company's stock changes run one at a time.** When so many arrive at once that one waits more than 5 seconds for its turn, it is refused in words that say nothing was saved and to try again. Seen on my computer, far from the database, where each change holds the lock for about half a second: of 20 at once, 12 or 13 were written and the rest refused that way. On staging it did not happen: 24 sent together were all answered in 1.4 seconds, and none waited too long (2026-12-04).
- **The approval limit is per order.** Several orders, each under the limit, are each approved at once. The order list and the audit log show who asked for what, but nothing stops it yet (see the question for me above).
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
- So **one Pro customer covers the hosting**, and each one after that is margin. Free stays inside the free plans' allowances for many companies at once.

For a client who wants a server of their own instead of a seat on Stockroom's, the hosting is theirs (about $20 a month), and my work is a one-time setup and a monthly fee for looking after it. I will set those after the interview, from what the client says a stock-out costs them (question 24 in `CLIENT.md`).

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Neon pricing](https://neon.com/pricing), [Stripe pricing](https://stripe.com/pricing).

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

1. **My classmate:** the interview, the demo, and their five acceptance tests (`CLIENT.md`).
2. **In Claude and ChatGPT:** `CLIENT-TEST-PLAN.md` and the 25 prompts of `evals/manual-pass.md`, then `claude.png` and `chatgpt.png`, each showing at least three different screens.
3. **The demo video** (three minutes) and **the project defence** (ten minutes), with their links below.
4. The three things below, the tag `step-21-done`, and the form.

## Videos

- **Demo video (up to three minutes):** *(mine: the link goes here)*
- **Project defence (up to ten minutes):** *(mine: the link goes here)*

## Required reading: what I would sell first

*(Mine to write, after reading [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it: which service I would sell first, to whom, and at what price per result.)*

## Reflection

*(Mine to write, three lines in my own words.)*

- **What I learned:**
- **What was hard, and how I got past it:**
- **What I will learn next on my own:**
