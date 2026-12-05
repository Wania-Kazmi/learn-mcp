**Live MCP URL:** https://learn-mcp-step-14.translator2.workers.dev/mcp

# Step 14: Long-running work with Tasks, my notes

**Done when** generate_sales_report answers a chat app that supports MCP Tasks with a task handle at once, the app follows the report with tasks/get until the task's result is the made report, a report of more than a year first asks the person who asked for it to confirm it (input_required, answered with tasks/update), tasks/cancel stops the report and terminates its Workflow run, a task of another company is "Task not found", a person removed while their task waits gets it cancelled instead of continued, the step 13 tools still work for a chat app without Tasks, and a TaskStatus screen shows a report's progress and then the report.

How the companies and the people are kept apart, with every place that touches their data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data.

**Claude: a report asked for, shown on the TaskStatus screen** (`claude.png`)

![Claude asked to generate a sales report for July to November 2026. The screen of generate_sales_report shows the made report, waiting for an admin to approve it: Rs 2,725,790 from 49 orders, a bar for each of the five months, the best products and the best customers](claude.png)

**Claude: the report's status** (`claude-2.png`)

![Claude asked how far the report is. The screen of get_report_status shows the same report, made and waiting for an admin, and Claude says it expires on 11 December if nobody approves it](claude-2.png)

**ChatGPT, second company: the same report through the fallback tools** (`chatgpt.png`)

![ChatGPT asked for the same report. It opens the status screen of the sales report for July to November 2026: Rs 2,725,790 from 49 orders, and says it awaits admin approval](chatgpt.png)

**ChatGPT, second company: the report's status** (`chatgpt-2.png`)

![ChatGPT asked how far the report is: the report is complete, all five months processed, waiting for admin approval](chatgpt-2.png)

**Claude: a report of 13 months, asked without Tasks** (`claude-3.png`)

![Claude asked for a sales report from December 2025 to December 2026. The call to generate_sales_report is marked Failed, and Claude says reports here can cover at most 12 months, then makes the 2026 report with start_sales_report and adds December 2025 separately](claude-3.png)

In this chat Claude's request did not say it supports Tasks, so the server answered as it does for any chat app without Tasks: a report of more than 12 months is refused with the reason, because its question needs a task (see "For a chat app without Tasks" below). Claude then covered the 13 months in two parts. So the question before a long report, and cancelling a task, were not seen by hand in a chat app.

## What I built

The step 13 server, with the MCP Tasks extension on top of its Workflow:

- **`generate_sales_report`,** a new tool: a sales report of any run of whole months, from `from_month` to `to_month`, up to 24 months. To a chat app that says it supports Tasks, it answers at once with a **task handle** (`resultType: "task"`) instead of a result. To any other chat app, it starts the report and answers with its id, as `start_sales_report` does.
- **`tasks/get`, `tasks/update` and `tasks/cancel`,** the three methods of the Tasks extension, on the same `/mcp`. The server says it supports the extension when a chat app asks (`server/discover`).
- **A question before a long report.** A report of more than 12 months starts by asking the person who asked for it to confirm it: its task is `input_required`, with a form that says how many months and orders it would read. The answer comes with `tasks/update`, and the Workflow waits for it (`step.waitForEvent`).
- **Cancelling.** `tasks/cancel` marks the report cancelled and terminates its Workflow run.
- **A person removed while their report waits for their answer.** `remove_member` cancels that report at once, with the reason, and terminates its run.
- **A daily limit.** A company may ask for 50 new reports a day.
- **The TaskStatus screen** (`task-status`): a report's progress while it is made, then the report. It is the screen of `generate_sales_report`, `start_sales_report` and `get_report_status`.
- **Migration 0020:** a report covers a period (`first_month`, `month_count`) instead of a year, and has two new stages, `confirming` and `cancelled`.
- **`@modelcontextprotocol/ext-tasks` 0.2.3,** the extension's own package, for its wire schemas: the server checks answers with them, and the tests check everything the server sends with them.

