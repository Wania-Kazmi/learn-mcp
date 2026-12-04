# Step 13: Durable Jobs with Cloudflare Workflows — Study Notes

> **Status:** complete — 5 lessons and my reflection.
>
> **What this step builds:** a member asks for a **year's sales report** and gets a **report id back at once**; the report is made in the background by a **Workflow** that survives restarts and retries what fails; the model follows it with a status tool; it is **published only after an admin approves it** — and only if that admin is still an admin, and the person who asked is still a member, at the moment of publishing. Live at `https://learn-mcp-step-13.translator2.workers.dev/mcp`.
>
> **Code:** [`step-13-cloudflare-workflows/`](../step-13-cloudflare-workflows/) — `src/sales-report-workflow.ts` (the Workflow), `src/report-tools.ts`, `src/sales-reports.ts`; migration 0019.
>
> **Builds on:** [Step 07](step-07-multi-tenancy.md) (the envelope), [Step 12](step-12-queues.md) (background work, authority at run time).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Workflow or queue:** the report is one job whose steps must happen in order and wait for a person; a queue is for many separate pieces of work.
- **Saved steps:** after a crash in month 9, only month 9 is read again — months 1–8 return their saved results, and months 10–12 run for the first time.
- **Forward-only steps:** publishing twice doesn't publish twice, because publish only moves a report that is waiting for approval.
- **Authority at publish:** an admin who approved on Monday and was demoted on Tuesday can't get the report published on Wednesday — the role is checked again right before publishing.

---

## Lesson 1: What a Workflow is — one long job, in saved steps

**The problem:** Stockroom wants a **year-end sales report**. It has to read twelve months of orders, add them up, rank the best products and customers — and then **wait for a manager to approve it** before it's published. That could take minutes of work, and **days** of waiting for the approval.

A queue (Step 12) is good for **many independent pieces** of work. This is different: **one job, with steps in order, and a wait in the middle**.

**The picture: a recipe with a checklist.** A cook follows a long recipe and **ticks off each step** as it's done. If she's called away and comes back — or someone else takes over — she looks at the ticks and **carries on from the first unticked step**, instead of starting the whole dish again. And one step says *"wait until the manager tastes it"* — she can leave it there for hours.

A **Workflow** is that recipe with a checklist (`step-13-cloudflare-workflows/NOTES.md:21`):

| Word | Means |
| --- | --- |
| **Durable execution** | A job is written as **named steps**, and Cloudflare **saves what each step returns**. After a restart or a failure, finished steps hand back their saved result at once, **without running again** — the job picks up where it left off |
| **A step (`step.do`)** | One named piece of work whose result is saved — the "tick" |
| **Waiting (`step.waitForEvent`)** | The job can wait for an event from outside — here, an admin's **approval** — for at most **7 days**, using **no CPU** while it waits |
| **An instance** | One run of the Workflow, with its own id and status that any copy of the Worker can look up |

**Three tools drive it** (`NOTES.md:9`):

| Tool | Who | Does |
| --- | --- | --- |
| `start_sales_report` | Any member | Starts a report of a year and **answers at once** with the report's id |
| `get_report_status` | Any member | Shows how it's going — the month it's reading, or the finished report |
| `approve_report` | **Admins only** | Approves a finished report, so the job can publish it |

### My discussion

> **Question:** why is this report a Workflow and not a queue like Step 12's import?
>
> **My answer:** "Because the report is one job whose steps must happen in order and wait for a person. A queue is for many separate pieces of work that don't depend on each other."
>
> **Feedback:** Correct.

**Queue or Workflow — side by side** (added to my notes after the lesson):

| | Step 12 import (Queue) | Step 13 report (Workflow) |
| --- | --- | --- |
| **The work** | 300 separate rows, in any order | One job: read 12 months → rank the year → save → wait for approval → publish |
| **Do the parts depend on each other?** | No — row 7 doesn't need row 6 | Yes — ranking needs all 12 months first |
| **Waiting** | Can't wait for a person: a message is deleted after 24 hours on Free | `waitForEvent` waits up to 7 days for an admin's approval, using no CPU |
| **After a crash** | The whole message is tried again | Finished steps return their saved results, so the job carries on where it stopped |
| **Status** | My own counts in the database | Cloudflare itself reports the run: running, waiting, complete… |

Sources: `src/sales-report-workflow.ts:1–19`, and the bootcamp rule in `AGENTS.md`: Queues for many independent pieces of work; Workflows for one job with ordered steps, waits, per-step retries and a status.

**Picture:** a queue is like posting 300 separate letters, each delivered on its own. A Workflow is like cooking a recipe: the steps go in order, you can pause and wait for the oven or for someone to taste it, and if you're interrupted you don't start again from scratch.

---

## Lesson 2: The report's steps — and what happens when one fails

**The picture:** the recipe's checklist, with each line ticked as it's done.

**The job, one run per report** (`src/sales-report-workflow.ts:10`):

```
read 2026-01 ... read 2026-12   twelve steps, a month each: the month's orders,
                                units and revenue, added up by the database
rank the year                   the year's best products and customers
save the report                 the report waits for an admin now
wait for an admin's approval    waitForEvent, for at most 7 days
publish the report              after a last check of both people's rights
```

