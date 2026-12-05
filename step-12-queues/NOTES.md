**Live MCP URL:** https://learn-mcp-step-12.translator2.workers.dev/mcp

# Step 12: Background imports with Queues, my notes

**Done when** an admin can hand the server a CSV file of orders and get an import id back at once; its rows are imported in the background, each one once, however often a message or the file arrives; a bad row is reported with its number and the reason while the others go on; work for a person who was removed or demoted stops before it writes; and nothing of one company's import can reach another company.

How the companies and the people are kept apart, with every place that touches their data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data. Both were given the same file of four rows, with one bad row on purpose: a customer named "Quetta Mart", who does not exist.

**Claude: a file imported in the background, with its bad row reported** (`claude.png`)

![Claude given a CSV of four orders. It uses Stockroom Step 12 and answers that 3 of the 4 orders were imported: Lahore Traders, Karachi Foods and Multan Mart. The Quetta Mart row was not imported because the company has no customer of that name. Asked how the import went, it says the import is finished, 3 of 4 went in, and warns not to send the whole file again](claude.png)

**ChatGPT, second company: the same file** (`chatgpt.png`)

![ChatGPT given the same CSV. It answers that Stockroom imported 3 of 4 orders and that the fourth row failed because it could not find Quetta Mart, and asks whether Quetta Stores was meant](chatgpt.png)

**ChatGPT, second company: the import's status** (`chatgpt-2.png`)

![ChatGPT asked how the import went: the import finished with 3 orders recorded for Lahore Traders, Karachi Foods and Multan Mart, and the fourth could not be matched to a customer](chatgpt-2.png)

## What I built

The Step 11 server, with a queue, its dead-letter queue and two tools:

- **`bulk_import_orders`** (admins only) takes the text of a CSV file and checks it as a whole: the header, the size, the shape of each row, and that it holds no control character. It records the import in Neon, puts the rows on the queue in messages of up to 10 rows, each with the tenant envelope, and answers at once with the import's id.
- **A queue consumer,** in the same Worker. For each message it checks the envelope, finds the import in that company, and checks in the sign-in database that the person may still import orders. Then it imports each row as an order, through the tenant router, under row-level security: one database connection for the message, and a transaction of its own for each row (`forTenantOneByOne`, in `for-tenant.ts`). A row that is not right, or that the database refuses, is noted as failed, with its number and the reason, and the others go on.
- **A dead-letter queue** for a message that fails four times in a row. Its consumer marks the import as stalled, with the reason, so that its status says what happened.
- **`get_import_status`** shows one of the caller's own imports, or their five newest: rows imported, rows failed with the first 20 reasons, and whether it has finished or stopped. An import with no progress for 10 minutes shows as stalled, with what to do.
- **Two migrations.** 0017 makes the `imports` and `import_rows` tables, with row-level security forced. 0018 adds the time each row was dealt with.

The server now has 24 tools.

## Queues, in plain words

- **Producer.** What puts messages on the queue. Here it is the tool `bulk_import_orders`, through the `ORDER_IMPORTS` binding.
- **Consumer.** What takes them off. Here it is the same Worker's `queue()` handler, which Cloudflare calls with a batch of messages.
- **Batching.** Cloudflare can hand the consumer several messages at once. Here it hands over one at a time, and runs at most two consumers at once (see below for why).
- **At-least-once delivery.** Every message is delivered, but now and then twice. So every write must be safe to repeat.
- **Retries.** A message that the consumer does not acknowledge is delivered again. Here it waits 10 seconds, then 20, then 30.
- **Dead-letter queue.** A message that fails four times in a row is moved to a second queue instead of being thrown away, and that queue's consumer records what happened.

## The queues and their settings

The two queues are made once, in the Cloudflare account the step deploys to:

```bash
npx wrangler queues create learn-mcp-step-12-order-imports
npx wrangler queues create learn-mcp-step-12-order-imports-dlq
```