`start_sales_report`, `get_report_status` and `approve_report` stay as they were: the fallback for a chat app without Tasks. The server now has 28 tools.

## The Tasks extension, in plain words

- **A task.** Some work takes longer than a request should wait. When a chat app says, in its request, that it supports the Tasks extension, the server may answer a tool call with a task handle at once, and do the work in the background.
- **Following it.** The chat app asks `tasks/get` with the task's id, as often as the server's `pollIntervalMs` says (here every 5 seconds). The answer is the task's status: `working`, `input_required`, `completed`, `failed` or `cancelled`. The last three are final: they never change again.
- **The result.** A `completed` task carries what the tool would have returned in its `result`. A `failed` one carries a JSON-RPC error.
- **A question.** An `input_required` task carries its questions in `inputRequests`, here an elicitation form. The chat app shows it to the person, and sends the answer with `tasks/update`.
- **Stopping it.** `tasks/cancel` asks the server to stop. The server decides, and says so in the task's status.
- **No handshake, no list.** Since the 2026-07-28 spec a chat app says what it supports in every request. A server must never answer with a task a request that did not say so. There is no `tasks/list`: nobody can list the tasks there are. Here a task's id is also its report's run id, which the company's members see in `get_report_status`.

## One task is one Workflow run

A task's id is the id of its report's Workflow run, `org_<company>_report_<report id>`. The report id is a random UUID, so a task id cannot be guessed, and any copy of this stateless Worker can answer for any task. What `tasks/get` says comes from the report's row in Neon, which the Workflow's steps keep up to date, and from what Cloudflare says of the run:

| The report's stage | The task's status |
| --- | --- |
| `starting`, `reading`, `summing` | `working`, with the progress in words: "reading the orders, 7 of 18 months read" |
| `confirming` (more than 12 months) | `input_required`, with the form, for the person who asked; `working`, "Waiting for the person who asked for this report to confirm it", for anybody else |
| made: waits for approval, published, or stopped after it was made | `completed`: the made report is the result |
| `refused` or `failed` before it was made | `completed`, as a tool error that says why |
| `cancelled` | `cancelled`, with the reason |
| being made, but its run has stopped | `completed`, as a tool error that says to ask again. The report is marked failed the first time this is seen |

**A finished task never changes.** A completed task's result holds only what is fixed once the report is made: its ids, its period and its figures. Whether an admin has published it since is for `get_report_status` to say. A report whose run is found stopped is marked failed there and then, so its task stays as it was first shown, whatever happens after.

**A task here is never `failed`.** That status is for a JSON-RPC error, and every way a report can end is a tool result or a cancellation.

**A report that is made is the task's end.** Publishing it is a separate act, by an admin, with `approve_report`, as in step 13.

## Asking first: a report of more than a year

A report of 13 to 24 months is recorded as `confirming`, and its run starts by waiting for the answer (`wait for the asker to confirm`, for at most 1 day). Its task is `input_required`, with this form:

> This sales report covers 18 months, 2025-01 to 2026-06: 74 orders to read. A report of more than 12 months takes longer. Make it? If nobody answers within 1 day, it is cancelled.

(The form as the local check got it, for a company with the sample data.)

`tasks/update` hands the answer to the run as an event, with the envelope of the answering request. The run then checks it in a step of its own (`check the answer`), as things stand right then:

- **The answer must come from the person who asked for the report,** in the report's company. Otherwise the report is cancelled. (`tasks/update` already refuses anybody else; the run checks again, because it reads the event as data.)
- **That person must still be a member of the company.** A person removed while the report waited for them can no longer say yes to it: the report is cancelled, with that reason.
- **A yes makes the report.** A no, or no answer within a day, cancels it. So does closing the form without an answer, with a reason of its own, so that it can be told apart from a no.

**When the person who asked is removed while it waits,** nobody can ever answer. So:

