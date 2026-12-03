# Step 06: Neon in Production — Study Notes

> **Status:** complete — 10 lessons and my reflection.
>
> **What this step builds:** three new tools, one of which **writes**: `list_orders`, `get_sales_summary` and `create_order`. The **database itself** now keeps companies apart, with row-level security, and the Worker reaches Neon through **Hyperdrive**. Live at `https://learn-mcp-step-06.translator.workers.dev/mcp`.
>
> **Code:** [`step-06-neon-production/`](../step-06-neon-production/) — `src/for-tenant.ts` (one tool call, one transaction, one company), `src/connection.ts`, `src/create-order-tool.ts`, `src/list-orders-tool.ts`, `src/sales-summary-tool.ts`, `src/cursor.ts`; `db/migrations/0008_row_level_security.sql`; `test/data-matrix.test.ts`.
>
> **Builds on:** [Step 04](step-04-auth.md) and [Step 05](step-05-relational-databases.md).

---

## How I studied this step

*3 December 2026.* I first received Step 6 as one combined lesson (kept at the end of these notes as an overview), and asked to go **one idea at a time, in an easy way** instead. Every lesson below is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), and the feedback.

---

## 🎓 What I learned so far

- **Row-level security:** the database itself decides which rows to show, so a query with no filter still sees only one company's orders.
- **How it decides:** the server writes the company on a "sticky note" (`app.tenant_id`) and every table's rule shows only rows that match it; with no note, nothing matches and nothing is shown.
- **Where the company comes from:** the pass (token) from Step 4 — never Claude's input.
- **Why the note must be wiped:** connections are shared through Hyperdrive, so a note left behind would show one company's orders to the next company — a leak.
- **How it is wiped:** each tool call is one transaction, and the `true` in `set_config` makes the note last for that **transaction** only — the connection is reused, but the next caller starts with no note.

---

## Lesson 1: The database guards the companies

**Remember Step 5's weak spot:** only the `WHERE org_id = $1` in **each query** kept companies apart. If a developer forgot it in one query, another company's orders would show.

**Step 6's fix is called row-level security (RLS).** Now the **database itself** checks every row.

**The picture:** a filing cabinet that **only opens your company's drawer**, even if you ask for everything.

**The proof from my own database.** The same query, **with no filter at all**:

```sql
select count(*) from orders
```

| Who asks | Orders they see |
| --- | --- |
| The owner (no rules) | 246, from two companies |
| The Worker, for company `demo` | **123, only demo's** |
| The Worker, with no company set | **0** |

The query asked for **everything**. The **database** decided what to show. *(Source: `step-06-neon-production/NOTES.md:107`.)*

### My discussion

> **Question:** with RLS on, the Worker asks for all orders for company `demo`. Does it see the **other** company's orders?
>
> **My answer:** "No, they won't see, because here the database is deciding what to show — but I don't know how the database is deciding this."
>
> **Feedback:** Correct, it doesn't see them. And "how does the database decide?" is exactly the next lesson.

---

## Lesson 2: How the database decides

It takes **two small pieces**.

**Piece 1: the server tells the database the company.** At the start of each tool call, the server leaves a **sticky note** for the database that says which company this call is for:

```sql
select set_config('app.tenant_id', 'demo', true);
--                 └ the note's name ┘ └ the company, taken from the pass ┘
```

**Piece 2: every table has a rule that reads the note.** The rule says: *"show only the rows whose `org_id` matches the note."*

```sql
create policy orders_own_company on orders
  using (org_id = current_setting('app.tenant_id', true));
  --     └ row's company ┘ = └ what the sticky note says ┘
```

So for every row, the database asks: **"does this row's company match the note?"** Yes means show it. No means hide it.

| The note says | A `demo` row | A `rival` row |
| --- | --- | --- |
| `demo` | ✅ shown | ❌ hidden |
| *(no note)* | ❌ hidden | ❌ hidden |

That's why **no note means 0 orders**: nothing matches an empty note. This is called **failing closed**: when in doubt, show nothing.

The full rule in my code also has `with check (...)`, which applies the same test to rows being **written**, and `force row level security`, which holds even the table's owner to it (`db/migrations/0008_row_level_security.sql`):

