# Step 12: Background Imports with Queues — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** an admin can hand the server a **CSV file of orders** and get an **import id back at once**; the rows are imported **in the background**, each one **once**, however often a message arrives; a bad row is reported with its number and reason while the others go on; work for a person who was removed or demoted **stops before it writes**; and nothing of one company's import can reach another. Live at `https://learn-mcp-step-12.translator2.workers.dev/mcp`.
>
> **Code:** [`step-12-queues/`](../step-12-queues/) — `src/import-queue.ts` (the queue and its messages), `src/import-consumer.ts` (the background worker), `src/import-tools.ts`, `src/imports.ts`, `src/csv.ts`; migrations 0017–0018.
>
> **Builds on:** [Step 06](step-06-neon-production.md) (transactions), [Step 07](step-07-multi-tenancy.md) (the tenant envelope), [Step 11](step-11-durable-objects.md).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Why a queue:** saving 300 orders takes too long for one tool call, so the tool answers at once with an import id and the rows are saved in the background.
- **The message and its budget:** 10 rows plus the envelope; one run may ask the sign-in database 50 questions, and a 10-row message needs 11 — the 50-row version needed 51 and passed only because the laptop doesn't enforce the limits.
- **Each row once:** a message delivered twice finds its rows already done and skips them; a key per row allows one order.
- **Failures:** a bad row is noted with its reason while the others carry on; passing problems are retried; a message that keeps failing goes to the dead-letter queue and the import shows as stalled.
- **Authority at run time:** a person removed mid-import has every later row refused, because the role is checked again before each row.

---

## Lesson 1: Why a queue? Work that takes too long for one call

**The problem:** a sales manager has a spreadsheet of **300 orders** from last month and wants them in Stockroom. Saving 300 orders one by one takes a long time — far too long to do inside **one** tool call, while Claude waits. And the Worker has strict limits on how much it may do in one request (Step 1, and the Free plan).

**The picture: a restaurant ticket rail.** You give the waiter a big order, and he hands you a **ticket number straight away** — *"you're #47"*. The kitchen works through the tickets **in the background**, one after another. Any time, you can ask: *"how is #47 going?"*

A **queue** is that ticket rail (`step-12-queues/NOTES.md:21`):

| Part | In the restaurant | In my server |
| --- | --- | --- |
| **Producer** — puts work on the queue | The waiter pins the ticket | The tool `bulk_import_orders`, through the `ORDER_IMPORTS` binding |
| **The queue** | The ticket rail | A Cloudflare Queue, `learn-mcp-step-12-order-imports` |
| **Consumer** — takes work off | The kitchen | The same Worker's `queue()` handler, called by Cloudflare in the background |
| **The ticket number** | #47 | An **import id**, returned at once |
| **"How is it going?"** | Ask the waiter | The tool `get_import_status` |

**The two new tools** (`NOTES.md:9`):

