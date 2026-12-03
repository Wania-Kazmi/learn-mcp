# Step 05: Relational Databases with Neon — Study Notes

> **What this step builds:** the notes are gone; the server now answers **sales questions** — best customers, top products, monthly revenue — from a tidy sales database in **Postgres on Neon**, through three read-only tools, each limited to the signed-in user's company. Sign-in stays in D1. Live at `https://learn-mcp-step-05.translator.workers.dev/mcp`.
>
> **Code:** [`step-05-relational-databases/`](../step-05-relational-databases/) — `src/db.ts` (connection), `src/questions.ts` (the ten fixed queries), `src/sales-tools.ts` (the tools), `src/schema.ts`, `src/compare.ts`, `src/periods.ts`; migrations `db/migrations/0001`–`0005`.
>
> **Builds on:** [Step 04](step-04-auth.md).

---

## 🎓 What I learned

*Studied 3 December 2026, one lesson at a time, from my own Step 5 code.*

**I can now explain:**

- **Why a real database.** KV can only fetch a value by a key I already know. "Which customer bought the most cooking oil last month?" means looking inside every order — only a database that can search, SQL, can do that.
- **Keys.** A primary key identifies one row; a foreign key points at a row of another table. An order for a customer who does not exist is refused by the database.
- **Why a flat spreadsheet breaks.** Repeating facts on many rows causes update, insert and delete problems — and each really happened in Stockroom's data.
- **Normalization, step by step.** 1NF: one value per cell ("Rice 5kg, Sugar 1kg" becomes two rows, each with its own quantity). 2NF: every fact depends on the whole key — I used the test *"change the product: does the fact change?"* to place `order_date` with the order and `category` with the product. 3NF: no fact depends on another non-key fact — when Lahore Traders moves, **one** row in `customers` changes and the orders simply read it.
- **The company in every key.** Company A's order naming customer 6 is refused when only company B has a customer 6, because the database looks up *(A, 6)*.
- **Why one price is copied on purpose.** Revenue is `quantity × unit_price` — the price actually paid. A January sale of 10 bottles at 2,900 stays 29,000 however often the list price rises.
- **Why the model never writes SQL.** Claude can only call my tools, and `answer_business_question` accepts a question name from a fixed list. SQL typed into it is refused by Gate 1, the schema.
- **Least privilege in the database.** The live Worker connects as a read-only user, so even `DELETE FROM orders` sent by a bug is refused.
- **The trade-off of fixed questions.** Customers ask the same few things, so ten fixed questions cover nearly everything; a missing question can be added later, but a data leak cannot be undone.

**Questions I asked that deepened my understanding:**

- *Why would the category change if the order changes?* — It would not, and that is exactly the 2NF test: a fact that does not change with the order does not depend on the order.
- *Can I see the tables?* — Seeing `customers` and `orders` side by side, with orders pointing at "customer 6", showed why a move changes one row only.

**My defence point:** Claude picks a question by name, the SQL is fixed, and the company comes from the token as `$1` — never from Claude.

---

## Contents