```sql
alter table orders force row level security;
create policy orders_own_company on orders for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))   -- which rows you may SEE
  with check (org_id = current_setting('app.tenant_id', true));  -- which rows you may WRITE
```

### My discussion

> **Question:** where does the company on the sticky note come from: **Claude's tool input**, or **the pass** (token) from Step 4?
>
> **I asked:** "I forgot Step 4 — can you show it?"

**The reminder of Step 4 I was given:**

**The pass (token)** is what Claude gets after you sign in. The **server** writes on it which company you chose when connecting:

```json
{
  "sub": "user_ayesha",       // who you are
  "org_id": "demo"            // which company this connection is for
}
```

It's **stamped** (signed), so nobody can change `org_id` afterwards.

On **every** call:
1. Claude sends the pass.
2. The server checks the stamp, then `caller.ts` reads **`org_id`** from the pass.
3. **No tool has a "company" input**, so Claude can't choose a company.

So the chain into Step 6 is:

```
You choose a company when connecting
   → server writes org_id on the pass
      → caller.ts reads it on every call
         → Step 6: it goes on the sticky note (app.tenant_id)
            → the database shows only that company's rows
```

> **My answer:** "The company is taken from the pass."
>
> **Feedback:** Right, from the pass. Never from Claude's input. So Claude can't change which drawer opens.

---

## Lesson 3: Hyperdrive — shared connections

**First, what a "connection" is:** before the Worker can talk to the database, it must **open a line** to it, like dialling a phone call. Opening that line is **slow**.

**The problem:** the Worker forgets everything after each request (Step 1). So without help, **every** tool call would dial a brand-new call to the database. That's slow, and a database only accepts so many calls at once.

**The picture: a taxi stand.** 🚕 Instead of phoning for a new taxi from far away each time, taxis **wait at the stand with engines running**. You hop in, ride, and the taxi goes back to the stand for the **next person**.

**Hyperdrive is that taxi stand.** It keeps a few database connections **open and waiting**, and **lends** one to each tool call. In `wrangler.jsonc`:

```jsonc
"hyperdrive": [{ "binding": "HYPERDRIVE", "id": "..." }]
```

**The important catch:** the **same taxi** carries one passenger, then the next. In the same way, the **same connection** serves company `demo`, then company `rival`.

### My discussion

> **Question:** company `demo` uses a connection and leaves its sticky note (`app.tenant_id = 'demo'`) on it. Then the **same connection** is lent to company `rival`. What could go wrong if the note were **not** removed?
>
> **My answer:** "To company rival it won't show its own order or any information from the database."
>
> **Feedback:** Partly. It's actually **worse** than rival seeing nothing:

```
1. demo's call    → note says "demo"            → shows demo's orders ✅
2. note NOT wiped → the connection goes back to the stand
3. rival's call   → gets the SAME connection, the note still says "demo"
                  → the database shows DEMO's orders to RIVAL ❌ a leak!
```

The database just follows the note. If the note says `demo`, it shows `demo`'s rows, **to whoever is on the connection**. That's why the note **must be wiped** after every call.

---

## Lesson 4: The note is wiped after every call

**The picture:** a hotel room is **cleaned between guests**. Nothing the last guest left is still there for the next one.

The server does each tool call as one **transaction**: a group of database steps that **start together and end together**. `src/for-tenant.ts` sends this for every call:

```sql
BEGIN;                                              -- start
SELECT set_config('app.tenant_id', $1, true);       -- write the note ($1 = company from the pass)
-- ... the tool's queries ...
COMMIT;                                             -- end: the note is wiped
```

The last word, **`true`**, means **"this note lasts for this transaction only."** At `COMMIT` it disappears by itself. The next caller always starts with **no note**, and no note means **0 rows** (failing closed, from Lesson 2).

**One more safety:** a tool that only **reads** starts with `BEGIN READ ONLY`, and then the database **refuses any write**, whatever the SQL says.

The comment at the top of `src/for-tenant.ts` says the same thing in the code's own words:

```ts
// WHY A TRANSACTION. The database shows the server a row only when its org_id
// equals app.tenant_id ... The last "true" in set_config means "for this
// transaction only": at COMMIT the setting is gone. That matters because
// connections are shared. Hyperdrive lends the same connection to one request
// after another, often for different companies.
```

### My discussion

