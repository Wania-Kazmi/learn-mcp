**Live MCP URL:** https://learn-mcp-step-05.translator.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon, my notes

**Done when** the server answers sales questions from a normalized Neon database through three read-only tools, each one limited to the signed-in user's company, the migrations run cleanly on a fresh Neon branch, and it works in Claude and ChatGPT.

## What I built

The Step 04 server, with sign-in unchanged, now answering from a sales database in Postgres on Neon:

- **Five migrations.** They load a messy sales spreadsheet, tidy it one normal form at a time into five tables, and create a database user that may only read.
- **Three read-only tools.** `describe_schema`, `answer_business_question` and `compare_designs`.
- **The notes are gone.** The notes tools, resources, prompt and the KV store from Steps 02 to 04 are removed. Sign-in data stays in D1.

## Screenshots

**Claude, signed in, naming the tables and answering a business question** (`claude.png`)

![Claude using the tool "Answer a business question": it lists the five tables in one line, then shows the three best customers, Lahore Traders with 1,000,270 rupees, Faisalabad Wholesale with 740,830 and Karachi Foods with 679,720](claude.png)

**ChatGPT, signed in as a second account, explaining the schema and answering a business question** (`chatgpt.png`)

![ChatGPT using Stockroom Step 05: it explains the five tables and how they are linked, then lists the tables in one line and shows the three products that earned the most, Cooking Oil 5L with 1,410,400 rupees, Basmati Rice 5kg with 1,091,500 and Wheat Flour 10kg with 734,600](chatgpt.png)

**Claude explaining the schema** (`screenshots/claude-explains-schema.png`)

![Claude using the tool "Describe the sales database": a table of the five tables, what one row of each is, how many rows my company has, and the key columns](screenshots/claude-explains-schema.png)

**Claude explaining how the tables are linked, and the design rules** (`screenshots/claude-how-tables-are-linked.png`)

![Claude showing the chain from categories to products to order lines to orders to customers, and three design rules: each fact is stored once, every key starts with the company, and the price on an order is a deliberate copy](screenshots/claude-how-tables-are-linked.png)

## Tables, rows and keys

- A **table** is a list of one kind of thing, such as customers. A **row** is one of them, and a **column** is one fact about it.
- A **primary key** is the column, or columns, that identify one row. In `orders` it is `(org_id, order_id)`.
- A **foreign key** is a column, or columns, that point at a row of another table. `orders.(org_id, customer_id)` points at a customer. The database refuses an order whose customer does not exist.
- **One to many:** one customer has many orders, and each order has one customer.
- **Many to many:** an order holds many products, and a product is on many orders. The table `order_items` sits between them, with one row for each product on each order.

## The flat spreadsheet and its three problems

The spreadsheet has one row for each line of each order: 293 rows for 123 orders over twelve months. Every row repeats the customer's name, email and city, and the product's name, category and price. Migration `0001` loads it as it arrived, into `staging.flat_sales`.

Repeating facts causes three problems. Each was shown with a query on the `dev` branch:

| Problem | The query | What came back |
| --- | --- | --- |
| **Update anomaly:** a fact is typed in many places, and they drift apart | The rows of Lahore Traders, grouped by city | Two cities: `Lahore` on 32 rows up to July, and `Faisalabad` on 13 rows from August. They moved, and only the newer rows got the new city |
| **Insert anomaly:** a fact cannot be stored until another one exists | Add a product, Honey 500g, that nobody has ordered yet | Refused: `null value in column "order_no"`. The sheet has no place for a product without an order |
| **Delete anomaly:** removing one fact destroys another | Delete order `SO-1074`, then look for its customer and its product | Sukkur Kiryana and Matchboxes x10 are gone from the sheet. That order was the only place they were written down |

## From the spreadsheet to third normal form

| Form | The rule | The columns that broke it | What the migration did |
| --- | --- | --- | --- |
| **1NF** (`0002`) | Every cell holds one value, and a key tells the rows apart | `product_name`, `category`, `quantity` and `unit_price` held two values in rows 1, 36 and 39, such as `Daal Chana 1kg, Biryani Masala x12`. Quantity and price were text | One row for each product on each order, with real numbers. The key is `(org_id, order_no, product_name)`: the company, the order and the product. 293 rows became 296 |
| **2NF** (`0003`) | Every other column depends on the whole key, not on part of it | `order_date` and the three customer columns depend on `order_no` alone. `category` depends on `product_name` alone | Three tables: facts about an order, facts about a product, and facts about one product on one order (`quantity`, `unit_price`) |
| **3NF** (`0004`) | No column depends on another column that is not the key | The customer's name and city depend on the customer, who is known by their email, not on the order | `customers` gets its own table, and an order points at its customer |