- **`bulk_import_orders`** (admins only) — takes the text of a CSV file, checks it as a whole (header, size, each row's shape), records the import in Neon, puts the rows on the queue, and **answers at once** with the import id.
- **`get_import_status`** — rows imported, rows failed with reasons, and whether it's finished or stopped.

From `src/import-queue.ts:3`:

```ts
// A QUEUE holds messages. A tool (the producer) puts them on it and answers
// at once. Cloudflare then hands them, in batches, to this same Worker's
// queue() handler (the consumer), in the background (see import-consumer.ts).
```

### My discussion

> **Question:** why does `bulk_import_orders` answer with an import id straight away, instead of waiting until all 300 orders are saved?
>
> **My answer:** "Because saving 300 orders takes far too long for one tool call. So the tool hands the work to a queue and gives you a ticket (the import id) to check on it later."
>
> **Feedback:** Correct — that is the whole idea of a queue: answer at once, do the slow work in the background, and give a way to check on it.

---

## Lesson 2: What a message carries — 10 rows and the company "envelope"

**The picture:** the kitchen ticket says **which table** ordered (the company), **which waiter** took it (the person), and **a few dishes** — not the whole night's orders on one ticket.

The 300 rows are split into **messages of up to 10 rows**. Each message looks like this (`step-12-queues/NOTES.md:57`):

```json
{
  "envelope": { "orgId": "<the company>", "userId": "<the person>", "requestId": "<the call>" },
  "importId": "0f5c2b0e-…",
  "rows": [{ "rowNo": 1, "fields": ["2026-11-02", "Lahore Traders", "Cooking Oil 5L", "12"] }]
}
```

**The envelope** is **Step 7's `TenantEnvelope`** — built back then "for work that runs later". It carries the company, the person and the request, and **no role on purpose**: the role is looked up again when each row is written (Lesson 5).

**Why only 10 rows per message?** The **Free plan's limits** for one run of the consumer (`NOTES.md:41`):

| Free plan, per run | Limit | One message of 10 rows needs |
| --- | --- | --- |
| CPU time | 10 ms | small work per row |
| D1 (sign-in database) queries | **50** | **11** — the envelope check, plus each row's role check |

**A real bug, found by the second model's review** (`NOTES.md:51`): the first version used messages of **50 rows**. One message of 50 rows needs **51** D1 queries — one more than the limit — so its last row would fail on **every** try. It passed on my computer only because `wrangler dev` does **not** enforce these limits. Fixed by using 10 rows per message.

**Other settings in `wrangler.jsonc`** (`NOTES.md:41`):

| Setting | Value | Why |
| --- | --- | --- |
| `max_batch_size` | 1 | One message per run, to stay inside the limits above |
| `max_concurrency` | 2 | At most two consumers at once — one big import can't crowd out everything else on a small free database |
| `max_retries` | 3 | Three more tries, four in all |
| `dead_letter_queue` | `…-order-imports-dlq` | A message that keeps failing is set aside, not lost (Lesson 4) |

**Checked when the file arrives:** a row with more than 20 fields, a field over 1,000 characters, or a control character refuses the **whole file**, with the line — no real file of orders looks like that, and Cloudflare takes at most 128 KB per message.

### My discussion

> **I asked** to have Lesson 2 explained a bit more.

**The explanation I was given, step by step:**

**1. The file is cut into small messages.** 300 rows don't travel as one big parcel. The tool cuts them into **30 messages of 10 rows** each, and puts all 30 on the queue.

**2. Each message carries a label — the envelope.** Every message says **which company** and **which person** it belongs to (`orgId`, `userId`). The background worker has no pass (token) and no chat — so this label is the only way it knows whose work it is doing.

**3. Cloudflare wakes the worker once per message.** Each time, it hands over **one** message (`max_batch_size: 1`). One wake-up is called a **run** (an "invocation").

**4. Each run has a budget.** On the Free plan, one run may ask the sign-in database (D1) **at most 50 questions**. For one message the worker asks:

| Question to D1 | How many |
| --- | --- |
| "Is this envelope real — does this person still belong to this company?" | 1 |
| "Is this person still allowed to import?" — **before each row**, because rights can change while the import runs (Lesson 5) | 1 per row |

**5. Do the sums:**

| Rows in a message | Questions needed | Budget | Result |
| --- | --- | --- | --- |
| **10** | 1 + 10 = **11** | 50 | ✅ fits easily |
| **50** (the first version) | 1 + 50 = **51** | 50 | ❌ the 51st question is refused — the **last row fails on every try** |

**The picture: a delivery van that carries at most 50 boxes.** The driver's own clipboard (the envelope check) takes one place. With 50 parcels plus the clipboard, the **last parcel never fits** — on every trip. With 10 parcels, there's plenty of room.

**6. Why the laptop didn't notice.** `wrangler dev`, the local server, **doesn't enforce** Cloudflare's per-run limits — it lets the van carry any number of boxes. So the 50-row version passed on my computer and would only have failed on the real Cloudflare. The second model's review spotted it by reading Cloudflare's limits pages.

> **Question:** why did the 50-row message pass on my laptop but would fail on Cloudflare?
>
> **My answer:** "Because the laptop doesn't enforce Cloudflare's limits."
>
> **Feedback:** Correct — a passing local test proves nothing about Cloudflare's per-run limits. They have to be checked against Cloudflare's own numbers, and in a live run.

---

## Lesson 3: Each row imported once — even if a message arrives twice

**The picture:** a postman who **sometimes delivers the same letter twice**, to be safe. Your shop must not pay the same bill twice just because the letter came twice.

Cloudflare Queues promise **at-least-once delivery** (`step-12-queues/NOTES.md:21`): every message is delivered, but **now and then twice**. So every write must be **safe to repeat** — the word for that is **idempotent** (Step 2's `idempotentHint`).

**Four ways a row could be saved twice, and what stops each** (`NOTES.md:69`):

| What could happen | What stops it |
| --- | --- |
| The queue delivers a message **twice** | Before writing a row, the consumer looks whether it was **dealt with already**, and skips it |
| Two deliveries run **at the same moment** | Each order carries a **key** made from the **file's fingerprint + the row's number** — Step 11's `submission_key` — and the database keeps **one order per key** in a company |
| The order is written, and the **answer is lost** | The row's record (in `import_rows`) and its order are written in **one transaction** (Step 6), so a retry finds both and skips the row |
| The **same file is sent twice** | The file's **fingerprint** is unique in a company, so it is the **same import**, with the same keys |

This reuses **Step 11's idea**: a key on the thing being saved, and a unique index in the database. Step 11 keyed a **draft**; Step 12 keys each **row of a file**.

**A changed file is a new import** (`NOTES.md:89`): a file with other rows has another fingerprint, so its rows get other keys. That's why, after some rows fail, the tool tells Claude to send **only the corrected rows**, in a new file.

### My discussion

> **Question:** a message with rows 1–10 is delivered twice, and rows 1–10 were already saved the first time. What happens on the second delivery?
>
> **My answer:** "Nothing new is saved. All 10 rows are skipped."
>
> **Feedback:** Correct — the worker finds each row already dealt with and skips it; and even if two deliveries raced, each row's key allows only one order.

---

## Lesson 4: When things fail — bad rows, retries, and the dead-letter queue

**The picture:** a cook with 10 dishes on a ticket. If **one dish** can't be made (no such dish on the menu), she writes *"dish 4: not on the menu"* and **cooks the other nine**. If the **gas goes off for a minute**, she **waits and tries again**. If the stove fails **again and again**, the ticket goes to the **manager's tray** so someone sees it — it isn't thrown away.

**Two kinds of failure, treated differently** (`step-12-queues/NOTES.md:92`):

| What happened | What the worker does | Why |
| --- | --- | --- |
| **A bad row** — customer or product not found, a wrong day or quantity | Notes the row as **failed, with its number and the reason**, and **goes on** | Trying again would give the same answer |
| **A passing problem** — the database didn't answer, or was too slow | **Tries the whole message again** after **10, then 20, then 30 seconds** | It may work next time — and rows already written are skipped (Lesson 3) |
| **The database refuses a row every time** (a value it can't store) | Notes it as failed, with the database's code, and goes on | One row must not hold up the rest for good |
| **The person lost their right** | Marks the import **refused**, with the reason, and writes nothing more | Lesson 5 |

**The dead-letter queue — the manager's tray.** A message that fails **four times in a row** (the first try plus 3 retries, `max_retries: 3`) is moved by Cloudflare to a **second queue**, `learn-mcp-step-12-order-imports-dlq`. Its consumer marks the import **stalled**, with the reason — so nothing disappears silently.

**Checking on it — `get_import_status`** (`NOTES.md:16`) shows:

- rows **imported**;
- rows **failed**, with the first **20 reasons** (e.g. *"row 4: product 'Rice 50kg' not found"*);
- whether it has **finished**, been **refused**, or **stalled** — an import with **no progress for 10 minutes** shows as stalled, with what to do.

*(The example reason is illustrative.)*

### My discussion

> **Question:** a file has 300 rows, and row 47 names a product that doesn't exist. What happens to row 47, and to the other 299 rows?
>
> **My answer:** "Row 47 failed with a reason, and then it carries on with the other rows normally."
>
> **Feedback:** Correct — row 47 is noted as failed with its reason, and the other 299 are imported. `get_import_status` shows the failure, so the user can fix that one row and send it in a new file.

---

## Lesson 5: Checking the person's rights again, right before writing

**The picture:** a **company credit card** that was valid when the order was placed. If the employee **leaves the company** before the goods are paid for, the shop must **check the card again at the till** — not trust that it was fine this morning.

The import runs **after** the request that started it — maybe minutes later. In between, the admin who sent the file may have been **removed** from the company, or **demoted** to a member. So the worker asks the sign-in database for the person's role **again, before every row it writes** — not once for the whole import (`step-12-queues/NOTES.md:105`).

This is why the envelope carries **no role** (Step 7, Lesson 7): a role written down at the start could be out of date by the time a row is written.

**Tested both ways** (`NOTES.md:109`):

| Test | What happens |
| --- | --- |
| **Removed after the first message** — an import of 120 rows (12 messages); after the first message, another admin removes the sender (`tests/tenancy/imports.test.ts:172`) | 10 rows are imported; the other **11 messages are refused**; **110 rows are not written**; the import says why |
| **Made a member halfway through a message** (`test/imports.test.ts`) | The rows before are imported; the rest of that message and every later message are not |

**One more careful detail** (`NOTES.md:112`): marking an import "refused" or "stalled" can't use the person's authority — it may be gone. So that note is written under a separate **bookkeeping identity**, `import-bookkeeping`, which can only write that one note, in that one company, and every log line says `"actor":"import-bookkeeping"`. (Book lesson 20.14's idea: work with no person behind it runs under its own identity with the least rights it needs.)

This rule — **check authority again right before each consequential action** — is in `AGENTS.md` as "Authority at run time", and Steps 13–15 test it too.

### My discussion

> **Question:** an admin starts an import at 10:00. At 10:02 they're removed from the company. At 10:03 the worker reaches row 50. What happens to row 50, and why?
>
> **My answer:** "Row 50 is refused, because the role is checked again."
>
> **Feedback:** Correct — the fresh check before row 50 finds the person is no longer a member, so row 50 and every row after it are not written, and the import is marked refused with the reason.

---

## Lesson 6: Imports for one company only, limits, testing, and decision cards

### Keeping imports to one company

**The picture:** every kitchen ticket is stamped with **its table's number**, and the kitchen **won't serve a dish to a table the ticket doesn't name**.

`tests/tenancy/imports.test.ts` tries to break it, for example:

| Test | Proves |
| --- | --- |
| *"records each company's rows in that company, in that company's own database"* (line 56) | Step 7's router works for background work too |
| *"writes nothing when its envelope names one company and its import is another's"* (line 96) | A message can't write into another company's import |
| *"refuses an envelope whose person is not a member of its company…"* (line 115) | A made-up or stale envelope does nothing |
| *"takes no role, and nothing else, in the envelope"* (line 131) | The envelope can't carry a role |
| *"is 'no import of yours', in the same words as an id nobody has"* (line 143) | Another company's import id looks like one that doesn't exist |
| *"is kept apart by the query alone, and by row-level security alone"* (line 154) | Each of Step 6's two locks works by itself |

### What the Free plan allows (`step-12-queues/NOTES.md:128`)

- **10,000 queue operations a day** for the whole account; one message costs about 3 (write, read, delete). A 500-row import is 50 messages — about 150 operations.
- A message is **kept for 24 hours**, then deleted even if unread — so an import that goes quiet shows as **stalled** after 10 minutes.
- Per run: **10 ms CPU, 50 subrequests, 50 D1 queries** (Lesson 2's budget). Waiting for the database doesn't count as CPU time.

### Looking ahead: file uploads (`NOTES.md:118`)

Today the CSV travels as **text inside the tool call**, so it passes through the model — which is why an import is kept to **500 rows and 60,000 characters**. When MCP's **File Uploads** extension arrives in Claude and ChatGPT, the file could go straight to Cloudflare **R2** storage under a key like `org:<orgId>:imports/<importId>.csv` (built by the tenant helper), and the limit could grow to many thousands of rows.

### Proof

- **859 tests** pass, 152 of them on tenancy (`NOTES.md:258`).
- **All 123 planted bugs were caught**, two of them only after a follow-up (`NOTES.md:172`).

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **37** | **A queue for bulk imports**, with an import id returned at once | 📘 Bootcamp (`AGENTS.md`: Queues for many independent pieces of background work) | Rows are independent, so they can be done in the background and tried again one by one | The user checks on it later instead of getting the result at once |
| **38** | **Messages of 10 rows, one per run, at most two runs at once** | 🤖 Set after the second model's review found the 50-row version broke the Free plan's 50-query limit | Each run fits the Free plan's budget | More, smaller messages |
| **39** | **Each row saved once** — skip what's done, a key per row, one order per key | 📘 Bootcamp (`AGENTS.md`: every consumer write must be idempotent); 🤖 the file-fingerprint key | At-least-once delivery can never save a row twice | A changed file is a new import |
| **40** | **Check the person's role again before every row**; the envelope carries no role; bookkeeping under its own identity | 📘 Bootcamp (`AGENTS.md`: "Authority at run time") | A removed or demoted person's import stops before it writes | One D1 query per row |

---

## My reflection (in my own words)

**Learned:** A queue works for the task that takes too long; Cloudflare has a queue too, that works in the background. When there are many rows, it splits them into messages of up to 10 rows (because of the Free plan limit), and each message has an envelope (it carries the company, the person, the req, and no role), an importId, and rows. Cloudflare Queues promise to deliver a message at least once, so to avoid saving it twice we can take a few measures that we took in Step 11, e.g. check if it exists before, and only if not then add; each order has a key, and the DB takes one order per key, etc. When a bad row fails, the other rows carry on. The role is checked again and again before every row, because the person may be removed or demoted while the import is running (that's why the envelope has no role), and it is for safety too.

**Hard:** Why the 50-row version failed on Cloudflare and not on the laptop; for this, the delivery van picture helped me.

**Next on my own:** The Cloudflare Queues docs (developers.cloudflare.com/queues), and book lesson 20.14.