> **Question:** in `set_config('app.tenant_id', $1, true)`, what does the **`true`** do, and why does it matter when connections are shared?
>
> **My answer:** "True means this note lasts for this connection only, so when a new connection is established it starts with no note or pass."
>
> **Feedback:** Very close — one word to fix. The `true` means the note lasts for this **transaction** only, not this connection. That difference is the whole point: the connection is **not** new — Hyperdrive lends the **same** connection to the next company. The connection lives on, but the note is wiped at `COMMIT`. So the next caller, on the same connection, starts with **no note** — and no note shows **0 rows**.

```
connection #7:  BEGIN → note "demo" → demo's queries → COMMIT (note wiped)
                BEGIN → (no note)   → note "rival" → rival's queries → COMMIT (note wiped)
                └─ same connection, reused ─┘
```

---

## Lesson 5: A database user that can add, but never erase

**The picture:** a **shop cashier** can **add** today's sales to the ledger, but cannot **change or erase** past entries. Only the owner can rebuild the ledger.

In Step 5 the Worker could only **read** (`stockroom_reader`). Now `create_order` must **write**, so Step 6 gives the Worker a new database user, `stockroom_server`, with **exactly** the rights it needs and no more (`db/migrations/0007_server_role.sql`):

```sql
create role stockroom_server nologin nosuperuser nobypassrls ...;           -- line 39: cannot skip RLS
grant select on categories, customers, products, orders, order_items
  to stockroom_server;                                                      -- line 48: read
grant insert on orders, order_items to stockroom_server;                    -- line 53: add orders only
```

| `stockroom_server` may | May not |
| --- | --- |
| Read the five sales tables | **Change** a row (no `UPDATE`) |
| **Add** rows to `orders` and `order_items` | **Delete** a row (no `DELETE`) |
| | Empty a table (no `TRUNCATE`) |
| | **Skip row-level security** (`nobypassrls`) |

`nobypassrls` matters most: it means even this user is held to the "sticky note" rule from Lesson 2.

**Why:** no tool changes or removes an order, so the Worker gets no right to do it. If a bug or a leaked password tried `DELETE FROM orders`, the database would refuse.

The old `stockroom_reader` loses its rights in the same migration (`0007_server_role.sql:20`), so the Worker has one user, with the smallest rights it needs.

### My discussion

> **Question:** which of these can `stockroom_server` do? (a) Add a new order for its own company (b) Delete an old order (c) Read another company's orders.
>
> **My answer:** "(a) yes, (b) no, (c) no."
>
> **Feedback:** All three correct. (b) is refused because the user has no `DELETE` right. (c) is refused by row-level security: `nobypassrls` holds this user to the sticky-note rule, so it only ever sees the company on the note.

---

## Lesson 6: Saving an order — all or nothing

**The picture:** a bank transfer takes money **out** of one account and puts it **into** another. If the second half fails, the first half must be **undone** — otherwise money disappears.

An order is saved in **two parts**: one row in `orders`, plus one row per product in `order_items`. If the order row were saved but the lines failed, there would be a broken order with **no products**.

So `create_order` does both parts inside **one write transaction** (`src/create-order-tool.ts:125`):

```ts
const outcome = await forTenant(
  caller,
  (db) => recordOrder(db, caller.orgId, caller.userId, { customer, items, orderedOn }),
  "write",                                   // a write transaction, not READ ONLY
);
```

Inside it: `BEGIN` → add the order → add its lines → `COMMIT`. If **anything** fails before `COMMIT`, the database **undoes everything** (`ROLLBACK`). The order is saved **completely, or not at all**. A test breaks the second insert on purpose, and the order row is gone again.

**The price is copied by the database, in the same step** (`src/orders.ts:218`):

```sql
insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select $1, $2::int, p.product_id, line.quantity, p.list_price   -- today's price, copied
from ... join products p on p.org_id = $1 and ...
```

Claude sends only **product and quantity** — **never a price**. The database copies today's `list_price` into `unit_price` (the "receipt" from Step 5), so nobody can send a wrong price.

### My discussion

> **I asked:** I didn't get the line "An order is saved in two parts: one row in `orders`, plus one row per product in `order_items`. If the order row were saved but the lines failed, you'd have a broken order with no products."

**The explanation I was given:**