`0004` also gives categories a table of their own. Third normal form does not ask for that: a product's category depends on the product, which is the key, so the 2NF table already passed. It is a design choice. A category's name is stored once, so it cannot be spelled two ways again, and a category can exist before it has a product.

Three decisions had to be made by a person, and the migrations say so in comments:

- **Two spellings are one thing.** `Cooking Oil 5 Ltr` is `Cooking Oil 5L`, and the category `Beverages` is `Tea & Drinks`.
- **The newest order wins.** Lahore Traders gets one city, Faisalabad, the one on their latest order.
- **A customer is known by their email.** It is the column the `customers` table keeps unique, so it also decides which rows of the sheet are the same customer. Two shops with the same name stay two customers.

Nothing was lost on the way. The sales add up to 6,406,310 rupees in first normal form and in the final tables, and a test checks that they stay equal.

### The copy kept on purpose

`order_items.unit_price` repeats a price that is also in `products.list_price`, which looks like a break of third normal form. It is kept because it is a different fact: what the customer paid on that day.

The data shows why. Cooking Oil 5L cost 2,900 rupees until May 2026 and 3,150 from June. Its list price today is 3,150. Without the copy, every sale from before June would now show 3,150, and past revenue would change every time a price did.

## The design

```mermaid
erDiagram
    CATEGORIES ||--o{ PRODUCTS : "groups"
    CUSTOMERS ||--o{ ORDERS : "places"
    ORDERS ||--o{ ORDER_ITEMS : "holds"
    PRODUCTS ||--o{ ORDER_ITEMS : "is sold on"

    CATEGORIES {
        text org_id PK
        integer category_id PK
        text name "unique in a company"
    }
    CUSTOMERS {
        text org_id PK
        integer customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    PRODUCTS {
        text org_id PK, FK
        integer product_id PK
        integer category_id FK
        text name "unique in a company"
        numeric list_price "the price today"
    }
    ORDERS {
        text org_id PK, FK
        integer order_id PK
        text order_no "unique in a company"
        integer customer_id FK
        date ordered_on
    }
    ORDER_ITEMS {
        text org_id PK, FK
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity "more than 0"
        numeric unit_price "the price charged, a copy on purpose"
    }
```

### The company in every key

Every row has an `org_id`, the company that owns it. Two rules make that more than a label:

- **Every primary key starts with `org_id`.** Customer 6 of one company and customer 6 of another are two different rows.
- **Every foreign key includes `org_id`.** An order can only point at a customer of its own company.

So the database itself refuses a mix-up. An order for `another-company` that named customer 6 of the sample company was refused with `violates foreign key constraint "orders_org_id_customer_id_fkey"`.

The tables also refuse a quantity of zero, a negative price, an empty name, and the same email twice in one company.

## The tools

| Tool | What it does | What the model may send |
| --- | --- | --- |
| `describe_schema` | Reads the tables, columns, keys and rules from the database's own catalog, with how many rows the caller's company has in each table | Nothing |
| `answer_business_question` | Answers one of ten questions for the caller's company | The question's name, a period's name and a limit from 1 to 50 |
| `compare_designs` | Asks the same question of the flat spreadsheet and of the tidy tables, and shows where and why the answers differ | The comparison's name |

**The model never sends SQL.** Each question is a fixed query written in `src/questions.ts`. The model picks one by name, so it cannot ask for anything those queries do not allow.

**The model never does date arithmetic.** It sends a period by name, such as `last_month`, and the server works out the dates.

**No answer is longer than 50 rows.** When a question has more, the answer keeps the biggest rows, or the newest months, and `moreRows` says that rows were left out.

The ten questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `recent_orders`, `repeat_customers`, `slow_products` and `price_changes`.

`revenue_by_city` counts a customer under the city they are in today, also for orders from before they moved. So all of Lahore Traders' sales count as Faisalabad.

The four comparisons, with what each one showed on the sample data:

