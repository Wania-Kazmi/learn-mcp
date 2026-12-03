# Step 06: Neon in Production — Study Notes

> **Status:** in progress — lessons 1–6 taught.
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
