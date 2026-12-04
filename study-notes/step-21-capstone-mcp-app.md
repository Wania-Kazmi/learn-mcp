# Step 21: Capstone — Stockroom Inventory — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** a **complete, client-ready MCP app**, Stockroom's next product, **Stockroom Inventory**: stock and purchasing for small distributors and retailers, run by asking Claude or ChatGPT. It is built from the step's **required core** plus **three extras I justified**, with two sample companies proven to stay apart, staging and production, CI/CD, a price, and `CLIENT.md` for a real client's interview and acceptance tests. Live at `https://learn-mcp-step-21.translator4.workers.dev/mcp`; staging at `https://learn-mcp-step-21-staging.translator4.workers.dev/mcp`. **Milestone step.**
>
> **Code:** [`step-21-capstone-mcp-app/`](../step-21-capstone-mcp-app/) — `NOTES.md` (my capstone notes), `CLIENT.md`, `ARCHITECTURE.md`, `SECURITY.md`, `TENANCY.md`, `TESTING.md`, `PRODUCTION.md`, `RELEASES.md`; 31 tools and 5 screens.
>
> **Builds on:** every step, 1 to 20.

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Features follow the client's need:** I dropped the enterprise tier because the customers are small shops, and none of them needs its own database.
- **Where a draft lives:** an unfinished draft isn't a business record yet, and Neon is for business records.
- **One lock per company:** without it, two calls both read 40 and both take 30, leaving −20; with it, the second waits, then is refused.
- **Why a correction asks first:** goods out only goes down, but a correction can go either way.
- **Planted bugs that pass:** they find holes in the tests, early.
- **The client's words decide:** the interview disagreed with my choice to leave alerts out, so I change the choice.

---

## Lesson 1: What the capstone is — a new product, for a real client

**The picture:** after a cooking school where you learned **20 dishes**, the final exam is to **open a small restaurant for a real customer**. Some dishes **must** be on the menu (the core). You choose **at least two specials** and say **why this customer needs them**. And you **leave out** dishes nobody has ordered, even if you know how to cook them.

**The product: Stockroom Inventory** (`NOTES.md`, "The product and the client"): Stockroom's **next** product, stock and purchasing for the **same small distributors and retailers** that use its sales assistant. *"Their people run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat."*

| Who | Can do |
| --- | --- |
| **Staff** | look up stock, record goods out and corrections, count stock, build a purchase order, record a delivery |
| **Managers** | all that, and approve or cancel purchase orders, keep products and suppliers, set the company's rules and settings, manage people, read the audit log, change the plan |

