# Step 14: Long-running Work with Tasks — Study Notes

> **Status:** complete — 5 lessons and my reflection.
>
> **What this step builds:** the standard **MCP Tasks** extension on top of Step 13's Workflow. `generate_sales_report` answers a chat app that supports Tasks with a **task handle at once**; the app follows it with `tasks/get` until the result is the made report; a report of **more than a year** first asks the person to **confirm** (`input_required`, answered with `tasks/update`); `tasks/cancel` stops it; another company's task is "Task not found"; a person removed while their task waits gets it cancelled; Step 13's tools still work for apps without Tasks; and a **TaskStatus** screen shows progress, then the report. Live at `https://learn-mcp-step-14.translator2.workers.dev/mcp`.
>
> **Code:** [`step-14-tasks/`](../step-14-tasks/) — `src/report-tasks.ts`, `src/report-jobs.ts`, `src/report-views.ts`; migration 0020.
>
> **Builds on:** [Step 09](step-09-generative-ui-mcp-apps.md) (screens), [Step 13](step-13-cloudflare-workflows.md) (the Workflow).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Why Tasks:** `get_report_status` is our own tool, known only through its description; `tasks/get` is a standard method any Tasks-capable app already knows.
- **Where a task's status comes from:** the report's row in Neon and Cloudflare's run status — so any copy of the Worker can answer.
- **Asking first:** a colleague who tries to answer for the asker is refused, and the report keeps waiting.
- **Who may cancel:** the person who asked, or an admin — not another member.

---

## Lesson 1: What a Task is — the standard way to say "come back later"

**In Step 13** I made my **own** way to follow a long job: `start_sales_report` returns an id, and Claude calls **my** tool `get_report_status` to check. It works — but only because Claude reads my tool descriptions. Every server invents its own version.

**The picture: a dry cleaner's ticket.** Every dry cleaner in the country uses **the same kind of ticket**: hand in your clothes, get a ticket, come back and say the number. You don't need to learn each shop's own system. **MCP Tasks** is that standard ticket for long work (`step-14-tasks/NOTES.md:25`):

| Part of a Task | Means |
| --- | --- |
| **A task handle** | When a chat app says it supports Tasks, a tool may answer **at once** with a task handle (`resultType: "task"`), and do the work in the background |
| **`tasks/get`** | The chat app asks how it's going, as often as the server's `pollIntervalMs` says — here every **5 seconds** |
| **The status** | `working`, `input_required`, `completed`, `failed` or `cancelled`. The last three are **final** — they never change again |
| **The result** | A `completed` task carries what the tool would have returned |
| **`tasks/update`** | The app sends a person's **answer** to a question the task asked (Lesson 3) |
| **`tasks/cancel`** | Asks the server to **stop** (Lesson 4) |

These are **standard MCP methods**, on the same `/mcp` — not tools I invented. So any chat app that supports Tasks knows how to follow **any** server's long jobs.

**Two rules** (`NOTES.md:32`):

- A server must **never** answer with a task to a request that didn't say it supports Tasks.
- There is **no `tasks/list`** — nobody can list the tasks there are.

**Which apps support it** (client support matrix, read 1 December 2026, `NOTES.md:89`):

| Client | Tasks |
| --- | --- |
| Claude (web), Claude Code | ✅ yes |
| Claude Desktop, ChatGPT, MCP Inspector | not marked |

**The fallback** for apps without Tasks (`NOTES.md:100`): `generate_sales_report` just answers with the report's id (like `start_sales_report`), and **Step 13's tools still work** — `start_sales_report`, `get_report_status`, `approve_report`. The two-doors idea again.

### My discussion

> **I asked** for this lesson in simpler words.

**The simpler version I was given:**

**The problem.** A report takes minutes. Claude can't sit and wait that long for one answer. It needs a way to say **"I'll come back later"**.

**Step 13's way:** we built **our own tools** for it — `start_sales_report` (start) and `get_report_status` (check). Claude only knows how to use them because it **reads our descriptions**. Every server makes up its **own** version.

