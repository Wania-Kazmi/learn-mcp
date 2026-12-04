# Testing: the plan (steps 17 to 20)

What this server has, which tests prove each part works, and what each kind of test catches that the others cannot. Everything here runs with `npm test` and in CI on every push (`.github/workflows/step-20-ci.yml`), except the two kinds marked **by hand**.

## Five kinds of test

| Kind | Where | What it runs | What it catches that the others cannot |
|---|---|---|---|
| **Unit** | `test/cursor`, `csv`, `periods`, `policy-text`, `token`, `password`, `embeddings`, `widget-logic`, `failures`, `unrun-calls`, the grader in `tool-selection.test.ts` | one function on its own, with many inputs, no server | Logic with many cases, quickly: an off-by-one in a date range, a CSV quote, a cursor that can be forged, a number shown wrongly on a screen |
| **Integration over MCP** | the rest of `test/` | the real Worker in the Workers runtime, called over `/mcp` with a real token, real SQL on a real Postgres with row-level security, the real Durable Object, queue consumer and Workflow | What only shows when the parts meet: a schema the SDK refuses, a scope the door refuses, a transaction that does not commit, a tool that answers for the wrong company, a background job that loses its company |
| **Cross-tenant suite** | `tests/tenancy/` | the same, aimed at one question: can company A reach company B's data by any route? | A leak between companies, which fails a step outright. It runs as a CI step of its own, so the CI page shows it by name |
| **Eval, automated (by hand)** | `evals/tool-selection.json`, `npm run evals`; and the dashboard's `evals/dashboard.json`, `npm run evals -- --set=dashboard` (step 19) | 33 requests, and 20 for the dashboard, sent to a model through the Claude API, with the deployed server attached | Whether the model picks the right tool, arguments and screen from the descriptions. A tool can pass every test above and still never be chosen, because its description no longer says what it is for |
| **Live checks of a deployed server (step 18)** | `scripts/smoke.ts`, `npm run check:isolation` | the deployed server, over the internet (in step 19, production: it has no staging) | That the deploy itself worked (it answers, it asks for a token), and that two real companies stay apart with the real databases, cache and Durable Objects. Run right after every release (see RELEASES.md) |
| **Eval, manual pass (by hand)** | `evals/manual-pass.md`, and `evals/dashboard-manual.md` (step 19) | the same requests typed into claude.ai, Claude Desktop and ChatGPT | What each app really does: its own system prompt, how it shows a screen, how it asks before a change |

Two more checks support these: `test/tool-selection.test.ts` checks in CI that the 33 eval cases still fit the server (every tool has a case, every screen and argument is right), and `npm run eval:retrieval` measures search by meaning against its own question set (step 8). After each deploy there is also a **live check** against the deployed server, recorded in `NOTES.md`: it is the only one that meets Cloudflare's real limits (CPU time, rate limits, Hyperdrive, Workers KV taking up to a minute to show a change).

None of the automated tests can prove the screens look right to a person, or that a model will keep choosing well tomorrow. The manual pass and the next eval run are for that.

## What is tested where