| Comparison | The flat spreadsheet said | The tidy tables say |
| --- | --- | --- |
| `customer_cities` | Lahore Traders is in Faisalabad and in Lahore | Faisalabad |
| `revenue_by_product` | 16 products, with `Cooking Oil 5 Ltr` as a product of its own | 15 products |
| `revenue_by_category` | 6 categories, with `Beverages` beside `Tea & Drinks` | 5 categories |
| `total_revenue` | 6,255,710 rupees | 6,406,310 rupees. The three rows with two products in one cell could not be added up |

## Two database users

| User | What it may do | Who uses it |
| --- | --- | --- |
| The owner | Create and change tables | The migration and seed scripts, on my own computer only |
| `stockroom_reader` | Read the five sales tables and the flat spreadsheet. It cannot add, change or remove a row | The deployed Worker |

The Worker never gets the owner's password. Even a wrong query, or a stolen connection string, could change nothing. Migration `0005` creates the reader with no password, so no password is in git, and `npm run db:reader-access` gives it one without showing it.

The reader can read every company's rows. In this step the filter in each query is what keeps the companies apart, and the tests check every query for it. Step 06 adds row-level security, so that the database refuses as well.

## Branches on Neon

| Branch | What it is for |
| --- | --- |
| `production` | Left empty |
| `step-05` | The database the deployed Step 05 server reads. The migrations ran on it once, from empty |
| `dev` | For trying things out. The Worker on my own computer reads this one |

Each later step gets its own branch, so a later migration cannot break this step while it is graded.

## The files

| File | Its one job |
| --- | --- |
| `db/migrations/0001` to `0005` | The spreadsheet, the three normal forms and the read-only user |
| `scripts/migrations.ts`, `scripts/migrate.ts` | Apply the numbered SQL files once each, in order, and record which ones ran |
| `scripts/company-data.ts`, `scripts/seed-company.ts` | Copy the sample data into a company |
| `scripts/reader-access.ts` | Give the read-only user a password and hand the Worker its address |
| `scripts/query.ts`, `scripts/one-transaction.ts` | Run SQL I type, inside a transaction that is undone afterwards, and refuse SQL that would end that transaction |
| `src/db.ts` | The connection to Neon, and the check on what comes back |
| `src/questions.ts` | The ten fixed queries |
| `src/schema.ts` | Describes the tables by reading the database's catalog |
| `src/compare.ts` | The four comparisons |
| `src/periods.ts` | Turns a period's name into two dates |
| `src/sales-tools.ts` | The three tools |
| `src/results.ts` | The shapes every tool returns |
| The other files in `src/` | Sign-in, companies and roles, unchanged from Step 04 |

## Tests

148 tests pass. They need no Neon account and no internet: a real Postgres (PGlite) runs inside the test, with this project's own migrations and sample data. The server's queries run there as `stockroom_reader`, so a tool that tried to write would fail in the tests too.

| File | What it proves |
| --- | --- |
| `test/isolation.test.ts` | Two companies hold the sample data, with the same ids. The rival's names are marked and its quantities are a thousand times ours. Our answers to all ten questions and four comparisons are compared before and after the rival arrives: not one figure changes. A new company sees nothing at all |
| `test/database.test.ts` | The migrations run once each. Each normal form did what it says. The tables refuse another company's customer, a zero quantity and a repeated email. The reader cannot add, change or remove a row |
| `test/sales.test.ts` | The three tools return the exact figures of the sample data for all ten questions, refuse anything not on their lists, and hide the cause of a database error |
| `test/edge-cases.test.ts` | Two shops with one name stay two customers. Sales that were free, more than 50 rows, order numbers of different lengths and a company with nothing are all answered correctly |
| `test/periods.test.ts` | "Last month" is right at the start of a year and on the last day of a month |
| The five files from Step 04 | Sign-in, tokens, passwords, roles and the security fixes still work |

To check that the tests can fail, 28 bugs were planted on purpose, one at a time, in a copy of the code. Among them: a join that forgets the company in each kind of question, a query with no company filter, a tool that answers for the sample company, and a reader that is allowed to write. 27 made a test fail. The one that did not cannot change any answer: it removes a company match between two sides that are both already filtered to the caller's company.

## How to run, test and deploy

```bash
cd step-05-relational-databases
npm install
npm test            # 148 tests, with no Neon account needed
npm run typecheck   # wrangler types, then tsc
```

To run it against Neon, on a new Neon project:

```bash
cp .env.example .env              # put the owner's direct address of a branch in it
cp .dev.vars.example .dev.vars    # put a real random secret in it
npm run db:migrate                # create the tables and load the sample data
npm run db:reader-access          # give the read-only user a password, and write DATABASE_URL into .dev.vars
npm run auth:local                # create the sign-in tables in the local D1
npm run dev                       # local server at http://localhost:8787/mcp
```

A new account's company has no sales. Copy the sample data into it:

```bash
# Find the company id of an account. Use --remote for the deployed server.
npx wrangler d1 execute DB --local --command "SELECT member.organizationId FROM member JOIN user ON user.id = member.userId WHERE user.email = 'you@example.com'"

npm run db:seed -- <that company id>
```

To look at the data, or to try a change safely:

```bash
npm run db:query -- "select name, city from customers order by name"
```

It runs inside a transaction that is undone at the end, so a `delete` leaves the rows as they were. This guards against slips. It is not a lock: the script runs as the database's owner. It refuses SQL that would end the transaction itself, such as `commit`, and a sequence that gave out a number keeps counting.

## Found while testing in ChatGPT

While I connected ChatGPT, the page that asks "Allow this app?" ended once in Cloudflare's raw error page ("Error 1101, Worker threw exception"). I reported it, and it led to three fixes.

- **What most likely happened.** To say which app is asking, the sign-in server reads the app's own description from the app's website on every request. That time ChatGPT's website did not answer within five seconds. The error came seven seconds after my account was created, which fits. No log was kept that day, so the cause was worked out from the timing.
- **Fix 1: keep trusting what was stored.** When an app's description cannot be fetched for a moment, the server keeps using what it stored when it last read it, for at most a day.
- **Fix 2: no raw error page, anywhere.** If a page still cannot be shown, the person gets the server's own page that says to connect again. If the door of `/mcp` cannot check who is calling, the app gets a proper error and is not told to sign in again.
- **Fix 3: a record for next time.** One log line records the kind of failure only. Workers Logs are on, and they keep the address of a request without the part after "?", which can carry a signed sign-in request.

Eight new tests cover it (`test/sign-in-pages.test.ts`). Each fix was taken away once, 14 ways in all, and a test failed every time.

Deployed with these fixes on 30 November 2026, and checked again on the live server: the tools give the same figures as before, and ChatGPT's connecting steps pass the page that failed.

**Still true:** ChatGPT's public keys are fetched from its website on every token request. If that fails for a moment, that one request gets a proper error and the app tries again. Step 04, which is already tagged, still has the old pages.

## What is not covered

- **Dates are in UTC.** "This month" and "last month" follow the server's clock, not Pakistan's.
- **A month with no sales is left out** of the monthly answers, instead of being shown as 0.
- **An empty answer names no columns.** The text says there are no rows.
- **The password of the read-only user travels inside one SQL statement.** Neon refuses the safer form, a ready-made verifier, so this is the way on Neon.

## An independent review

Claude Opus 5.5, a different model from the one I built this step with, reviewed the code without being shown any conclusions. It ran the tests, planted bugs of its own in a copy, and found no way for one company to see another's rows. Before the fixes below it graded correctness 7, security and tenant isolation 8, and clarity 8, out of 10. Each point was checked against the code before anything was changed.

| What it found | What was done |
| --- | --- |
| Three questions had no exact figures in the tests, and a join without the company in them passed every test | All ten are pinned now, and the isolation test compares every answer before and after a rival with the same ids arrives. Its three planted bugs now fail |
| Two shops with the same name were merged into one customer | The queries group by the customer's id. Tested |
| The migration matched customers by name, while the table keeps the email unique | It matches by email. The rows it creates are identical to the ones on Neon, checked by a fingerprint of every table on both branches |
| `db:query` promised more than a rollback can give | It refuses SQL that ends the transaction, and these notes say what it is |
| The categories table was described as a fix for third normal form | Corrected: it is a design choice |
| Answers had no size limit | 50 rows at most, and the answer says when rows are left out |
| A company with no data was told "both designs give the same answer" | It is told there is nothing to compare |
| A share of a total of 0 would have been an error | It is shown as 0 |
| From the review of Step 06: order numbers were sorted as text, so SO-999 came before SO-1000 | Sorted by length first, here too. Tested |
| Send the password as a verifier, not as plain text | Tried on Neon and refused: "Neon only supports being given plaintext passwords". Kept, with the reason written in the script |

## End-of-step check