Each line is a `step.do(...)` with a **name**, and Cloudflare **saves** what it returns.

**Why 12 small steps, not one big "read the year"?** If the job is restarted after month 8, months 1–8 are **already ticked**: their saved totals come back at once, and the job only reads months 9–12 again. One big step would start the whole year again.

**When a step fails** (`step-13-cloudflare-workflows/NOTES.md:21`):

| What failed | What happens |
| --- | --- |
| A passing problem — e.g. the database didn't answer | The step is **tried again**: three more times, waiting **10, 20, then 40 seconds** |
| A fault in the server's own code | It would fail the same way every time, so it's thrown as a **`NonRetryableError`** — not tried again |
| A step that keeps failing | The job **catches it**, notes **why the report stopped** in a step of its own (with many more tries — eight, over about two hours), and ends. The year can be asked for again |

**Consistent with the other tools** (`NOTES.md:40`): a month's totals come from the **same query** as `get_sales_summary`, and the ranking from the **same questions** as `answer_business_question` — so a report never disagrees with what the other tools say about the same days ("one rule, one place" again).

### My discussion

> **Question:** the job crashes while reading month 9. When it restarts, which months does it read again, and why not all 12?
>
> **My answer:** "Only month 9 is read again. Months 10–12 are then read for the first time. Why not all 12? Cloudflare saved the result of each finished step (months 1–8). On restart, those steps return their saved result at once and don't run again. Month 9 never finished, so it had nothing saved, and it runs again. And it's safe: reading a month twice gives the same numbers."
>
> **Feedback:** Correct — and more precise than the lesson's own wording ("reads months 9–12 again"): only month 9 is *re*-read; months 10–12 had never run. The last point leads straight into Lesson 3.

---

## Lesson 3: Safe to run twice, and nothing left half done

**The picture:** a cashier who might press "add to total" **twice by accident** — so the till is built so that pressing it twice gives **the same total**, not double.

A step can run **again**: after a failure, or when its result wasn't saved in time. So **every step must be safe to run twice** — **idempotent** (the same idea as Step 12's rows). How each step manages it (`step-13-cloudflare-workflows/NOTES.md:28`):

| Step | Why it's safe to run twice |
| --- | --- |
| `read 2026-01` … `read 2026-12` | Reading a month gives the **same numbers** again; the "months read" count only moves **forward** (`greatest()`) |
| `rank the year` | Besides moving the report forward once, it **only reads** |
| `save the report` | It only moves a report that is **still being made** — a saved one is left as it is |
| `wait for approval` | An approval sent **before** the job gets here is **kept** until it does |
| `publish the report` | It only moves a report that **waits for approval** — a published one stays as it was |

The rule behind all of them (`src/sales-report-workflow.ts:26`): *"the writes only move a report forward: a report that is saved already, published already or stopped already is left as it is."*

**Nothing left half done** (`NOTES.md:42`):

- **A step keeps failing →** the job marks the report **failed**, with the reason, in a step of its own with **many more tries** (eight, over about two hours) — so a report is never stuck "in the middle".
- **Nobody approves in time (7 days) →** the report **expires**.
- **The job dies anyway →** `get_report_status` says so, `approve_report` refuses to send an approval nobody would read, and `start_sales_report` closes that report and **starts the year again**.

**And the report outlives the run** (`NOTES.md:15`): on the Free plan, Cloudflare keeps a **finished run for only 3 days** — so the report itself is saved in **Neon** (migration 0019, `sales_reports`, under row-level security), **for good**.

### My discussion

> **Question:** the "publish" step runs twice by accident. Why doesn't the report get published twice?
>
> **My answer:** "Because publish only moves a report that is waiting for approval."
>
> **Feedback:** Correct. The first run moves it from "waiting for approval" to "published". The second run finds it is no longer waiting, so it leaves it as it is — and says it was published already.

---

## Lesson 4: Waiting for an admin's approval — and checking rights again before publishing

**The picture:** a **cheque that needs a manager's signature**. The cashier writes it and **waits** for the signature — maybe for days. And right before the cheque goes out, the bank checks: **is the person who signed still a manager here?**

**Waiting.** After saving the report, the job stops at `wait for an admin's approval` (`step.waitForEvent`), for **at most 7 days**, using no CPU. An admin calls **`approve_report`**, which sends the **approval event** to that run, and the job wakes up and continues to **publish**.

**Checking rights again, right before publishing** (`step-13-cloudflare-workflows/NOTES.md:43`). Publishing is the consequential act, and it can happen **long after** the request that started the job. So right before publishing, the job asks the sign-in database **again**:

- Is the **approver still an admin** of this company? If not → the report is **refused**, not published.
- Is the **person who asked for it still a member**? If not → refused too.

This is **Step 12's "authority at run time"** again — the same idea as the import checking the role before every row. And every earlier step also rebuilds its context from the run's envelope, so a person removed while the report is being made **stops it at the next step**.

