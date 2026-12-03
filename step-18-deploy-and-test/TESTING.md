# Testing: the plan (steps 17 and 18)

What this server has, which tests prove each part works, and what each kind of test catches that the others cannot. Everything here runs with `npm test` and in CI on every push (`.github/workflows/step-18-ci.yml`), except the two kinds marked **by hand**.

## Five kinds of test

| Kind | Where | What it runs | What it catches that the others cannot |
|---|---|---|---|
| **Unit** | `test/cursor`, `csv`, `periods`, `policy-text`, `token`, `password`, `embeddings`, `widget-logic`, `failures`, `unrun-calls`, the grader in `tool-selection.test.ts` | one function on its own, with many inputs, no server | Logic with many cases, quickly: an off-by-one in a date range, a CSV quote, a cursor that can be forged, a number shown wrongly on a screen |
| **Integration over MCP** | the rest of `test/` | the real Worker in the Workers runtime, called over `/mcp` with a real token, real SQL on a real Postgres with row-level security, the real Durable Object, queue consumer and Workflow | What only shows when the parts meet: a schema the SDK refuses, a scope the door refuses, a transaction that does not commit, a tool that answers for the wrong company, a background job that loses its company |
| **Cross-tenant suite** | `tests/tenancy/` | the same, aimed at one question: can company A reach company B's data by any route? | A leak between companies, which fails a step outright. It runs as a CI step of its own, so the CI page shows it by name |
| **Eval, automated (by hand)** | `evals/tool-selection.json`, `npm run evals` | 30 requests sent to a model through the Claude API, with the deployed server attached | Whether the model picks the right tool, arguments and screen from the descriptions. A tool can pass every test above and still never be chosen, because its description no longer says what it is for |
| **Live checks of a deployed environment (step 18)** | `scripts/smoke.ts`, `npm run check:isolation` | the deployed staging or production server, over the internet | That the deploy itself worked (it answers, it asks for a token), and that two real companies stay apart with the real databases, cache and Durable Objects. CI runs both against staging before every production release |
| **Eval, manual pass (by hand)** | `evals/manual-pass.md` | the same 30 requests typed into claude.ai, Claude Desktop and ChatGPT | What each app really does: its own system prompt, how it shows a screen, how it asks before a change |

Two more checks support these: `test/tool-selection.test.ts` checks in CI that the 30 eval cases still fit the server (every tool has a case, every screen and argument is right), and `npm run eval:retrieval` measures search by meaning against its own question set (step 8). After each deploy there is also a **live check** against the deployed server, recorded in `NOTES.md`: it is the only one that meets Cloudflare's real limits (CPU time, rate limits, Hyperdrive, Workers KV taking up to a minute to show a change).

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
| Choosing the right tool | `tool-selection` (the cases fit the server), `npm run evals`, the manual pass |

Every tool is also called by three tests that go through all of them at once, so a new tool cannot be left out: the cross-tenant suite (`tenancy/cross-tenant`, which also checks that the list in `test/every-tool.ts` names exactly the server's tools), the log test (`observability`) and the eval-set check (`tool-selection`).

## How to run them

```bash
npm test                                  # everything automated, as CI runs it
npx vitest run tests/tenancy              # only the cross-tenant suite
npx vitest run test/drafts.test.ts        # one file
npm run eval:retrieval                    # the search question set
npm run evals -- --dry-run                # the eval's sign-in and tool check, without the Claude API
npm run evals -- --env=staging            # the 30 cases through the Claude API, against staging (costs a little; see scripts/evals.ts)
npm run evals -- --env=staging --via=claude-code   # the same through Claude Code on your Claude login: no API credits needed
npm run check:isolation -- --env=staging  # the live cross-company check against staging (step 18)
node scripts/smoke.ts --env=staging       # does staging answer, and ask for a token
```

`npm run evals` needs the step deployed, an eval user on it (`npm run evals:user`, then the two seed commands it prints) and an Anthropic API key with credits in `.dev.vars` (see `.dev.vars.example`). Without credits, `--via=claude-code` runs the same cases through Claude Code's print mode (`claude -p`) on your own Claude login: it counts against your plan's usage instead. It is not the Claude API's MCP connector the README names, and its results say so: Claude Code runs with its own effort, while the eval's system prompt replaces its own, and the server is its only tool. Either way the table goes to `evals/results/`. Run it before a release, and after changing any tool's name, description or input schema.

What to know about the automated run:

- **Every case runs as the eval user, the admin of the eval company.** A case's persona (a sales manager or a salesperson) is the voice its request is written in, not a separate account.
- **The tools run for real** in the eval company: each run records orders, submits a draft, and starts reports that end up waiting for approval. That is what a staging company is for. Tools that ask first change nothing unless the model confirms by itself, which fails the case.
- **The results are committed**, and the `.json` keeps the arguments of every call and, for a failed case, the start of the model's answer (email addresses hidden). So run the evals only against a company with made-up data, never a client's real one.
- **One app, one person.** `npm run evals:user` registers the app the evals connect as once (`EVAL_CLIENT_ID`), and each run signs in again for a new access token before the old one runs out (tokens last 10 minutes).