1. [Why a real database, and what Neon is](#1-why-a-real-database-and-what-neon-is)
2. [Tables, rows and keys](#2-tables-rows-and-keys)
3. [The messy spreadsheet and its three problems](#3-the-messy-spreadsheet-and-its-three-problems)
4. [Tidying it up: 1NF, 2NF, 3NF](#4-tidying-it-up-1nf-2nf-3nf)
5. [The company in every key, and a copy kept on purpose](#5-the-company-in-every-key-and-a-copy-kept-on-purpose)
6. [The tools: the model never writes SQL](#6-the-tools-the-model-never-writes-sql)
7. [Two database users, and migrations](#7-two-database-users-and-migrations)
8. [Decision cards](#8-decision-cards)
9. [Self-check questions](#9-self-check-questions)

---

## 1. Why a real database, and what Neon is

KV is a wall of lockers — fine for small notes fetched by name. A business has customers, products and orders that are **linked**, and needs answers such as "best customers last month". That needs a **relational database**: linked tables that can be searched.

**Neon** is **Postgres** — the most popular open-source SQL database — in the cloud, with two extras:

- **Serverless:** it sleeps when unused and wakes on the first query.
- **Branches:** an instant copy of the whole database, like a git branch. One per step (`step-05`, `step-06`…), so a later step's changes cannot break an earlier one while it is graded. Step 5's branches: `production` (left empty), `step-05` (the live server), `dev` (for trying things).

| Store | Holds |
| --- | --- |
| 📊 D1 | Sign-in data — unchanged from Step 4 |
| 🏢 **Neon** | **Sales data:** customers, products, orders |
| ~~🗄️ KV~~ | Removed with the notes |

**Connecting** (`src/db.ts:38`):

```ts
export function connect(env: Env): Database {
  const run = neon(env.DATABASE_URL);
  return async (sql, params = []) => asTable(await run.query(sql, params));
}
```

Each query is one HTTPS request and nothing stays open between requests — a fit for the stateless Worker. Rows that come back are checked with a schema before any tool uses them (`db.ts:28`).

---

## 2. Tables, rows and keys

**Picture:** a workbook of Excel sheets, one sheet per kind of thing.

| Word | Meaning | Example |
| --- | --- | --- |
| Table | One sheet, for one kind of thing | `customers` |
| Row | One thing on it | Lahore Traders |
| Column | One fact about it | `city` |
| **Primary key** | Identifies one row, like a CNIC number | `(org_id, customer_id)` |
| **Foreign key** | Points at a row of another table | `orders.(org_id, customer_id)` → a customer |

```mermaid
erDiagram
    CATEGORIES ||--o{ PRODUCTS : "groups"
    CUSTOMERS ||--o{ ORDERS : "places"
    ORDERS ||--o{ ORDER_ITEMS : "holds"
    PRODUCTS ||--o{ ORDER_ITEMS : "is sold on"
```

- **One to many:** one customer has many orders; each order has one customer.
- **Many to many:** an order holds many products and a product is on many orders, so `order_items` sits in between — one row per product on each order, with its quantity and price.
- **Foreign keys are checked:** an order for customer 99 who does not exist is **refused** — the foreign key must point at an existing row.

---

## 3. The messy spreadsheet and its three problems

**Picture:** a shop's single notebook where every sale is written out in full — customer name, email and city, product name, category and price — again and again.

Stockroom's sheet: **293 rows for 123 orders** over twelve months. Migration `0001` loads it as it arrived, into `staging.flat_sales`. Each problem really happened (`step-05-relational-databases/NOTES.md:41`):

| Problem | What happened |
| --- | --- |
| ✏️ **Update:** a fact written in many places drifts apart | Lahore Traders moved: 32 rows say `Lahore`, 13 newer rows say `Faisalabad` |
| ➕ **Insert:** a fact cannot be saved until another exists | A new product, Honey 500g, with no order yet cannot be added (`null value in column "order_no"`) |
| 🗑️ **Delete:** removing one fact destroys another | Deleting order SO-1074 also erased the customer Sukkur Kiryana and the product Matchboxes x10 |

Example: an email written on 40 rows and updated on only 30 is the **update** problem.

**The cause of all three:** one fact stored in many places, or different facts stuck together on one row. **The cure:** give every fact one home.

---

## 4. Tidying it up: 1NF, 2NF, 3NF

### 1NF — one value per cell

**Picture:** a class register with one cell saying "Ali, Sara" — you cannot count or sort the students.

**Rule:** every cell holds one value, and a key tells rows apart (`db/migrations/0002_first_normal_form.sql:3`).

**What broke it:** two products in one cell in rows 1, 36 and 39 (e.g. `'Daal Chana 1kg, Biryani Masala x12'`); quantity and price stored as text; no real key.

**The fix:** split each such row, turn numbers into numbers, and key the table by real facts:

| Before (one row) | | After (two rows) | |
| --- | --- | --- | --- |
| product_name | quantity | product_name | quantity |
| `Rice 5kg, Sugar 1kg` | `"2, 3"` | `Rice 5kg` | `2` |
| | | `Sugar 1kg` | `3` |

```sql
primary key (org_id, order_no, product_name)   -- an order holds each product once
```

293 rows became 296, and `check (quantity > 0)` was added.

### 2NF — every fact depends on the whole key

**Picture:** a school table keyed by (student, subject) that writes the student's home address on every row — the address depends on the student only.

**Rule:** when the key has more than one column, every other fact must depend on the **whole** key (`0003_second_normal_form.sql:3`).

**The test I use:** *keep one part of the key the same and change the other — does the fact change?*

| Order | Product | order_date |
| --- | --- | --- |
| SO-1050 | Rice 5kg | 5 March |
| SO-1050 | Sugar 1kg | 5 March |

Changing the product does not change the date → `order_date` depends on the **order only**. Changing the order does not change a product's category → `category` depends on the **product only**. Quantity changes with both → it needs the whole key.

| Fact | Depends on | Table after 2NF |
| --- | --- | --- |
| `order_date`, customer name/email/city | the order only | `orders_2nf` |
| `category` | the product only | `products_2nf` |
| `quantity`, `unit_price` | order **and** product | `order_items_2nf` |

**A person's decision** (`0003_second_normal_form.sql:16`): two spellings are one thing — `Cooking Oil 5 Ltr` = `Cooking Oil 5L`, `Beverages` = `Tea & Drinks`.

### 3NF — no fact depends on another non-key fact

**Picture:** writing a customer's full name and city on every order slip, instead of keeping one customer card and writing "customer #6" on the slip.

**Rule:** each fact goes in the table of the thing it describes (`0004_third_normal_form.sql:3`).

**What broke it:** in `orders_2nf` the key is the order, but the customer's name and city depend on the customer:

```
order  →  customer email  →  customer name, city
          (not the key!)
```

**The fix:** customers get their own table, and an order points at its customer.

`customers` — one row per customer *(illustrative values)*:

| customer_id | name | city |
| --- | --- | --- |
| 5 | Karachi Foods | Karachi |
| **6** | **Lahore Traders** | **Faisalabad** |
| 7 | Sukkur Kiryana | Sukkur |

`orders` — no city column at all, only a pointer:

| order_id | order_no | ordered_on | customer_id |
| --- | --- | --- | --- |
| 101 | SO-1001 | 2026-01-04 | **6** |
| 102 | SO-1002 | 2026-01-05 | 5 |
| 103 | SO-1003 | 2026-01-09 | **6** |

When Lahore Traders moves to Multan, **one row** changes, in `customers`. Nothing changes in `orders`; every order reads the new city through the pointer.

| | City on every order (before) | After 3NF |
| --- | --- | --- |
| Rows to change on a move | 45 — easy to miss some | **1** |

**People's decisions:** a customer is known by their email (two shops with one name stay two customers); for Lahore Traders' city, the newest order wins (Faisalabad). Categories also got their own table — not required by 3NF, a design choice so a category name is stored once.

**Result:** five tables — `categories`, `products`, `customers`, `orders`, `order_items`. Total sales are **6,406,310 rupees** before and after; a test keeps them equal.

---

## 5. The company in every key, and a copy kept on purpose

### The company in every key

**Picture:** two schools both have "student #6"; IDs include the school — "School-A-6".

```sql
create table orders (
  org_id text not null, order_id integer ..., customer_id integer not null, ...
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references customers (org_id, customer_id)
);
```

(`db/migrations/0004_third_normal_form.sql:60`)

- **Primary key `(org_id, order_id)`:** order 6 of company A and order 6 of company B are different rows.
- **Foreign key `(org_id, customer_id)`:** an order's pointer includes its own company. Company A's order with `customer_id = 6` looks up **(A, 6)**; if only company B has a customer 6, the order is refused — B's customer is never considered. Real error: `violates foreign key constraint "orders_org_id_customer_id_fkey"`.

### The copy kept on purpose — `unit_price`

**Picture:** a shop receipt shows the price you paid that day; it does not change when prices rise.

```sql
-- A COPY ON PURPOSE. ... It is kept because it is a different
-- fact: what this customer paid on that day.
unit_price numeric(12, 2) not null check (unit_price >= 0),
```

(`0004_third_normal_form.sql:78`)

| Column | Means | Changes? |
| --- | --- | --- |
| `products.list_price` | The price **today** — for new orders | Yes |
| `order_items.unit_price` | The price **paid** on that order — history | Never |

Revenue is always `quantity × unit_price` (`src/questions.ts:24`: `const LINE_TOTAL = "i.quantity * i.unit_price"`).

| January sale: 10 bottles of Cooking Oil | Price | Revenue | Right? |
| --- | --- | --- | --- |
| `unit_price` (paid in January) | 2,900 | **29,000** | ✅ the money received |
| `list_price` today | 3,150 | 31,500 | ❌ claims 2,500 never paid |
| `list_price` next month | 3,400 | 34,000 | ❌ |

The January line stays 29,000 forever. Real data: Cooking Oil 5L was 2,900 until May 2026 and 3,150 from June.

---

## 6. The tools: the model never writes SQL

**Picture:** an ATM has fixed buttons — you cannot type "give me everyone's money".

| Tool | Does |
| --- | --- |
| `describe_schema` | Explains the five tables, with row counts for the caller's company |
| `answer_business_question` | Answers one of **ten fixed questions** |
| `compare_designs` | Shows how the messy sheet and the tidy tables give different answers |

**Who can reach what:**

```
User  →  Claude  →  MY SERVER (tools = buttons)  →  Neon
                     ▲                                ▲
          Claude only gets this far       only my server gets this far
```

Claude never connects to Neon — it has no address or password — and can only call tools. Every input of `answer_business_question` is a dropdown (`src/sales-tools.ts:117`):

```ts
question: z.enum(QUESTION_NAMES),            // monthly_revenue, top_products, best_customers, …
period:   z.enum(PERIODS).default("all_time"), // "last_month", "this_year", …
limit:    z.number().int().min(1).max(50).default(10),
```

| What Claude might try | Result |
| --- | --- |
| `{ "question": "SELECT * FROM orders" }` | ❌ Refused by **Gate 1**, the schema: *"question must be one of: …"* |
| Ask for another company | ❌ No input takes a company — it comes from the token |
| Connect to Neon directly | ❌ No address or password |
| Pick `best_customers` | ✅ Runs the fixed SQL for the caller's company |

The fixed SQL (`src/questions.ts:92`) says `where cu.org_id = $1`. **`$1` is a parameter:** filled with the company from the token and sent separately from the SQL text, so it can never be read as SQL. Periods are sent by name and the server works out the dates (*"never work out dates yourself"*). Answers hold at most 50 rows; `moreRows: true` says more exist.

The ten questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `recent_orders`, `repeat_customers`, `slow_products`, `price_changes`.

**Why the limit is worth it:** Stockroom's customers ask the same few things again and again, so ten fixed questions cover nearly everything, and every answer is safe (no query can leave out the company) and correct (each query is reviewed and tested). A missing question can be added later; a data leak cannot be undone.

---

## 7. Two database users, and migrations

### Two users

**Picture:** a library — the librarian can add and remove books; visitors can only read.

| User | Can | Used by |
| --- | --- | --- |
| 👩‍💼 Owner | Create and change tables | Migration scripts, on my computer only |
| 👀 `stockroom_reader` | **Only read** the sales tables | The live Worker |

```sql
create role stockroom_reader nologin;
grant select on categories, customers, products, orders, order_items to stockroom_reader;
```

(`db/migrations/0005_reader_role.sql`)

A bug that sends `DELETE FROM orders` is refused (*permission denied for table orders*) — nothing is lost. The role is created without a password so none is ever in git; `npm run db:reader-access` gives it one without showing it.

### Migrations

**Picture:** a recipe with numbered steps — follow them in order and get the same cake every time.

```
0001_flat_sales.sql          → load the messy spreadsheet
0002_first_normal_form.sql   → 1NF
0003_second_normal_form.sql  → 2NF
0004_third_normal_form.sql   → 3NF (the five real tables)
0005_reader_role.sql         → the read-only user
```

`npm run db:migrate` runs those not yet run and records which have, so any fresh Neon branch is rebuilt exactly the same way.

---

## 8. Decision cards

### Decision card 9: Neon Postgres for business data

| | |
| --- | --- |
| **Problem** | Sales data is linked and must answer questions such as "best customers" |
| **Options** | KV · D1 · **Neon Postgres** |
| **Choice** | Neon |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`) |
| **Why** | Real searching across linked tables; a branch per step |
| **Trade-off** | One more service and secret to manage |

### Decision card 10: 3NF plus one copy kept on purpose

| | |
| --- | --- |
| **Problem** | The flat sheet caused update, insert and delete problems |
| **Options** | Keep the flat sheet · **tidy to 3NF** |
| **Choice** | 3NF (five tables), keeping `unit_price` in `order_items` |
| **Who decided** | 📘 The Step 5 README asked for 3NF and this copy |
| **Why** | Each fact once, with the price paid kept as history |
| **Trade-off** | The price must be copied when each order is saved (Step 6) |

### Decision card 11: the model never sends SQL

| | |
| --- | --- |
| **Problem** | How can Claude ask business questions safely? |
| **Options** | Let Claude write SQL · **a fixed menu of ten questions** |
| **Choice** | The menu: Claude picks a name; the SQL is written in advance |
| **Who decided** | 📘 Step 5 README: *"Never accept SQL from the model"* |
| **Why** | No injected queries, no other company's data, no wrong dates |
| **Trade-off** | Only questions written in advance can be asked — acceptable because customers ask the same few things, and a missing question can be added later while a leak cannot be undone |

### Decision card 12: a read-only database user for the Worker

| | |
| --- | --- |
| **Problem** | What if a tool has a bug, or the Worker's password leaks? |
| **Options** | The Worker uses the owner · **a read-only user** |
| **Choice** | `stockroom_reader`, read rights only |
| **Who decided** | 🤖 Claude, while building Step 5 (`0005_reader_role.sql`) |
| **Why** | A bug or a leak cannot change or delete anything |
| **Trade-off** | The server cannot write yet; Step 6 adds `create_order` with a carefully limited user |

⚠️ **The gap Step 6 closes:** in Step 5 only the `WHERE org_id = $1` written in each query keeps companies apart. If one query forgot it, another company's data would show. Step 6 adds **row-level security**, so the database itself refuses.

---

## 9. Self-check questions

<details>
<summary>1. Why can't KV answer "which customer bought the most cooking oil last month?"</summary>

KV fetches only by a key you already know; this needs searching inside every order, which SQL can do.
</details>

<details>
<summary>2. An order for customer 99, who does not exist, is saved. What happens?</summary>

The database refuses it — the **foreign key** must point at an existing customer.
</details>

<details>
<summary>3. "Rice 5kg, Sugar 1kg" with quantity "2, 3". What does 1NF make of it?</summary>

Two rows: Rice 5kg with quantity 2, and Sugar 1kg with quantity 3.
</details>

<details>
<summary>4. After 2NF, where do <code>order_date</code> and <code>category</code> go?</summary>

`order_date` with the order (it does not change when the product changes); `category` with the product (it does not change when the order changes).
</details>

<details>
<summary>5. Lahore Traders moves to Multan. How many rows change after 3NF?</summary>

One row, in `customers`. The orders only point at the customer and read the new city.
</details>

<details>
<summary>6. Company A has no customer 6, company B does. Company A's order says customer 6.</summary>

Refused: the database looks up (A, 6), which does not exist.
</details>

<details>
<summary>7. 10 bottles were sold in January at 2,900; the list price is now 3,400. What revenue does the January line show?</summary>

29,000 — revenue is `quantity × unit_price`, the price actually paid.
</details>

<details>
<summary>8. Claude sends <code>question: "SELECT * FROM orders"</code>. What stops it?</summary>

Gate 1, the schema: the question must be one of the ten names.
</details>

<details>
<summary>9. A bug sends <code>DELETE FROM orders</code>. What happens?</summary>

Refused — the Worker connects as `stockroom_reader`, which may only read.
</details>

<details>
<summary>10. Why are ten fixed questions an acceptable limit?</summary>

Customers ask the same few things; every answer is safe and correct; a missing question can be added later, but a leak cannot be undone.
</details>
