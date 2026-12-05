**Live MCP URL:** https://learn-mcp-step-06.translator.workers.dev/mcp

# Step 06: Production Data Tools on Neon, my notes

**Done when** the server pages through orders, adds up sales and records an order through Hyperdrive, as a database user that cannot skip row-level security, with row-level security forced on every table that holds company data, the data matrix passing and catching every planted bug, and it works in Claude and ChatGPT.

## What I built

The Step 05 sales server, made ready for real customers:

- **Three new tools.** `list_orders` (filters and a cursor), `get_sales_summary` (totals by month, product or customer) and `create_order` (strict checks, one transaction).
- **Hyperdrive in front of Neon.** The Worker borrows a pooled connection for each tool call, and never holds the database password. It runs in Singapore, next to the database.
- **A locked-down database user.** `stockroom_server` may read five tables and add orders. Nothing else.
- **Row-level security, forced, on every table with company data.** The database itself keeps the companies apart.
- **One helper, `forTenant`.** Every tool call is one transaction, with the company set for that transaction only.
- **A data matrix.** It tries every route from one company's rows to another's, and 55 planted bugs prove it can fail.

## Screenshots

**Claude paging through my company's orders** (`claude.png`)

![Claude using the tool "List orders" twice: the five newest orders, SO-1123 to SO-1119, of 123 orders worth 6,406,310 rupees, then, with the cursor of that page, orders 6 to 10, SO-1118 to SO-1114, with none repeated](claude.png)

**Claude recording an order, and the order at the top of the list** (`claude-2.png`)

![Claude using the tool "Record an order": order SO-1124 for Lahore Traders, 10 Cooking Oil 5L at 3,150 and 5 Sugar 5kg at 800, 35,500 rupees in all. Then the three newest orders with SO-1124 on top, and 124 orders worth 6,441,810 rupees](claude-2.png)

**ChatGPT, signed in as a second account: the next page of orders, and recording an order** (`chatgpt.png`)

![ChatGPT showing the next three orders, SO-1120 to SO-1118, then recording order SO-1124 for Karachi Foods, four Basmati Rice 5kg at 1,850 each, 7,400 rupees in all](chatgpt.png)

**ChatGPT's first page, before and after the second company got its data** (`chatgpt-2.png`)