**The picture:** a printed receipt has a **top part** (shop, date, customer) and **item lines** below it. If the printer jams after the top part, you get a receipt with **no items** on it.

Example: Karachi Foods orders 10 bags of rice and 5 bottles of oil. Saving it writes **one row** in `orders` (the top part) and **two rows** in `order_items` (the item lines):

`orders` — the top part:

| order_id | order_no | customer | ordered_on |
| --- | --- | --- | --- |
| 130 | SO-1130 | Karachi Foods | 2026-12-03 |

`order_items` — one row per product, each pointing back at order 130:

| order_id | product | quantity | unit_price |
| --- | --- | --- | --- |
| 130 | Rice 5kg | 10 | 1,250 |
| 130 | Cooking Oil 5L | 5 | 3,150 |

*(Illustrative values.)*

**The danger:** the first row is saved, then something fails before the item lines are written:

| `orders` | `order_items` |
| --- | --- |
| 130, SO-1130, Karachi Foods ✅ saved | *(nothing)* ❌ |

Now the database holds an order **SO-1130 with no products** — like a receipt with only the top part. Reports would count an order worth 0 rupees, and Karachi Foods would see an order they never placed that way.

**The fix is the transaction:** both parts are written between `BEGIN` and `COMMIT`. If anything fails before `COMMIT`, `ROLLBACK` removes the top part too. So either **both** parts are saved, or **neither** is.

> **Question:** the order has 3 products, and the database fails on the 3rd one. Afterwards, is there an order with 2 products, or nothing at all?
>
> **My answer:** "Nothing — the rollback removes everything."
>
> **Feedback:** Correct. The order row and the first two lines were written inside the same transaction, so `ROLLBACK` removes all of them.

---

## Lesson 7: Honest replies — say exactly what happened

**The picture:** after a failed bank transfer, a good bank app says either **"Not sent — safe to try again"** or **"We're not sure it went through — check your balance before sending again."** A bad app just says "Error", and you might send the money twice.

`create_order` answers in three honest ways (`src/create-order-tool.ts:20`):

| What happened | What Claude is told |
| --- | --- |
| The database was too slow, nothing written | *"The order was not recorded … Nothing was saved, so it is safe to try again in a few seconds."* |
| A fault on the server's side, rolled back | *"… It is a fault on the server's side, not in what you sent. Nothing was saved, so it is safe to try again once."* |
| The database **did not confirm** the save | *"… it may or may not be recorded. Before trying again, call list_orders and look for it among the newest orders, so that it is not recorded twice."* |

The third case is the Step 2 rule again: **a lost answer is not "nothing happened".**

**Checks before writing.** The customer and every product are looked up **first**. If a name is not found, nothing is written, and Claude gets the closest names to ask the user about (`src/orders.ts:331`; product names illustrative):

```
Products whose name contains "rice": "Basmati Rice 5kg", "Rice 10kg".
```

The tool's description tells Claude the same rules: *"Never guess any of them … do not call it again for an order that was already recorded. If a name is not found, the reply lists the closest names: ask the user which one they meant."*

### My discussion

> **Question:** Claude saves an order and the reply is "may or may not be recorded". The user says "just try again". What should Claude do first, and why?
>
> **My answer:** "Claude should check first from the database using list_orders, and only if it is not recorded, try again."
>
> **Feedback:** Exactly — otherwise the same order could be recorded twice.

---

## Lesson 8: Paging with a bookmark, not page numbers

**The picture:** reading a long list, you can say **"go to page 3"**, or you can keep a **bookmark** that says **"carry on after this order"**. If someone adds a new line at the top while you read, page numbers shift; the bookmark does not.

`list_orders` shows orders **newest first**, 10 at a time, and returns a **cursor** — the bookmark — when more remain.

**Why page numbers go wrong** (example, newest first):

```
You read page 1:          SO-1129 … SO-1120   (10 orders)
A new order arrives:      SO-1130 is now at the top
You ask for "page 2"  = "skip 10":
                          everything moved down by one,
                          so page 2 starts with SO-1120 again → shown twice ❌
```

**With a cursor:** page 1 ends with SO-1120, so the cursor says *"after SO-1120"*. Page 2 starts with SO-1119 — the new order changes nothing ✅. A test adds an order between two pages, and the second page is unchanged.

From the top of `src/cursor.ts`:

