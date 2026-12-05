**Live MCP URL:** https://learn-mcp-step-13.translator2.workers.dev/mcp

# Step 13: Durable jobs with Cloudflare Workflows, my notes

**Done when** a member can ask for a year's sales report and get a report id back at once; the report is made in the background by a Workflow that survives restarts and retries what fails; the model can follow it with a status tool and read it when it is finished; it is published only after an admin approves it, and only if that admin is still an admin and the person who asked is still a member at the moment of publishing; and no company can see, approve or touch another company's report.

How the companies and the people are kept apart, with every place that touches their data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data.

**Claude: the year's report is asked for** (`claude.png`)

![Claude asked to make the sales report for 2026. It uses Stockroom Step 13 and shows the sales by month: Rs 5,776,770 from 112 orders, a bar for each month from January to November 2026](claude.png)

**Claude: the report is finished, then approved and published** (`claude-2.png`)

![Claude's written report: Rs 5,776,770 from 112 orders, best product Cooking Oil 5L, best customer Lahore Traders, finished but not published until an admin approves. Asked how far the report is, it uses the status tool: finished, waiting for an admin's approval, expiring on 11 December. Asked to approve it, it answers that the report is approved and now published](claude-2.png)

**ChatGPT, second company: the same report, made and followed** (`chatgpt.png`)