![ChatGPT using Stockroom Step 06: first it says the company has no orders yet, because a new account's company starts empty. Asked again after the sample data was copied in, it shows the three newest orders, SO-1123 to SO-1121](chatgpt-2.png)

Two accounts, two companies. The order recorded in Claude, SO-1124 for Lahore Traders, never appeared in ChatGPT. The second company gave its own first order the same number, SO-1124.

## What changed from Step 05

| In Step 05 | In Step 06 | Why |
| --- | --- | --- |
| Neon's HTTP driver, one request for each query | `pg`, the standard Postgres driver, through Hyperdrive | A transaction needs one connection that stays open for several queries |
| `DATABASE_URL` secret in the Worker | A Hyperdrive binding | The Worker no longer holds a database password at all |
| `stockroom_reader`, read only | `stockroom_server`, read plus add orders | `create_order` writes. The old user is dropped on this branch, so the Step 05 password does not open Step 06 |
| A filter in every query | The same filter, plus row-level security | A filter protects only the queries that remember it |
| `compare_designs` | Retired | Once the server records new orders, the old spreadsheet no longer matches the tables. The server's user cannot open the `staging` schema at all |
| The consent page said an app can only read | It says an app can read the sales data and record orders, and cannot change or delete an order | The page must say exactly what the tools can do |

## Hyperdrive and pooling

Opening a connection to Postgres is slow, and a database allows only so many. A normal server keeps a pool of open connections and reuses them. A Worker cannot: it starts fresh for every request and keeps nothing.

**What pooling changes.** Hyperdrive keeps the real connections open, close to the database, and lends one to each request. So a tool call skips the slow opening, and a burst of calls shares a small number of real connections instead of opening one each.

**One catch.** A pooled connection is shared. The same connection serves one company, then another. Anything left on it is there for the next caller. That is why the company is set for one transaction only (below).

**Why the query cache is off.** Hyperdrive can remember the answer to a query and hand it out again. It recognizes "the same query" by its text and its values. It does not see which company was set for the transaction. Two companies that send the same text with the same values would look like one query, and the second could get the first one's rows. So the configuration is made with `--caching-disabled`, and the script checks it with `wrangler hyperdrive get`. As a second lock, every query on company data names its company as `$1`, so no two companies ever send the same one. (Three queries read only the description of the tables, which is the same for everybody.)

**The Worker runs next to the database.** One tool call makes several trips to the database: begin, set the company, the queries, commit. Hyperdrive shortens opening a connection. Every query still travels from the Worker to the database and back. So `wrangler.jsonc` places the Worker in Neon's region:

```jsonc
"placement": { "region": "aws:ap-southeast-1" }
```

Before, the Worker ran near the caller and a reading tool spent about 585 ms inside the Worker. Now it spends about 115 ms. The response header `cf-placement: remote-SIN` shows that the Worker ran in Singapore.

**A choice against Cloudflare's general advice.** The Hyperdrive docs advise against wrapping several queries in one transaction only to keep a `SET`, because a transaction keeps one pooled connection busy. Here the transaction is the point: it is what makes the company setting safe on a shared connection. Each one is a few short queries.

On my own computer there is no Hyperdrive. `wrangler dev` connects straight to the `step-06-dev` branch.

## Two database users

| User | What it may do | Who uses it | Skips row-level security? |
| --- | --- | --- | --- |
| The owner (`neondb_owner`) | Create and change tables, roles and policies | The migration, seed and check scripts, on my own computer | Yes, on Neon. It never answers a request |
| `stockroom_server` | Read the five sales tables. Add rows to `orders` and `order_items`. Nothing else: no change, no delete, no temporary table | The Worker, through Hyperdrive | No |

`stockroom_server` is made in a migration, with SQL, on purpose. A role made in Neon's dashboard is given the right to skip row-level security. It has no `UPDATE`, no `DELETE` and no `TRUNCATE`, because no tool changes or removes a row.

`TRUNCATE` empties a table and ignores row-level security. So the owner gives up its own right to it as well, and a `TRUNCATE` typed by mistake is refused. That closes one door, not every door: the owner could take the right back, and may still delete rows. The real protection is that the owner never answers a request.

## Branches on Neon

| Branch | What it is for |
| --- | --- |
| `step-06` | The database the deployed Step 06 server uses. Made from `step-05` |
| `step-06-dev` | For trying things out. Migrations run here first. The Worker on my own computer uses it |
| `step-05` | Still serves the Step 05 server, untouched |

## Row-level security

Each of the five tables has one policy:

```sql
create policy orders_own_company on orders for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
```

- **`USING`** decides which existing rows a command may see.
- **`WITH CHECK`** decides which new rows it may write.
- **It fails closed.** With no company set, the setting is empty, nothing equals it, and a query sees no rows.
- **`FORCE`** holds the table's owner to the policies too. On Neon the owner may skip them anyway, by a right of its own. That is why the Worker never connects as the owner.

The five `staging` tables are locked too, with no policy at all, so they show nothing to any role that cannot skip.

### One query, three answers

The same query, `select count(*) from orders`, with no filter, run on the real `step-06-dev` branch:

| Run as | Company set | Orders seen |
| --- | --- | --- |
| The owner | none | 246, of two companies |
| `stockroom_server` | `demo` | 123, of one company |
| `stockroom_server` | none | 0 |

The query never decided. The database did.

## One tool call, one transaction: `forTenant`

`src/for-tenant.ts` is the only file that opens a connection, and the only place that tells the database the company. For every tool call it sends:

```sql
BEGIN READ ONLY;                 -- BEGIN for create_order
SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true);
-- the tool's queries
COMMIT;                          -- ROLLBACK if anything failed
```

- **The company is `$1`**, a value sent beside the SQL, never pasted into it. It comes from the caller that the front door built from the verified token. No tool input can reach it.
- **The last `true` means "for this transaction only".** At `COMMIT` the company is gone from the connection.
- **A tool that only reads gets a read-only transaction.** The database refuses a write in it, whatever the SQL says.
- **Each query gets 5 seconds.** A slow query is stopped, and the tool answers with what happened and what to do next.
- **A second lock.** `forTenant` refuses any query that sends values and whose first value is not the caller's company. Only the three queries that read the description of the tables send no values.
- **A save counts only when the database says so.** After a failed statement, Postgres answers `COMMIT` with the word `ROLLBACK` and reports no error. `forTenant` reads the answer, and a write that was undone is never called saved.

## What row-level security does not cover

Row-level security decides which rows a query sees. The book lists seven things outside it. Each has its own rule here:

| Outside row-level security | The rule | Checked by |
| --- | --- | --- |
| Keys are checked across every company's rows | Every primary key, unique rule and foreign key starts with `org_id` | The role check |
| A different "not found" reveals that a row exists elsewhere | The reply is the same, word for word, for another company's customer and for one that exists nowhere | The data matrix |
| Roles and functions that skip the policies | The server's user has no such right, is a member of no role, and can run no `SECURITY DEFINER` function or loose view | The role check |
| `TRUNCATE` ignores the policies | Neither database user may `TRUNCATE` | The role check, and the data matrix tries it |
| The SQL itself | Every statement is written in this project. The model never sends SQL, and every value is a parameter | The data matrix reads every statement the server sends |
| A cache between the server and the database | Hyperdrive's cache is off, and every query names its company | `wrangler hyperdrive get` for the cache. The data matrix for the company in every query |
| Logs and errors that quote a row | The log gets the company, the tool and the error's code. Never a row, SQL or an address | A test with an error that quotes a row |

One thing no database rule can do: the setting is not proof of who is calling. Whoever holds the server user's password may set any company. So the real boundary is the token check, the one place that sets the company, and where the password lives: inside Hyperdrive, not in the Worker.

## The tools

| Tool | What it does | What the model may send |
| --- | --- | --- |
| `list_orders` | A page of orders, newest first, and the totals of everything the search matches | A period or two dates, part of a customer's name, part of a product's name, a limit from 1 to 50, a cursor |
| `get_sales_summary` | Grand totals, and the biggest groups by month, product or customer | The grouping, a period or two dates, a limit from 1 to 50 |
| `create_order` | Records one order with its lines | The customer's name or email, the products with quantities, and a date |
| `describe_schema`, `answer_business_question` | From Step 05. `describe_schema` now also reports row-level security and the policies | As before |

Each new tool refuses a field it does not take, instead of dropping it in silence. A company, a user, a price and an order number are never input.

### Paging with a cursor

`list_orders` returns a page and a cursor. Sending the cursor back returns the next page.

- **Why not page numbers.** "Page 3" means "skip 20 orders", which the database must read to skip. And when a new order arrives between two pages, everything shifts and an order is shown twice. A cursor says "the orders after this one". A test adds an order between two pages and the second page is unchanged.
- **The cursor holds no company.** It holds the search, the page length and the last order of the page before. A cursor from anywhere can only page through the caller's own orders.
- **It remembers the page length.** Ask for 5 orders, then send the cursor alone, and the next page holds 5 again.
- **It is checked like any input.** A cursor with a missing, wrong or added part is refused.
- **A page reads one page.** The query first picks the orders of the page, by walking an index that is kept in the order of the list, and stops when the page is full. Only then does it read the lines of those orders. In a company with 20,000 orders, a page of 10 reads 11 orders. Written as one step, as it first was, it read all 20,000. The totals shown with each page do read every matching order: that is what a total is.

### Summaries that fit

`get_sales_summary` never returns every row. It returns the totals, the top groups, and how many groups it left out and what they are worth, so the figures and the counts always add up. For example, the top 3 products and "12 more, together 3,169,810 rupees".

### Recording an order

- **Checks first.** The customer and every product are looked up before anything is written. A name that is not found gets a reply with the names that are close.
- **One transaction.** The order and its lines are saved together or not at all. A test breaks the second insert, and the order row is gone again.
- **The price is copied by the database**, in the same statement that adds the line. Nobody can send a price.
- **The totals are worked out by the database too**, in exact decimal numbers. In JavaScript, 10.10 times 3 is 30.299999999999997.
- **Order numbers.** A lock makes two orders of one company wait for each other, so each gets the next number.
- **Honest replies.** "Nothing was saved, so it is safe to try again", or, if the database did not confirm the save, "it may or may not be recorded: look for it before trying again". A fault in the server's own code is not blamed on a slow database.

## The data matrix

`test/data-matrix.test.ts` asks one question: can one company's rows reach another, by any route? Two companies each hold the sample data. One of them, the rival, also has a customer, a product and a large order of its own.

A copy has the same ids as the original. A join that forgot the company would pair our rows with the rival's rows of the same id, and the result would look like ordinary data. So every name of the rival's is marked "(rival)" and every quantity of the rival's is a thousand times ours. One row of the rival's in an answer of ours shows at once.

| Group | What it tries |
| --- | --- |
| The database, asked directly | Every table as `stockroom_server`, with queries that have no filter: nothing with no company set, exactly its own rows with a company set |
| Writes that must be refused | A row for another company in every table, any change or delete, an order that points at another company's customer, `TRUNCATE`, the staging tables |
| One shared connection | Two companies in turn, 200 times on one connection. Between two calls the connection sees nothing |
| The roles and the locks | The role check, read from the database's own catalog: no problems. Four doors are opened on purpose for a moment (a right on one column, a sequence, a unique index without the company, temporary tables), and the check notices each |
| Through the server | Every tool with every kind of argument: nothing of the rival's. The same "not found" for the rival's customer and for nobody's. 100 pairs of calls at once, each with its own figures |
| The queries on their own | Every tool again, connected as the owner, who skips row-level security: every reply is the same, figure for figure, as with row-level security on |
| Every statement | Each query the server sends names the caller's company as its first value, and every join in it matches the company |

Row-level security and the filter in each query are two locks. The matrix tests each one with the other out of the way.

The role check also runs against the real database: `npm run db:check-roles`. On both `step-06-dev` and `step-06` it found no problems. Besides the roles, the policies and the keys, it looks for rights on single columns, sequences, temporary tables, unique indexes without the company, and a company stored as a default for a role.

## Planted bugs

To prove the checks can fail, each bug was planted on purpose, one at a time, in a copy of the code, and every test was run. All 55 were caught. The three this step names:

| Planted bug | What happened | Caught by |
| --- | --- | --- |
| A tool with no `WHERE` clause (tried in `list_orders`, in a business question and in the summary's totals) | With row-level security on, nothing leaked: the second lock held | The run with row-level security out of the way, and the check of every statement |
| A policy without `WITH CHECK` | With the line left out, Postgres still refused the row: for a policy `FOR ALL`, it uses `USING` for new rows too. With `WITH CHECK (true)`, a row for another company went in | The role check (line left out). The data matrix, four checks (`WITH CHECK (true)`) |
| A query outside `forTenant` | It ran with no company set and saw nothing. The tool returned an empty answer where figures were expected | The tool tests, and the check that only one file opens a connection |

The others, in short:

| Planted bug | Caught by |
| --- | --- |
| A join that forgets the company, in ten different queries | The data matrix: with row-level security out of the way, a figure or a name of the rival's shows up |
| One table without forced row-level security | The role check |
| The company set for the whole connection | The 200 turns on one connection, and 7 other tests |
| The server connects as the owner | Queries with no filter saw every company |
| A foreign key without the company | The data matrix, and the database tests |
| A `SECURITY DEFINER` function | The role check |
| A second policy "for a report" | The data matrix, 6 checks |
| `TRUNCATE`, `UPDATE`, `DELETE`, `BYPASSRLS`, a right on one column, temporary tables or the staging tables given to the server's user | The role check and the data matrix |
| The owner keeps `TRUNCATE` | The role check and the data matrix |
| A row may have an empty company, or an order number longer than a cursor can hold | The database tests |
| A failed write is kept. A reading call may write. A write that the database undid is called saved | The transaction tests |
| A database error shown to the model, or written to the log. A fault of the server's own blamed on a slow database | The failure tests |
| A price of 0 on an order line. Totals multiplied or added up in JavaScript | The order tests, with prices in paisa |
| A page that repeats the last order, numbers sorted as text, a cursor that forgets its search or its page length, an order with no lines that ends a page early, a page that reads every order | The paging tests |
| Two shops with one name merged. A share of a total of 0. The oldest months kept instead of the newest | The edge-case tests |
| A "not found" that differs for another company's customer | The data matrix |
| The lock on order numbers removed | A test of the order of the statements, and a trial on Neon (below) |

Not every one was caught at first. Four of mine slipped through: the empty company, the "not found" that differs, the missing lock, and a total added up in JavaScript. The second reviewer planted two joins without the company that passed every test of that time. Each showed a test that was too loose or missing, and the tests were made stricter until every one was caught.

## Tried on the real database

The tests run on a Postgres inside the test. These were also tried on Neon, on the `step-06-dev` branch:

| Trial | Result |
| --- | --- |
| The ten migrations | Ran cleanly, and a second run did nothing |
| The role check | No problems. The roles that can skip row-level security are Neon's own and the owner |
| `stockroom_server` writes an order for another company | `new row violates row-level security policy for table "orders"` |
| `stockroom_server` tries `UPDATE`, `DELETE`, `TRUNCATE`, the staging tables, `DROP POLICY`, `SET ROLE` | Each one refused |
| The owner tries `TRUNCATE` | `permission denied for table order_items` |
| `stockroom_server` creates a temporary table | `permission denied to create temporary tables in database "neondb"` |
| `COMMIT` after a statement failed in the transaction | The driver reports the word `ROLLBACK`, with no error. That is what `forTenant` reads |
| The owner sets the server's password as a ready-made verifier | Refused: "Neon only supports being given plaintext passwords" |
| A query that runs past its time limit | Stopped, and afterwards the connection had no time limit and no company left on it |
| All five tools through the Worker on my computer | Right figures. `create_order` recorded SO-1124 at today's prices |
| 20 pairs of calls at once, two companies | Each company got only its own totals |
| 6 orders at once, one company | Six numbers in a row |
| The same, with the lock removed on purpose | 1 recorded. 5 refused by the unique rule on the order number, with nothing saved |
| 20 orders at once, one company | 12 recorded, with numbers in a row. 8 refused for waiting more than 5 seconds, with nothing saved |

The last row is a limit, not a leak: on my own computer every query travels to Singapore and back with no pool. The refusals are the safe kind. On the live server the same trial recorded every order (below).

## On the live server

Checked on the deployed server, through Hyperdrive, with two test accounts that each have their own company:

| Check | Result |
| --- | --- |
| `/mcp` with no token | 401, with the address of the document that says where to sign in |
| Sign up and connect, the way Claude or ChatGPT does | Works. The consent page says an app may read the sales data and record orders |
| A new company, before any data | The tools say the company has no orders and no sales yet, though other companies' rows are in the same tables |
| All six tools, after copying in the sample data | The right figures: 123 orders worth 6,406,310 rupees |
| Every page of `list_orders`, with the cursor alone | Each order seen exactly once, newest first. A page length of 4 stayed 4 on the next page |
| `create_order` | Recorded SO-1124 at the list prices, 3,150 and 1,850 |
| A company, a price or an unknown field sent as input | Refused, with the fields the tool does take |
| 50 pairs of calls at once, two companies | Every call got its own company's totals |
| 20 orders at once, then 50 at once, one company | All recorded. The 95 orders recorded live are numbered SO-1124 to SO-1218: no number twice, none skipped |

### How I know the requests went through Hyperdrive

1. **The deploy lists the binding:** `env.HYPERDRIVE (c82c0bcff5e84eef97255e5bff870d4f)`.
2. **The Worker holds no database password.** `npx wrangler secret list` shows one secret, `BETTER_AUTH_SECRET`.
3. **The database's own list of connections.** After about 600 tool calls, `pg_stat_activity` on the `step-06` branch showed 20 connections, every one opened by `Cloudflare Hyperdrive` as `stockroom_server`. Without a pool, each call would have opened its own.

### Speed and processor time

Measured from my computer, on the live server:

| | Worker near the caller | Worker next to the database |
| --- | --- | --- |
| A reading tool, start to finish | about 750 ms | about 350 ms |
| The same, inside the Worker | about 585 ms | about 115 ms |
| `create_order`, start to finish | about 1,100 ms | about 550 ms |
| 20 orders at once, the slowest one | 7.6 s | 1.7 s |
| Processor time for one call | 6 to 21 ms, usually 12 | 7 to 54 ms, usually 16 |

## The files

| File | Its one job |
| --- | --- |
| `db/migrations/0006` to `0010` | Who recorded an order, the server's database user, row-level security, a limit on the length of an order number, no temporary tables for the server's user |
| `src/connection.ts` | Borrows one connection from Hyperdrive |
| `src/for-tenant.ts` | One transaction for one company |
| `src/orders.ts`, `src/summary.ts`, `src/cursor.ts` | The queries and logic behind the three tools |
| `src/list-orders-tool.ts`, `src/sales-summary-tool.ts`, `src/create-order-tool.ts` | The three tools, one file each. `src/order-tools.ts` lists them, and `src/tool-inputs.ts` holds the input rules they share |
| `src/failures.ts` | What the model is told, and what the log gets, when something fails |
| `scripts/role-check.ts`, `scripts/check-roles.ts` | The role check |
| `scripts/server-access.ts` | Gives the server's user a password, and makes the Hyperdrive configuration |
| `scripts/query.ts`, `scripts/one-transaction.ts` | Run SQL I type, as the owner or as the server's user, inside a transaction that is undone, and refuse SQL that would end that transaction |
| `test/database-server.ts` | The Postgres inside the tests, set up like Neon: an owner that is not all-powerful, and one shared connection |

## Tests

307 tests pass, with no Neon account and no internet.

| File | What it proves |
| --- | --- |
| `test/data-matrix.test.ts` | One company cannot reach another's rows, by any route |
| `test/for-tenant.test.ts` | The company lasts for one transaction. Reads cannot write. A failed write is undone |
| `test/orders.test.ts` | Paging, filters and summaries, with the exact figures of the sample data |
| `test/create-order.test.ts` | An order is saved whole or not at all, at today's prices, with the next number |
| `test/database.test.ts` | The migrations, the normal forms, the rules of the tables and the server's user |
| `test/cursor.test.ts`, `test/periods.test.ts`, `test/failures.test.ts` | The cursor, the dates, and what may be logged |
| `test/edge-cases.test.ts` | Two shops with one name, prices with paisa, free sales, an order with no lines, more than 50 rows, and a page that reads one page out of 20,000 orders |
| The other files | Sign-in, tokens, roles and the Step 05 tools still work |

## How to run, test and deploy

```bash
cd step-06-neon-production
npm install
npm test            # 307 tests, with no Neon account needed
npm run typecheck   # wrangler types, then tsc
```

To run it against Neon on your own computer:

```bash
cp .env.example .env              # put the owner's direct address of a branch in it
cp .dev.vars.example .dev.vars    # put a real random secret in it
npm run db:migrate                # create the tables, the roles and the policies
npm run db:check-roles            # read the roles and locks back from the database
npm run db:server-access          # give the server's user a password, written into .env
npm run auth:local                # create the sign-in tables in the local D1
npm run dev                       # local server at http://localhost:8787/mcp
```

A new account's company has no sales. Copy the sample data into it:

```bash
# Find the company id of an account. Use --remote for the deployed server.
npx wrangler d1 execute DB --local --command "SELECT member.organizationId FROM member JOIN user ON user.id = member.userId WHERE user.email = 'you@example.com'"

npm run db:seed -- <that company id>
```

To see what the server's database user sees, safely:

```bash
npm run db:query -- --as-server "select count(*) from orders"                        # no company: 0
npm run db:query -- --as-server --company <company id> "select count(*) from orders"  # that company's orders
```

Everything `db:query` runs is undone at the end.

To deploy, with `MIGRATION_DATABASE_URL` set to the owner's address of the `step-06` branch:

```bash
npx wrangler d1 create learn-mcp-step-06-auth   # once. Put the id it prints into wrangler.jsonc
npm run db:migrate
npm run db:check-roles
npm run db:server-access -- --hyperdrive        # makes the Hyperdrive configuration, cache off, and writes its id into wrangler.jsonc
openssl rand -base64 32 | npx wrangler secret put BETTER_AUTH_SECRET
npm run auth:remote
npm run deploy
```

To confirm where the Worker runs and how it reaches the database:

```bash
curl -s -o /dev/null -D - https://learn-mcp-step-06.translator.workers.dev/sign-in | grep -i cf-placement   # remote-SIN
npx wrangler secret list                                                                                    # no database password
npm run db:query -- "select usename, application_name, count(*) from pg_stat_activity where usename = 'stockroom_server' group by 1, 2"
```

## Found while testing in ChatGPT

While I connected ChatGPT to the Step 05 server, the page that asks "Allow this app?" ended once in Cloudflare's raw error page. This step had the same pages, so it got the same three fixes.

- **What most likely happened.** To say which app is asking, the sign-in server reads the app's own description from the app's website on every request. That time ChatGPT's website did not answer within five seconds. No log was kept that day, so the cause was worked out from the timing.
- **Fix 1: keep trusting what was stored.** When an app's description cannot be fetched for a moment, the server keeps using what it stored when it last read it, for at most a day.
- **Fix 2: no raw error page, anywhere.** If a page still cannot be shown, the person gets the server's own page that says to connect again. If the door of `/mcp` cannot check who is calling, the app gets a proper error and is not told to sign in again.
- **Fix 3: a record for next time.** One log line records the kind of failure only. Workers Logs are on, and they keep the address of a request without the part after "?".

Eight new tests cover it (`test/sign-in-pages.test.ts`). Each fix was taken away once, 14 ways in all, and a test failed every time.

Deployed with these fixes on 30 November 2026, and checked again on the live server: the tools give the same figures as before, and ChatGPT's connecting steps pass the page that asks to allow it.

**Still true:** ChatGPT's public keys are fetched from its website on every token request. If that fails for a moment, that one request gets a proper error and the app tries again.

## What is not covered

- **A repeated call records a second order.** The tool says so in its description, and its annotation tells a client not to repeat it by itself.
- **Dates are in UTC.** "Today" and "last month" follow the server's clock. An order may be dated tomorrow, for a user east of it.
- **Many orders at once for one company wait in line.** Live, 50 at once were all recorded within 3 seconds. Past 5 seconds of waiting, an order is refused with nothing saved.
- **Processor time on the Free plan.** A tool call uses about 16 ms of processor time. The Free plan allows 10 ms, with some slack for running over. No call failed in about 600. If Cloudflare ever stops calls for it, the reply is error 1102, and the paid plan lifts the limit.
- **Test data on the live database.** The `step-06` branch also holds two test companies from the live checks, and a copy of one from Step 05. Like every company, each can be reached only by its own members.
- **The server's password on its way in.** `npm run db:server-access` sends it to Neon inside one SQL statement, because Neon refuses the safer form. It also hands it to wrangler as an argument, where another user of the same computer could read it for a few seconds.
- **A company stored as a default for a role.** The role check looks for one. On Neon the owner is refused when it tries to store one, so only Neon's own superuser could.

## An independent review

Claude Opus 5.5, a different model from the one I built this step with, reviewed the code without being shown any conclusions. It ran the tests, planted bugs of its own in a copy, and found no leak between companies by any route it tried. Before the fixes below it graded correctness 8, security and tenant isolation 9, and clarity 8, out of 10. Each point was checked against the code, and several were tried on Neon, before anything was changed.

| What it found | What was done |
| --- | --- |
| The data matrix could miss a join that forgot the company: two of its planted bugs passed every test | The rival's rows now differ at every id, every reply is compared with and without row-level security, and every join is checked for the company. Both of its bugs now fail |
| Two shops with the same name made the customer summary report a "not listed" group worth 0 | Grouped by the customer's id. The "always adds up" test checks the counts too |
| The page query read every matching order, so the notes about the index were wrong | It picks its page first. Measured on 20,000 orders: 11 read, where it was all of them |
| `forTenant` trusted a `COMMIT` that Postgres had answered with `ROLLBACK` | It reads the answer. Confirmed on Neon that the driver reports it |
| Order totals were multiplied in JavaScript, which goes wrong for prices with paisa | The database works them out. Tested with 10.10, 20.20 and 0.10 |
| The role check did not look at rights on single columns, sequences, temporary tables, unique indexes outside a key, or stored settings | It checks all five, and migration `0010` takes the right to temporary tables away |
| A cursor allowed a shorter order number than the table did | Migration `0009` gives the table the same limit, 64 characters |
| `recent_orders` sorted order numbers as text | Sorted by length first, as `list_orders` does |
| A fault in the server's own code was reported as a slow database | Such faults have a kind of their own, and the right message |
| The member tool logged a whole error | It logs the kind and the code, like every other tool |
| The comments on `TRUNCATE` and on the second lock claimed too much | Reworded, here and in the migration |
| Send the password as a verifier, not as plain text | Tried on Neon and refused: "Neon only supports being given plaintext passwords". Kept, with the reason written in the script |
- **Timing.** How long a query takes can hint at how much data there is. Accepted at this size.

## End-of-step check

All 307 tests pass, the type-check passes, and the live server was checked again after the last deploy. The work went through three rounds: my own check with planted bugs, the independent review above, and a second run of planted bugs after its fixes.

| Area | Grade | Evidence |
| --- | --- | --- |
| Correctness | 9.5 | 307 tests pass, and all 55 planted bugs fail one. On the live server every tool gives the right figures, every order is paged through exactly once, and 20 and then 50 orders recorded at the same moment got numbers in a row. Money is worked out by the database, and a test shows the page query reads one page |
| Security and tenant isolation | 9.5 | Row-level security is forced on every table with company data, and the role check finds no way around it on both Neon branches. The two locks are each tested with the other out of the way, figure for figure. On the live server, 100 calls at once for two companies each got only their own totals, and a new company sees nothing. The reviewer found no leak by any route |
| Clarity | 9.0 | One job per file, with each tool in a file of its own. Comments say why. These notes follow one tool call through the transaction, the policies and the two locks |

**The gaps in security, accepted for now:** processor time on the Free plan, and the server's password on its way in, both listed under "What is not covered". The two gaps from Step 04's sign-in are still here: fewer password rounds than OWASP recommends, and email addresses are not verified.

**The gaps in clarity, accepted for now:** the data matrix is one long test file, about 600 lines, in numbered groups. The sign-in pages' scripts are text inside strings, as in Step 04.

**Checklist:**

| Item | State |
| --- | --- |
| My fork is level with the bootcamp repo | Yes, checked against the bootcamp's `main` |
| All code for this step is in its folder | Yes, pushed to my fork on 30 November 2026 |
| No secrets are committed | Yes. `.env` and `.dev.vars` are ignored by git, and a scan of the files found no address or password |
| The server is deployed and `/mcp` works | Yes. Without a token it answers 401, and with one it answers every tool |
| Row-level security is forced on every business table, and the data matrix passes and caught each planted bug | Yes |
| The notes start with the live `/mcp` URL | Yes |
| It works in Claude, and in ChatGPT | Yes, on 30 November 2026, with two accounts in two companies. Each paged through its own orders and recorded an order. Claude's was SO-1124 for 35,500 rupees and ChatGPT's was its own SO-1124 for 7,400 rupees, the numbers and totals I expected |
| Screenshots `claude.png` and `chatgpt.png` | Yes, with `claude-2.png` and `chatgpt-2.png` |
| Tagged `step-06-done` and pushed | Yes: this commit carries the tag |

**Deployed again on 30 November 2026,** after the three tools were moved into a file each, with no change to what they do. The live server gave the same figures as before: 240 orders worth 6,558,360 rupees for the test company, and it still runs in Singapore.

**Not verified:** Claude Desktop. The real database driver runs only on the live server and on my computer, not in the tests, which use a Postgres inside the test. Orders at the same moment were proven on Neon and on the live server, not in the tests, where one connection serves everybody in turn.

## What I did myself

I built this step with Claude Code as my coding partner. I did these parts myself:

- Deployed the server to Cloudflare with a command I ran myself.
- Asked for the independent review by a second model.
- Connected the server in Claude, created my account, paged through the orders and recorded an order.
- Connected the server in ChatGPT with a second account, saw that its new company was empty, then paged through its orders and recorded an order.

## Tags

- `step-06-done` (2026-11-30): the step as built.
- `step-06-done-v2` (2026-12-04): the reflection below.

The code has not changed since `step-06-done`. Between the two tags, only these notes and the bootcamp's own `README.md` (synced from upstream) changed.

## Reflection

**Learned:** The company from the sign-in token is set for the transaction only; row-level security refuses any change to another company's rows. The server writes the company on the sticky note, and every rule shows only the rows that match it. Companies share connections through Hyperdrive, so the note must be wiped, using `set_config(…, true)`.

**Hard:** I got confused about what a transaction is. The example of a receipt helped me to understand the concept that each tool call is one transaction, and when to roll it back and when we will consider that it has completed its order.

**Next on my own:** The Neon docs, and book chapter 19, which this step refers to.

The full version, and every lesson I studied for this step: [study-notes/step-06-neon-production.md](../study-notes/step-06-neon-production.md)