- `remove_member` cancels every report that waits for that person's answer, with the reason, terminates their runs, and says how many in its answer.
- If they were removed some other way, the report says that reason, not "nobody answered", when its day runs out.
- And it does not block its months meanwhile: a colleague who asks for the same months closes it, and gets a report of their own.

## Who may do what

Every call is checked against the caller of that very request, verified by the front door as for any tool.

| Method | Who may | Anybody else |
| --- | --- | --- |
| `tasks/get` | any member of the report's company: reports are the company's, as `get_report_status` shows. Only the person who asked is shown its question | "Task not found" |
| `tasks/update` | only the person who asked for the report | a member of the same company is told so; anybody else gets "Task not found" |
| `tasks/cancel` | the person who asked for the report, or an admin | a member of the same company is told so; anybody else gets "Task not found" |

A task of another company is "Task not found" (`-32602`), in the same words as an id nobody has. A chat app that did not say it supports Tasks gets `-32021` from all three, as the extension requires.

A colleague who asks for months whose report waits for somebody else's answer gets that report in words, not its task: the task would hand them a question they may not answer.

## For a chat app without Tasks

The extensions' [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 2026-12-01 (from the page itself: its text copy leaves out the check marks):

| Client | Tasks |
| --- | --- |
| Claude (web) | yes |
| Claude Code | yes |
| Claude Desktop | not marked |
| ChatGPT | not marked |
| MCP Inspector | not marked |

The step's README adds that Anthropic announced on November 24, 2026 that Tasks is generally available in Claude and Claude Code for the Pro, Max and Ultra plans, and still rolling out to Team and Enterprise. So in ChatGPT, Claude Desktop and the Inspector:

- **`generate_sales_report` answers at once with the report's id,** as `start_sales_report` does, for a report of up to 12 months, and the TaskStatus screen follows it. A report of more than 12 months is refused there, with the reason: its question needs a task.
- **`start_sales_report`, `get_report_status` and `approve_report`** work as in step 13.
- **`tasks/get`, `tasks/update` and `tasks/cancel`** answer `-32021`: the chat app did not say it supports Tasks.

## The TaskStatus screen

The screen of `generate_sales_report`, `start_sales_report` and `get_report_status`, built into the same page as the three screens of step 9. While a report is being made it shows how far it has got, as a bar a screen reader can read, and asks the chat app to call `get_report_status` again every 5 seconds, as often as the server asks a chat app to look at a task, until the report is made or stops. While the report waits for an answer, which can take a day, it asks every 30 seconds. Then it shows the report: the totals, a bar for each month with its amount in words, and the three best products and customers. A chat app that lets a screen call no tools gets "Ask in the chat how the report is doing" instead.

It reads every answer about a report: `start_sales_report`'s and `generate_sales_report`'s, `get_report_status`'s, and a task's result, which holds the made report and no stage. A test checks all of them against the screen's shape.

## Tenant isolation

- **A task id starts with the company,** and is looked up in the caller's own company only. Under any other company's prefix, or with another company's report id, it is "Task not found".
- **The run carries the tenant envelope,** and the answer to its question carries the answering request's envelope. The run checks both, and the person's membership, before it reads a single month.
- **Every query runs through `forTenant`,** under row-level security, in the company's own database. The new queries name the company as `$1`, as every query does.

The full table is in [TENANCY.md](TENANCY.md).

## What the Free plan allows

- **A report of 24 months is about 30 Workflow steps.** The Free plan allows 3,000 steps a day for the account.
- **Waiting for an answer uses no CPU,** and a run that waits does not count against the 100 runs at once.
- **A task is polled every 5 seconds, and every 30 seconds while it waits for an answer.** A task that waits a whole day is then looked at about 2,880 times, of the Free plan's 100,000 requests a day. Each `tasks/get` is one request: one D1 query for the caller's role, one KV read for the company's route, one database transaction, and, while the report is being made, one call to Cloudflare for the run's status. Only the person who asked has the period's orders counted for the question.
- **At most 50 new reports a company a day.** A report takes up to about 30 Workflow steps, so one company, or one runaway loop, can use at most half of the account's 3,000. The report of months that is under way is still given back. Limits that fit each company's plan come with billing (step 20).

