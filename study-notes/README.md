# My MCP Study Notes

Claude helped me write much of this bootcamp's code. These notes record how I then studied every step from my own code, one idea at a time, so that I can explain each decision and build an MCP server on my own. In each lesson I answered a question about the code, and when something didn't make sense I asked until it did. The notes keep what I learned, the questions I asked, and the practice I did.

Each step's notes have the same parts:

- **🎓 What I learned:** what I can now explain, and the questions I asked along the way.
- **Lessons:** the concepts, with the exact lines in my code.
- **Decision cards:** each architectural choice, with its problem, options, choice, who decided, why, and trade-off.
- **Self-check questions:** answers hidden, for revision.

## My own work

Claude wrote much of the code, to plans I approved. This is what I did myself:

- **Studied all 21 steps from my own code,** lesson by lesson, and wrote the reflection of every step in my own words.
- **Made the decisions.** Some examples: the rule for step 19 (a question may be answered in words, a request to see something gets a screen), the billing plan for step 20, and in step 21 counting one person's orders to one supplier on one day together, and sending no email until I have a domain.
- **Worked with a real client.** I interviewed my classmate Zohan on 4 December 2026 and ran the demo with him on 5 December, where he tried his five acceptance tests himself (`step-21-capstone-mcp-app/CLIENT.md`). Four passed and one failed, and I recorded both.
- **Tested in Claude and ChatGPT by hand.** I connected each server in both apps and took the screenshots for steps 8 to 21. I ran step 17's 30 cases in ChatGPT, cases 1 to 18 of step 21's manual pass in claude.ai, the test purchase in step 20 with Stripe's test card, and the usage limit as a second test person in ChatGPT.
- **Kept the accounts and secrets in my own hands.** I made the Cloudflare, Neon and Stripe (test mode) accounts, typed in every secret myself and ran the deploys.
- **Reviewed and committed everything myself,** with my own git commands.