**Step 14's way: MCP Tasks — a standard ticket.** Like a **dry cleaner's ticket**: every shop uses the **same kind** of ticket, so you never have to learn a new system.

**It works in 3 moves:**

1. Claude asks for a report → the server gives a **ticket at once** (a "task").
2. Claude asks **"how's my ticket?"** every 5 seconds (`tasks/get`) → the answer is one of: *working*, *needs your answer*, *done*, *failed*, *cancelled*.
3. When it's **done**, the ticket hands over the **finished report**.

**Who understands this ticket?** Claude on the web — yes. ChatGPT — not yet. So for ChatGPT, **Step 13's old tools still work** (two doors again).

> **Question:** what's the difference between Step 13's `get_report_status` tool and Step 14's `tasks/get`?
>
> **My answer:** "`get_report_status` is like phoning the shop to ask 'is my order ready?' `tasks/get` is a tracking number that any courier app checks for you."
>
> **Feedback:** A good picture. In plain terms: `get_report_status` is **our own tool**, which Claude only knows how to use by reading its description; `tasks/get` is a **standard MCP method**, which any chat app that supports Tasks already knows how to use, for any server.

---

## Lesson 2: One task = one Workflow run — and how its status is worked out

**The picture:** the dry cleaner's ticket number **is** the number on the bag of clothes in the back. Look up the bag, and you know how the order is going.

A task's id **is** the id of its report's Workflow run (Step 13): `org_<company>_report_<report id>` (`step-14-tasks/NOTES.md:34`).

