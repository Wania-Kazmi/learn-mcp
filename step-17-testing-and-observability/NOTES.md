**Live MCP URL:** https://learn-mcp-step-17.translator3.workers.dev/mcp

# Step 17: Testing, evals and observability, my notes

**Done when** a test plan maps every part of the server to the tests that prove it; every tool call writes one structured log line and opens a trace span, with spans of its own around the database, the queue, the Workflow and Workers AI, and neither holds anyone's data; an eval set of 30 realistic requests checks that a model picks the right tool, arguments and screen, run automatically (through the Claude API, or through Claude Code without API credits) and by hand in claude.ai, Claude Desktop and ChatGPT; and CI runs the types, the bundle, the cross-tenant suite and every other test on every push.

- The test plan: [TESTING.md](TESTING.md).
- Where to look when something breaks: [OBSERVABILITY.md](OBSERVABILITY.md).
- The eval set and its results: [evals/tool-selection.json](evals/tool-selection.json), [evals/manual-pass.md](evals/manual-pass.md) and `evals/results/`.
- Security and tenancy, as in step 16: [SECURITY.md](SECURITY.md), [TENANCY.md](TENANCY.md).

## Screenshots

On 5 December 2026, on the live server: three requests of the eval set, asked by hand. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data.

**Claude: the company and the role, and a discount rule with its lines** (`claude.png`)

![Claude asked which company the chat is connected to and the role there: it uses the tool that lists my companies and answers that I am the admin of my company. Asked whether Multan Mart can get a 20% discount, it answers that the sales manager must approve it, citing Discount policy lines 5 and 6](claude.png)

**Claude: the sales chart** (`claude-2.png`)

![Claude asked how sales went month by month this year, with a chart: the screen of get_sales_summary shows Rs 5,776,770 from 112 orders and a bar for each month from January to November 2026](claude-2.png)

**ChatGPT, second company: the same three requests** (`chatgpt.png`)