```ts
// WHY A CURSOR AND NOT A PAGE NUMBER. "Page 3" means "skip 20 orders", and
// the database has to read those 20 to skip them. Worse, when a new order
// arrives between two pages, everything shifts by one and an order is shown
// twice. A cursor says "the orders after this one" ...
//
// THE CURSOR IS NOT A SECRET AND IS NOT TRUSTED ... It holds no company: the
// company always comes from the token. So a cursor that was changed, or that
// came from somebody else, can only ever page through the caller's own orders.
```

| The cursor holds | The cursor never holds |
| --- | --- |
| The search (period, customer, product), the page length, the last order of the page before | **A company** — that always comes from the pass |

It is **checked like any other input**: a cursor with a missing, wrong or added part is refused. Pages hold 10 orders unless asked (`USUAL_ORDERS_ON_A_PAGE`), at most 50 (`MOST_ORDERS_ON_A_PAGE`).

### My discussion

> **I asked:** "What is a cursor, actually?"

**The explanation I was given:**

A cursor is a **short piece of text** that the server hands back with page 1. To get page 2, Claude sends that **same text back**. That's all it is: a note the server writes **for itself**, so it knows where to continue.

**The flow:**

```
Claude:  list_orders({ period: "this_year" })
Server:  orders SO-1129 … SO-1120   + nextCursor: "eyJzZWFyY2gi…"
Claude:  list_orders({ cursor: "eyJzZWFyY2gi…" })      ← sends the same text back
Server:  orders SO-1119 … SO-1110   + nextCursor: "eyJ…(a new one)"
```

**What is inside the text.** The server writes a small JSON note (`src/cursor.ts:42`) and turns it into one line of letters and digits (base64url, `src/cursor.ts:89`). Example — the note after page 1:

```json
{
  "search": { "period": "this_year" },   // the same search as page 1
  "from": "2026-01-01", "to": "2027-01-01",
  "afterDay": "2026-11-20",              // the date of the last order shown
  "afterOrderNo": "SO-1120",             // the last order shown ← "carry on after this"
  "shown": 10,                           // orders shown so far
  "limit": 10                            // page size
}
```

…which becomes the text Claude sees:

```
eyJzZWFyY2giOnsicGVyaW9kIjoidGhpc195ZWFyIn0sImZyb20iOiIyMDI2LTAxLTAxIiwidG8iOiIyMDI3LTAxLTAxIiwiYWZ0ZXJEYXkiOiIyMDI2LTExLTIwIiwiYWZ0ZXJPcmRlck5vIjoiU08tMTEyMCIsInNob3duIjoxMCwibGltaXQiOjEwfQ
```

When it comes back, the server turns it into the note again, **checks every field** (`readCursor`, `src/cursor.ts:94`), and asks the database for orders **after SO-1120**. There is **no company** in it — the company always comes from the pass.

> **Question:** someone copies a cursor from another company's user and sends it with their own pass. Whose orders do they get, and why?
>
> **My answer:** "Their own company's orders, because the company comes from the pass."
>
> **Feedback:** Correct. The cursor only says where to continue; the company on the database's note comes from the pass, so a borrowed cursor pages through the caller's own orders.

---

## Lesson 9: The proof — the data matrix

**The picture:** to test a lock, you don't just look at it — you **try to break in**, from every side.

`test/data-matrix.test.ts` asks one question: **can one company's rows reach another, by any route?**

**The trick that makes leaks easy to spot.** The test makes a **rival company** with copies of the sample data, but:

- every rival name is marked **"(rival)"** — e.g. `Karachi Foods (rival)`;
- every rival quantity is **1,000 times** bigger.

So if **one** rival row ever leaked into an answer, it would stand out at once.

**What it tries** (`step-06-neon-production/NOTES.md:187`):

| Attack | Expected result |
| --- | --- |
| Query every table with **no filter**, as the Worker's user | Nothing with no company set; only its own rows with a company set |
| **Write** a row for another company in every table, change or delete a row, `TRUNCATE` | All refused |
| Two companies take turns on **one shared connection**, 200 times | Between calls, the connection sees nothing |
| Call **every tool** with every kind of input | Nothing of the rival's ever appears |
| Run every tool **with row-level security turned off** | Same answers — the `WHERE` filters alone also hold |