All 148 tests pass, the type-check passes, and the live server was checked again after the last deploy. The work went through three rounds: my own check with planted bugs, the independent review above, and a second run of planted bugs after its fixes.

| Area | Grade | Evidence |
| --- | --- | --- |
| Correctness | 9.5 | 148 tests pass. All ten questions and all four comparisons are pinned to exact figures, and three of them were worked out a second way, straight from the spreadsheet rows. The live server gives the same figures. The migrations ran on an empty Neon branch, and every table there has the same fingerprint as a new run |
| Security and tenant isolation | 9.0 | The company comes only from the verified token, and the role is read from the database on every call. No tool takes a company, a user or SQL. The server's database user can only read. Our answers do not change by one figure when a rival with the same ids arrives. 27 of 28 planted bugs fail a test, and the 28th cannot change an answer. The reviewer found no leak |
| Clarity | 9.0 | One job per file, comments that say why, and notes that follow the data from the spreadsheet to third normal form. The review's corrections to the explanations are in |

**The gaps in security, accepted for now:** in this step only the filter in each query keeps the companies apart, because the reader may read every row. Step 06 adds row-level security. The two gaps from Step 04's sign-in are still here: fewer password rounds than OWASP recommends, to fit the Free plan, and email addresses are not verified.

**The gap in clarity, accepted for now:** the sign-in pages' scripts are text inside strings, as in Step 04, so the compiler does not check them.

**Checklist:**

| Item | State |
| --- | --- |
| My fork is level with the bootcamp repo | Yes, checked against the bootcamp's `main` |
| All code for this step is in its folder | Yes, pushed to my fork on 30 November 2026 |
| No secrets are committed | Yes. `.env` and `.dev.vars` are ignored by git, and a scan of the files found no address or password |
| The server is deployed and `/mcp` works | Yes. Without a token it answers 401, and with one it answers every tool |
| The migrations run cleanly on a fresh Neon branch | Yes |
| The notes have the 1NF, 2NF and 3NF walkthrough and the ER diagram | Yes |
| The notes start with the live `/mcp` URL | Yes |
| It works in Claude, and in ChatGPT | Yes, on 30 November 2026, with two accounts in two companies. Claude explained the schema with my company's own row counts and named the three best customers with the right amounts. ChatGPT explained the schema and named the three products that earned the most, also with the right amounts |
| Screenshots `claude.png` and `chatgpt.png` | Yes, with two more of Claude in `screenshots/` |
| Tagged `step-05-done` and pushed | Yes: this commit carries the tag |

**Not verified:** Claude Desktop, and how the server behaves with far more data than the sample company has.

## What I did myself

I built this step with Claude Code as my coding partner. I did these parts myself:

- Created the Neon project in the Neon console.
- Signed the Neon command-line tool in to my account.
- Approved the plan for the database before any code was written.
- Created the sign-in database on Cloudflare, set the secrets and deployed the server, with commands I ran myself.
- Asked for the independent review by a second model.
- Connected the server in Claude, created my account, and asked it to explain the schema and to name our three best customers.
- Connected the server in ChatGPT with a second account, and asked it to explain the schema and to name the three products that earned the most.
- Reported the error page I got while connecting ChatGPT, which led to a fix (see "Found while testing in ChatGPT").

## Tags

- `step-05-done` (2026-11-30): the step as built.
- `step-05-done-v2` (2026-12-04): the reflection below.

The code has not changed since `step-05-done`. Between the two tags, only these notes and the bootcamp's own `README.md` (synced from upstream) changed.

## Reflection

**Learned:** KV is simply a key value, so it can't search for "which customer bought the most oil?"; only SQL can search inside the data, so KV can't answer this question. Neon is a serverless Postgres database. A foreign key refuses an order for a customer that does not exist. A spreadsheet repeating facts causes a duplication problem that we have solved with normalization in the database, and we learned how we went from 1NF → 2NF → 3NF and removed the duplication issue. Then we moved to the concept of the composite primary key and composite foreign key, and how we deal with the problem of list_price and the order's unit price if both have different prices. Claude never writes SQL, as it is refused by Gate 1.

**Hard:** Calculating the revenue: I first used today's list price, and then solved it by the example of the receipt picture.

**Next on my own:** Book lessons 19.3 and 19.5.

The full version, and every lesson I studied for this step: [study-notes/step-05-relational-databases.md](../study-notes/step-05-relational-databases.md)