## How it differs from the README

- **The names.** The README's `TaskStatus` widget is the screen `task-status`. The task is `generate_sales_report`, as the README names the Workflow.
- **"Tasks/get reads the instance's status."** It reads the report's row first, and Cloudflare's status of the run second. A run waits both for a question's answer and for an admin's approval, and Cloudflare calls both "waiting"; only the report's stage tells them apart.
- **Progress** is the task's `statusMessage`. The extension's `notifications/tasks`, pushed over `subscriptions/listen`, is not built: polling is the default, and every client must do it.
- **The MCP Inspector** does not support Tasks yet (the client matrix, read on 2026-12-01). Its command line (2.17.0) has no Tasks methods and no way to say a request supports Tasks, so it calls `generate_sales_report` as a plain tool, as ChatGPT does. The task flow itself was checked with the extension's own client instead (below).

## Queue, Workflow, Durable Object, Task

- **A task** is how a chat app follows long work in a standard way. Here it is the face of a Workflow run.
- **A Workflow** (step 13) is one job with ordered steps, waits and a status.
- **A queue** (step 12) is many independent pieces of work.
- **A Durable Object** (step 11) is small per-person state that must always be exact.

## Checked on a running server

Three check scripts acted as chat apps against the real bundled Worker on this computer (`wrangler dev`), with its local Workflows engine, against the trial branch `step-14-dev`, as two new test companies, the second one in its own database. The final run, after the review's fixes:

- **The Tasks check: 24 of 24 passed.** It acts as a chat app that says it supports Tasks, with plain requests.
  - `server/discover` lists the Tasks extension, and 28 tools are listed, `generate_sales_report` among them.
  - **Six months.** The tool answered in 1.7 seconds with a task handle, whose id is the run's id. `tasks/get`, asked as often as the server said, found it completed after 3 looks, about 14 seconds. The result is the report, with the same totals as `get_sales_summary` for those days (63 orders, Rs 3,050,980). Once an admin published it, the task stayed completed, with the very same result.
  - **Eighteen months.** The task was `input_required` at once, with the form above. After a yes through `tasks/update` the report was made, in about 34 seconds. After a no, it was cancelled, with the reason.
  - **Cancelling.** `tasks/cancel` was acknowledged and the task cancelled. Cancelling a completed task changed nothing.
  - **Without Tasks.** `generate_sales_report` starts a report of up to a year and answers with its id, and refuses one of more than a year. `start_sales_report` still works. `tasks/get` answers `-32021`, an id nobody has gets "Task not found" (`-32602`), and a request whose `Mcp-Name` header names another task is refused (400, `-32020`).
  - **Two companies.** The first company got "Task not found" for the second's task from all three methods. The second company's task still waited for its own answer, which it then gave, and its report was made in its own database.
- **The extension's own client: 6 of 6 passed.** The official client of `@modelcontextprotocol/ext-tasks` turned a call of `generate_sales_report` into a task and settled it to the report. For 18 months it asked its user first, with the form, and settled to the report after the answer. A tool that answers at once still answered at once.
- **The screens, in headless Chrome: 89 of 89 passed,** step 13's 80 and 9 for the task status screen. It names the months, shows a progress bar that a screen reader can read, asks for `get_report_status` until the report is made and then stops, and shows the made report: three months with their amounts, and the best products and customers. A task's result is shown at once, without asking. Where the chat app lets a screen call no tools, it sends the person to the chat.