**Two locks, tested one at a time.** Step 6 has two locks: row-level security, and the `WHERE org_id = $1` in each query. The matrix tests **each lock with the other one out of the way**, so it knows both really work.

**Planted bugs** (`NOTES.md:207`): bugs were put in on purpose, one at a time, in a copy of the code — a tool with no `WHERE`, a policy without `WITH CHECK`, a query outside `forTenant`, a join that forgets the company, a table without forced RLS… **All 55 were caught** by a failing test. In total **307 tests** pass.

### My discussion

> **Question:** why mark the rival's quantities 1,000× bigger instead of using normal numbers?
>
> **My answer:** "So one leaked rival row would stand out at once."
>
> **Feedback:** Exactly. And there is a sneaky reason it matters: the rival's data is a **copy**, with the **same ids**. A join that forgot the company would pair our order 6 with the rival's order 6, and with normal numbers the result would look like ordinary data. With ×1,000 quantities and "(rival)" names, the leak is impossible to miss (`step-06-neon-production/NOTES.md:191`).

---

## Lesson 10: Decision cards for Step 6

### Decision card 13: two locks — row-level security **and** `WHERE org_id = $1`

| | |
| --- | --- |
| **Problem** | In Step 5, one forgotten `WHERE` would leak another company's data |
| **Options** | Filters in each query only · row-level security only · **both** |
| **Choice** | Both: RLS forced on every business table, and the filter kept in every query |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: row-level security forced on every business table; the Step 6 README) |
| **Why** | If one lock fails, the other still holds; the data matrix tests each with the other removed |
| **Trade-off** | Two things to keep right in every new query and table |

### Decision card 14: the company is set for one transaction only

| | |
| --- | --- |
| **Problem** | Hyperdrive shares connections between companies |
| **Options** | Set the company on the connection · **set it inside each transaction** |
| **Choice** | `set_config('app.tenant_id', $1, true)` inside `forTenant`, one transaction per tool call |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: the company set per transaction with `set_config(..., $1, true)` through one helper) |
| **Why** | At `COMMIT` the note is wiped, so a shared connection never carries one company to the next caller |
| **Trade-off** | Each call keeps one pooled connection busy for its transaction — against Cloudflare's general advice, but the transaction is the point here |

### Decision card 15: Hyperdrive with the query cache off, Worker next to the database

| | |
| --- | --- |
| **Problem** | Opening a database connection from a Worker is slow, and the Worker keeps nothing between requests |
| **Options** | Open a new connection every call · **Hyperdrive** (connections kept open and lent) |
| **Choice** | Hyperdrive, with its query cache **off**, and the Worker placed in Singapore beside Neon |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: Hyperdrive query caching off) |
| **Why** | Fast connections; the cache cannot see which company is set, so it could hand one company's answer to another. A read went from about 585 ms to 115 ms with the Worker beside the database |
| **Trade-off** | No cached answers, so every call goes to the database |

### Decision card 16: a write-limited database user

| | |
| --- | --- |
| **Problem** | `create_order` must write, but a bug or a leaked password must not be able to change or erase data |
| **Options** | The Worker uses the owner · **a user with only the rights it needs** |
| **Choice** | `stockroom_server`: read the sales tables, **add** orders and lines; no update, no delete, no truncate, `nobypassrls` |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: a connector role without `BYPASSRLS`); 🤖 the exact rights chosen while building (`0007_server_role.sql`) |
| **Why** | No tool changes or removes an order, so the Worker gets no right to |
| **Trade-off** | A future tool that edits orders needs a new, carefully added right |

**My defence point for Step 6:** *the company from the pass is set in the database for one transaction only, and row-level security refuses every other company's rows — the data matrix proves it, with each lock tested alone.*

---

## My reflection (in my own words)

**Learned:** The company from the pass is set for the transaction only; row-level security refuses any change to another company's rows. The server writes the company on the sticky note, and every rule shows only the rows that match it. Companies share connections through Hyperdrive, so the note must be wiped, using `set_config(…, true)`.

**Hard:** I got confused about what a transaction is. The example of a receipt helped me to understand the concept that each tool call is one transaction, and when to roll it back and when we will consider that it has completed its order. The receipt example helped me understand it: an order's top part and its item lines are saved together or not at all.