![ChatGPT asked for the sales report for 2026: Rs 5,776,770 across 112 orders, top product Cooking Oil 5L (Rs 1,207,400), top customer Lahore Traders (Rs 993,430), status complete and awaiting admin approval, with the report's id. Asked how far it is: complete, all 12 months processed, waiting for an admin](chatgpt.png)

**ChatGPT, second company: approved** (`chatgpt-2.png`)

![ChatGPT asked to approve the report: the 2026 sales report was approved and published on 4 December 2026, with its report id](chatgpt-2.png)

## What I built

The Step 12 server, with one Workflow and three tools:

- **The `generate_sales_report` Workflow,** bound to the same Worker that serves `/mcp`: the class `GenerateSalesReport`, named `learn-mcp-step-13-generate-sales-report` in Cloudflare. One run makes one report: it reads the year a month at a time, ranks the products and customers, saves the report, waits for an admin's approval, and publishes it.
- **`start_sales_report`** (any member) records a report of a year and starts its run, then answers at once with the report's id and the run's id. Asking again for the same year while its report is being made, or waits for approval, gives back that report.
- **`get_report_status`** shows one of the company's reports, with what Cloudflare says of its job: the month it is reading, or the finished report with its figures, or why it stopped. Without a report id it lists the five newest, in short.
- **`approve_report`** (admins only) approves a finished report. The run then publishes it.
- **Migration 0019** makes the `sales_reports` table, with row-level security forced. A Workflow keeps a finished run for 3 days on the Free plan, so the report itself is kept here, for good.

The server now has 27 tools.

## Workflows, in plain words

- **Durable execution.** A job is written as named steps. Cloudflare saves what each step returns. If the Worker is restarted, or a step fails, the job starts again from the top, and every step that has finished hands back its saved result at once, without running again. So the job picks up where it left off.
- **A step (`step.do`).** A named piece of work whose result is saved. A step that fails is tried again: here three more times, waiting 10, 20 and then 40 seconds. A fault in the server's own code would fail the same way every time, so it is thrown as a `NonRetryableError`, which is not tried again.
- **Sleeping and waiting (`step.sleep`, `step.waitForEvent`).** A job can wait for a time, or for an event sent to it from outside. While it waits it uses no CPU at all. This job waits for the approval event, for at most 7 days.
- **An instance.** One run of a Workflow, with its own id and status, which any copy of the Worker can look up.

## The report's steps

| Step | What it does | Why it is safe to run twice |
| --- | --- | --- |
| `read 2026-01` ... `read 2026-12` | Adds up one month's orders, units and revenue, and notes how many months are read. If the report was stopped meanwhile, it reads nothing and the job ends | Reading gives the same numbers again. The count only moves forward (`greatest()`) |
| `rank the year` | The year's 10 best products and customers. The year's totals are the twelve months added up, so they always agree with them | Besides moving the report to `summing` once, it only reads |
| `save the report` | Saves the report, which now waits for an admin | It only moves a report that is still being made. A saved one is left as it is |
| `wait for an admin's approval` | Waits for the event that `approve_report` sends | An event sent before the job gets here is kept until it does |
| `publish the report` | Checks both people's rights again, then publishes | It only moves a report that waits for approval. A published one stays as it was, and says so |
| `note that ...` | Only when the report stops: that it failed, expired, or was refused, with the reason | It only moves a report that is not finished. A published or stopped one stays as it was |

A month's totals come from the same query as `get_sales_summary`, and the year's ranking from the same questions as `answer_business_question`. So a report never disagrees with what the other tools say about the same days.

**When a step keeps failing,** publishing included, the job catches it, marks the report as failed with the reason, and ends. The year can then be asked for again. That note is a step of its own with many more tries (eight, over about two hours), so that a report is never left half way. **When nobody approves in time,** the report expires. **When a job dies anyway,** `get_report_status` says so, `approve_report` refuses to send an approval nobody would read, and `start_sales_report` closes that report and starts the year again. Only Cloudflare's "no such run" counts as a dead job: any other error while asking says nothing about it. And a report recorded less than a minute ago has a minute to get its job started, because the call that records it starts the job a moment later.

## Approval, and authority at run time

Publishing is the consequential act, and it happens long after the request that started the job. So right before publishing, the job asks the sign-in database again:

- Is the approver still an admin of this company? If not, the report is refused and not published.
- Is the person who asked for it still a member? If not, the same.

Every earlier step also builds its context again from the run's envelope, so a person who is removed while the report is being made stops it at the next step.

The approval event carries the approver's own tenant envelope, as every event of this server does, and the job does not take it on trust: an approval from another company counts as none, and the job looks the approver's role up itself, in the report's own company. An admin of another company is not an admin here. An approval it cannot read at all fails the report with that reason.

A note written when nobody's authority stands behind it (refused, expired, failed) is written under a bookkeeping identity, `report-bookkeeping`, and the log line says so. Each `report_done` line also says whether this very write ended the report (`changed`), or found it ended already.

## Tenant isolation

- **The run starts with the tenant envelope** (company, person, request) and nothing else about anybody. A run started with anything more, such as a role, acts on nothing.
- **A run's name starts with the company:** `org_<orgId>_report_<reportId>`. Cloudflare's names cannot hold colons, so underscores stand in for them. The tools build it from the verified company, so a report id of another company names a run that does not exist.
- **Status and approval look a report up in the caller's company only.** Another company's report is "no report", in the same words as an id nobody has.
- **Every query runs through `forTenant`,** under row-level security, in the company's own database.

The full table is in [TENANCY.md](TENANCY.md).

## What the Free plan allows

From Cloudflare's Workflows limits and pricing pages:

- **10 ms of CPU time for each step.** Each step adds up its month in SQL and returns a few numbers, so its own work is small.
- **3,000 steps a day** for the account. A report is 16 steps or so, so about 180 reports a day.
- **A finished run is kept for 3 days.** That is why the report lives in Neon.
- **50 outside subrequests and 1,000 to Cloudflare's own services in one invocation.** A step makes one D1 query (the role), one KV read (the route) and one database connection.
- **100 runs at once for the account.** A run that waits for approval does not count.

## A second Neon project

The README makes Step 13's branch from Step 12's. The first Neon project was full (10 of 10 branches), and the Free plan allows 100 projects with 10 branches each. So Step 13 starts a second project, `learn-mcp-2`, in the same region. Its `step-13` branch was built from the same 18 migrations, with the sample data, and the dedicated database was made and migrated too; migration 0019 then went to both. Its data does not carry on from Step 12, which matters little: every step has its own sign-in database, so every step's companies are new anyway. Steps 14 to 20 branch from the step before, inside this project.

## How it differs from the README

- **The names.** The README calls the Workflow `generate_sales_report`. A Workflow's name is unique in the Cloudflare account, like a queue's, and every step deploys its own Worker, so in Cloudflare it is `learn-mcp-step-13-generate-sales-report`, and its class is `GenerateSalesReport`.
- **The run ID.** `start_sales_report` returns the run's id, as the README asks, and the report's id too. The tools take the report's id, because a run's id holds the company's id, and no tool takes a company.
- **"In pages".** A page is a month, and the database adds it up: each step returns a few numbers, and its own CPU stays small (10 ms a step on the Free plan). Reading the orders row by row would carry every order through the Worker.
- **"The current step".** Cloudflare's status gives no step name, so `get_report_status` shows the report's stage and how many months are read, which the steps keep up to date.
- **`step.sleep` is not used.** This job never needs to wait for a set time. Its one wait is for a person: `step.waitForEvent` with a timeout, which pauses the run in the same way.
- **The compatibility date** is 2026-12-01, the day the step was made. Until 2026-12-06 it was 2026-11-30, because the local Workers runtime refused a date after its own release; wrangler is now 4.170.0, which accepts the real day (see "Tags").

## Queue, Workflow or Durable Object

- **A Workflow** is one job with ordered steps, waits and a status to check: this report.
- **A queue** (Step 12) is many independent pieces of work: the rows of an import.
- **A Durable Object** (Step 11) is small per-person state that must always be exact: a draft order, a count of calls.

## Checked on a running server

A check script acted as a chat app against the real bundled Worker on this computer (`wrangler dev`), with its local Workflows engine, against the trial branch `step-13-dev`, as two new test companies, one of them in its own database.

**The first run stopped at once:** every report tool answered with a database error, 42P01, "no such table". Migration 0019 had been written after the `step-13` and `step-13-dev` branches were built, and had not been applied to them. It was then applied to both branches, in both their databases, and the role check passed on both.

**The second run: 19 of 19 checks passed.**

- **The tools.** 27 are listed. `start_sales_report` and `approve_report` write, start nothing twice and take one field each; `get_report_status` only reads. Without a token, none answers.
- **A report of 2026.** The tool answered in 1.5 seconds with a report id, and asking again for 2026 gave back the same report. The job read the 12 months and ranked the year: the report waited for an admin after about 21 seconds. Its totals are the same as `get_sales_summary`'s for 2026, 112 orders and Rs 5,776,770, and its best product is the summary's best product.
- **Approval.** An admin approved it, and the job published it about 4 seconds later. Approving it again was refused, with the reason. The list shows it published.
- **Two companies.** The second company, in its own database, got its own report. The first company could not see it or approve it, in the same words as for a report nobody has, and it still waited for its own company's admin, who then approved it.

The server's log had one `report_done` line for each report, with the company first and no figure of the report.

**After the review's fixes, run again: 20 of 20 checks passed.** The new check: `start_sales_report` gives the run's id, `org_<company>_report_<report id>`, in its words and in its data. The list of reports now leaves out each report's full figures. The report was made in about 21 seconds again, with the same totals as `get_sales_summary` (112 orders, Rs 5,776,770), published about 4 seconds after approval, and the two companies stayed apart. The log's `report_done` lines now say `"changed":true`.

Before that run, every sign-in route of the local server answered 500, discovery included. The cause was mine: creating the real sign-in database put its id in `wrangler.jsonc`, and `wrangler dev` keeps its local copy of a database under that id, so it opened a new, empty one. `npm run auth:local` made the tables again, and two new test companies took the place of the old ones (their sample data copied, the second one moved to its own database, and the old one moved back to the shared tables). The tests were never affected: they make their own sign-in database.

## Planted bugs

After the review's fixes, 55 bugs were planted one at a time, each in a fresh copy of this step (the step itself never changed), and the tests run against it: one bug for each thing the Workflow, its tools, its queries, its table, its run id and its config must get right. The two report test files ran first, and the whole suite for any bug they missed.

**54 of 55 were caught at first.** The one that got through: the query for one report checked its company as `org_id = $1 or true`, leaving the company to row-level security alone. The data-matrix test does run every tool with row-level security out of the way, but always with the caller's own arguments, and a report's id is a UUID that only one company has. So a new test asks for the other company's report by its very id, with row-level security out of the way, through `get_report_status` and `approve_report`, and lists the reports. Planted again, the bug was caught by it. **So 55 of 55.**

| Area | Planted | Caught |
| --- | --- | --- |
| The Workflow: its params, the approval, publishing, expiry, a step that keeps failing, the note's tries, a code fault, the asker at every step, the log line | 18 | 18 |
| The queries: one unfinished report a year, the months, the totals, the ranking, saving, publishing, stopping, which stages are unfinished, the company in a query | 14 | 14 (one after the new test) |
| The tools: a dead job, the minute's grace, starting and the races, approving, the status | 14 | 14 |
| A run's id: the company first, a real company id, at most 100 characters | 3 | 3 |
| The table: forced row-level security, the policy, the grants, one unfinished report a year | 4 | 4 |
| The config: the Workflow's name, its class exported | 2 | 2 |

Some bugs were caught by a test running out of its 30 seconds. For example, with a code fault tried again like a database that did not answer, the job waits 10, 20 and then 40 seconds before it gives up.

## On the live server

Deployed to the second Cloudflare account as version `f6a6a468-32cb-4882-bbf3-008906588e2e`; the deploy also made the Workflow `learn-mcp-step-13-generate-sales-report`. The data is on the `step-13` branch of the second Neon project. Two new test companies were signed up and connected as a chat app would, with the sample data copied in, and the second one moved to its own database for the checks.

- **The first minute.** Right after the deploy, the protected-resource document and the sign-in page answered 500. A moment later every page answered 200, and has since. Steps 11 and 12 did the same. The cause is not known yet. A guess: `wrangler secret put` had made the Worker a moment before, as an empty placeholder, and the new version was still reaching Cloudflare's machines. At the next deploy the log stream starts first, to see.
- **The report check: 20 of 20 passed.** A report of 2026 was made in about 7 seconds, with the same totals as `get_sales_summary` (112 orders, Rs 5,776,770) and the same best product. It was published as soon as an admin approved it. The second company, in its own database, got its own report, which the first could neither see nor approve.
- **What Cloudflare shows of a run.** `wrangler workflows instances describe` shows what the dashboard shows: the 16 steps in order (the twelve months, the ranking, saving, the wait for the approval event, publishing), each with its saved result, and every one succeeded. A month's saved result is its totals, and the ranking's holds the best products and customers. So Cloudflare keeps some of a company's figures with each run, as TENANCY.md says.
- **The earlier steps' checks, on this server.** Step 12's import check: 17 of 18. Step 11's draft and write-limit check: 29 of 30. In each, the one that failed counts the tools and expects that step's number (24 and 22): this server has 27. The import of 62 rows finished in about 125 seconds.
- **The three screens,** in headless Chrome against the live Worker: 80 of 80 checks for each company.
- **The MCP Inspector** verified the skills for each company: "Verified 1 skill and 2 files: no conformance errors".
- **From the log stream:** 473 invocations, every one ok, no exception. Each report's run was one invocation of the Workflow's `run`: 78 and 90 ms of CPU in all for its 16 steps, about 5 to 6 ms a step, over about 7 seconds. (The Free plan allows 10 ms of compute a step; the stream shows only an invocation's total.) One `report_done` line for each report, published, with `"changed":true`. The import's queue messages used a median of 104 ms of CPU, at most 143; calls to `/mcp` a median of 26 ms, at most 151; the sign-in server a median of 86, at most 260. Those are over the Workers Free plan's 10 ms an invocation, as in earlier steps, and every one was ok.
- **Afterwards** the second test company was moved back to the shared tables, so that the dedicated database is free for a company of my own when I try the step in Claude and ChatGPT.

## Trying it in Claude and ChatGPT

After signing up on the server and the sample data is copied into your company:

1. `Make me a sales report of 2026.`
2. `How is my report doing?` and, while it is being made, ask again a little later.
3. `What does it say? Which month was best?`
4. `Approve the report.` (as an admin)
5. `Is it published?`

Signed in as a member who is not an admin, step 4 should be refused.

**Runs in the Cloudflare dashboard.** In the dashboard, open **Compute**, then **Workflows**, and choose `learn-mcp-step-13-generate-sales-report`. Each report is one instance, named `org_<company>_report_<report id>`, the run id that `start_sales_report` returns. An instance shows its steps in order, what each returned, how many times each was tried, and what it is doing now, such as waiting for the approval.

**Seeing a failed step retried.** The tests do it: `mockStepError` makes the step `read 2026-03` fail twice, and the job tries it again and finishes (`test/sales-reports.test.ts`). On the live server a step is retried whenever the database does not answer, and the dashboard shows the extra tries on that step.

## The files

| File | What it holds |
| --- | --- |
| `src/sales-report-workflow.ts` | The Workflow: its steps, the wait for approval, and the last check before publishing |
| `src/sales-reports.ts` | The `sales_reports` table's queries, and what each step reads and writes |
| `src/report-tools.ts` | `start_sales_report`, `get_report_status` and `approve_report` |
| `src/tenant.ts` | `tenantRunId`: a run's name, with the company first |
| `db/migrations/0019_sales_reports.sql` | The `sales_reports` table, under forced row-level security |
| `test/sales-reports.test.ts`, `tests/tenancy/sales-reports.test.ts` | The tests of this step |

## Tests

In a clean copy that holds only the files git would commit (201 files, no secret among them), after a fresh `npm ci`: the type check passes, the Worker bundles (1,005.61 KiB gzipped), **897 tests in 44 files pass**, 157 of them in `tests/tenancy/`, and the retrieval question set passes (10 of 10 found in the top three, 2 of 2 abstained).

The tests of this step:

- **`test/sales-reports.test.ts`, 32 tests.** Starting a report, with its run's id; the same year twice; the inputs; a lost job closed; the minute's grace for a report being started; two calls finding the same lost report. The job's figures against the database; a step tried again; a step that keeps failing; the note tried again; a report closed meanwhile; a code fault not tried again; a run this server did not start; the log line. Each step's database work run twice. Publishing after approval; a member refused; approving too early, a stopped report, or one whose job is gone; expiry; publishing that keeps failing; an approval that cannot be read. The right to approve as things stand when the job runs: an admin made a member after approving through `approve_report`, or before the approval reached the job; the asker removed before approval, or while the report is made (after March, before the ranking, before saving); an admin of another company. The Workflow's name in the config; the rules of a run's id; the list of reports and a job that is gone; what counts as a job that is gone.
- **`tests/tenancy/sales-reports.test.ts`, 5 tests,** in [TENANCY.md](TENANCY.md).
- **Changed for this step:** `test/data-matrix.test.ts` (every query of the reports runs inside `forTenant` and names the company; the other company's report cannot be seen, listed or approved even with row-level security out of the way), `test/sales.test.ts` (27 tools), `test/write-limit.test.ts` (twelve tools that write), `test/database.test.ts` (migration 0019) and `test/every-tool.ts`.

**A test must not end while a report's run is in the middle of a step.** The test database is PGlite, with one connection that every test shares. A run thrown away in the middle of a step kept it, and every other test waited 20 seconds for it to be taken back: the first full run after the review's fixes had 8 tests time out, in five files. Now each test lets its runs finish, or reach the wait for approval, before it ends. No connection has been taken back since, and the whole suite takes about 40 seconds.

## How to run, test and deploy

```bash
cd step-13-cloudflare-workflows
npm install
npm run auth:local     # the sign-in tables, on this computer
npm run dev            # the server on this computer, with its Workflow, queue and Durable Object
npm test               # every test
npm run check:bundle   # bundle the Worker as a deploy does, without deploying
npm run deploy         # only when it is meant to be published
```

The Workflow is created by the deploy itself.

## What is not covered

- **Four eyes.** An admin may approve a report they asked for themselves.
- **Cancelling a report.** It runs until it is published, refused, expires or fails.
- **Restarting a run by hand** in the dashboard is not tested. By the code, its first step would find a report that has moved on, change nothing, and end the run.
- **The current year** is reported as far as it has gone, with the months to come at nothing.

## The second model's review

An independent review by another Claude model, in a separate session that could only read: the code, the step's README, `AGENTS.md`, `SUBMITTING.md` and Cloudflare's Workflows docs. It graded correctness 7/10, security and tenant isolation 9/10, and clarity for a learner 8/10. What it found, and what was done:

| # | Finding | What was done |
| --- | --- | --- |
| F1 | A publishing or note step that ran out of tries left the report waiting for good, and `approve_report` then blamed the database | Publishing is caught like the other steps, and marks the report failed. The note steps have eight tries over about two hours. `approve_report` checks the job first, and says plainly when the approval could not be handed over. Tests: publishing keeps failing; approving a report whose job is gone |
| F2 | Any error while asking Cloudflare about a job counted as a dead job, which could close a live report | Only "no such run" (`instance.not_found`) counts. Anything else is "unknown", and the report is left alone. Test: each kind of error, and the runtime's own answer for a run that does not exist |
| F3 | A second call, in the moment between recording a report and starting its job, could close it; and after a lost report was closed, another caller's new report could be started twice | A report recorded less than a minute ago gets that minute to start its job. After closing a lost report, a report that someone else has just recorded is given back, not started again. "Already exists" from Cloudflare never marks a report failed. Test: the minute's grace, and closing the report after it |
| F4 | The note that a report stopped logged an outcome it had not applied | The note returns where the report really is, and the log line says whether this write changed it (`changed`). Publishing says so too |
| F5 | An approval that could not be read was recorded as "nobody approved in time" | It fails the report, with its own reason. Test: an approval in the wrong shape |
| F6 | No test ran a step's work twice; the demotion test went around `approve_report`; the cross-company tests leaned on each other | A test runs each step's database work twice and compares. A test approves through `approve_report` and makes the admin a member before the job publishes. Each cross-company test takes a year of its own |
| F7 | Differences from the README, not explained | Renamed as the README names it (`generate_sales_report`, class `GenerateSalesReport`), and the run id is returned. The rest is in "How it differs from the README" |
| Nits | The approval event carried no company; a list gave every report's full figures; stage lists written out again; a config comment in the wrong place; the year's totals read twice; months read for a stopped report; code faults retried; wrong comments and texts; one weak test | All done. The event carries the approver's envelope. A list leaves the figures out. The tools take the stage lists from one place. The year's totals are its months added up. A stopped report ends its job at the next month. A code fault is a `NonRetryableError`. Comments, texts and the test fixed |
| Not changed | `approve_report` could be marked destructive | It replaces and removes nothing, and it is itself a person's approval, so it stays "adds once". The compatibility date is explained above |

## Tags

- `step-13-done`: the step as built.
- `step-13-done-v2` (2026-12-06): the compatibility date is now 2026-12-01, the day the step was made, in UTC. The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 897 tests, the type check and the deploy dry run pass. No tool, table or test changed. After my commit (`18dd1ac`) and GitHub's tests on it, Claude deployed the step again that day, as version `6d32790a-a0c8-40c6-a0fd-07b640e05e3c`, and the server answers as before: it asks for sign-in.

## Reflection

**Learned:** A queue is good for many independent pieces of work, whereas a workflow is one job of steps in order, and it can wait in the middle of the steps. If a job step is done and then it went to a pause state, after it came back it does not rerun the steps; their saved value will come back there. It is safe to run twice when any failure occurs or a step is half done. On the Free plan Cloudflare keeps finished work for just 3 days, so it is saved to Neon. It also checks the person's role before the action, so it checks the authority at run time, like Step 12.

**Hard:** Why a crash does not start the whole year again; the example of the recipe checklist with ticks helped me to understand it.

**Next on my own:** The Cloudflare Workflows docs (developers.cloudflare.com/workflows), and book lesson 20.14.

The full version, and every lesson I studied for this step: [study-notes/step-13-cloudflare-workflows.md](../study-notes/step-13-cloudflare-workflows.md)