**The approval itself isn't trusted blindly** (`NOTES.md:52`):

- The approval event carries the **approver's own envelope**. An approval from **another company counts as none**.
- The job **looks the approver's role up itself**, in the report's own company — an admin of another company is **not** an admin here.

**Bookkeeping:** a note written when nobody's authority stands behind it (refused, expired, failed) is written under a separate identity, **`report-bookkeeping`**, and the log line says so — the same idea as Step 12's `import-bookkeeping`.

### My discussion

> **Question:** Sara (an admin) approves a report on Monday. On Tuesday she's demoted to member, and the job only reaches "publish" on Wednesday. Is the report published? Why or why not?
>
> **My answer:** "No, it's refused, because her role is checked again before publishing."
>
> **Feedback:** Correct — and this is exactly the test the step's checklist asks for: *"does not publish when the admin approves with approve_report, and is made a member before the job publishes"* (`test/sales-reports.test.ts:556`).

---

## Lesson 5: One company only, limits, testing, and decision cards

### Keeping reports to one company

**The picture:** every job card in the workshop has **the company's name printed at the top**, and you can only look up cards **with your own company's name**.

From `step-13-cloudflare-workflows/NOTES.md:56`:

- **The run starts with the tenant envelope** (company, person, request) — and **nothing else**. A run started with anything more, such as a role, acts on nothing.
- **A run's name starts with the company:** `org_<orgId>_report_<reportId>` (Cloudflare's names can't hold colons, so underscores stand in). The tools build it from the **verified** company — so another company's report id names a run that **doesn't exist** for you.
- **Status and approval look a report up in the caller's company only.** Another company's report is "no report", in the same words as an id nobody has.
- **Every query runs through `forTenant`**, under row-level security, in the company's own database.

Tests include *"does not publish for an approver who is an admin of another company"* (`test/sales-reports.test.ts:655`) and *"does not publish when the person who asked for it was removed before it was approved"* (line 596).

### What the Free plan allows (`NOTES.md:65`)

- **10 ms of CPU per step** — each step adds its month up in SQL and returns a few numbers.
- **3,000 steps a day** for the account — a report is about 16 steps, so about 180 reports a day.
- **A finished run is kept for 3 days** — that's why the report itself lives in Neon.
- **100 runs at once** — a run waiting for approval doesn't count.

**A second Neon project** (`NOTES.md:75`): the first Neon project was full (10 of 10 branches), so Step 13 starts a second free project, `learn-mcp-2`.

### Queue, Workflow or Durable Object? (`NOTES.md:88`)

| Tool | Fits | In my server |
| --- | --- | --- |
| **Durable Object** (Step 11) | Small per-person state that must always be exact | A draft order, a count of calls |
| **Queue** (Step 12) | Many independent pieces of work | The rows of an import |
| **Workflow** (Step 13) | One job with ordered steps, waits and a status | The year-end report |

### Proof

- **897 tests** pass, 157 of them on tenancy (`NOTES.md:172`).
- **Planted bugs:** **54 of 55** were caught at first. The one that slipped checked the company as `org_id = $1 or true` — leaving it to row-level security alone, and no test asked for **another company's report by its exact id**. A new test was added that does, and the bug was caught: **55 of 55** (`NOTES.md:117`).

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **41** | **A Workflow for the year-end report** — one job, ordered steps, a wait for approval | 📘 Bootcamp (`AGENTS.md`: Workflows for one job with ordered steps, waits, per-step retries and a status) | Survives restarts, retries each step, waits days with no CPU | Free plan keeps runs only 3 days |
| **42** | **Twelve month steps, each added up by the database** | 🤖 Built in this step (the README's "in pages" = a month) | A restart re-reads only the unfinished month; each step stays under 10 ms CPU | More steps per report (about 16) |
| **43** | **Every step only moves a report forward** | 📘 Bootcamp asks each step to be safe to retry; 🤖 the "forward only" rule | Running a step twice changes nothing more | Each write must check the report's stage |
| **44** | **Check the approver and the requester again right before publishing**; the approval is not trusted blindly | 📘 Bootcamp (`AGENTS.md`: "Authority at run time"; the Step 13 checklist's demotion test) | A demoted admin's approval can't publish anything | One more check at the end |
| **45** | **The report saved in Neon**, under row-level security | 🤖 Built in this step (migration 0019) | Runs vanish after 3 days on Free; the report must stay | One more table to keep in step |

---

## My reflection (in my own words)

**Learned:** A queue is good for many independent pieces of work, whereas a workflow is one job of steps in order, and it can wait in the middle of the steps. If a job step is done and then it went to a pause state, after it came back it does not rerun the steps; their saved value will come back there. It is safe to run twice when any failure occurs or a step is half done. On the Free plan Cloudflare keeps finished work for just 3 days, so it is saved to Neon. It also checks the person's role before the action, so it checks the authority at run time, like Step 12.

**Hard:** Why a crash does not start the whole year again; the example of the recipe checklist with ticks helped me to understand it.

**Next on my own:** The Cloudflare Workflows docs (developers.cloudflare.com/workflows), and book lesson 20.14.
