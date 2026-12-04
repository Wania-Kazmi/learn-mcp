**Live MCP URL:** https://learn-mcp-step-11.translator2.workers.dev/mcp

# Step 11: Per-user state with Durable Objects, my notes

**Done when** a user can build an order over several messages, see it, and submit it as one real order that is never recorded twice; every tool that writes turns the 21st call of a minute away with words that say when to try again; each person's draft and count are their own, in the company they connected as; and a draft nobody touches is gone after a day.

How the companies and the people are kept apart, with every place that touches their data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data.

**Claude: a draft built over two messages** (`claude.png`)

![Claude asked to start a draft order for Karachi Foods with 2 Black Tea 950g. It uses the tool that adds to the draft and says it is saved as a draft only. Asked to add 3 Biryani Masala x12 and show the draft, it lists both products at today's prices, total Rs 6,740, kept until the next day](claude.png)

**Claude: the draft becomes one order** (`claude-2.png`)

![Claude asked to submit the draft. It uses the tool that submits the draft order: the draft is now order SO-1124 for Karachi Foods, Rs 6,740, and the draft is empty](claude-2.png)

**ChatGPT, second company: the same draft** (`chatgpt.png`)

![ChatGPT asked the same two things. It saves the draft for Karachi Foods and shows Black Tea 950g and Biryani Masala x12, total Rs 6,740, unsubmitted](chatgpt.png)

**ChatGPT, second company: submitted** (`chatgpt-2.png`)

![ChatGPT asked to submit the draft. It answers: submitted order SO-1124 for Karachi Foods on 4 December 2026, Rs 6,740, and the draft is now empty](chatgpt-2.png)

Each person's draft was their own: the two accounts built the same draft in two companies, and each became that company's own order SO-1124.

## What I built

The Step 10 server, with one Durable Object class and four tools:

- **`UserState`,** a Durable Object. There is one for each person in each company. It holds that person's draft order and the times of their last calls that changed something.
- **Four draft tools.** `add_to_draft` puts a customer, products, or both on the draft (all the products the user named, in one call), `view_draft` shows it with today's prices, `clear_draft` takes a product off or clears it all, and `submit_draft` records it as an order.
- **A limit on calls that write:** at most 20 a minute for one person. Every tool that writes checks it before it does anything else.
- **An alarm** that deletes a draft a day after its last change, and leaves nothing behind when nothing is left.
- **A key on every draft,** stored on the order it becomes (migration 0016). The database keeps one order for each key, so one draft can only become one order.

The server now has 22 tools.

## Durable Objects, in plain words

A Durable Object is a class of which Cloudflare runs **one instance for each name**, and gives each instance **storage of its own**.

- **Naming.** The server asks for an object by name. The same name always reaches the same object, wherever in the world the call arrives. Here the name is `org:<orgId>:user:<userId>`.
- **Storage.** Each object has a small private store. This one keeps three things in it: the draft, the times of the last calls that wrote, and the number of the last order the person submitted.
- **Consistency.** An object does one piece of work at a time, and what it reads is what it last wrote. Two calls that arrive together are handled one after the other, so both cannot read "19 calls so far".
- **Alarms.** An object can ask to be woken at a time it chooses. This one asks to be woken when the oldest thing it holds stops being needed.

**When no calls arrive,** Cloudflare takes the object out of memory after about ten seconds. Nothing is lost, because this object keeps nothing in memory: every method reads storage and writes storage. The next call, or the alarm, starts the class again.

## Where state is allowed in a stateless server

The Worker that answers `/mcp` keeps nothing between two requests, and the next request may be answered by another copy of it. So state goes to the place that fits it:

| Kind of state | Where it lives | Why there |
| --- | --- | --- |
| Orders, customers, products, playbooks | Neon | The business records: the source of truth, under row-level security |
| Sign-in data | D1 | Users, sessions, companies and members only |
| A company's route and settings | Workers KV | Read often, changed rarely, and a copy that is a minute old is fine |
| **A draft order, and a count of calls** | **A Durable Object** | **Small, one person's own, and must be exact right now** |

A draft is not an order yet, so it does not belong in the sales database. And it must be exactly what the user last made it, which KV cannot promise.

**This is not one object for each MCP session.** Older servers on Cloudflare, built on the `McpAgent` class, kept the whole MCP session in a Durable Object. Here the `/mcp` handler stays stateless (`createMcpHandler`), as Cloudflare's docs for it advise: application data that must last goes behind a verified person, not behind a session id. The object knows nothing about MCP.

## The choices that matter

| Choice | Why |
| --- | --- |
| One object for each person in each company, named `org:<orgId>:user:<userId>` | The name is the only thing that keeps one person's state from another's. Both ids come from the verified token, through one helper, and never from a tool's input |
| The object also checks who it was called for | A mistake in the Worker's own code then stops at the object, and does not hand one person's draft to another |
| A product that is on the draft gets the new quantity. Quantities are not added up | A chat app may send the same call twice when an answer is slow. Twice the same call then changes nothing more |
| Names are looked up when they are put on the draft, and again when it is submitted | A wrong name is found while the user is still talking about it. And the order is always made from the catalogue as it is on the day |
| Every draft has a key, the order stores it, and the database keeps one order for each key | The answer to the save can get lost. Trying again then finds the first order, and never makes a second one |
| A draft that was sent to be recorded is not changed until the server knows how that ended | What was sent must stay what the draft says, or a second try could find an order that no longer matches it |
| One try to record a draft runs at a time. A second call while one is under way is told so, and does nothing | Two tries of the same draft, from a double press or from two chat apps, could otherwise trip over each other: one that failed could open the draft again while the other was still recording it |
| When a try ends without an answer, the next call that wants to change the draft first asks the database whether the order is there | Then the draft is either done, and the user is told the order's number, or open again with the change made. Nobody is forced to record an order only to be able to change a draft |
| `add_to_draft` takes a list of products | A twenty-line order would otherwise take twenty-one calls, and run into the limit of twenty a minute half-way |
| The limit is checked before anything else, and a call it turns away is not counted | A script that hammers on a tool is slowed down whatever the tool would have answered. And asking again does not make the wait longer |
| When the count cannot be asked, the call does not go ahead | A limit that gives way whenever its counter is out of reach is no limit |
| The class is declared under `exports` in `wrangler.jsonc` | The bootcamp's prompt says "migration", which is the older way. Cloudflare's docs now declare a class under `exports`, and a Worker uses one way or the other |

## One draft, one order

`submit_draft` writes the order with the same code as `create_order`. The draft is emptied only after the order is saved. In between, three things can go wrong:

| What happens | What the user is told | What a second try does |
| --- | --- | --- |
| The database refuses the order, or cannot be reached | "The order was not recorded ... your draft is as it was" | Records it, once |
| The order is saved, and the answer is lost on the way back | "It may or may not be recorded. Call submit_draft again, or clear_draft if the user no longer wants it" | Finds the first order, and records nothing. `clear_draft` or `add_to_draft` find it too, name it, and change nothing |
| The answer is lost, and the order was NOT saved | The same words: the server cannot tell the two apart | Records it, once. `clear_draft` clears the draft, and `add_to_draft` opens it again and makes the change |
| The order is saved, and the server fails while writing its answer | "Your draft was recorded as order SO-... Do not record it again" | There is no draft left. The answer names the order |

More cases are tested: three tries at the same moment make one order, an order is found again even when its product was renamed between two tries, a try whose Worker stopped is given up after two minutes, and an order that turns up with the draft's key at the worst moment, inside a try, is found and not recorded twice.

The test database runs one transaction at a time, so two tries can never overlap inside it. The race inside the database is tested by slipping that order in just before the try takes the company's order numbers for itself.

`create_order` is as it was: it carries no key, and two calls record two orders. The order form of Step 09 calls `create_order`, so what its notes say about a lost answer still holds for the form.

## The limit, and Cloudflare's own

Cloudflare has a built-in rate-limiting binding. Its docs say that it is approximate: it counts in each Cloudflare location on its own, the counts catch up in the background, and requests can exceed the limit. It knows two periods, 10 and 60 seconds. For a count that must be exact, the same docs point to a Durable Object.

This limit is small, per person, and must be exact, and the same object holds the person's draft anyway. So it is counted there: a list of the times of the last calls, at most 20 of them, each dropped when it is a minute old.

**What the counting costs.** On the Free plan, all the Durable Objects of one Cloudflare account may write 100,000 rows a day between them, and each put, delete and alarm is a row. So a counted call writes one row, and the object moves its alarm only when it must ring earlier. Past the allowance, the count cannot be asked until 00:00 UTC. A call that writes then does not go ahead, and says so, with that reason among the possible ones.

## Tenant isolation

`tests/tenancy/user-state.test.ts` has two companies, one on the shared tables and one in a database of its own, and a second person in the first company.

- Each person sees their own draft and nobody else's: not another company's, and not a colleague's.
- A draft cannot hold another company's customer or product. They are "not found", in the same sentence as a name nobody has.
- One person's id, verified for two companies, reaches two different objects.
- An object refuses a call that is made for somebody else.
- Each company's order is written in its own database.
- Every object that exists after the tests is under the name of a verified company and person, and only one source file looks an object up at all.

The full table is in [TENANCY.md](TENANCY.md).

## Checked on a running server

A check script acted as a chat app, against the real bundled Worker on this computer (`wrangler dev`) with its real Durable Object, and two new test companies, one of them in its own database: **29 of 29 checks passed.** It waits about two minutes on purpose, so that each part starts with nothing counted.

- **A draft over several calls.** A customer, then two products, then a new quantity for the first (8, not 5 plus 8), a name that is no product (refused at once, with the closest name), `view_draft` with today's prices and the total, and one product taken off.
- **Submitting.** The draft became one order with the next number, at the catalogue's price. `get_order` showed it, the customer had exactly one more order of that day, the draft was empty, and submitting again recorded nothing and named the order.
- **Three tries at the same moment** named one order between them, and exactly one was recorded.
- **Two companies.** The second company's user did not see the first one's draft, and its own order went to its own database.
- **The limit.** Twenty calls that write went through, and the twenty-first was turned away with the number of seconds until the first of the twenty was a minute old. Every other tool that writes was turned away for that person too, while tools that only read, and another person, were not. After the seconds the server named, the same call went through.

A call to a draft tool took 1.3 seconds at the median on this computer, which reaches the trial database in Singapore from Pakistan.

## Planted bugs

A test only counts if it can fail. So 86 bugs were planted, one at a time, in a copy of the final code, and the tests were run after each: one bug for each thing the Durable Object, the draft tools and the limit must get right, the review's fixes among them. A bug counts as caught only when a test fails.

**All 86 were caught.**

| Where the bugs were planted | Planted | Caught |
| --- | --- | --- |
| Whose object it is: the name, the object's own check, its failures | 6 | 6 |
| The count of calls that write | 6 | 6 |
| The draft: quantities, the limit of fifty, a change made whole or not at all, taking a product off | 10 | 10 |
| One try at a time, giving a try up, how a try ends | 12 | 12 |
| Settling a draft whose outcome was not known | 7 | 7 |
| The alarm: what it deletes, when it rings, what it writes, what it logs | 9 | 9 |
| The limit in the tools: which tools are counted, the words, the log | 9 | 9 |
| The draft tools: inputs, look-ups, what is recorded, the words | 20 | 20 |
| Recording with the draft's key, the look-ups it shares, and the database's own rules | 7 | 7 |

For each bug that only one test caught, the name of that test was checked against what had been planted.

Two runs came before this one, and both taught something:

- **The first stopped before it planted anything.** The untouched copy passed every test, but the test runner also counted 27 "unhandled errors". They came from the way two test files waited for the object to refuse a stranger: the runner looks closely at what a call to a Durable Object returns, and that look starts calls of its own, which nobody answers. Each test passed, yet `npm test` ended as failed, and CI would have too. The tests now catch the refusal with a plain `try`, and the run ends clean.
- **The second was stopped after 43 bugs,** when the review's findings changed the code it was testing. Of those 43, one had not been caught: the wait could be reckoned from the newest call instead of the oldest, because every test made its calls at almost the same moment. A test now spreads them over half a minute, and that bug is caught.

## On the live server

Checked on 1 December 2026, right after the deploy, against the live server in the second Cloudflare account and the `step-11` Neon branch, as two new test companies: one on the shared tables, one in its own database.

- Without a token `/mcp` answers 401, with the address where a chat app learns how to sign in.
- **The same end-to-end check as on this computer: 30 of 30 passed.** A draft built over several calls, one order from three tries at once, each company's order in its own database, and the twenty-first call that writes in a minute turned away with the right wait.
- A call to a draft tool took 525 ms at the median, and 1.8 seconds at the slowest. From this computer, which reaches the trial database in Singapore, the median was 1.3 seconds.
- **The MCP Inspector verified the skills for each company:** "Verified 1 skill and 2 files: no conformance errors" for a company with no playbook, and "Verified 2 skills and 3 files" once the first company had one.
- **Cloudflare's own log of the run:** 126 invocations, every one "ok", and no exception: 69 answers of 200 and 2 of 401. CPU time per invocation was 16 ms at the median, 63 ms at the 90th percentile and 139 ms at most. The Free plan's documented limit is 10 ms, and these went through.
- **The very first request after the deploy got a 500, once.** It was a call with no token, a few seconds after the D1 database was made. The same call answered 401 a moment later, and nothing like it happened again in the run.
- **The screens of Step 09 still work in this deployment.** The real-browser check passed 80 of 80 for each company, and recorded its test orders the way a person would, each in the company's own database. It was run twice for each company, because the first run's count was cut off by a filter; both runs passed.
- The deployed Worker is 989 kB compressed. The limit on the free plan is 3 MB.

## A second Cloudflare account

Cloudflare's Free plan allows 10 Hyperdrive configurations and 10 D1 databases in one account. Steps 4 to 10 use 9 and 7 of them, and this step needs 2 more Hyperdrive configurations. The bootcamp's guide on costs covers Neon's limit on branches, and not these two.

So from this step on the server is deployed to a second free Cloudflare account, which belongs to a second login (another Gmail address). Nothing was upgraded and nothing costs money. Wrangler on this computer is signed in to that login. The account is also named by one line, `CLOUDFLARE_ACCOUNT_ID`, in this step's `.env`, which is not in git, so a command run while Wrangler is signed in to the first login fails instead of reaching the wrong account. Steps 05 to 10 stay in the first account, and working on them again means signing Wrangler in to the first login.

## The files

| File | What it holds |
| --- | --- |
| `src/user-state.ts` | The Durable Object: the draft, the count, and the alarm |
| `src/my-state.ts` | The one place that finds a person's own object, by name |
| `src/write-limit.ts` | The limit on calls that write, and its words |
| `src/tool-call.ts` | `runWriteTool`, which counts a call before a tool that writes does its work |
| `src/draft-tools.ts` | The four draft tools |
| `src/orders.ts` | The look-ups, now shared with the draft tools, and the draft's key on an order |
| `db/migrations/0016_order_submission_key.sql` | The key on an order, and one order for each key in a company |
| `test/user-state.test.ts`, `test/drafts.test.ts`, `test/write-limit.test.ts`, `tests/tenancy/user-state.test.ts` | The tests of this step |

## Tests

`npm test` runs **806 tests in 39 files**, and all pass. 80 of them are in the four new files, and `tests/tenancy/` holds 144. The question set of Step 08 still passes: 10 of 10 found, 2 of 2 abstained.

The same commands were also run in a clean copy that held only the files git will commit (183 files, no secret among them), after a fresh `npm ci`: the type check, the bundle check, the tests and the question set. All passed, and the bundle made there is the same size as the one that will be deployed.

Most test files run with the limit out of the way, because they make far more than 20 calls a minute as one user to try a tool in every way. The files that test the limit turn it on, and then every call is counted by the real code in the real object. A test cannot wait a minute or a day, so it makes what is in the object's storage older and runs the alarm by hand.

## How to run, test and deploy

```bash
cd step-11-durable-objects
npm install
npm run auth:local     # the sign-in tables, on this computer
npm run dev            # the server on this computer, with its Durable Object
npm test               # every test
npm run check:bundle   # bundle the Worker as a deploy does, without deploying
npm run deploy         # only when it is meant to be published
```

The database of this step is the Neon branch `step-11`, made from `step-10`. Migration 0016 is applied to both of its databases.

## What is not covered

- **The order form of Step 09** still calls `create_order`, which has no key. A form that uses the draft's key would close that gap too.
- **A removed member's draft** stays in their own object for up to a day. Nobody can reach it, and its alarm then deletes it.
- **Limits for a whole company.** This limit is per person. A company with many people, or many accounts, is not limited as a whole yet.
- **Where an object's storage is.** Cloudflare places an object near the first call it gets. A company that must keep its data in one region would need that set for its objects.

## The second model's review

Before the deploy, a second model reviewed the step: Claude Opus 5.5, in a session of its own, allowed only to read. It was given the code, the bootcamp's instructions for this step, `AGENTS.md`, the rubric and Cloudflare's current docs for Durable Objects, and none of the first session's conclusions. It is another Claude model, not the Codex or ChatGPT review that the bootcamp's method names first.

**Its grades:** correctness 8, security and tenant isolation 9, clarity for a learner 8, each out of 10. It found no way for one person or company to reach another's object, draft or count.

Each finding was checked against the code before anything was changed.

| What the review found | What was done |
| --- | --- |
| **Two tries of the same draft could trip over each other.** One that failed opened the draft again while the other was still recording it. A change the user then made could be lost, or an order they had cancelled could be recorded | One try runs at a time. A second call while one is under way is told so, and does nothing. A try whose Worker stopped is given up after two minutes, and its late answer changes nothing |
| A draft whose outcome was not known could only be freed by recording it, or by the alarm a day later | The next `add_to_draft` or `clear_draft` asks the database first: the draft is then done, with the order named, or open again with the change made |
| One product per call, and every call counted: a twenty-line order ran into the limit half-way | `add_to_draft` takes a list of products, up to fifty, in one call |
| On the Free plan the whole account may write 100,000 rows a day to its Durable Objects. Every counted call set an alarm again, and past the allowance every tool that writes said "try again in a few seconds" | The alarm is moved only when it must ring earlier, and the alarm handler writes only what changed. The words now say that it may last until 00:00 UTC. The notes and TENANCY.md say that the allowance is shared |
| `clear_draft` took off every line that fitted when capitals were ignored, though two products can differ only in capitals | A product is found by its own name first. When that is not enough and two fit, the tool asks which one |
| A failure of the person's own object was reported as "the sales database did not answer" | It has words of its own, and the log names it |
| A test claimed to show that three tries at once make one order, but the test database never lets them overlap | The test now checks what can be checked there: one try records, the others are turned away or told the order's number. The race inside the database is tested by slipping an order in at the worst moment |
| Two Step 10 tests had been copied before Step 10 fixed them | Copied again from Step 10 |
| The server still called itself `learn-mcp-step-10`, and four comments said the role check came before everything | Both corrected |

**What the review could not check:** the test results (it was asked not to run them), how Claude and ChatGPT overlap calls, and the live server.

## End-of-step check

END_OF_STEP_HERE

## Reflection

**Learned:** Durable Objects that are one per name, one thing at a time; naming from verified ids. One draft becomes one order (the draft's key is saved on the order, and the database allows one order per key). They have the exact limit of 20 changes a minute per person, and drafts that are outdated are deleted by the Durable Object.

**Hard:** How do Durable Objects behave, and what is their usage in our step? So what I learned is that Durable Objects are one tiny room with their own storage, and there is one room per name, where only one visitor at a time is allowed, and it sleeps and wakes.

**Next on my own:** The Cloudflare Durable Objects docs (developers.cloudflare.com/durable-objects).

The full version, and every lesson I studied for this step: [study-notes/step-11-durable-objects.md](../study-notes/step-11-durable-objects.md)