**Two runs went wrong first, and neither was the server's fault.** In the first, Claude edited the screen's files while the checks ran. `wrangler dev` rebuilt and restarted in the middle, which dropped a report's run and one request. In the second, the browser check stopped once at the order form: `create_order` hit the server's 5-second limit for the database (calls from here to the database in Singapore take 1.2 to 1.9 seconds). Run again, it passed 89 of 89.

**What these checks do not cover:** what a colleague sees of a question, and a removal while a report waits. The tests cover both, with the real Workflow engine (below).

## Planted bugs

After the review's fixes, 46 bugs were planted one at a time, each in a fresh copy of this step (the step itself never changed), and the tests run against it: one bug for each thing the task methods, a task's status, starting a report, the queries and the table, the Workflow's question and the screen must get right. The task test files ran first, and the whole suite for any bug they missed.

**43 of 46 were caught at first.** Three got through, and each now has a test that catches it:

- **`tasks/update` sent an answer to a run that no longer waited for one,** after the question had been answered. Nothing went wrong that a test could see, so the new test checks that such an answer is ignored, and that the run is not even looked up.
- **A report of the same first month, but of other months, was given back as the same report.** No test asked for two periods that start in the same month.
- **The run took any answer that is not "no" or "dismissed" as a yes.** The test of an answer that cannot be read sent one with no answer in it at all. It now also sends one from the right person, in the right shape, that says "maybe".

**Then two more,** of a kind the first list left out: the company check of the two new queries made harmless (`org_id = $1 or true`), which row-level security would hide. Two new tests, run with row-level security out of the way, catch both. A person who belongs to two companies, removed from one, keeps their waiting report in the other. And one company's reports do not count toward another company's daily limit.

| Area | Planted | Caught |
| --- | --- | --- |
| The task methods: the capability, task ids, who may answer and cancel, which answer counts | 12 | 12 (one after a new test) |
| What a task says: the question for its asker only, how often to look, a result that never changes, a stopped job, fixed words for a failure | 8 | 8 |
| Starting a report: a task only for a chat app that supports Tasks, the question, a colleague, the months, a report stuck on a removed person, `remove_member` | 10 | 10 |
| The queries and the table: the daily limit, the period, cancelling, the months read, one unfinished report a period | 10 | 10 (three after new tests) |
| The Workflow's question: the reasons, a no, a closed form, another person, a removed person, an answer it does not know, 12 months | 7 | 7 (one after a new test) |
| The screen: how often it asks | 1 | 1 |

## On the live server

Deployed to the second Cloudflare account as version `0fefa6ff-0171-4386-85db-92cb5ba0b892`. The deploy also made the Workflow `learn-mcp-step-14-generate-sales-report`. The data is on the `step-14` branch of the second Neon project, with migration 0020 on both its databases and the role check passing. Two new test companies were signed up and connected as a chat app would, with the sample data copied in, and the second one moved to its own database for the checks.

