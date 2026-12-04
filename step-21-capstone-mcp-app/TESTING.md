# Testing: the plan

What Stockroom Inventory has, which tests prove each part works, and what each kind of test catches that the others cannot. Everything here runs with `npm test` and in CI on every push (`.github/workflows/step-21-ci.yml`), except the kinds marked **by hand** or **on staging**.

## Six kinds of test

| Kind | Where | What it runs | What it catches that the others cannot |
|---|---|---|---|
| **Unit** | `test/cursor`, `periods`, `token`, `password`, `failures`, `unrun-calls`, `widget-logic`, `widgets/reorder`, the grader in `tool-selection.test.ts` | one function on its own, with many inputs, no server | Logic with many cases, quickly: an off-by-one in a date range, a cursor that can be forged, what a form sends, a number shown wrongly on a screen |
| **Integration over MCP** | the rest of `test/` | the real Worker in the Workers runtime, called over `/mcp` with a real token, real SQL on a real Postgres with row-level security, and the real Durable Object | What only shows when the parts meet: a schema the SDK refuses, a scope the door refuses, a transaction that does not commit, a tool that answers for the wrong company |
| **Cross-tenant suite** | `tests/tenancy/` | the same, aimed at one question: can company A reach company B's data by any route? | A leak between companies, which fails the product outright. It runs as a CI step of its own, so the CI page shows it by name |
| **Screens** | `widgets/*.test.ts(x)` | each screen drawn from a tool's answer, as markup | What a person would read: a quantity, a status, a note shown as quoted text, a button that is there only for a manager |
| **Live checks of a deployed server (on staging)** | `scripts/smoke.ts`, `npm run check:isolation`, `npm run check:burst`, `npm run evals` | the deployed staging server, over the internet | That the deploy itself worked; that two real companies stay apart with the real database and Durable Objects; that changes which arrive together are counted exactly and written once; and that a model picks the right tool, arguments and screen from the descriptions. CI runs all four after every deploy to staging, and production waits for them |
| **Manual pass (by hand)** | `evals/manual-pass.md`, `CLIENT-TEST-PLAN.md` | the same 27 requests, and the plan's steps, typed into claude.ai, Claude Desktop and ChatGPT | What each app really does: its own system prompt, how it shows a screen, how it asks before a change |

Two more checks support these. `test/tool-selection.test.ts` checks in CI that the 27 eval cases still fit the server: every screen and every stock and purchasing tool has a case, and every argument is one the tool takes. And a **check in a real browser** was run by hand against the built screens page: headless Chrome, a stand-in host made with the MCP Apps package's own `AppBridge`, and a frame that allows scripts and nothing else. It passed 50 of 50 on 2026-12-04, light and dark, with real answers captured from the test server. Its scripts are not in this repo, so it is not in CI.

None of the automated tests can prove the screens look right to a person, or that a model will keep choosing well tomorrow. The manual pass and the next eval run are for that.

## What is tested where

| Part of the server | Tests |
|---|---|
| Looking at stock: `list_stock`, `get_product`, `list_stock_movements` | `stock`, `stock-tools`, `movements`, `cursor`, `periods` |
| Recording what happened: `record_stock_movement`, `record_stock_count`, `receive_delivery` | `movements`, `movement-tools`, `deliveries` |
| Low-stock alerts (release 1.1.0): the alert recorded with a stock change, `list_stock_alerts`, the event `stock.low` (`events/list`, `events/poll`), the email to the managers and the setting that turns it on | `alerts`, `events`, `alert-email`, `tenancy/alerts` |
| The catalogue: `list_suppliers`, `save_supplier`, `save_product` | `suppliers`, `catalogue`, `purchasing-tools` |
| Purchase orders: `create_purchase_order`, `list_purchase_orders`, `get_purchase_order`, `approve_purchase_order`, `cancel_purchase_order`, `open_reorder_form` | `purchase-orders`, `purchasing-tools`, `widgets/reorder`, `tenancy/screens` |
| Orders that count together against the approval limit (release 1.2.0): one person's orders to one supplier from one day, by the day an order is dated and the day it was recorded; what the answer, the draft and the manager's question say about it | `purchase-orders` ("orders that count together"), `purchasing-tools`, `po-draft`, `settings`, `widgets/reorder`, `tenancy/cross-tenant` (one person in two companies), `data-matrix` (without row-level security) |
| The draft (the Durable Object): `add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft` | `po-draft`, `user-state`, `tenancy/user-state` |
| Know-how: the weekly review skill, `get_company_playbook`, `update_company_playbook` | `skills`, `playbook`, `tenancy/skills` |
| The company: settings, people, `list_my_companies` | `settings`, `roles`, `isolation`, `tenancy/company-life` |
| The screens and the dashboard: `show_dashboard`, five pages | `dashboard`, `widgets`, `widget-logic`, every file in `widgets/`, `tenancy/screens` |
| Sign-in and the door: tokens, scopes, sign-in pages, passwords | `auth`, `token`, `scopes`, `sign-in-pages`, `password` |
| Per-person and per-company isolation | `isolation`, `data-matrix`, all of `tests/tenancy/` |
| Hardening: confirmations, the audit log, injection, secrets, limits | `confirmations`, `audit`, `injection`, `secrets`, `hardening`, `call-limit`, `write-limit`, `tenancy/security` |
| The database: one transaction per call, rights, row-level security | `for-tenant`, `failures`, `data-matrix`, `tenancy/tenant-helpers` |
| Observability: the log line of every tool, the lines for calls the MCP SDK answers by itself, the spans | `observability`, `unrun-calls` |
| Plans and billing: the plan check on every call, the month's units, `get_my_plan`, `upgrade_plan`, Stripe's webhook, the checkout page | `billing`, `tenancy/billing` |
| Staging and production: two environments that share nothing | `environments`, `release` |
| Choosing the right tool | `tool-selection` (the cases fit the server), `npm run evals`, the manual pass |
| The documents: every tool and screen is in the client test plan | `client-test-plan` |