**Their names differ from the README's** (`order-imports` and `order-imports-dlq`). A queue has one consumer Worker, and its name is unique in the account. Step 13 starts from a copy of this code, so with the README's names its deploy would take this step's queue over while this step is still being graded. So each name starts with the Worker's, as the Worker's own name does. A test checks that the names in `wrangler.jsonc` and in the code agree.

| Setting in `wrangler.jsonc` | Value | Why |
| --- | --- | --- |
| `max_batch_size` | 1 | On the Free plan one invocation has 10 ms of CPU time, 50 subrequests and 50 D1 queries. A message of 10 rows needs 11 D1 queries (the envelope, and each row's role) and 11 transactions on one connection |
| `max_batch_timeout` | 1 second | An import should start at once, not wait for a full batch |
| `max_concurrency` | 2 | Left out, Cloudflare runs up to 250 consumers at once. The rows of one company take turns at its order numbers, and a free Neon database is small, so two at a time keep one big import from crowding out everything else |
| `max_retries` | 3 | Three more tries, four in all, before a message is set aside |
| The wait before a retry | 10, 20, then 30 seconds, set by the code | A database that is down for a moment gets time to come back |
| `dead_letter_queue` | `learn-mcp-step-12-order-imports-dlq` | A message that keeps failing is not lost: its import says that it stalled |
| The dead-letter queue's consumer | 5 messages at a time, 3 retries, a minute apart | Each message needs a route look-up and one short transaction, so five stay well inside one invocation's limits |

**The first version took four messages of 50 rows at once.** The second model's review found that this could not work on the Free plan: one message of 50 rows needs 51 D1 queries, one more than an invocation may make, so its last row would fail on every try. `wrangler dev` does not enforce these limits, which is why the runs on this computer passed. Cloudflare's current limits pages confirm the numbers above.

The compatibility date is `2026-12-01`, the day this step was made. Until 2026-12-06 it was `2026-11-30`, the same as Step 11's: the Workers runtime that this step's pinned Wrangler (4.168.0) ran locally only took dates up to 2026-11-30, and `npm run dev` refused to start with the newer one. Wrangler is now 4.170.0, which takes the real day (see "Tags").

## One message

```json
{
  "envelope": { "orgId": "<the company>", "userId": "<the person>", "requestId": "<the call>" },
  "importId": "0f5c2b0e-4e1a-4d6e-9a59-3c0b7e8c1d2f",
  "rows": [{ "rowNo": 1, "fields": ["2026-11-02", "Lahore Traders", "Cooking Oil 5L", "12"] }]
}
```

There is no role in the envelope. A role that was true when the file was sent may not be true when a row is written, so the role is looked up again then. The consumer accepts exactly this shape: a message with anything more or anything less is set aside, logged, and acts on nothing.

**What a message may hold.** Cloudflare takes at most 128 KB in one message, and 100 messages or 256 KB in one call. So when the file arrives, a row with more than 20 fields, or a field of more than 1,000 characters, refuses the whole file: no file of orders looks like that, and a quote in the wrong place usually causes it. A control character other than a tab or a line break refuses the file too, with its line: no file of orders has one, and Postgres cannot even store a NUL. Messages are made by size as well as by count, and sent in as many calls as the limits need. A test sends a file of the biggest rows that are allowed, in the characters that take the most room, and checks that every message fits and that the consumer reads every one.

## Each row is imported once

| What could make a row count twice | What stops it |
| --- | --- |
| The queue delivers a message twice | Before a row is written, the consumer looks whether it was dealt with already, and skips it |
| Two deliveries run at the same moment | The order carries a key made from the file and the row's number (`orders.submission_key`, from Step 11), and the database keeps one order for each key in a company |
| The order is written, and the answer is lost | The row's line in `import_rows` and its order are written in one transaction. The retry finds both, and skips the row |
| The same file is sent twice | The file's fingerprint is unique in a company, so it is the same import, with the same keys. Other line endings, or spaces around the fields, make no new file |

**The README keys a row by the import id and the row's number.** Here it is the file's fingerprint and the row's number. Within one import the two are the same, since an import has exactly one file. The fingerprint goes further: a second call of the tool with the same file, which a chat app can make when an answer is slow, cannot import the rows a second time either.

**Sending the same file again:**

| The import of that file | What happens |
| --- | --- |
| Has finished | Nothing is imported again. The answer says so, and whose import it was |
| Is queued or running | Nothing is sent again. Its messages are on their way |
| Stalled (a message kept failing, or nothing happened to it for 10 minutes), was refused, or could not all be queued | It goes on where it stopped, as the caller's import. Rows that were imported are skipped |

The rule about an import that is still going came from the first run on this computer, where the same file was sent again while its import was running. Nothing was imported twice, but every row was sent again, and the work was done twice.

**A changed file is a new import.** A file with other rows in it has another fingerprint, so its rows get other keys, and every row in it is imported, including rows that were imported before. So the tool's description and the status of an import with failed rows tell the model to send only the corrected rows, in a new file of their own. A client whose exports overlap would need a key of its own on each row, such as the order's number in its old system (see What is not covered).

## Which failures are tried again, and which are not

| What happened | What the consumer does | Why |
| --- | --- | --- |
| A row's customer or product is not found, or its day or quantity is not right | Notes the row as failed, with the reason, and goes on | Trying again would give the same answer |
| The database did not answer or was too slow, the answer to a save was lost, or two transactions got in each other's way | Tries the message again after 10, 20, then 30 seconds | It may pass by itself, and the rows that were written are skipped |
| The database refuses a row, as it would every time: a value it cannot store, or a broken rule | Notes the row as failed, with the database's code, and goes on | One row must not hold up the rest for good. The log names the row and the code |
| The message is not one of ours: a wrong shape, a field too many | Acknowledges it, logs it, and writes nothing | It will never be right, so trying again would only fill the dead-letter queue |
| The person is no longer a member, or no longer an admin | Marks the import refused, with the reason, and writes nothing more | The right is gone, and trying again would not bring it back |
| The import is not found in the envelope's company | Acknowledges it, and writes nothing | A message for another company's import, or a made-up one |
| The same file was sent again by another admin, so the import is theirs now | Acknowledges it, and writes nothing | Their messages carry the same rows |
| A message failed four times | Cloudflare moves it to the dead-letter queue, and the import is marked stalled | So the status says so, and sending the file again goes on |

## Authority at run time

The work runs after the request that started it, so the person may have been removed or demoted in between. The consumer asks the sign-in database for the person's role again **before every row it writes**, not once for the message.

- **Removed after the first message** (`tests/tenancy/imports.test.ts`): an import of 120 rows, twelve messages. After the first message another admin removes the person who sent it. The other eleven messages are refused: 10 rows are imported, the other 110 are not written, and the import says why.
- **Made a member half-way through a message** (`test/imports.test.ts`): the rows before are imported, and the rest of that message and every later message are not.

Marking an import refused or stalled is not done with the person's authority, which may be gone. It is written under a bookkeeping identity, `import-bookkeeping`: in the envelope's company only, writing nothing but that note, and every log line of such a note says `"actor":"import-bookkeeping"`.

## Queue or Workflow

A queue fits this job: many rows that do not depend on each other, in no particular order, each of which can be tried again on its own, many at a time. A Workflow (Step 13) fits one job with ordered steps, waits and a status to check: an import that an owner must approve before it runs, for example, or one that sends a report when it is done.

## Looking ahead: file uploads

The CSV travels as text inside the tool call, so it passes through the model, which has to read it and write it out again. That is why an import is kept to 500 rows and 60,000 characters. With MCP's File Uploads extension, once Claude and ChatGPT support it, `bulk_import_orders` would change like this:

1. A new tool, such as `start_order_upload`, records the import and answers with an upload target: a pre-signed URL for Cloudflare R2, valid for a few minutes, for the key `org:<orgId>:imports/<importId>.csv`, made by the tenant helper from the verified company.
2. The chat app sends the file there over HTTPS. The bytes never pass through the model.
3. `bulk_import_orders` then takes the import id instead of the text. The Worker reads the file through its R2 binding, under the company's own key only, checks it as it does now, and puts its rows on the queue. Messages could then carry ranges of rows instead of the rows, since the file stays in R2.
4. The limit can then grow from 500 rows to many thousands. Two limits stay: each message is still one batch of rows, and the queue's daily allowance (below) is counted in messages.
5. An R2 lifecycle rule deletes the uploads after a few days.

## What the Free plan allows

- **10,000 queue operations a day,** for the whole account. Delivering a message takes about three: a write, a read and a delete. Each retry is one more read, and a move to the dead-letter queue one more write. A 500-row import is 50 messages, so about 150 operations.
- **A message is kept for 24 hours** on the Free plan, then deleted, even if nobody has read it. An import whose messages were lost goes quiet: after 10 minutes its status says that it stalled, and sending its file again goes on.
- **One invocation of the consumer gets 10 ms of CPU time, 50 subrequests and 50 D1 queries.** The CPU limit on the Free plan is the same for every kind of invocation: the 30 seconds in the Queues docs are the Paid plan's default. D1 queries count among the subrequests. Waiting for the database does not count as CPU time. So a message holds 10 rows, the consumer takes one message at a time, and all its rows share one database connection. Measured on the live server: a message of 10 rows used 88 to 121 ms of CPU time, and Cloudflare let every one finish (see On the live server).
- **A consumer may run for 15 minutes** of wall time in one invocation.

## Tenant isolation

`tests/tenancy/imports.test.ts` has two companies: Alpha on the shared tables, and Bravo, an enterprise company, in a database of its own.

- Each company's rows become orders in its own database only. For Bravo, no other database is opened.
- A customer or product of the other company is "not found", in the same words as a name nobody has.
- A message whose envelope names one company and whose import is the other's writes nothing and stops nothing.
- An envelope with a person who is not a member, with a role in it, or with an id missing is refused or set aside.
- The status of the other company's import is "no import of yours", in the same words as an id nobody has.
- The tables keep the companies apart with row-level security out of the way, and row-level security alone keeps them apart without a `where`.
- The removal mid-import above.

The full table is in [TENANCY.md](TENANCY.md).

## Checked on a running server

A check script acted as a chat app against the real bundled Worker on this computer (`wrangler dev`), with its real local queue, and two new test companies, one of them in its own database. Nothing in it is a stand-in: the tool sends real messages, and the queue hands them to the consumer when it is ready.

The first two runs used the first version: messages of 50 rows, four at a time.

**The first run: 12 of 17 checks passed.** The import of 62 rows was still running after the 90 seconds the script waited, so the checks that came after it failed. It also showed that sending the same file again while it ran sent every row again. Nothing was imported twice: the server's log showed that the second messages skipped all 62 rows (50 and 12). That led to the rule about an import that is still going.

**The second run: 18 of 18 checks passed.**

- **A file of 62 rows with 4 bad ones.** The tool answered in 1.4 seconds with an import id and 2 messages. The same file, sent again at once, was not sent again. The import finished after about 2.5 minutes: 58 orders, exactly 58 more in that month for the company, and the 4 bad rows with their numbers and reasons (a customer nobody has, a product nobody has, a day written as 10/02/2026, and a quantity of 0).
- **Safe to repeat.** The same file again, and again with other spaces and line endings, imported nothing.
- **Bad files.** A wrong header, a file with no rows, and a quote that is never closed were each refused at once, with nothing imported. A company named in the input was refused.
- **Two companies.** The enterprise company's import finished in about 8 seconds, in its own database. Each company could see only its own imports, and asking for the other's id got the same words as an id nobody has.

**From here, a row takes about 2.4 seconds.** A message of 50 rows took 119 seconds, one of 12 rows 27 seconds. A row that becomes an order is 13 statements to the trial database in Singapore, sent one after the other from Pakistan, and one that fails on its customer is 8. Each row also asks the sign-in database for the role once. So the time is nearly all travel. Deployed, the Worker reaches the database through Hyperdrive, which should be much quicker. The live run will show how much.

**The third run, on the reviewed code: 18 of 18 checks passed.** Messages of 10 rows, one at a time, against the new trial branch `step-12-dev`. The tool answered in 1.4 seconds with 7 messages. The same file, sent again at once, was not sent again, and the import finished after about 112 seconds with the same 58 orders and the same 4 bad rows. Each message of 10 rows took 17 to 20 seconds, about 1.8 seconds a row: sharing one connection for the rows of a message saved about half a second a row. The server's log had one line for each message, and no error, refused row or bookkeeping note. This was also the first run in which the rows of a message shared one connection through the real `pg` driver: the tests use a stand-in for the database connection.

## Planted bugs

A test only counts if it can fail. So 123 bugs were planted, one at a time, in a copy of the final code, and the tests were run after each: one bug for each thing the import, the queue and its consumer must get right, the review's fixes among them. A bug counts as caught only when a test fails.

**All 123 were caught,** two of them only after a follow-up, below.

| Where the bugs were planted | Planted | Caught |
| --- | --- | --- |
| Reading the file as a whole: size, header, rows, shape, control characters | 12 | 12 |
| Reading CSV text: quotes, line ends, text after a closing quote | 7 | 7 |
| Checking one row: the day, the names, the quantity, the fields | 12 | 12 |
| Each row's key, and the file's fingerprint | 4 | 4 |
| Messages, calls to the queue, and what a message may hold | 10 | 10 |
| The same file again: finished, under way, quiet, taken over | 9 | 9 |
| How far an import has got, and whose imports are shown | 11 | 11 |
| Each row once: dealt with, noted, keyed, stopped, its reason | 7 | 7 |
| The consumer: the role before each row, refusals, retries, refused rows, the dead-letter queue, one connection | 19 | 19 |
| The tools: admins only, the limit, inputs, words, annotations | 16 | 16 |
| The tables: row-level security, rights, one import per file, row times | 6 | 6 |
| The queues' settings in `wrangler.jsonc` | 5 | 5 |
| The log | 5 | 5 |

For each bug that only one test caught, the name of that test was checked against what had been planted. That check found two things:

- **One catch was false.** "An import counts as finished when half its rows are done" was caught only by a cross-company test that has nothing to do with it. That test compared the whole table of imports before and after, and another test file had added imports at the same moment. With the bug planted again, every import test passed. The cross-company test now compares only its own two companies, and a new check, that an import with half its rows dealt with is still running, catches the bug.
- **One bug made the tests hang instead of fail.** "Each row opens a connection of its own" made every message wait 20 seconds for the test database, which lends its one connection to one caller at a time, so the whole run went past its time limit. With the forTenant tests run on their own, the test "opens one connection, and runs each piece in a transaction of its own" fails on it.

Two runs came before this one:

- **The first was split into four parts, run at the same time.** The untouched copies already had 2 failing tests in each part: four test suites at once made timing-sensitive tests fail. A failure from load could also have looked like a caught bug, so that run was thrown away, and every later run went one bug at a time.
- **The second was stopped at its 41st bug,** which made the tests hang, and because the review's findings had changed the code it was testing by then. Of the first 40, 39 had been caught. The one that had not was not a bug at all: taking an invisible byte order mark off the start of the file changes nothing, because trimming the header's names takes it off anyway, so it was left out of the final list. The 41st, planted again in the final code, was caught at once.

## On the live server

Checked on 1 December 2026, right after the deploy, against the live server in the second Cloudflare account, its real queues, and the `step-12` Neon branch, as two new test companies: one on the shared tables, one in its own database. Cloudflare's own log of every invocation was recorded during the run.

- **Without a token `/mcp` answers 401.** The first two calls right after the deploy got a 500, and the third the right 401. The same happened once after Step 11's deploy. The door answers a call without a token before it reads anything, so the 500 came from Cloudflare starting the new version, not from the server's code. It is not explained yet, and it did not happen again.
- **The import check: 18 of 18 passed, through the real queue on Cloudflare.** The tool answered in 1.4 seconds with 7 messages. The same file, sent again at once, was not sent again. The import finished after about 111 seconds, with 58 orders and the 4 bad rows with their reasons, and the same file again imported nothing. The bad files were refused at once. The second company's import went to its own database in about 13 seconds, and neither company could see the other's.
- **Each message, from Cloudflare's log:** 8 consumer invocations, one message each, every one "ok", with no exception, no refused row and no retry. A message of 10 rows used 88 to 121 ms of CPU time and took about 27 seconds. Two ran at a time, as `max_concurrency` says, so the 7 messages took four rounds.
- **What that means on the Free plan.** A message makes 11 D1 queries, well inside the 50 an invocation may make. Its CPU time is about ten times the Free plan's documented 10 ms, and Cloudflare let every invocation finish, as it did with Step 11's requests (up to 139 ms). So the limit that cannot be stretched is the count of D1 queries, and the CPU time is watched.
- **The slow part is the distance.** Each row is 13 statements to the database in Singapore, one after the other: 2.7 seconds a row here, a little slower than from this computer, so the consumer evidently runs far from the database. An import of 500 rows would take about 11 minutes at this pace. Fewer statements a row, or running the consumer near the database (Cloudflare's Smart Placement), would make it faster. Neither was tried.
- **Steps 09, 10 and 11 still work in this deployment.** Step 11's draft check passed 29 of 30: the one it counts as failed expects Step 11's 22 tools, and this step has 24. The MCP Inspector verified the skills: 2 skills and 3 files for the company with a playbook, 1 skill and 2 files for the other. The real-browser check of the screens passed 80 of 80 for each company.
- **The whole run in Cloudflare's log:** 428 invocations, every one "ok", and no exception: 331 requests (29 ms of CPU at the median, 204 ms at most), 8 queue invocations and 89 calls to the Durable Object.
- The deployed Worker is 998 kB compressed. The limit on the free plan is 3 MB.

## Trying it in Claude and ChatGPT

A sample file for your own company, after the sample data is copied into it. Rows 4 to 8 are wrong on purpose:

```csv
ordered_on,customer,product,quantity
2026-11-20,Lahore Traders,Cooking Oil 5L,12
2026-11-20,Karachi Foods,Sugar 5kg,40
2026-11-21,"Multan Mart",Basmati Rice 5kg,25
2026-11-21,Quetta Mart,Sugar 5kg,5
2026-11-22,Lahore Traders,Olive Oil 1L,3
21/11/2026,Karachi Foods,Black Tea 950g,10
2026-11-22,Peshawar Supplies,Dish Soap 1L,0
2026-11-23,Rawalpindi Bazaar,Daal Chana 1kg
```

What should happen: rows 1 to 3 become orders. Row 4 has no such customer, row 5 no such product, row 6 a day in the wrong form, row 7 a quantity of 0, and row 8 only three fields.

Prompts to try, in Claude and in ChatGPT:

1. `Import these orders for my company, exactly as written:` and the file under it.
2. `How is my import going?` and, if it is still running, ask again a little later.
3. `Which rows failed, and why?`
4. `Import the same file again.` It should say that the file was imported already.
5. `Row 4's customer is Quetta Stores. Put it right and import it.` The model should send only that row, in a new file of its own, and not the whole file again.
6. Signed in as a member who is not an admin, the first prompt should be refused.

**The queues in the Cloudflare dashboard.** Go to the **Queues** page and choose `learn-mcp-step-12-order-imports`. On its **Messages** tab, **List** shows the messages that are waiting, and the arrow on each row opens it. Listing does not take a message off the queue. The **Acknowledge messages** button does, for good, so leave it alone. A message stays on this list only until the consumer takes it, which is usually within seconds, so the list is often empty. The dead-letter queue, `learn-mcp-step-12-order-imports-dlq`, is usually empty: this Worker reads it at once, marks the import as stalled, and logs one `import_dead_letter` line for each message.

## The files

| File | What it holds |
| --- | --- |
| `src/csv.ts` | Reading the file, checking it as a whole, checking one row, the fingerprint, each row's key, and splitting the rows into messages |
| `src/imports.ts` | The imports in Neon: recording one, starting it again, each row, and how far it has got |
| `src/import-queue.ts` | The queue's names, the shape of a message, and sending messages in calls the queue takes |
| `src/import-consumer.ts` | The two consumers: the queue's and the dead-letter queue's |
| `src/import-tools.ts` | `bulk_import_orders` and `get_import_status` |
| `src/index.ts` | Hands each batch to the consumer of the queue it came from |
| `src/for-tenant.ts` | `forTenantOneByOne`: one connection for a message, and a transaction of its own for each row, each with the company set |
| `db/migrations/0017_order_imports.sql` | The `imports` and `import_rows` tables, under forced row-level security |
| `db/migrations/0018_import_row_times.sql` | When each row was dealt with |
| `test/csv.test.ts`, `test/imports.test.ts`, `tests/tenancy/imports.test.ts` | The tests of this step |
| `test/import-queue.ts` | The tests' queue: it keeps the messages, and hands them to the real `queue()` handler |

## Tests

`npm test` runs **859 tests in 42 files**, and all pass. 50 of them are in the three new files (`test/csv.test.ts` 14, `test/imports.test.ts` 28, `tests/tenancy/imports.test.ts` 8), and `tests/tenancy/` holds 152. The question set of Step 08 still passes: 10 of 10 found, 2 of 2 abstained.

The same commands were also run in a clean copy that held only the files git will commit (195 files, no secret among them), after a fresh `npm ci`: the type check, the bundle check, the tests and the question set. All passed, and the bundle made there is 998 kB compressed.

The tests put nothing on a real queue. `test/setup.ts` keeps each message the server sends, and a test hands it to the Worker's own `queue()` handler when it wants: once, twice, half of it, after a failure, or after the person who sent it was removed. So the background work is tested for real, at the moments that matter. The tests' database connection is a stand-in, as in every step: the shared connection for a message's rows was first run for real by the third run on this computer.

## How to run, test and deploy

```bash
cd step-12-queues
npm install
npm run auth:local     # the sign-in tables, on this computer
npm run dev            # the server on this computer, with a local queue
npm test               # every test
npm run check:bundle   # bundle the Worker as a deploy does, without deploying
npm run deploy         # only when it is meant to be published
```

The two queues must exist in the account before the first deploy (see above).

## What is not covered

- **An import cannot be cancelled.** It runs until every row is dealt with, or until the person who started it may no longer import.
- **Prices come from the catalogue of today.** An imported order is recorded at each product's list price on the day the row is imported, as `create_order` does. A file cannot carry prices of its own.
- **The file is not kept.** A failed row is reported by its number and the reason. The user puts it right in their own copy and sends that row again, in a new file of its own.
- **A changed or overlapping file** imports its unchanged rows a second time, as a new import (see above). The tools tell the model to send only the corrected rows. A client whose exports overlap needs a key of its own on each row.
- **Who first started an import.** When another admin takes an import over by sending its file again, it becomes theirs, and the first admin can no longer see it with `get_import_status`. The log still shows who started it.
- **A lost answer when the import is recorded.** If the answer to that save is lost, a second try within 10 minutes is told that the import is under way, though nothing was sent. After 10 quiet minutes it shows as stalled, and sending the file again goes on.
- **Speed.** On the live server a row takes about 2.7 seconds, so an import of 500 rows takes about 11 minutes (see On the live server).
- **Big files.** They need the upload described above.
- **Limits for a whole company.** One company can send many files, and the queue's daily allowance is shared by every company in the account. Per-company limits come in a later step.
- **The order form of Step 09** still calls `create_order`, which has no key, as Step 11's notes say.

## The second model's review

Before the deploy, a second model reviewed the step: Claude Opus 5.5, in a session of its own, allowed only to read. It was given the code, the bootcamp's instructions for this step, `AGENTS.md`, the rubric and Cloudflare's current docs for Queues, and none of the first session's conclusions. It is another Claude model, not the Codex or ChatGPT review that the bootcamp's method names first.

**Its grades:** correctness 6, security and tenant isolation 9, clarity for a learner 7, each out of 10. It found no way for one company to reach another's import or orders.

Each finding was checked against the code, and the limits against Cloudflare's current pages, before anything was changed.

| What the review found | What was done |
| --- | --- |
| **On the Free plan a message could never finish.** One invocation may make 50 D1 queries, and a message of 50 rows made 51. A batch of four made about 204. Retries would fail at the same row every time | Messages of 10 rows, one message for each invocation, at most two at once, and one database connection for a message. The limits were confirmed on Cloudflare's pages, and the live run will measure the CPU time |
| **One bad row could hold up its message for good.** A NUL character in a field reached a reason that Postgres cannot store, so the row's transaction failed, the message was retried, went to the dead-letter queue, and the same happened every time the file was sent | A file with a control character is refused when it arrives. A reason never holds a NUL. A row that the database refuses is noted as failed, with the database's code, and the other rows go on. Only a failure that may pass by itself retries the message |
| **An import whose messages were lost said "running" forever** | An import with no progress for 10 minutes shows as stalled, with what to do, and sending its file again goes on |
| **A changed or overlapping file imports its unchanged rows again** | The tool's description and the status tell the model to send only the corrected rows, in a new file. The limit is written down above |
| **The bookkeeping identity was named in a comment, but in no log line** | Every note it writes has a log line with `"actor":"import-bookkeeping"` |
| The notes gave the Paid plan's CPU time for a consumer | Corrected: 10 ms on the Free plan |
| Claims that went further than the code: another admin's import was shown, though "a person sees their own imports only"; the server may change more than an import's state; "refused" said "for good"; "nothing was imported" was wrong when only some messages were sent | The words were corrected in the tools, NOTES.md and TENANCY.md. Another admin's import is now named as theirs |
| Tests were missing for a row that fails every time, for taking over a refused import, and for the dead-letter consumer failing | Added, with a test for each kind of failure that may pass by itself |
| Smaller points: text after a closing quote was joined to the field, row numbers skip empty lines, `total_rows` had no description, the dead-letter log said "stalled" when nothing changed, a comment in `index.ts` was out of date | Each was put right |

Not changed: the reasons of failed rows are not grouped (20 at most are shown), imported orders are priced at today's list price (written down above), and the server keeps its right to change any column of an import (TENANCY.md now says so).

**What the review could not check:** the test results (it was asked not to run them), the live server, and whether a Hyperdrive connection counts as a subrequest.

## Tags

- `step-12-done`: the step as built.
- `step-12-done-v2` (2026-12-06): the compatibility date is now 2026-12-01, the day the step was made, in UTC (it was copied from step 11 on 2026-12-01 at 09:51 UTC). The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 859 tests, the type check and the deploy dry run pass. No tool, table or test changed.

## Reflection

**Learned:** A queue works for the task that takes too long; Cloudflare has a queue too, that works in the background. When there are many rows, it splits them into messages of up to 10 rows (because of the Free plan limit), and each message has an envelope (it carries the company, the person, the req, and no role), an importId, and rows. Cloudflare Queues promise to deliver a message at least once, so to avoid saving it twice we can take a few measures that we took in Step 11, e.g. check if it exists before, and only if not then add; each order has a key, and the DB takes one order per key, etc. When a bad row fails, the other rows carry on. The role is checked again and again before every row, because the person may be removed or demoted while the import is running (that's why the envelope has no role), and it is for safety too.

**Hard:** Why the 50-row version failed on Cloudflare and not on the laptop; for this, the delivery van picture helped me.

**Next on my own:** The Cloudflare Queues docs (developers.cloudflare.com/queues), and book lesson 20.14.

The full version, and every lesson I studied for this step: [study-notes/step-12-queues.md](../study-notes/step-12-queues.md)