- The report id is a **random UUID**, so a task id **can't be guessed**.
- Any copy of the stateless Worker can answer for any task — the status comes from **the report's row in Neon** (which the Workflow's steps keep up to date) and from **what Cloudflare says of the run**. Nothing is kept in memory (Step 1's rule).

**How the report's stage becomes the task's status** (`NOTES.md:38`):

| The report's stage (Step 13) | The task's status |
| --- | --- |
| `starting`, `reading`, `summing` | `working`, with the progress in words: *"reading the orders, 7 of 18 months read"* |
| `confirming` (more than 12 months) | `input_required`, with a form — for the person who asked (Lesson 3) |
| Made (waiting for approval, published, or stopped after it was made) | `completed` — the made report is the result |
| `refused` or `failed` before it was made | `completed`, as a **tool error** that says why |
| `cancelled` | `cancelled`, with the reason |
| Being made, but its run has stopped | `completed`, as a tool error that says to ask again |

**Three rules** (`NOTES.md:48`):

- **A finished task never changes.** Its result holds only what is fixed once the report is made — its ids, period and figures. Whether an admin has published it since is for `get_report_status` to say.
- **A task here is never `failed`.** That status is for a protocol error; every way a report can end is a tool result or a cancellation.
- **A made report is the task's end.** Publishing it is a separate act, by an admin, with `approve_report` — as in Step 13.

### My discussion

> **Question:** Claude asks `tasks/get` and gets "working: reading the orders, 7 of 18 months read". Where does that information come from?
>
> **My answer:** "From the report's row in Neon and Cloudflare's run status."
>
> **Feedback:** Correct — the Workflow's steps keep the row up to date as they go, and any copy of the Worker can read it.

---

## Lesson 3: Asking first — confirming a report of more than a year

**The picture:** a **printing shop** that gets a huge order — 500 pages. Before printing, it **phones you**: *"This is a big job, it will take a while. Go ahead?"* Only **you** — the person who placed the order — can say yes.

A report of **13 to 24 months** is bigger and slower, so it **asks first** (`step-14-tasks/NOTES.md:53`). Its task becomes **`input_required`**, with this form:

> This sales report covers 18 months, 2025-01 to 2026-06: 74 orders to read. A report of more than 12 months takes longer. Make it? If nobody answers within 1 day, it is cancelled.

(The form as the local check got it, for a company with the sample data.)

**How the answer travels:**

1. The chat app shows the form to the person, who answers.
2. The app sends the answer with **`tasks/update`**.
3. The answer goes to the Workflow run as an **event** — the run has been waiting with `step.waitForEvent` (Step 13's tool), for **at most 1 day**.
4. The run **checks the answer** in a step of its own, as things stand **right then**.

**The checks** (`NOTES.md:61`):

- **The answer must come from the person who asked for the report**, in the report's company — otherwise the report is cancelled. (`tasks/update` already refuses anybody else; the run checks again, because it reads the event as **data**.)
- **That person must still be a member.** Someone removed while the report waited can no longer say yes — the report is cancelled, with that reason. (Step 12's authority at run time again.)
- **Yes** → the report is made. **No**, or **no answer within a day** → cancelled. **Closing the form without answering** → cancelled, with its own reason, so it can be told apart from a no.

**In apps without Tasks** (Lesson 1's fallback): a report of more than 12 months is **refused** there, with the reason — its question needs a task.

### My discussion

> **Question:** Ali asks for an 18-month report. Before he answers the form, Sara (a colleague in the same company) tries to answer "yes" for him. What happens?
>
> **My answer:** "Sara is refused, and nothing changes. The report keeps waiting for Ali."
>
> **Feedback:** Correct. `tasks/update` checks the caller first: only the person who asked may answer, so Sara is told she can't, and no answer reaches the run. (If an answer from someone else ever did reach the run, its own check would cancel the report — a second lock.)

---

## Lesson 4: Cancelling — and a person removed while their task waits

### Who may do what with a task

**The picture:** at the dry cleaner, **anyone from your office** may ask *"is our order ready?"*, but only **the person who placed it** can change it — and only **they or the manager** can cancel it.

Every call is checked against the caller of that very request (`step-14-tasks/NOTES.md:73`):

| Method | Who may | Anybody else |
| --- | --- | --- |
| `tasks/get` | Any member of the report's company (reports are the company's) — only the person who asked is shown the question | "Task not found" |
| `tasks/update` | **Only the person who asked** | A colleague is told so; anybody else gets "Task not found" |
| `tasks/cancel` | **The person who asked, or an admin** | A colleague is told so; anybody else gets "Task not found" |

**Another company's task is "Task not found"** — in the same words as an id nobody has (the same idea as every step since Step 4).

### Cancelling

`tasks/cancel` marks the report **cancelled** and **terminates its Workflow run** (`NOTES.md:17`) — so the work really stops, not just the ticket.

### A person removed while their task waits (`NOTES.md:68`)

If Ali is **removed** from the company while his 18-month report waits for **his** answer, nobody can ever answer it. So:

- **`remove_member` cancels every report that waits for that person's answer**, with the reason, terminates their runs, and says how many in its answer.
- If they were removed some other way, the report gives **that** reason (not "nobody answered") when its day runs out.
- It doesn't block those months meanwhile: a colleague who asks for the same months closes it and gets a report of their own.

This is the Step 14 checklist's test: *"a test removes the user while the task waits in `input_required`, and the task is cancelled instead of continuing."*

### My discussion

> **Question:** an admin wants to stop Ali's report, but Ali didn't ask them to. Is the admin allowed to cancel it? Why might that be useful?
>
> **My answer:** "No, only that person can cancel the report, that is Ali."
>
> **Feedback:** Not quite — `tasks/cancel` is allowed for **the person who asked, or an admin** (`step-14-tasks/NOTES.md:80`). It's useful because an admin looks after the whole company: Ali may be away and never answer his report's question; the report may have been asked for by mistake and be using up the company's daily limit; or it may be reading the wrong months. Checking is open to every member; answering is only for Ali; stopping is for Ali or an admin.
>
> **Quick check:** Sara is a member (not an admin) in the same company. Can she cancel Ali's report?
>
> **My answer:** "No, only Ali or an admin can cancel."
>
> **Feedback:** Correct.

---

## Lesson 5: The TaskStatus screen, one company only, limits, testing, and decision cards

### The TaskStatus screen (`step-14-tasks/NOTES.md:105`)

**The picture:** a **parcel tracker** on your phone — a progress bar while it's on its way, and the delivery photo when it arrives.

A new screen, `task-status`, built into the **same one page** as Step 9's three screens. While a report is being made it shows **how far it has got**, as a bar a screen reader can read, and asks the chat app to check again every 5 seconds; when it's made, it shows **the report**. It is the screen of `generate_sales_report`, `start_sales_report` and `get_report_status`, so it works with Tasks **and** with the fallback tools. A test checks every kind of answer against the screen's shape (Step 9's contract).

### One company only (`NOTES.md:111`)

- **A task id starts with the company** and is looked up in the caller's own company only — anything else is "Task not found".
- **The run carries the tenant envelope**, and the answer to its question carries the **answering** request's envelope. The run checks both, and the person's membership, **before it reads a single month**.
- **Every query runs through `forTenant`**, under row-level security, naming the company as `$1`.

### What the Free plan allows (`NOTES.md:119`)

- A 24-month report is about **30 Workflow steps**; the account may run **3,000 steps a day**.
- Waiting for an answer uses **no CPU**, and doesn't count against the 100 runs at once.
- A task is checked every **5 seconds** (every **30 seconds** while it waits for an answer) — one request each, out of 100,000 a day.
- **At most 50 new reports a company a day** — so one company, or one runaway loop, can use at most half of the account's 3,000 steps. Limits per plan come with billing (Step 20).

### Which tool when — now with Tasks (`NOTES.md:133`)

| | Is |
| --- | --- |
| **Task** (Step 14) | How a chat app follows long work in a **standard** way — here, the face of a Workflow run |
| **Workflow** (Step 13) | One job with ordered steps, waits and a status |
| **Queue** (Step 12) | Many independent pieces of work |
| **Durable Object** (Step 11) | Small per-person state that must always be exact |

### Proof

- **952 tests** pass (`NOTES.md:225`).
- **Planted bugs: 43 of 46** were caught at first; the three that got through each now have a test that catches them (`NOTES.md:162`).
- **The MCP Inspector doesn't support Tasks yet** (`NOTES.md:131`), so the task flow was checked with the extension's own client instead.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **46** | **The standard MCP Tasks extension** on top of the Workflow, with Step 13's tools kept as the fallback | 📘 Bootcamp (Step 14 README; `AGENTS.md`: keep extension steps, note support, keep a standard fallback) | Any app that supports Tasks can follow the report; apps without it still work | Two ways to follow the same report |
| **47** | **A task id = the Workflow run's id**, status read from the report's row and the run | 🤖 Built in this step | Stateless: any copy of the Worker can answer; a task can't be guessed | The stage-to-status mapping must be kept right |
| **48** | **Ask first for more than 12 months** (`input_required`), only the asker may answer, and the answer is checked again in the run | 📘 Bootcamp (Step 14 README's `input_required` and the removal test) | A long report is confirmed by the person who asked, and a removed person can't say yes | The 13–24-month report needs a Tasks-capable app |
| **49** | **Cancel = mark cancelled + stop the run**; removal cancels a waiting report; **50 reports a company a day** | 📘 Bootcamp (cancel terminates the run); 🤖 the daily limit | Work really stops; one company can't use up the account | The limit is fixed until billing (Step 20) |

---

## My reflection (in my own words)

**Learned:** MCP Tasks are the standard ticket for long tasks. `tasks/get` is known by any Tasks app, while `get_report_status` is only known through its description. As of 1 December, the support matrix marks Claude web and Claude Code. One task is one workflow run, because the task id is the id of the workflow run, so the status comes from Neon + Cloudflare, not from memory. A bigger report of more than 12 months confirms first, and its task becomes `input_required`: a form, then `tasks/update`. Everyone in the same company can check (another company gets "Task not found"); only the person who initiated the task can answer; the person who initiated the task or an admin can cancel. If you remove a person while the task waits for their answer, the task will get cancelled immediately; a report that is already being made stops at its next step.

**Hard:** Why are Tasks needed if Step 13 works? I understand that in Step 13 we had custom tools, and the model has to remember them to keep calling them, i.e. `get_report_status`. In Tasks we just track its progress once started, like a courier tracking number, and follow it until it's completed its task.

**Next on my own:** The MCP Tasks docs (modelcontextprotocol.io/extensions/tasks).