Every tool is also called by three tests that go through all of them at once, so a new tool cannot be left out: the cross-tenant suite (`tenancy/cross-tenant`, which also checks that the list in `test/every-tool.ts` names exactly the server's tools), the log test (`observability`) and the data matrix (`data-matrix`). [SECURITY.md](SECURITY.md) names the test for each risk of the threat model.

## How to run them

```bash
npm test                                   # everything automated, as CI runs it
npx vitest run tests/tenancy               # only the cross-tenant suite
npx vitest run test/deliveries.test.ts     # one file
npm run check:architecture                 # the six rules of ARCHITECTURE.md
npm run typecheck                          # the Worker's types and the screens'
npm run check:bundle                       # bundle both environments as a deploy would, without deploying
npm run db:check-roles                     # the server user's rights and row-level security, on the database in .env
node scripts/smoke.ts --env=staging        # does the server answer, and ask for a token
npm run check:isolation -- --env=staging   # the live cross-company check
npm run check:burst -- --env=staging       # 24 changes at once: the limit is exact, and nothing is written twice
npm run evals -- --dry-run                 # the eval's sign-in and tool check, without asking a model
npm run evals -- --env=staging             # the 27 cases through the Claude API (costs a little; see scripts/evals.ts)
npm run evals -- --env=staging --via=claude-code   # the same through Claude Code on your Claude login: no API credits
```

The live checks need the environment deployed and its two test people: `npm run evals:user -- --env=staging`, then again with `--rival`, then the seed commands they print. The eval needs an Anthropic API key with credits in `.dev.vars`, or `--via=claude-code`, which runs the same cases through Claude Code's print mode on your own Claude login. That is not the Claude API's MCP connector, and its results say so. Either way the table goes to `evals/results/`.

What to know about the automated run:

- **Every case runs as the eval user, a manager of the eval company.** A case's persona (a manager or one of the staff) is the voice its request is written in, not a separate account.
- **The cases run in order, and build on each other:** the delivery, the draft, and the order that is approved and then cancelled.
- **The tools run for real** in the eval company: each run records movements and orders. That is what the eval company is for. Tools that ask first change nothing unless the model confirms by itself, which fails the whole run.
- **A run gives the same answer however often it ran before.** Seven cases would otherwise find what an earlier run left, and a model that looks first would rightly do nothing: a delivery already recorded, a lead time already changed, a rule already added, a shelf emptied by the runs before, an order already made, the low-stock emails already on, an approval limit that is already what the case asks for. So before each of them the runner, as the eval user and through the server's own tools, puts the company right: it makes a new order for the delivery to arrive on (and approves it, as the company's manager, when the day's other orders to that supplier make it wait), sets the lead time back, sets the approval limit back to the sample's, takes the rule out, puts in the tins the case takes out, cancels the same order an earlier run made, and no other, and turns the low-stock emails off (`before` in `evals/tool-selection.json`). None of that is part of a grade, and the results say what was done. The orders and movements of each run stay; the seed command's `--reset` clears them when the company should look like the sample again.
- **No email is sent by a test, or by the eval.** In the tests, `test/setup.ts` puts `test/emails.ts` in the place of the one file that touches the email binding: every message the server would have sent is kept there and read by the test, and everything else (who the managers are, what the email says, what is written on the alert) is the real code. The server sends an email after the tool has answered, so a test that expects one waits for it. On a deployed server, the test people have `example.com` addresses, which the server never mails.
- **The model gets the server's tools, not its skills.** So the weekly-review case checks the fallback for a chat app that has no Skills: the model must reach `get_company_playbook`, which hands it the review's steps and the company's rules.
- **The plan check is off in most test files**, as the call limit is: every test company starts on Free, and many files make more calls than its 300 units. `test/plan-check.ts` says how; the billing tests turn it on.
- **The test database has one connection.** Calls that arrive together are tested in the Durable Object (which is real) and by checking that each write takes the company's lock first. How the lock holds with many real connections is what `npm run check:burst` checks, on a deployed server. For orders that count together it was checked by hand for release 1.2.0, with four orders sent at the same moment to a real database: exactly one went through (`NOTES.md`, "How it was checked"). That check's script is not in this repo.
- **The results are committed**, and the `.json` keeps the arguments of every call. So run the evals only against a company with made-up data, never a client's real one.