- **The first minute, explained.** This time the log stream ran from before the deploy. One request, 7 seconds after the upload, answered 500, and every request after it answered 200. The log says why: it was answered by version `9f2cfce3`, the empty placeholder that `wrangler secret put` makes for a new Worker, while the new version was still reaching Cloudflare's machines. It failed inside the runtime ("Callback returned incorrect type; expected 'Promise'"), in 1 ms, without reaching this server's code. So the 500s right after the first deploys of steps 11, 12 and 13 most likely had the same cause, and were not the server's.
- **The Tasks check: 24 of 24 passed.** Six months were made in about 7 seconds, with the same totals as `get_sales_summary` (63 orders, Rs 3,050,980), and the task stayed the same once published. Eighteen months asked first, with the same form as on this computer. After a yes they were made, and after a no cancelled. The second company's report was made in its own database in about 6 seconds, and the first company got "Task not found" for its task.
- **The extension's own client: 6 of 6 passed,** with the question answered by the client.
- **The screens, in headless Chrome: 89 of 89 for each company.**
- **The MCP Inspector,** which does not support Tasks: `generate_sales_report` answered it with a report's id, as for ChatGPT, and refused 18 months, with the reason. Its skills check said "Verified 1 skill and 2 files: no conformance errors" for each company.
- **The earlier steps' checks, on this server.** Step 12's import check: 17 of 18. Step 11's draft and write-limit check: 29 of 30. In each, the one that failed counts the tools and expects that step's number (24 and 22): this server has 28. Step 13's report check was not run here: it asks for a report of 2026, which the Tasks check had already started for the same company, so it would have been handed that report back. The Tasks check covers the same tools.
- **What Cloudflare shows of a run.** The 18-month run's steps, in order: the wait for the asker's answer, which saved the answer event (the answering request's company, user and request ids, and "yes"), the check of the answer, the 18 months, the ranking and saving, then the wait for an admin. So Cloudflare keeps the answer with the run, and no figure in it ([TENANCY.md](TENANCY.md)).
- **A run asleep is woken by its event.** A run that waits for an answer or an approval ends its invocation after about 5 minutes ("canceled" in the log stream), and the Workflow's list shows it as waiting. The 18-month report had waited about 13 minutes for an admin, the last 8 of them asleep, when it was approved: its run published it 7 seconds later.
- **From the log stream:** 575 invocations, and the only exception the placeholder's, above. `/mcp` requests took 25 ms of CPU at the median and 152 ms at most, and every one ended "ok": the Free plan's 10 ms is not applied strictly to each request, as in step 11. Each report's run took 20 to 129 ms of CPU for all its steps; the 18-month one took 111 ms for about 21 steps, about 5 ms a step, under the 10 ms a step. One `report_done` line for each report that ended: published, with the approving admin as the actor; cancelled by a no, with `report-bookkeeping`, the run's own identity, which writes what the answer decided; and cancelled with `tasks/cancel`, with the person who cancelled it.
- **Afterwards** the second test company was moved back to the shared tables, so that the dedicated database is free for a company of my own when I try the step in Claude and ChatGPT.

## Trying it in Claude and ChatGPT

After signing up on the server and the sample data is copied into your company:

1. `Make me a sales report of January to June 2026.` In Claude this is a task: the chat follows it, and shows the report when it is made.
2. `Now one of January 2025 to June 2026.` 18 months: Claude asks you to confirm it first. Say yes.
3. `Make one of July 2023 to December 2024, then cancel it.` It is cancelled, and its run is terminated.
4. `How are my reports doing?` (`get_report_status`, with the TaskStatus screen.)
5. In ChatGPT, which does not support Tasks yet: `Make me a sales report of 2026`, then `How is it doing?`

**What to watch for in Claude.** Nobody has seen these yet, the reviewer included: whether Claude shows the task status screen for a task, and when; whether it shows the confirmation form of a long report and sends the answer; and whether it keeps looking at a task while the form waits. What Claude does goes here, once tried.

**Runs in the Cloudflare dashboard.** In the dashboard, open **Compute**, then **Workflows**, and choose `learn-mcp-step-14-generate-sales-report`. A task's id is its run's name there. A cancelled task's run shows as **Terminated**.

## The files

| File | What it holds |
| --- | --- |
| `src/report-tasks.ts` | The Tasks extension: how a report becomes a task, and `tasks/get`, `tasks/update` and `tasks/cancel` |
| `src/report-jobs.ts` | A report's run: its id (the task id), its status, and starting a report |
| `src/report-tools.ts` | `generate_sales_report`, and the step 13 tools |
| `src/members.ts` | `remove_member`, which now also cancels the reports that wait for the removed person's answer |
| `src/report-views.ts` | A report in words, and its shape in a result |
| `src/sales-report-workflow.ts` | The Workflow, now with its question for a long report |
| `src/sales-reports.ts` | The report's queries, for a period of months |
| `db/migrations/0020_report_periods.sql` | Periods, and the stages `confirming` and `cancelled` |
| `widgets/screens/task-status.tsx`, `widgets/report.ts` | The TaskStatus screen, and its logic |
| `test/report-tasks.test.ts`, `tests/tenancy/report-tasks.test.ts` | The tests of this step |

## Tests

In a clean copy that holds only the files git would commit (209 files, no secret among them), after a fresh `npm ci`: the type check passes, the Worker bundles (1,017.67 KiB gzipped), **952 tests in 46 files pass**, 160 of them in `tests/tenancy/`, and the retrieval question set passes (10 of 10 found in the top three, 2 of 2 abstained).

The tests of this step:

- **`test/report-tasks.test.ts`, 40 tests.** The server and the extension: the capability, `-32021`, "Task not found", the `Mcp-Name` header. `generate_sales_report` as a task, followed to its result, which stays the same once the report is published; the same months twice, and the months it takes. Without Tasks: a plain answer, and no report of more than a year. The question: its form and size, a yes, a no, a closed form, an answer to another question or to one already answered, the asker only, nobody answering in time, a forged or unreadable answer. A removal while it waits: through `remove_member`, a day running out, a colleague asking for the months, and a person in two companies with row-level security out of the way. `tasks/cancel`: while asking and while reading, who may, a made report, and a cancel that races the save. A stopped job, the daily limit, one unfinished report a period in the table itself, fixed words for a failure, and what each stage makes of a task. Everything the server sends is checked against the extension's own schemas.
- **`tests/tenancy/report-tasks.test.ts`, 3 tests,** in [TENANCY.md](TENANCY.md).
- **Changed for this step:** `test/sales-reports.test.ts` and `tests/tenancy/sales-reports.test.ts` (reports of periods), `test/data-matrix.test.ts` (the task methods, a cancel and `remove_member` in the flow whose every query must name the company), `tests/tenancy/company-life.test.ts` (`remove_member` says how many reports it cancelled), `test/widget-logic.test.ts` and `widgets/screens.test.tsx` (the task status screen), and the tests that list the tools, the screens or the migrations (28 tools now).

**A test must not end while a report's run is in the middle of a step,** as in step 13: the test database has one connection, and a run thrown away in the middle of a step would keep it. Each test lets its runs finish, or reach a wait, first.

## How to run, test and deploy

```bash
cd step-14-tasks
npm install
npm run auth:local     # the sign-in tables, on this computer
npm run db:migrate:all # migration 0020, in every company database of the branch in .env
npm run dev            # the server on this computer
npm test               # every test
npm run check:bundle   # bundle the Worker as a deploy does, without deploying
npm run deploy         # only when it is meant to be published
```

## What is not covered

- **`notifications/tasks`** over `subscriptions/listen`: a chat app polls.
- **Other tools as tasks.** Only `generate_sales_report` answers with a task. `bulk_import_orders` (step 12) could too.
- **Four eyes.** An admin may approve a report they asked for themselves, as in step 13.

## The second model's review

An independent review by another Claude model, in a separate session that could only read: the code, the step's README, `AGENTS.md`, `SUBMITTING.md`, and the Tasks extension's spec and package. It graded correctness 7/10, security and tenant isolation 9/10, conformance with the Tasks spec 7/10, and clarity for a learner 7/10. It found no way to reach another company's task. What it found, and what was done:

| # | Finding | What was done |
| --- | --- | --- |
| F1 | A person removed while their report waited for their answer left it waiting for a day, blocking those months for the whole company, and it then ended as "nobody confirmed it" | `remove_member` cancels the reports that wait for the removed person's answer, with that reason, terminates their runs, and says how many in its answer. A report whose day runs out after its asker was removed some other way gives that reason. A colleague who asks for the same months closes such a report and gets a new one. Tests: a removal through `remove_member`, with no answer sent; the day running out after a removal; a colleague asking for the months |
| F2 | A colleague who asked for the same months got the asker's task, with a question they may not answer | Only the person who asked is shown the question. Anybody else sees the task as `working`, waiting for that person, and `generate_sales_report` answers a colleague in words instead of with the task. The test that took the old way for right now checks the new one |
| F3 | A finished task could change: a task that had `failed` when its job stopped could later become cancelled, or completed | A task here is never `failed`. A report whose job is found stopped is marked failed there and then, and its task is completed, as a tool error that says to ask again. Test: the same task read again after a cancel and after a new report of its months |
| F4 | A cancel could race with the step that saves the report: it would cancel a made report, and terminate the run that waits for an admin | Cancelling has its own update, which matches only a report still being made, and the run is terminated only when that update changed the report. Test: a cancel that read the report a moment before it was saved |
| F5 | One member could start enough short reports to use up the account's daily Workflow steps, for every company | A company may ask for 50 new reports a day. The report under way for the same months is still given back. Test: the next report is refused by both tools, and the one under way is given back |
| F6 | A failure of the server's own reached the chat app in the database's own words | It is logged, and answered in fixed words. Test: a database error that names a table and a customer, which the answer must not contain |
| F7 | Polling was costly during the long wait: every 5 seconds for up to a day, counting the orders each time, and the screen every 3 seconds | While a task waits for an answer, it asks to be looked at every 30 seconds, and only the asker's looks count the orders. The screen asks every 5 seconds, and every 30 seconds while the report waits. Tests: both intervals |
| F8 | The screen's timer started over whenever the screen was drawn again | The timer depends only on what stays the same from one drawing to the next. Checked in the browser (below) |
| F9 | Closing the form without an answer was recorded as a no | It has a reason of its own. Test: each of the three ways to answer no or close the form |
| Nits | A header comment that said a task id is known only to its app; one bad answer under another key refused the whole update; Cloudflare asked about a finished report at every look; a garbled comment | All done. Only this task's own key is read, as the extension says, and a report that has ended is answered from its row alone |
| Not changed | A refusal inside the company uses `-32602`; every look writes a log line; the order count is not stored; a list may read up to 5 rows again for reports copied with the branch from step 13, whose runs are in step 13's Workflow | The extension names no code for a refusal: `-32602` is its code for a task id the server will not act on, and the words say why. The log line is how a look is traced. Counting for one person every 30 seconds is cheap. The extra reads are bounded by the list's 5 |

## Tags

- `step-14-done`: the step as built.
- `step-14-done-v2` (2026-12-06): the compatibility date is now 2026-12-01, the day the step was made, in UTC. The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 952 tests, the type check and the deploy dry run pass. No tool, table or test changed. After my commit (`18dd1ac`) and GitHub's tests on it, Claude deployed the step again that day, as version `0173be6a-fd1a-41b8-8216-c3cd53869f55`, and the server answers as before: it asks for sign-in.

## Reflection

**Learned:** MCP Tasks are the standard ticket for long tasks. `tasks/get` is known by any Tasks app, while `get_report_status` is only known through its description. As of 1 December, the support matrix marks Claude web and Claude Code. One task is one workflow run, because the task id is the id of the workflow run, so the status comes from Neon + Cloudflare, not from memory. A bigger report of more than 12 months confirms first, and its task becomes `input_required`: a form, then `tasks/update`. Everyone in the same company can check (another company gets "Task not found"); only the person who initiated the task can answer; the person who initiated the task or an admin can cancel. If you remove a person while the task waits for their answer, the task will get cancelled immediately; a report that is already being made stops at its next step.

**Hard:** Why are Tasks needed if Step 13 works? I understand that in Step 13 we had custom tools, and the model has to remember them to keep calling them, i.e. `get_report_status`. In Tasks we just track its progress once started, like a courier tracking number, and follow it until it's completed its task.

**Next on my own:** The MCP Tasks docs (modelcontextprotocol.io/extensions/tasks).

The full version, and every lesson I studied for this step: [study-notes/step-14-tasks.md](../study-notes/step-14-tasks.md)