(Behind the scenes these are Better Auth's roles: **owner and admin = manager**, **member = staff**.)

**The client:** a **classmate**, playing the owner of a **small grocery business**, for the interview and acceptance tests in `CLIENT.md`.

### Core and extras (`README.md:55`)

The step's table has **Core** rows (every one must be built) and **Extra** rows (at least two, each justified):

| Core (all built) | Extras I chose |
| --- | --- |
| a remote server with good tools; sign-in and many companies; tenant isolation everywhere; business data in 3NF; screens in the chat; safe against attack; proven and observable; production; a price | **Know-how** (a skill and each company's playbook, Step 10); **Durable Objects** (a purchase-order draft and exact counters, Step 11); **self-serve plans** with Stripe (Step 20) |

### My decisions (`NOTES.md`, "My decisions")

*"Each was asked with options in the design interview, in plan mode."*
- **Product:** Stockroom Inventory, the bootcamp's brief.
- **What the client needs, in my reading of the brief:** each company's **own reorder rules**, purchase orders **built bit by bit**, and **paid plans** that companies buy by themselves.
- **What it does not need yet:** answers from supplier papers, stock counts from big files, approval that waits and reminds, and alerts.
- **Sample data:** a **grocery distributor** and a **corner shop**.
- **One change I made:** Claude first recommended keeping the **enterprise tier** (Step 7's own database for a big customer), *because the copied code already had it*, and I picked it. A second review pointed out that the step's customers are **small shops**, and that *"cheap to keep" is not a client need*. **I dropped it**, and Workers KV went with it.

*"My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here."*

### My discussion

> **Question:** Claude first suggested keeping the **enterprise tier**, because the copied code already had it. Why did I drop it?
>
> **My answer:** "because Stockroom Inventory's customers are small shops, and none of them needs their own database."
>
> **Feedback:** Right: a feature is there for **a client's need**, not because it's already written. Code that's kept isn't free either: a second kind of database means the tenant router, migrations run on every database, an extra Hyperdrive configuration, and more cross-company tests to keep passing. Dropping it also let **Workers KV** go, since with one database there's nothing to look up before a call. *"No enterprise customer has asked for Inventory yet"* (`NOTES.md`, "Left out, and why").

---

## Lesson 2: The extras I chose, and what I left out

**The picture:** packing for a trip. You pack what **this** trip needs, and for each thing you can say **why** a simpler thing won't do. A heavy coat for the mountains, yes; for the beach, it stays home, even though you own it.

### The three extras, and why (`NOTES.md`, "The extras, and why")

| Extra | Whose need | The need | Why something simpler isn't enough | Cost |
| --- | --- | --- | --- | --- |
| **Know-how** (Skills over MCP, Step 10) | the shop's | each company has **its own** reorder rules, words for stock and sign-off steps, and the assistant must follow them | rules written into tool descriptions would be **the same for every company** | none: text in Neon and in the Worker |
| **Durable Objects** (Step 11) | the shop's and Stockroom's | counters that must be **exact on every call** (20 changes a minute per person, confirmations used once, the plan's units), and the **purchase-order draft** built over several messages | a counter in Postgres or KV **can be passed by calls that arrive at once**; an unfinished draft isn't a business record | Cloudflare's Free plan covers it |
| **Self-serve plans** (Stripe in test mode, Step 20) | Stockroom's | it sells to **many small companies**, which sign up and pay **by themselves** | invoicing each company by hand doesn't scale past a few customers | Stripe takes 2.9% + 30¢ a charge |

### Left out, and why (`NOTES.md`, "Left out, and why")

| Left out | Why |
| --- | --- |
| Enterprise tier | no enterprise customer has asked for Inventory yet |
| Workers KV | with one database there's nothing to look up before a call |
| Search by meaning | a supplier's terms are a few **fields**, not documents to search |
| Queues | a stock count of up to 100 lines fits in **one call and one transaction** |
| Workflows | a manager approves **in the chat**, and a delivery is recorded when it arrives; nothing has to wait or remind |
| Tasks | no long-running work is left once Workflows are out |
| Events | chat apps barely support them yet; low stock shows on the dashboard and stock table |
| Resources and prompts | the skill covers the reusable procedure |
| Company sign-in (SSO) | small shops sign in with email |
| Directory listing | the product is sold directly first |

*"So the Worker only answers requests: it has no queue, no scheduled work and no long job."*

### Fallbacks — when a chat app doesn't support something yet (`NOTES.md`, "Fallbacks")

| Feature | Fallback |
| --- | --- |
| **Skills over MCP** (still arriving in chat apps) | `get_company_playbook` is a **plain tool** that always returns the weekly review's steps and the company's rules; **one eval case checks exactly this** |
| **Screens** | an app without MCP Apps gets each tool's **text and data** |
| **Confirmations** | a **form** where the app has one, **two calls** with a sealed confirmation where it doesn't (Step 16) |
| **Paying** | Stripe's page opened where the app can, the **link as text** where it can't; ChatGPT apps are offered **no upgrade**, only the plans page (Step 20) |

### My discussion

> **Question:** why does the purchase-order **draft** live in a **Durable Object**, not in a Neon table?
>
> **My answer:** "Short answer: an unfinished draft is not a business record yet, and Neon is for business records."
>
> **Feedback:** Exactly the line `NOTES.md` draws: *"An unfinished draft is not a business record."* A draft belongs to **one person**, changes with every message, and is thrown away after a day; Neon keeps what the business must keep, and in this product **nothing recorded is ever deleted** (Lesson 3). The draft also needs to be **exact** when two messages arrive together, which a Durable Object gives (one call at a time, Step 11). When it's submitted, it becomes a real purchase order **in Neon**, recorded once by the draft's key.

---

## Lesson 3: The data — stock that can't go wrong

**The picture:** a **bank passbook**. The balance isn't one number that someone rubs out and rewrites. Every line is a deposit or a withdrawal, and the balance is **the sum of the lines**. A mistake is fixed by **a new line**, never by erasing an old one. And only **one teller at a time** writes in your passbook.

### The tables (Neon, third normal form; `NOTES.md`, "Data")

| Table | Holds |
| --- | --- |
| `company_settings`, `company_playbooks` | currency and the approval limit; reorder rules, stock terms, sign-off steps |
| `audit_log`, `company_plans`, `checkout_sessions`, `stripe_events` | who did what; the plan; payments (Steps 16 and 20) |
| `categories`, `suppliers`, `products` | the catalogue: code, unit, unit cost, reorder level and quantity, supplier |
| `stock_movements`, `stock_movement_lines` | **one movement of goods** (its kind, day, note, who) and each product's **signed quantity** (+ in, − out) |
| `purchase_orders`, `purchase_order_lines` | the order, who asked, who approved or cancelled; each product, quantity and **the cost of the day** |

Every key starts with `org_id`.

### Five rules that keep the stock true

**1. Nothing derived is stored** (`src/stock.ts:9`). *"How much is on hand is the sum of a product's movement lines. What is on order is what was ordered, less what has arrived."* Both are worked out when asked for, *"so they can never disagree with the rows they come from."* An order's status follows from its approval and cancellation fields.

**2. Nothing recorded is deleted or changed.** The server's database user has **no right to delete** anywhere, and can only **add** movements and their lines. A mistake is corrected by a **new movement**, so *"the history stays honest."* A product or supplier is **switched off**, not deleted. On an order, the server may change **only seven columns** (who approved or cancelled it, when and why).

**3. One lock per company** (`src/stock.ts:20`): every write to the stock, the orders and the catalogue first takes the company's lock (`pg_advisory_xact_lock`), released when the transaction ends. *"Without it, two calls in the same moment would both read '40 on hand' and both take 30, or both pick the same next number."* So stock **can't go below zero**, a delivery **can't exceed** what's still open, and of two approvals at once **only one wins**.

**4. A delivery is recorded once**, by the supplier's **delivery note** on its order. (A delivery note is a document's number: letters, digits and `. / # _ -`, no spaces, so it can't carry words.)

**5. The approval limit can't be talked around.** An order's cost is **copied from the product**, never taken as input. An order worth the company's limit or more **waits for a manager**; below it, it's approved at once and **marked as under the limit**; with **no limit set, every order waits**. After the review, **changing a product's cost asks the manager first** (a cost lowered in passing would let a big order through as a small one), and so does a company's **first** approval limit.

**Each company numbers its own rows** (orders from `PO-1001`), so a number says nothing about another company (Step 15's idea).

### My discussion

> **Question:** two staff record **30 tins of oil going out** at the same moment, and **40** are on hand. Without the company's lock, what goes wrong? And with it?
>
> **My first try:** "Without the lock: stock goes below zero.
> 1. Both calls read the stock at the same moment: 40 on hand.
> 2. Both check: "30 is less than 40, OK."
> 3. Both record 30 out.
> 4. Now 60 have gone out of 40, and the books say −20."
>
> **Feedback:** Exactly, step by step: that's the code's own example (`src/stock.ts:22`). Now the other half: **with** the lock, what happens to the second call?
>
> **My answer:** "It waits, then it's refused."
>
> **Feedback:** Right. The second call **waits** for the lock; when its turn comes, it reads the stock **after** the first call: **10 on hand**. 30 is more than 10, so it's **refused, and nothing is written**: the stock can't go below zero. The person is told what's on hand, so they can record what really went out. (And if a call waits **more than 5 seconds** for its turn, it's refused in words that say nothing was saved and to try again: a known limit in `NOTES.md`.)

---

## Lesson 4: The tools and screens, and what asks first

**The picture:** a shop's **front counter** with a few **display boards** (screens), and a rule card behind the till: *"Ask the manager before…"*. Everyday sales just happen; **unusual** things need a yes.

### 31 tools and 5 screens (`NOTES.md`, "Tools (31) and screens (5)")

| Tools | Who | Screen | Asks first |
| --- | --- | --- | --- |
| `list_stock`, `get_product`, `list_stock_movements`, `list_suppliers` | everyone | **stock-table** (`list_stock`) | no |
| `record_stock_movement` | everyone | | a **correction, whichever way it goes** (goods out doesn't) |
| `record_stock_count` | everyone | | **always**, with the differences; again if the stock moved meanwhile |
| `receive_delivery` | everyone | | no: a delivery is recorded once |
| `save_product`, `save_supplier` | manager | | a **change of a product's cost** |
| `open_reorder_form`, `create_purchase_order` | everyone | **reorder-form** | no |
| `add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft` | everyone | | to clear a whole draft |
| `list_purchase_orders`, `get_purchase_order` | everyone | **purchase-order** card | no |
| `approve_purchase_order` | manager | | **always** |
| `cancel_purchase_order` | manager, or the person who asked while it waits | | **always** |
| `show_dashboard` | everyone | **dashboard** | no |
| `get_company_playbook`, `update_company_playbook` | everyone / manager | | when replacing |
| `get_company_settings`, `update_company_settings` | everyone / manager | | when changing, and for a **first** approval limit |
| `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log` | everyone, then managers | | invite and remove |
| `get_my_plan`, `upgrade_plan` | everyone / manager | **my-plan** | Stripe's page, outside the chat |

**Three details:**
- **The dashboard:** the model picks 1 to 4 of **six** views (stock totals, low stock, stock by category, movements by month, open purchase orders, slow-moving stock), and the server fills them in one transaction. *"The model never sends a figure"* (Step 19).
- **Suggested reorders count what's already on order**, so a weekly review doesn't order the same goods twice.
- **The purchase order's card** has one button, for a manager: it only **puts "Approve PO-1044." into the chat**, where the tool asks the manager to confirm. The screen itself approves nothing.

### What the independent review changed (`NOTES.md`, "Choices Claude made while I was away", 12)

Another Claude session reviewed the code **without Claude's own conclusions**. It found **no way from one company to another**, and 13 other things. Among the changes, each with tests:
- **Every correction asks first, whichever way it goes**, and shows each product's stock before and after: *"A loss sent with the wrong sign would otherwise add stock, unasked."*
- **A change of a product's cost asks the manager first**, bound to the cost they were shown.
- **A company's first approval limit asks the manager too.** Until one is set, every order waits.
- **A person's name stands in quotes** wherever the server writes it into a sentence, and may hold no markup (a name is chosen by its owner at sign-up).
- **Each transaction says its isolation level:** a write is read-committed (what makes "lock, then read" right), and a read sees **one moment** from its first statement to its last.

### Choices Claude made while I was away — mine to check

On 4 December I told Claude to go on with the recommended option wherever it would have asked me. `NOTES.md` lists **14** such choices (for example: people read "manager" and "staff" everywhere; plans keep Step 20's numbers; CI deploys nothing until I switch it on), and says: *"I still have to look at each, and change what I disagree with."*

### My discussion

> **Question:** **goods out** doesn't ask first, but a **correction** does, whichever way it goes. Why the difference?
>
> **My answer:** "Goods out can only go one way, down. A correction can go either way, up or down."
>
> **Feedback:** Right, and that's exactly the risk the review found: with a correction, a **wrong sign** (+5 instead of −5) would quietly **add** stock that was really lost, and nobody would be asked. So a correction shows each product's stock **before and after**, and the person sees which way it goes before saying yes. Goods out can't be sent the wrong way, and it's **everyday work**: asking every time would teach people to say yes without reading (Step 16's reason why orders ask nothing).

---

## Lesson 5: How it was checked

**The picture:** before a new bridge opens, it's tested **in the workshop** (each part), then **loaded with lorries** (the whole bridge), then **inspected by someone who didn't build it**, and finally **opened to a few cars first** before the crowds.

### On my computer (`NOTES.md`, "How it was checked")

| Check | Result |
| --- | --- |
| **Tests**, in the Workers runtime with a real Postgres under RLS | **819 pass**, in 57 files |
| **The architecture check** (my 5 rules), the type check, both bundles | pass |
| **The role check** on real Neon | no problems on any of the three branches |
| **Planted bugs**, one at a time in a copy | **29 of 31** caught. The 2 missed showed **2 missing tests** (one hidden by RLS, one hidden by a look before it); both were written. A second round of **19 of 19** |
| **End to end**, the real bundled Worker against `step-21-dev` | one new person's whole day: **67 checks**, all passing |
| **The cross-company check** (`npm run check:isolation`) | **61 of 61** |
| **The burst check** (`npm run check:burst`, new): **24 changes sent at once** | exactly **18 passed** the limit of 20 a minute and **6 were refused** by it; each write recorded **once** |
| **The screens** in a real browser, light and dark | **50 of 50** |

**Cross-tenant suite:** `tests/tenancy/`, **123 tests**, two companies with the **same numbers in the same tables**, trying every route from one to the other: every tool, guessed names and numbers, a company sent as input, a changed token, a cursor made for somebody else, screens, skills, drafts, plans, the audit log. Plus `test/data-matrix.test.ts` (38 tests).

### On staging, then production, then through CI/CD

- **Staging** (I deployed it with one command): smoke check (it signs in and reads), cross-company **61 of 61**, burst check (18 written, 6 over the limit, **none waited**, 24 answered in 1.4 seconds), the eval **25 of 25**; 136 requests in the log, **no call failed**.
- **Production** (the same code that passed staging): smoke check, and **a look that only reads**. *"The checks that write run on staging only, so that no test data goes into production."*
- **A real Stripe event on both servers:** each got the signed event and answered **200** as *not ours*, changing nothing, which proves each holds **its own** endpoint's signing secret.
- **CI/CD:** I made the GitHub environments (main only, production waits for my approval), and **one run released by itself**: tests, staging and its checks (eval 24 of 25, above the floor of 23), **my approval**, production.

### The evals (`NOTES.md`, "Evaluation results")

**25 requests** a stockroom worker or manager might type, using every screen and every stock and purchasing tool. Floor **23 of 25**, and **a single confirmation the model sends by itself fails the whole run**.

**What the eval taught:** run again on a company it had already run on, *"a delivery arrives"* failed: the model looked at the order first, saw the delivery **already recorded**, and rightly recorded nothing. *"The model was right and the eval was wrong."* So the runner now **puts the company right** before cases that would find an earlier run's traces, through the server's own tools. The same thing happened once more in CI with *"order from one supplier"*, and got the same fix (Step 19's lesson: ask **what** failed).

**Not checked yet:** a test payment that changes a plan, and the product **in Claude and ChatGPT by hand**.

### My discussion

> **Question:** 29 of 31 planted bugs were caught. Why is finding the **2 that weren't caught** actually **good news**?
>
> **My answer:** "Because they found holes in the tests, and found them early."
>
> **Feedback:** Exactly: a planted bug that passes is a **missing test**, found **before** a customer finds the real bug. Both missing tests were written, and the second round caught **19 of 19**. And look at **why** they slipped through: each was **hidden by another lock** (row-level security hid one, a look before the statement hid the other). Layers of safety are good, but they can **hide** a missing check, so each lock needs its own test. That's Step 16's *"testing the tests"* again.

---

## Lesson 6: The client, the price, and decision cards

**The picture:** a **tailor**. Before cutting cloth, a good tailor **measures the customer** and **listens** to what they want. The suit is tried on, and the customer says what fits and what doesn't, **in their own words**. Only then is it finished.

### `CLIENT.md`: the product checked with a real person

A **classmate** plays the owner of a small grocery shop. *"Sections 1, 4 and 5 are written from their words, never by Claude."* Sections 2 and 3 are a **draft from the brief**, to be corrected from what the interview finds.

| Section | What |
| --- | --- |
| **1. Discovery interview** (30 minutes) | their business, how they track stock today, running out and ordering, deliveries and counting, people and trust, **checking the design**, their words for success. *"Ask, then listen… Do not show the product yet."* |
| **2. Proposal** (one page) | the problem in the client's words; what the first version does; **what it does not do, and why**; what the client must do |
| **3. Price** | the plans, and what each costs to run |
| **4. Demo notes** | what they liked, what confused them, what they asked for that isn't there, what I'll change and why |
| **5. Acceptance tests** | **five "I can…" sentences in the client's words**; the client tries each in the app, *"I only watch"* |

**The interview is done** (in `CLIENT.md`, on 4 December). The client's five **"I can…"** sentences are now the acceptance tests. Some answers **check the design's choices**: for example, asked whether they want to be told when something runs low, the client said a message would be great, **on WhatsApp**, while the first version **left alerts out** (Lesson 2). My own rule: *"My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here."*

### The price (`NOTES.md`, "The price")

| Plan | Price a month | Units a month | For |
| --- | --- | --- | --- |
| Free | $0 | 300 | trying it: about ten questions or entries a working day |
| Pro | $29 | 5,000 | one shop, or one stockroom team |
| Team | $99 | 25,000 | a distributor with several teams |

- **How much a shop uses:** three people at fifteen calls a day, 26 days: about **1,200 units**, well inside Pro.
- **The fixed hosting** (Workers Paid $5, which also lifts the 10 ms CPU limit, and Neon Launch about $15) is about **$20 a month for all customers together**, so **one Pro customer covers it**.
- **Recording never stops:** when a month's units run out, looking and asking stop, but a delivery, goods out and a count are **always taken**, *"so the stock stays true."*

### The demo script, and what's still to do

`NOTES.md` has a **three-minute demo script**: low stock on the stock table, goods out, the weekly reorder review following the company's own rules, the reorder form, the purchase-order card with **Approve** asking for the order's number, the dashboard, then **another company in ChatGPT** that never sees the first company's order, and the price.

**Still mine** (`NOTES.md`, "Still to do"): the **demo** and the client's **five acceptance tests**; the tests in **Claude and ChatGPT** with screenshots showing **at least three different screens**; the **demo video** (3 minutes) and the **project defence** (10 minutes); **"what I would sell first"** after reading *Sell the work, not the software*; the `step-21-done` tag and the form. Also: look at the **14 choices Claude made while I was away**.

### Known limits, said honestly (`NOTES.md`, "Known limits")

For example: changes wait for the company's lock, and one waiting more than 5 seconds is refused; **the approval limit is per order**; goods out or a correction can be recorded twice if an answer is lost and the model sends it again (a delivery and a submitted draft can't); on the Free plans, a first request can hit the **10 ms CPU** limit and Neon may be **asleep**.

**The open question the review left for me** (`NOTES.md`): a person can **split a purchase into several orders**, each under the limit, and each is approved at once. Should an order also wait when it, together with the same person's other orders from the **same supplier on the same day**, reaches the limit? *Claude recommends yes, as the next release, after I ask my classmate.*

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **82** | **Stockroom Inventory for small shops**; the **enterprise tier and Workers KV dropped** | **Me** (in the design interview; changed after a second review) | Features are for a client's need, not because the code already has them | A big customer would need the tier added back |
| **83** | **Three extras**: know-how (a skill and each company's playbook), Durable Objects (exact counters and the purchase-order draft), self-serve plans with Stripe | 📘 Bootcamp (README: at least two extras, each justified); **Me** (which ones, and why) | Each meets a named need that something simpler can't | Each is more to test and keep |
| **84** | **Left out**: queues, Workflows, search by meaning, Tasks, Events, SSO, directory listing; the Worker **only answers requests** | **Me** (what the client doesn't need yet) | A smaller product is easier to keep right | Alerts, for example, are left out, and the interview asks for them |
| **85** | **Nothing derived stored, nothing deleted, one lock per company, the cost copied from the product** | 📘 Bootcamp (README: business data in 3NF); 🤖 the design | Stock can never disagree with its history, go below zero, or be talked around the approval limit | Changes wait their turn; one waiting over 5 seconds is refused |
| **86** | **What asks first**: approvals, cancellations, counts, a correction whichever way it goes, a change of cost, a first approval limit | 🤖, with the independent review's changes | Unusual or costly changes need a person's yes; everyday work doesn't | The two-call way still trusts the model |
| **87** | **The client's words decide**: `CLIENT.md` sections 1, 4 and 5 are written from the client, never by Claude; the interview can change my choices | 📘 Bootcamp (README: `CLIENT.md` with a real client's acceptance tests); **Me** (my rule in `NOTES.md`) | A product is right when its client says it works | Some answers (like WhatsApp alerts) may mean more work |

### My discussion

> **Question:** in the interview, the client said that when stock runs low, *"it would be great if it send me message"*, on WhatsApp. My design **left alerts out**. What does my own rule say I should do?
>
> **My answer:** "Your rule says to change the choice.
>
> NOTES.md:28: "My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here."
>
> Here the interview disagrees:
> - Your design says alerts aren't needed yet (NOTES.md:24).
> - The client said "It would be great if it send me message", on "WhatsApp" (CLIENT.md:96).
> - He also made it one of his 5 success tests: "This app send me message if inventory is low" (CLIENT.md:172). Without alerts, that test fails when he tries the app."
>
> **Feedback:** Right, and all three line numbers check out. The strongest point is the last one: the client turned it into an **acceptance test**, so without alerts the product would **fail its own client's test**. That's the whole reason `CLIENT.md` exists: the interview can overturn a design choice that looked right from the brief.
>
> **My decision:** "skip whatsapp and go with alert" — the product gets a **low-stock alert**, without WhatsApp. Asked which kind, I chose **a mix of two**: a **`stock.low` event** (Step 15's way, with a tool that lists recent alerts for chat apps without Events) **and an email to the manager**. Recorded in `step-21-capstone-mcp-app/NOTES.md` under "My decisions", as my rule says. *(Update, 5 December 2026: built as **release 1.1.0**, after I approved the build session's plan, and live on staging and production. Email goes first; WhatsApp is left out for now, see `NOTES.md`, "Left out, and why".)*

---

## My reflection (in my own words)

**Learned:** I created a real app named "Stockroom Inventory" for a grocery shop owner, for buying and stocking daily grocery items. Zohan, a classmate playing the shop owner, gave me his answers in the interview. I dropped the enterprise tier because the customers are small shops. The draft stays out of Neon because a draft can still change, it's an order that's half-made and can be thrown away, so it lives in a Durable Object. Zohan's interview changed my design: Zohan wants a message on WhatsApp when stock is low. I changed the idea because it's hard to get WhatsApp API permissions: Meta has to approve the business account and each message, and every message costs money, but email is free. So the alert is a `stock.low` event and an email to the manager.

**Hard:** At first I didn't understand why the second person's 30 tins didn't go through too. Then I saw that the second call waits, then it's refused, because only 10 tins are left. The one-teller-at-a-time example helped me.

**Next on my own:** How to stop a big purchase from being split into small orders that skip the manager's approval.