| Part of the server | Tests |
|---|---|
| Orders and sales: `list_orders`, `get_order`, `get_sales_summary`, `describe_schema`, `answer_business_question` | `orders`, `get-order`, `sales`, `edge-cases`, `database` |
| Recording orders: `create_order`, `open_order_form` | `create-order`, `widgets`, `isolation` |
| Drafts (the Durable Object, step 11): `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | `drafts`, `user-state`, `tenancy/user-state` |
| Search by meaning (step 8): `search_sales_policy`, `find_products`, `add_policy_document` | `search`, `retrieval`, `embeddings`, `tenancy/search`, and `npm run eval:retrieval` |
| The company: settings, playbook, members, `list_my_companies` | `settings`, `playbook`, `roles`, `sales`, `isolation`, `tenancy/company-life` |
| Imports (the queue, step 12): `bulk_import_orders`, `get_import_status` | `imports`, `csv`, `tenancy/imports` |
| Reports (the Workflow and Tasks, steps 13 and 14): `start_sales_report`, `generate_sales_report`, `get_report_status`, `approve_report` | `sales-reports`, `report-tasks`, `tenancy/sales-reports`, `tenancy/report-tasks` |
| Events (step 15): `list_recent_events` and the Events methods | `events`, `tenancy/events` |
| Resources: the screens (step 9) and the skill pages (step 10) | `widgets`, `widget-logic`, `skills`, `tenancy/screens`, `tenancy/skills`. The server has no MCP prompts: its reusable procedures are skills (step 10) |
| Sign-in and the door: tokens, scopes, sign-in pages, passwords | `auth`, `token`, `scopes`, `sign-in-pages`, `password` |
| Per-person and per-company isolation | `isolation`, `data-matrix`, all of `tests/tenancy/` |
| Hardening (step 16): confirmations, the audit log, injection, secrets, limits | `confirmations`, `audit`, `injection`, `secrets`, `hardening`, `call-limit`, `write-limit`, `tenancy/security` |
| The database: migrations, normal forms, row-level security, one transaction per call | `database`, `for-tenant`, `failures`, `tenancy/databases`, `tenancy/tenant-helpers` |
| Observability (step 17): the log line of every tool, the lines for calls the MCP SDK answers by itself, the spans, the config | `observability`, `unrun-calls` |
| The dashboard (step 19): `show_dashboard`, its views, the period before, the forecast, the approved parts | `dashboard`, `periods`, `forecast`, `widget-logic`, `widgets/dashboard`, `widgets/screens` (the four older screens, rebuilt from the parts with the same markup), `tenancy/dashboard`, `dashboard-evals` |
| Plans and billing (step 20): the plan check on every call, the month's units in the company's own Durable Object, `get_my_plan` and its screen, `upgrade_plan` (URL-mode elicitation and the plain link), the cost question of reports and imports, Stripe's webhook and its signature, the checkout page, a cancellation stopping queued work, the narrow lookups | `billing` (the attacks of the step: a member's upgrade, an event sent twice, an older event after a newer one, twenty calls at once, a cancellation while an import or a report is queued, a payment that settles later or fails, a company that pays already sent to Stripe's customer portal), `tenancy/billing` (a session recorded for one company cannot change another's, even when its metadata names it; each company's units are its own), `widgets/my-plan`, `data-matrix` (every billing statement, and the two narrow lookups) |
| Choosing the right tool | `tool-selection` and `dashboard-evals` (the cases fit the server), `npm run evals` (with `--set=dashboard`), the manual passes |

Every tool is also called by three tests that go through all of them at once, so a new tool cannot be left out: the cross-tenant suite (`tenancy/cross-tenant`, which also checks that the list in `test/every-tool.ts` names exactly the server's tools), the log test (`observability`) and the eval-set check (`tool-selection`).

## How to run them

```bash
npm test                                  # everything automated, as CI runs it
npx vitest run tests/tenancy              # only the cross-tenant suite
npx vitest run test/drafts.test.ts        # one file
npm run eval:retrieval                    # the search question set
npm run evals -- --dry-run                # the eval's sign-in and tool check, without the Claude API
npm run evals -- --env=production         # the 33 cases through the Claude API, against this step's server (costs a little; see scripts/evals.ts)
npm run evals -- --env=production --via=claude-code   # the same through Claude Code on your Claude login: no API credits needed
npm run check:isolation -- --env=production  # the live cross-company check against this step's server
node scripts/smoke.ts --env=production    # does the server answer, and ask for a token
```

`npm run evals` needs the step deployed, an eval user on it (`npm run evals:user`, then the two seed commands it prints) and an Anthropic API key with credits in `.dev.vars` (see `.dev.vars.example`). Without credits, `--via=claude-code` runs the same cases through Claude Code's print mode (`claude -p`) on your own Claude login: it counts against your plan's usage instead. It is not the Claude API's MCP connector the README names, and its results say so: Claude Code runs with its own effort, while the eval's system prompt replaces its own, and the server is its only tool. Either way the table goes to `evals/results/`. Run it before a release, and after changing any tool's name, description or input schema.

What to know about the automated run:

- **Every case runs as the eval user, the admin of the eval company.** A case's persona (a sales manager or a salesperson) is the voice its request is written in, not a separate account.
- **The eval company is on Team** (step 20), given by its operator with `npm run plan -- set <company id> team`: one run of both sets uses about as many units as Free has in a month, and reports and imports need a paid plan. The upgrade case asks for Pro, which the company has beaten already, so it pays nothing.
- **The plan check is off in most test files** (step 20), as the call limit is: every test company starts on Free, and many files make more calls than its 300 units, and start reports and imports. `test/plan-check.ts` says how; the billing tests turn it on.
- **The tools run for real** in the eval company: each run records orders, submits a draft, and starts reports that end up waiting for approval. That is what the eval company is for. Tools that ask first change nothing unless the model confirms by itself, which fails the case.
- **The results are committed**, and the `.json` keeps the arguments of every call and, for a failed case, the start of the model's answer (email addresses hidden). So run the evals only against a company with made-up data, never a client's real one.
- **One app, one person.** `npm run evals:user` registers the app the evals connect as once (`EVAL_CLIENT_ID`), and each run signs in again for a new access token before the old one runs out (tokens last 10 minutes).
- **A case can find what an earlier run left** (step 19). The first run on a new eval company saves "add a sales target"'s target, since a company's first playbook replaces nothing and so asks nothing; a later run would find it there, and the model would rightly add nothing. So that case has a `before`: the runner first takes the target out of the playbook, through the server, as the eval user would, confirming the replacement itself with the two calls of step 16. It is never part of a grade, and the results say when it was needed.
- **A case Claude Code began unconnected is started again** (step 19). Claude Code sometimes begins before its link to the server is up ("pending"): the model has no tools and calls nothing, so the case was never graded. The runner starts it again, up to three times. A case the model answered is never started again.
- **Scripts run as Node runs them** (step 19). Node strips the types of `scripts/*.ts` and runs them as they are, so it cannot run TypeScript that has to be rewritten, such as a constructor parameter property. `erasableSyntaxOnly` in `tsconfig.json` makes the type check refuse that, instead of the script failing when it is run.