**Next on my own:** The Neon docs, and book chapter 19, which this step refers to.

---

## Overview: Step 6 at a glance

*This is the combined lesson I first received for Step 6, kept in full as a map of the whole step. The lessons above go through it one idea at a time.*

**What Step 6 builds:** 3 new tools, including one that **writes**: `list_orders`, `get_sales_summary` and `create_order`. The **database itself** now keeps companies apart.

### 1. Row-level security (RLS): the database refuses

**The picture:** a filing cabinet that **only opens the drawer of the company written on today's visitor badge**, whatever the visitor asks for.

Every table gets a rule (`db/migrations/0008_row_level_security.sql`):

```sql
alter table orders force row level security;
create policy orders_own_company on orders for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))   -- which rows you may SEE
  with check (org_id = current_setting('app.tenant_id', true));  -- which rows you may WRITE
```

The proof, from `NOTES.md:107`. The **same query**, `select count(*) from orders`, **with no filter**:

| Run as | Company set | Orders seen |
| --- | --- | --- |
| Owner | none | 246 (two companies) |
| `stockroom_server` | `demo` | **123 (one company)** |
| `stockroom_server` | none | **0** |

*"The query never decided. The database did."* This closes the **Step 5 gap**: a forgotten `WHERE` no longer leaks.

### 2. `forTenant`: one tool call, one transaction, one company

**The picture:** a hotel room that's **cleaned between guests**. Nothing from the last guest is left behind.

`src/for-tenant.ts` is the **only** place that opens a connection. For every tool call:

```sql
BEGIN READ ONLY;                                        -- plain BEGIN for create_order
SELECT set_config('app.tenant_id', $1, true), ...;      -- $1 = your company, from the pass
-- the tool's queries
COMMIT;                                                 -- the company setting is wiped here
```

That last `true` means **"for this transaction only"**. Connections are **shared** (next point), so a company left behind on one could be read by the next caller.

### 3. Hyperdrive: connections kept warm

**The picture:** a **taxi stand** where cars wait with engines running, instead of calling a new taxi from far away every time.

- Opening a Postgres connection is slow, and a Worker keeps nothing between requests. **Hyperdrive** keeps real connections open near the database and **lends** one to each request.
- **Query cache is off.** The cache can't see which company is set, so it could hand one company's answer to another.
- **The Worker runs next to the database** in Singapore (`"placement": { "region": "aws:ap-southeast-1" }`): a read went from **585 ms to 115 ms**.

### 4. Writing orders safely: `create_order`

- **A new database user, `stockroom_server`.** It can read, and add rows to `orders` and `order_items`, but **can't update, delete or skip RLS**.
- **Checks first:** an unknown customer or product gets a reply with **close names**.
- **All or nothing:** the order and its lines are saved **in one transaction**, or not at all.
- **Nobody can send a price.** The database copies the price itself (the `unit_price` from Step 5).
- **Honest replies:** *"Nothing was saved, safe to try again"*, or *"it may or may not be recorded: look before trying again"* (the bank-app rule from Step 2).

### 5. Paging with a cursor, not page numbers

**The picture:** a bookmark that says **"after this order"**, not "page 3". With page numbers, a new order arriving between pages **shifts everything** and an order shows twice. A cursor doesn't shift. The cursor **holds no company**, so it can only page through **your own** orders.

### 6. Proof: the data matrix

`test/data-matrix.test.ts` uses a **rival company** whose names are marked **"(rival)"** and whose quantities are **1,000×** bigger, so one leaked row shows at once. It tests **both locks separately**: RLS with the query filters removed, and the filters with RLS off.

### Decision cards

| # | Decision | Why |
| --- | --- | --- |
| 13 | **Two locks:** RLS **and** `WHERE org_id = $1` | If one fails, the other still holds |
| 14 | **The company set per transaction** (`set_config(..., true)`) | Shared connections never carry a company to the next caller |
| 15 | **Hyperdrive with the cache off**, Worker in Singapore | Fast, and no cached answer crosses companies |
| 16 | **A write-limited database user** (`stockroom_server`) | It can add orders but never change, delete or skip RLS |

**Defence point (Step 6):** *"The company from the pass is set in the database for one transaction only, and the database's row-level security refuses every other company's rows. The data matrix proves it."*