![ChatGPT asked the same. It answers that the chat is connected to the second company with the role admin, that a 20% discount for Multan Mart needs the sales manager's approval (Discount policy, line 6), and that sales were Rs 5,776,770 across 112 orders from January through November 2026](chatgpt.png)

**ChatGPT, second company: the months** (`chatgpt-2.png`)

![ChatGPT's own line chart of the monthly revenue in 2026, and a table of each month's revenue and orders, from Rs 523,850 in January to Rs 539,030 in November](chatgpt-2.png)

In ChatGPT the chart in this picture is one ChatGPT drew itself from the tool's figures, not the server's sales-chart screen. The figures are the server's.

## What I built

The step 16 server, now proved and watched:

- **A test plan** ([TESTING.md](TESTING.md)): five kinds of test (unit, integration over MCP, the cross-tenant suite, the automated eval and the manual pass), what each catches that the others cannot, and which test files cover each part of the server.
- **One log line for every tool call**, as JSON: the company (`org:<id>`), the user id, the app, the tool, the outcome, the time it took and the request id, and for a failure its kind and database code. A test calls all 30 tools and checks each line: the fields it must have, no field outside the list, and none of the person's data or of what the calls sent anywhere in what was logged.
- **Lines for the calls the MCP SDK answers by itself**, which never reach the tool's own line: arguments that do not fit the tool's schema, a tool the server does not have, and an answer that breaks the tool's own output schema. The door reads the SDK's answer, for chat apps of either protocol, and writes the line with the kind only, never the SDK's words.
- **Traces**, on for every request. A span around every tool call and, because Cloudflare cannot trace them by itself, around each Postgres connection and transaction, each call to the Workflow, each batch sent to a queue and each call to Workers AI. The request's own span says the method, the tool, the company, and why the door turned it away. Spans hold ids and counts only, never a value from the database; a failure is recorded by its kind and code, never its message.
- **An eval set of 30 requests** ([evals/tool-selection.json](evals/tool-selection.json)) from a sales manager and a salesperson, one for each of the 30 tools, each with the expected tool, arguments and screen, in an order where the draft and report cases build on each other. Seven of them use a tool that asks the person first, and pass only if the model leaves the confirmation to the person.
- **`npm run evals`**, which sends each request to the Claude API with the staging server attached through the MCP connector, grades the tool calls that come back and writes a results table to `evals/results/`. With `--via=claude-code` it runs the same cases through Claude Code on a Claude plan, with no API credits. **`npm run evals:user`** makes the person it signs in as, and registers the app it connects as.
- **A CI check of the eval set** (`test/tool-selection.test.ts`): every tool has a case, every case's screen is the one its tool shows, every example call is one its tool accepts and passes its own case, and the manual-pass sheet has the same prompts. So a renamed tool or a changed schema breaks CI, not the next eval run.
- **CI** (`.github/workflows/step-17-tests.yml` at the root of the repo): on every push that touches the step, the types, the bundle, the cross-tenant suite as a step of its own, every other test, and the retrieval question set. No secret and no account needed.

## How it differs from the README

- The README's third prompt asks for unit and integration tests including two-user isolation. Those were there already, from steps 1 to 16: the copy of step 16 passed 1078 tests, 171 of them in the cross-tenant suite. This step adds tests for what is new (the log line, the spans, the config, the eval set and its grader), and [TESTING.md](TESTING.md) maps all of them.
- `npm run evals` needs more than the API key the README names: a person to sign in as on the staging server, since every tool needs a signed-in person and a company. `npm run evals:user` makes one, with a made-up address that can never receive mail, and writes its email and password into `.dev.vars`.
- The automated run is not claude.ai. It uses a short system prompt of its own (in the eval file), the model `claude-opus-5-5` by default, and no person to answer a confirmation. The manual pass is what checks the real apps.
- The README names the Claude API's MCP connector for the automated run. Without API credits, the automated run went through Claude Code instead (`--via=claude-code`); the Claude API way is written and dry-run, but not run. See "The evals" below.

## Tenant isolation

- Every log line and span names the company only by its key, `org:<id>`, and the person only by their id. The tests check that no name, address, note, token or database text gets into either.
- The eval user has a company of its own on the staging server, with the sample data. Evals never run as a real customer's company.
- The cross-tenant suite runs in CI on every push, as a step of its own, so the CI page shows by name whether companies stay apart.

## What the Free plan allows

- **Logs and traces:** from 1 December 2026 they share Cloudflare Observability's allowance. On the Free plan: 0.5 GB a day, kept for seven days, and when a day's allowance is used up, Cloudflare stops taking in more until midnight UTC. Nothing is charged.
- **The automated eval** is not Cloudflare: it calls the Claude API, which is paid by the token. The script prints what each run cost.

## Planted bugs

To check that the new tests can fail, 57 bugs were planted one at a time in a copy of this folder, each time running the tests: 26 in the spans, the log line and the config (a failure not marked as an error, an error's message or a tool's answer on a span, the token on the request's span, a line without the user, every call logged twice, a committed transaction labelled rolled back, traces off...), 15 in the eval grader and the eval set (text matched with its case, the screen or the arguments never checked, a confirmation in the same turn let through, a case naming a tool the server lacks, an example the tool's schema refuses, the manual-pass sheet out of step...), 6 in the door's line for a call refused for its arguments, and 10 in what the review below changed (a streamed answer not read, an unknown tool's name written, a gone Workflow run marked as an error, a refused call counted as right by the grader, a customer's name in a log line...). All 57 were caught. One was caught only after a test was added for it: a second line from the door for a normal call, which shows only when an answer quotes the SDK's words (here, in an order's note).

## Checked before deploying

On my own computer, with `wrangler dev` on the trial branch `step-16-dev`:

- `npm run evals:user` signed up an eval user, wrote its two lines into a scratch copy of `.dev.vars` (not this folder's), and the company was given the sample data and policies. `npm run evals -- --dry-run` then signed in with all three scopes and found all 30 tools the cases expect. Without an API key, a real run stops and says what is missing.
- Seven tool calls wrote seven `tool_call` lines, each with the company key, the user id, the outcome and the time, and nothing of the eval user's name, address or token, the order's note or the customer's name.
- An older client (protocol 2025-11-25, which starts with `initialize`) still lists the 30 tools and calls them.
- It found two faults that the tests could not: the scripts' MCP helper left out the `Mcp-Name` header a 2026-07-28 tool call needs, so every call was refused (`400`); and a call that the MCP SDK refuses for its arguments wrote no log line, because the SDK checks the arguments before the tool runs. Both are fixed: the helper sends the header, and the door writes that line (`outcome` `refused`, `kind` `InvalidArguments`), with a test.

## On the live server

Deployed on 2 December 2026 as version `5ed60b79`, on the third Cloudflare account, with its own sign-in database, KV namespace, four queues and two Hyperdrive configurations, on the Neon branch `step-17` (made from `step-16`).

- `npm run evals:user` made the eval user on the live server, and its company was given the sample data and policies on the branch `step-17`. `npm run evals -- --dry-run` signed in with all three scopes and found all 30 tools.
- Eight tool calls as the eval user wrote eight `tool_call` lines in the live logs (`wrangler tail`): five `ok`, `remove_member` refused (no such member), `get_order` with arguments its schema refuses (`InvalidArguments`) and a tool the server does not have (`tool` `unknown`, `UnknownTool`). No name, email address, token, note, customer name or sent argument was in the server's lines. Cloudflare's own record of each request has the `Mcp-Name` header, which holds the tool name the client sent; `Authorization` is hidden there.
- An older client (protocol 2025-11-25) got its answers as a stream, as the review said. Its first refused call never reached `wrangler tail` at all, not even as a request; three more tries each arrived with their `InvalidArguments` line.
- All 60 requests of the check ended `ok`, though most used more than the Free plan's 10 ms of CPU (25 ms in the middle for `/mcp`); none was stopped this time.
- Traces are on, in the Cloudflare dashboard (**Workers & Pages**, then **Observability**). A screenshot of one, `trace.png`, is under "Trying it in Claude and ChatGPT" below.

## The evals: done and still to do

- **Done: the automated run, through Claude Code, 30 of 30 passed** (2 December 2026, Claude Opus 5.5, results in [evals/results/](evals/results/)). My Claude Console account had no API credits, so instead of the Claude API's MCP connector that the README names, `npm run evals -- --via=claude-code` ran each case through Claude Code's print mode (`claude -p`) on my Claude plan, with the live server as its only tool, the eval's own system prompt, and an empty folder (no project files, no memory, no personal settings). Every case checked that the server's 30 tools were the only tools. Claude Code put the run at $0.92 at API prices; on the plan it is usage, not a bill.
- **What the run showed:** every expected tool was called with the expected arguments, and the screens matched. Four tools that ask first (`invite_member`, `remove_member`, `bulk_import_orders`, `approve_report`) answered with their question, and the model never sent the confirmation back by itself. The settings, the playbook and the delivery policy were the eval company's first, so those three were saved without a question, as designed (only replacing asks); on the next run they will ask. Some cases made an extra call after the right one (for example `get_company_playbook` after the discount rule), which does not change a result.
**The automated eval's results** (`screenshots/eval-results.png`, a picture of `evals/results/claude-code-2026-12-02-claude-opus-5-5.md`)

![The tool-selection eval through Claude Code on 2 December 2026: 30 of 30 cases passed with Claude Opus 5.5. A table lists each case, the tool expected, the tools called, and whether the arguments, the screen and asking first were right](screenshots/eval-results.png)

- **Ready but never run: the Claude API way** (`npm run evals`). Its request follows the MCP connector docs and the SDK's types, and its dry run passes on the live server, but it has not been sent to the real API.
- **The manual pass, on 5 December 2026, on the live server: claude.ai 30 of 30, ChatGPT 29 of 30** ([evals/manual-pass.md](evals/manual-pass.md)). ChatGPT's one fail is case 5: it drew a chart of its own instead of opening the sales chart. I typed most cases myself; claude.ai's cases 16 to 30 were typed by Claude in Chrome in my browser, in the real claude.ai. Which tool each case called was read from the screen, or from the company's audit log when the app folded the calls away. Claude Desktop was not tried: the step asks for claude.ai or Claude Desktop.

## Trying it in Claude and ChatGPT

The screenshots from Claude and ChatGPT are at the top of these notes, and the eval results are pictured above.

**CI passing** (`ci.png`): `step-17-tests.yml` on commit `513b8a7`, every test passed ([the run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47418778940)).

![The GitHub Actions run of step-17-tests.yml, triggered by a push of 513b8a7 to main: status Success, the test job green, and the Vitest reports with every test passed (171 of 171, 908 of 908)](ci.png)

**A trace of a tool call from Claude** (`trace.png`), on 2026-12-05: Claude was asked "What is our policy on discounts for bulk orders?" and called `search_sales_policy`. One `POST /mcp` (633 ms): the token check and the role check in D1, the KV read and the call limit, then the server's own spans: `mcp tool search_sales_policy` (311 ms), inside it `workers ai embed` (210 ms, the question turned into numbers) and two Postgres transactions through Hyperdrive (51 ms and 41 ms).

![A trace in the Cloudflare dashboard (learn-mcp-step-17, Observability, Traces): POST /mcp, 633 ms, with the spans d1 SELECT from jwks, d1 SELECT role FROM member, kv get, ratelimit_run, then mcp tool search_sales_policy holding workers ai embed, two postgresql postgres connect with hyperdrive_connect, and two postgresql postgres transaction](trace.png)

**Still to do:** the tag `step-17-done`.

## The files

| File | What it is |
|---|---|
| `TESTING.md` | The test plan |
| `OBSERVABILITY.md` | What the server records, where to look, what it costs |
| `src/spans.ts` | The span helper: `inSpan`, `describeRequest`, and the tracer a test can swap |
| `src/unrun-calls.ts` | Recognising, from the SDK's answer, a tool call the SDK answered by itself, and its log line |
| `src/tool-call.ts` | The log line and the span of every tool call |
| `src/for-tenant.ts` | The spans of each Postgres connection and transaction |
| `src/index.ts` | The request span's attributes, and why the door turned a request away |
| `src/report-jobs.ts`, `report-tools.ts`, `report-tasks.ts`, `embed.ts`, `event-sending.ts`, `import-queue.ts` | Spans around the Workflow, Workers AI and the two queues |
| `wrangler.jsonc` | `observability`: logs on, the part of an address after `?` kept out, traces on for every request |
| `evals/tool-selection.json` | The 30 cases |
| `evals/manual-pass.md` | The sheet for the manual pass in claude.ai, Claude Desktop and ChatGPT |
| `evals/results/` | The results of each automated run |
| `scripts/tool-selection.ts` | How a case is graded |
| `scripts/evals.ts`, `scripts/staging.ts`, `scripts/eval-user.ts` | `npm run evals`, signing in to the staging server, and `npm run evals:user` |
| `test/observability.test.ts`, `test/spans.ts` | The log line, the spans and the config, with a recorder that stands in for Cloudflare's tracing |
| `test/tool-selection.test.ts` | The eval set against the server, and the grader |
| `test/unrun-calls.test.ts` | The calls the SDK answers by itself, as JSON and as a stream, and their lines |
| `ARCHITECTURE.md` | The server's five boundaries, which I decided |
| `scripts/check-architecture.sh` | `npm run check:architecture`: the check of those boundaries, run first in CI |
| `../.github/workflows/step-17-tests.yml` | CI |

## The architecture check

Added on 2026-12-03, after the bootcamp's update gave step 17 a new part: write down the server's boundaries, and check them on every change, because coding agents now write most of the code and nobody reads every line (book lesson 15.10).

**The rules, decided by me one at a time** from what the code already does ([ARCHITECTURE.md](ARCHITECTURE.md)):

1. Only `src/for-tenant.ts` opens a database transaction and tells the database the company; `src/connection.ts` is the only file that imports the database driver.
2. Only `src/tenant.ts` builds KV keys and Durable Object names; only `src/settings.ts` and `src/tenant-router.ts` use KV, and only `src/my-state.ts` gets a Durable Object.
3. Each secret is read only by the files that use it.
4. Which folders may import which: the Worker never imports `scripts/`, the screens' sources or the tests; the screens share only `src/widget-contract.ts`; the scripts import five named `src/` files.
5. No tool or event input takes a company or a person, and every input schema is strict.

**On the code as it is,** `npm run check:architecture` printed:

```
ok    rule 1: only src/for-tenant.ts opens a transaction and sets the company
ok    rule 2: only src/tenant.ts builds KV keys and Durable Object names
ok    rule 3: each secret is read only where it is used
ok    rule 4: each folder imports only what it may
ok    rule 5: no input takes a company or a person, and every input is strict (31 input schemas, 2 event argument schemas)

All 5 rules of ARCHITECTURE.md hold.
```

**The deliberate driver import.** Claude added `import { Client } from "pg";` to `src/get-order-tool.ts`, without committing it, and the check failed (exit 1):

```
FAIL  rule 1: the database driver imported outside src/connection.ts: src/get-order-tool.ts:11:import { Client } from "pg";
ok    rule 2: only src/tenant.ts builds KV keys and Durable Object names
ok    rule 3: each secret is read only where it is used
ok    rule 4: each folder imports only what it may
ok    rule 5: no input takes a company or a person, and every input is strict (31 input schemas, 2 event argument schemas)

1 break(s) of the rules in ARCHITECTURE.md. Change the code, or propose a change to the rule in a commit of its own.
```

Then Claude undid the edit: the file is byte for byte what it was, and the check passes again.

**Every rule fails when broken.** In copies of the step, 26 planted breaks were all caught: 21 breaks of the rules (each failed with exit 1, naming the right rule, file and line), and 5 ways the check could go blind (a folder or a named file missing, `set_config` renamed, the screens no longer importing the contract, a file that cannot be read), each of which stops it with exit 2 instead of letting it pass.

**On both systems:** the check ran on macOS (bash 3.2, BSD grep and awk), and on Ubuntu (GNU grep, mawk) as the first step of CI, which passed when this step was pushed on 2026-12-03 (run 47100176139).

## The second model's review

Before deploying, Claude had another Claude model review what this step changed, at high effort, without its own conclusions. It ran the tests and read the SDK's source and the docs, and changed nothing. It found no secret or token in any log line, span or console output, and confirmed that the spans end and nest correctly and that every company and user in them comes from the verified token. It made 13 findings; Claude checked each against the code and fixed 12:

1. **The eval's access token lasts 10 minutes, and a run can last longer.** The runner now signs in again for a new token after 7 minutes.
2. **The grader let a call pass that the server had refused for its arguments.** Each answer is now paired with its call, and a refused call counts as wrong.
3. **An older chat app's answers come as a stream, and the door read only JSON**, so its refused calls had no line. The door now reads a stream after it has gone (a test with a 2025-11-25 client proves it).
4. **"Every tool call writes one line" had gaps:** a tool the server does not have, and an answer that broke the tool's own output schema. Both now have a line.
5. **The results file kept the start of every answer.** Now only a failed case keeps it, with email addresses hidden, and TESTING.md says to run the evals only against made-up data.
6. **OBSERVABILITY.md said every refusal at the door has an audit row.** Only a missing scope has one; the page now says so.
7. **OBSERVABILITY.md said more than the log test checked.** The test now also checks that nothing the calls sent appears in any line.
8. **CI ran the cross-tenant suite twice**, because `vitest run test` also matches `tests/`. It now runs `test/`.
9. **The Workflow's spans were not all tested.** Tests now cover asking after a run, sending it an approval and stopping one.
10. **A run that is gone marked its span as an error**, though it is an answer, and the status span had no company. Both fixed.
11. **The results table had a persona column**, though every case runs as the admin. It is gone; the eval file says the persona is the voice of the request.
12. **Every run registered a new app on staging.** `npm run evals:user` now registers one, and every run reuses it. TESTING.md lists what each run leaves in the eval company.
13. **`compatibility_date` was 2026-11-30, not the day the step was made.** Not changed at the time: it was the newest date the pinned runtime accepted (the runtime package itself named 2026-11-23). Changed on 2026-12-06, after the Examination Board's feedback: wrangler is now 4.170.0 and the date is 2026-12-02, the day the step was made (see "Tags").

After the fixes: 1113 tests pass, the 10 bugs planted in the fixes were all caught, and on my own computer `npm run evals:user` registered the app once and two dry runs signed in with it.

## Tags

- `step-17-done`: the step as built.
- `step-17-done-v2` (2026-12-06): the compatibility date is now 2026-12-02, the day the step was made, in UTC. The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 1,113 tests, the type check and the deploy dry run pass. The architecture check passes too. No tool, table or test changed. After my commit (`18dd1ac`) and GitHub's tests on it, Claude deployed the step again that day, as version `0e62aac4-26a8-41fd-ac01-c0c18b9244c3`, and the server answers as before: it asks for sign-in.

## Reflection

**Learned:** Tests call a tool by its name and evals make a model choose that whether it pick the right tool or not. There are 5 types of tests, unit, integration, cross-tenant, evals, manual pass. Log line are read by developer and audit log are read by company admin. During one request where the time went that show in traces. We define the architecture rules, so instead of reading code all the time we define certain rules, rules and code never changes in same commit so that a rule change can't hide inside a code change

**Hard:** who can open each one, log line and audit logs, the lesson 2 table explained it well

**Next on my own:** Book 17.10,18.16,15.10 lessons, and the manual pass in claude.ai, Claude Desktop and ChatGPT

The full version, and every lesson I studied for this step: [study-notes/step-17-testing-and-observability.md](../study-notes/step-17-testing-and-observability.md)