What Claude did besides the code: it typed the long manual passes into claude.ai through the browser (step 17's cases 16 to 30, and steps 18 to 21), checked each call against the audit log, and the tables say so. Where a case failed, the table says fail.

## Progress

| Step | Notes | What I can now do |
| --- | --- | --- |
| 1 | [Hello World](step-01-hello-world.md) | Explain what an MCP server is, build a tool (name, description, schema, reply, errors, annotations), explain why the server is stateless, and deploy it |
| 2 | [Designing Good Tools](step-02-tool-design.md) | Store data in Workers KV, keep storage in one file, write descriptions and input rules the model uses well, page results, and handle failures safely |
| 3 | [Resources and Prompts](step-03-resources-and-prompts.md) | Explain tools, resources and prompts and who chooses each, give data an address, announce changes to clients, and choose the right one for a new feature and a real client |
| 4 | [Sign-in, Companies and Roles](step-04-auth.md) | Explain authentication vs authorization, access tokens and how each call is checked, the OAuth sign-in flow with PKCE, KV vs D1, and how the company and role keep each user's notes private |
| 5 | [Relational Databases with Neon](step-05-relational-databases.md) | Explain tables and keys, the three spreadsheet problems, 1NF to 3NF, why the model never writes SQL, and why the Worker's database user only reads |
| 6 | [Neon in Production](step-06-neon-production.md) | Explain row-level security, how the database decides from the company note, shared connections through Hyperdrive, why the note is wiped after every transaction, all-or-nothing saving, honest replies, cursor paging, and how the data matrix proves isolation |
| 7 | [Multi-Tenancy](step-07-multi-tenancy.md) | Explain the three ways to keep companies apart, the tenant context and router, migrations on every database, settings with a KV copy that never decides, removal on the next call, and the envelope that carries no role |
| 8 | [Search by Meaning with pgvector](step-08-semantic-search-pgvector.md) | Explain search by meaning vs words, embeddings and the same-model rule, pgvector in the same tables under row-level security, citing document and line, abstaining below a measured threshold, hybrid product search, and the question set in CI |
| 9 | [Generative UI with MCP Apps](step-09-generative-ui-mcp-apps.md) | Explain how a tool gets a screen (`ui://` page and `resourceUri`), why the page is an empty shell and still private, the one self-contained bundle, the shared contract, and why the order form never records by itself |
| 10 | [Skills over MCP](step-10-skills-over-mcp.md) | Explain what a skill is and progressive disclosure, why a shared skill holds no data, the per-company playbook with quoted lines and `expected_version`, private caching, and the tool fallback for apps without skills |
| 11 | [Per-user State with Durable Objects](step-11-durable-objects.md) | Explain what a Durable Object is and where state belongs, naming each object from verified ids, one draft becoming one order through a key, the exact per-person limit, and the alarm that cleans up |
| 12 | [Background Imports with Queues](step-12-queues.md) | Explain why a queue, what a message carries and the Free plan's per-run budget, saving each row once under at-least-once delivery, bad rows and retries and the dead-letter queue, and checking the person's role again before every row |
| 13 | [Durable Jobs with Cloudflare Workflows](step-13-cloudflare-workflows.md) | Explain when to use a Workflow instead of a queue, saved steps and retries, steps that only move a report forward, waiting for approval and checking rights again before publishing, and why the report is kept in Neon |
| 14 | [Long-running Work with Tasks](step-14-tasks.md) | Explain the standard Tasks ticket vs our own status tool, a task as a Workflow run, asking first with `input_required`, who may check, answer and cancel, and what happens when a person is removed while their task waits |
| 15 | [Events](step-15-events.md) | Explain events vs tools, the per-company event log, polling with a sealed cursor, webhooks with a challenge and signature, who may subscribe, and why an event is no permission to act |
| 16 | [Security Hardening](step-16-security-hardening.md) | Explain a threat model (what's protected, who attacks, the ways in, ranked risks, each with a fix and a test), scopes vs roles, confirmations by a typed word with a sealed, once-only state, prompt injection through data and keeping a note inside its quotes, an add-only audit log, a weighted call limit, closed doors for batches and huge bodies, and why tests must state their own numbers |
| 17 | [Testing, Evals and Observability](step-17-testing-and-observability.md) | Explain the five kinds of test and what each catches, one log line per tool call with ids only, the log line vs the audit log, traces and my own spans, the 30-case eval and its four checks, the architecture rules and their check, and the order of CI |
| 18 | [Deploying and Testing Across Clients](step-18-deploy-and-test.md) | Explain three environments that share nothing, why every script names its environment, the path from a push to production with a person's approval, release numbers, gradual releases and rollbacks, the live cross-company check with its control, and the cross-client test plan |
| 19 | [Generative UI: an Intent-Driven Sales Dashboard](step-19-generative-ui-dashboard.md) | Explain approved-parts generative UI (the model chooses, the server fills), `show_dashboard` and its catalog of views, the period before and the forecast, my words-or-screen rule and the dashboard evals, what keeps the screen safe and companies apart, and when a fixed screen or words are better |
| 20 | [Billing and Distribution](step-20-billing-and-distribution.md) | Explain plans and units, the plan check on every call with units counted in a Durable Object, paying only on Stripe's page with a link that isn't a pass, the signed webhook that finds the company from the server's own record and acts on each event once, the billing attack tests, and listing in Claude's and ChatGPT's directories |
| 21 | [Capstone: Stockroom Inventory](step-21-capstone-mcp-app.md) | Explain the capstone's core and my justified extras, what I left out and the fallbacks, stock data that can't go wrong (nothing derived stored, nothing deleted, one lock per company), what asks first, how the product was checked, and how the client's interview and acceptance tests can change the design |

## These notes and the exam (steps 22 to 24)

Steps 22 to 24 prepare for the CCDV-F exam. They are optional for the hackathon, which judges steps 1 to 21, so I will do them after I submit. On 6 December 2026 these notes were compared with the exam's eight domains (`docs/ccdv-f-skills-map.md`). They cover about half of the exam by weight.

| Domain | Weight | What these notes give me |
| --- | --- | --- |
| 8. Tools and MCP | 10% | Strong: steps 1 to 4, 10 and 20 |
| 7. Security and Safety | 8% | Strong: row-level security in 16 of the 21 files, plus injection, least privilege and secrets |
| 4. Eval, Testing, and Debugging | 10% | Good: evals in steps 8, 17 and 21, traces in step 17 |
| 6. Prompt and Context Engineering | 15% | Partly: grounding and citing (step 8) is strong; structured output and context management are thin |
| 2. Applications and Integration | 20% | Partly: CI, environments and retries are here; the Messages API is not |
| 3. Claude Code | 8% | Partly: I practised it in every step, but plugins, hooks and handovers are thin |
| 1. Agents and Workflows | 17% | Almost nothing: the Agent SDK, hooks and agent patterns are in the book, not in this bootcamp |
| 5. Model Selection and Optimization | 12% | Almost nothing: tokens, model tiers and model cost are in the book |

How I will use them: every step from 1 to 21 ends with ten practice questions, which step 22 has me answer without AI and without opening the answers. The **Self-check questions** and **Decision cards** in each file are my revision for those. For domains 1 and 5, and the gaps in 2, 3 and 6, I will study the book lessons that step 22's README links.

## Study log

| Date | Step | Covered | Practice I did |
| --- | --- | --- | --- |
| 1–2 Dec 2026 | 1 | 9 lessons, decision cards 1–2 | Traced a tool call from description to reply; worked out which gate stops each input; wrote the JSON request Claude sends; explained the shared-server failure from a timeline; practised my defence answer on statelessness |
| 2 Dec 2026 | 2 | 8 lessons, decision cards 3–4 | Worked out newest-first ids by hand; drafted a description for a new `count_notes` tool; found four of the nine mistakes in the deliberately bad tool on my own; reasoned about safe retries and why tests fake failures |
| 2 Dec 2026 | 3 | 6 lessons, decision card 5 | Matched features to who chooses them; explained why two doors share one formatting function; traced how the model carries out a prompt and where its tag goes; classified three new features as tool, resource or prompt; chose a tool-first design for a ChatGPT-only client; checked a claim about ChatGPT against my own screenshot and OpenAI's documentation, and made it precise |
| 2–3 Dec 2026 | 4 | All of Step 4, decision cards 6–8 | Sorted sign-in situations into authentication and authorization; traced what my server answers to a call without a token; worked out why a stolen sign-in code is useless (PKCE); routed visitors through the front door; compared KV and D1 and chose the right store for settings and for members; traced what happens when a token expires; prepared my tenant-isolation chain for the Step 4 defence |
| 3 Dec 2026 | 5 | 8 lessons, decision cards 9–12 | Explained why KV cannot answer a business question; predicted the database's refusals (a missing customer, another company's customer, a `DELETE` from a read-only user); split a two-product cell for 1NF; used the "change one part of the key" test to place facts for 2NF; worked out that a customer's move changes one row after 3NF; calculated revenue from the price actually paid; showed which gate stops SQL from the model; argued the trade-off of fixed questions |
| 3 Dec 2026 | 6 | 10 lessons, decision cards 13–16, my reflection | Explained how the database decides from the company note; traced a leak through a shared connection; worked out what the `true` in `set_config` protects; predicted a rollback when one line of an order fails; decided what Claude must check before retrying an unconfirmed save; showed that a borrowed cursor pages only through the caller's own orders; explained why the rival's quantities are a thousand times bigger |
| 3–4 Dec 2026 | 7 | 8 lessons, decision cards 17–20, my reflection | Chose the right way to keep a retailer and small distributors apart; traced where the tier comes from; explained why no tool can move a company; predicted what breaks when a migration skips a database; decided a large sale from the database, not the copy; traced a removed member's refused call; explained why the envelope carries no role |
| 4 Dec 2026 | 8 | 8 lessons, decision cards 21–24, my reflection | Chose search by meaning for a question with no shared words; explained why mixing two models gives a confident wrong answer; named the two locks that keep a search inside one company; saw that citations make search measurable; predicted an abstain at 0.41; explained why a pack size must match exactly; predicted which score a lower threshold would break |
| 4 Dec 2026 | 9 | 6 lessons, decision cards 25–28, my reflection | Traced a request to its screen; explained why one shared page still shows only one company's data; explained why everything is packed into one page; predicted what a screen shows when the shape doesn't match; explained why a lost answer must be checked before recording again |
| 4 Dec 2026 | 10 | 5 lessons, decision cards 29–32, my reflection | Explained who loads a skill and when; why one shared skill can't leak data; what happens when two admins save at once; why a public cache would leak a playbook |
| 4 Dec 2026 | 11 | 5 lessons, decision cards 33–36, my reflection | Explained why a draft can't live in KV; traced a person's two drafts in two companies; explained how a second press after a lost answer finds the first order; explained why Cloudflare's built-in limiter isn't exact enough |
| 4 Dec 2026 | 12 | 6 lessons, decision cards 37–40, my reflection | Explained why an import answers at once; worked out why a 50-row message breaks the Free plan's budget but passed locally; traced a message delivered twice; traced one bad row among 300; traced a removed admin's import being refused |
| 4 Dec 2026 | 13 | 5 lessons, decision cards 41–45, my reflection | Explained why the report is a Workflow, not a queue; worked out which months are read again after a crash; explained why publishing twice is safe; traced a demoted approver's report being refused |
| 4 Dec 2026 | 14 | 5 lessons, decision cards 46–49, my reflection | Compared our own status tool with the standard `tasks/get`; traced where a task's progress comes from; traced a colleague trying to answer for the asker; worked out who may cancel a report |
| 4 Dec 2026 | 15 | 5 lessons, decision cards 50–53, my reflection | Compared a tool with an event; explained per-company line numbers; explained the webhook challenge; traced a member of another company trying to subscribe |
| 4 Dec 2026 | 16 | 6 lessons, decision cards 54–58, my reflection | Explained why each risk needs a test, not only a fix; traced a member's app with admin scope being refused by the role; explained why the two-call yes is weaker than a form; traced a confirmation moved to another email; showed how a note breaks out of plain quotes; explained why the audit log is add-only; traced a batch sneaking a second call past the door; explained why a planted limit of 1,200 passed a test that read the code |
| 4 Dec 2026 | 17 | 6 lessons, decision cards 59–63, my reflection | Chose the eval for a description gone wrong; told the log line's reader from the audit log's; explained why KV needs no span of its own; failed an eval case where the model says yes itself; explained why a rule and its code are committed apart; explained why the architecture check runs first |
| 4 Dec 2026 | 18 | 6 lessons, decision cards 64–68, my reflection | Explained why staging is never reset from production; traced a misread `--env` to production; explained why GitHub's protections come before the workflow; explained why a migration must only add; explained why the snapshot check needs a control; explained why one owner password for every branch is dangerous |
| 4 Dec 2026 | 19 | 6 lessons, decision cards 69–74, my reflection | Explained why the server fills every figure; why the dashboard uses one transaction; why 3 days are compared with 3 days; applied my words-or-screen rule to two requests; predicted how a name with markup is shown; explained why the order form stays fixed |
| 4–5 Dec 2026 | 20 | 6 lessons, decision cards 75–81, my reflection | Explained why Free leaves out imports and reports; why units are counted in a Durable Object; traced a copied upgrade link to its 403; traced a webhook whose label names another company; explained why an event sent twice is acted on once; explained why ChatGPT gets no upgrade offer but the same limits |
| 4–5 Dec 2026 | 21 | 6 lessons, decision cards 82–87, my reflection | Explained why I dropped the enterprise tier; why a draft lives in a Durable Object; traced two staff taking stock at once, with and without the lock; explained why a correction asks first; explained why missed planted bugs are good news; applied my own rule when the client's interview asked for alerts, and decided to skip WhatsApp and go with an alert |

## Decision cards so far

| # | Decision | Step |
| --- | --- | --- |
| 1 | A stateless server: a new `McpServer` per request | 1 |
| 2 | Cloudflare Workers and TypeScript | 1 |
| 3 | Workers KV for the notes | 2 |
| 4 | Four small tools, not one big one | 2 |
| 5 | Tools as the main door; resources and one prompt as extras | 3 |
| 6 | Better Auth inside the Worker | 4 |
| 7 | The role is read from the database on every call | 4 |
| 8 | The company comes only from the token | 4 |
| 9 | Neon Postgres for business data | 5 |
| 10 | 3NF plus one deliberate copy (`unit_price`) | 5 |
| 11 | The model never sends SQL: ten fixed questions | 5 |
| 12 | A read-only database user for the Worker | 5 |
| 13 | Two locks: row-level security and the filter in every query | 6 |
| 14 | The company is set for one transaction only | 6 |
| 15 | Hyperdrive with the query cache off, Worker beside the database | 6 |
| 16 | A write-limited database user | 6 |
| 17 | Shared tables for most, an own database for enterprise, no schema per company | 7 |
| 18 | One tenant router decides; tools never know | 7 |
| 19 | The same migrations on every database | 7 |
| 20 | One tenant context per request, helpers for every name, an envelope with no role | 7 |
| 21 | pgvector in the same Neon tables, under row-level security | 8 |
| 22 | One passage per rule, cited by document and line | 8 |
| 23 | Abstain below a measured threshold | 8 |
| 24 | A retrieval question set in CI | 8 |
| 25 | Fixed screens with the standard MCP Apps API only | 9 |
| 26 | One self-contained page for all three screens | 9 |
| 27 | One shared contract for each tool and its screen | 9 |
| 28 | Screens never save by themselves, and never read a lost answer as "nothing happened" | 9 |
| 29 | A shared skill for the procedure, with no company's data | 10 |
| 30 | A playbook skill per company, plus a tool for apps without skills | 10 |
| 31 | Admin lines are quoted data, never instructions; `expected_version` on updates | 10 |
| 32 | Every skills answer is private to the caller | 10 |
| 33 | A Durable Object for drafts and counts | 11 |
| 34 | Objects named from the verified company and person, in one place | 11 |
| 35 | A key on every draft, and one order per key | 11 |
| 36 | An exact per-person limit in the object | 11 |
| 37 | A queue for bulk imports, with an import id at once | 12 |
| 38 | Messages of 10 rows, one per run, at most two at once | 12 |
| 39 | Each row saved once: skip what's done, a key per row | 12 |
| 40 | The role checked again before every row; no role in the envelope | 12 |
| 41 | A Workflow for the year-end report | 13 |
| 42 | Twelve month steps, each added up by the database | 13 |
| 43 | Every step only moves a report forward | 13 |
| 44 | Both people's rights checked again before publishing | 13 |
| 45 | The report saved in Neon | 13 |
| 46 | The standard Tasks extension, with Step 13's tools as the fallback | 14 |
| 47 | A task id is the Workflow run's id | 14 |
| 48 | Ask first for more than 12 months; only the asker may answer | 14 |
| 49 | Cancel stops the run; 50 reports a company a day | 14 |
| 50 | Two small events, saved in the same transaction as the order | 15 |
| 51 | Polling with a sealed cursor, and signed webhooks through a queue; no push | 15 |
| 52 | Per-company line numbers; subscriptions in each person's own object | 15 |
| 53 | A removed member gets nothing more; `list_recent_events` as the fallback | 15 |
| 54 | Two guards: the app's scope and the person's role; 403 `insufficient_scope` at the door | 16 |
| 55 | Eight risky tools ask first by a typed word; form first, two calls otherwise; orders ask nothing | 16 |
| 56 | The confirmation sealed to company, person, app, tool and arguments; 5 minutes, once | 16 |
| 57 | An order note as the injection test case, marked as data and kept in its quotes | 16 |
| 58 | An add-only audit log, a weighted call limit, batches and huge bodies refused | 16 |
| 59 | Five kinds of test, mapped in `TESTING.md`; the cross-tenant suite as its own CI step | 17 |
| 60 | One JSON log line per tool call, ids only; the door writes the SDK-answered calls | 17 |
| 61 | Traces on for every request, own spans for Postgres, Workflow, Workers AI; no `recordException` | 17 |
| 62 | 30 eval cases with an asks-first check, run through Claude Code; a CI check of the set | 17 |
| 63 | Five architecture rules I decided, checked first in CI; a rule and its code never in one commit | 17 |
| 64 | Staging and production as two Workers that share nothing; staging never reset from parent | 18 |
| 65 | Every deploy and data script names its environment; queues routed by the end of their name | 18 |
| 66 | Tests, staging with its checks, a person's approval, then production; Neon migrations by hand | 18 |
| 67 | One release number, gradual releases, rollback in one command, migrations that only add | 18 |
| 68 | The live cross-company check by snapshot, with a control | 18 |
| 69 | An approved-parts screen: the model chooses views, the server fills, five known parts | 19 |
| 70 | One read-only `show_dashboard`: 1 to 4 views from a catalog of 13, in one transaction | 19 |
| 71 | The server does the maths: the period before like for like, a straight-line forecast called an estimate | 19 |
| 72 | My rule: a question may be answered in words; a request to see gets a screen | 19 |
| 73 | Fix the eval runner, not the server, when a miss isn't the release's | 19 |
| 74 | Production only, for the Free plan's 10 Hyperdrive configurations | 19 |
| 75 | Three plans in units per company per month; Free leaves out imports and reports | 20 |
| 76 | The plan check on every call: the plan from Neon now, units in the company's Durable Object | 20 |
| 77 | Paying only on Stripe's page; the link isn't a pass; a paying company goes to the portal | 20 |
| 78 | Only Stripe's signed webhook changes a plan, the company from the server's own record | 20 |
| 79 | Test mode only, and no upgrade offers in ChatGPT | 20 |
| 80 | A fourth Cloudflare account, for the Hyperdrive limit | 20 |
| 81 | Both a public listing and custom connectors | 20 |
| 82 | Stockroom Inventory for small shops; the enterprise tier and Workers KV dropped | 21 |
| 83 | Three extras: know-how, Durable Objects, self-serve plans, each justified | 21 |
| 84 | Left out queues, Workflows, search, Tasks, Events, SSO and listing; the Worker only answers requests | 21 |
| 85 | Nothing derived stored, nothing deleted, one lock per company, the cost copied from the product | 21 |
| 86 | What asks first: approvals, cancellations, counts, corrections either way, cost changes | 21 |
| 87 | The client's words decide, and can change my choices | 21 |
