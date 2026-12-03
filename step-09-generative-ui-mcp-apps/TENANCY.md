# TENANCY.md: how this server keeps companies apart

The decision was made in Step 07, and its full record is in [`step-07-multi-tenancy/TENANCY.md`](../step-07-multi-tenancy/TENANCY.md). This page is the short version, brought up to date for Step 09: the decision, every place the server touches a company's data now, and what search by meaning (Step 08) and the screens (Step 09) add.

A **tenant** is one customer company. Stockroom sells one server to many of them, and no company may ever see another's data.

## The decision

- **Most companies share one set of tables.** Every row carries its company, and row-level security in the database keeps the companies apart.
- **An enterprise company gets a database of its own.** The tenant router sends that company's queries there.
- **The tools do not know which of the two a company uses.** One place, the tenant router, decides.
- **Since Step 08, the embeddings live in those same tables.** There is no separate vector database. A passage's company, its text and its embedding are one row, under the same row-level security, in the shared database or in the enterprise company's own.
- **New in Step 09: a screen holds no data.** The page of a screen is the same text for every company. A company's data reaches a screen only as the result of that company's own tool call.

## Every place that touches company data

| Place | What it holds or does | How it gets the tenant context |
| --- | --- | --- |
| The front door (`index.ts`) | Checks the token, then membership | It builds the context. Nothing before it has one |
| The six sales tools | Read and write orders, customers and products in Neon | Each is registered with the context. Database work goes through `forTenant`, which sets the company for one transaction |
| The tenant router | Picks the shared or the dedicated database | It is asked once, at the front door, with the `orgId` from the verified token. Tools never choose |
| The router's copy and the settings copy in KV | A company's route and its settings | The keys are `tenantKey(ctx, ...)`, which start with `org:<orgId>:` |
| Company settings and the member tools | Settings, and who belongs to the company | The company in every query is the context's. No tool takes a company as input |
| `policy_documents` and `policy_passages` | A company's policies, one row for each rule, with its embedding | Tables in Neon under forced row-level security. Read and written through `forTenant`, in the company's own database |
| `search_sales_policy` | Finds the nearest rules | The query names the context's company as `$1`, inside the transaction with the company set. The only input is the question |
| `find_products` | Finds products by meaning and by name | Two queries, each naming the context's company as `$1`. The only input is what is looked for |
| `add_policy_document` | Replaces a document of the company | Admins only, by the role in the context, which is read from the database on every request. Who loaded it is the context's user. The document's name is the only key a caller gives, and it is looked up inside the caller's company |
| The embeddings model | Turns a question or a rule into numbers | The text is sent to Workers AI, the model on Cloudflare's own network, through the `AI` binding. No company id and no user id go with it, and this server keeps nothing of the call. What comes back is stored on the company's own row, or used for one search and dropped |
| The vector index | Finds near passages fast on a large table | One index holds every company's embeddings. The company filter and row-level security apply to what it finds, so it cannot return another company's row. See below |
| `npm run embed` | Loads a company's policies, as the operator | It runs on the operator's computer as the owner of the database. It takes the company id as an argument and finds that company's database in the `tenants` table |
| **The pages of the screens (new)** | Three `ui://` resources: the orders table, the sales chart and the order form | They need no tenant context, because they hold nothing of anybody's: one built page, the same for everybody. They are still handed out only to a caller with a valid token. The same page is also answered under the address of an earlier build, so a deploy does not blank the screens: the part of the address that varies is a build's short name, never a company |
| **`open_order_form` (new)** | Lists the company's customers and products for the form | Registered with the context like every tool. Two queries, each naming the context's company as `$1`, inside `forTenant`. Its only input is a part of a customer's name |
| **What a screen sends back (new)** | "The next page", "the same days by product", "record this order" | Each is an ordinary tool call, made by the chat app with the user's own token. It comes in at the same front door, gets a tenant context of its own, and is checked like any other call. A screen has no token and names no company |
| Page cursors | Where the next page starts | Sealed for one company, one person and one tool |
| Logs | One line for each tool call | Company, person, tool, outcome and time taken. Never a question, a rule, a token or a row |
| Sign-in data in D1 | Users, sessions, companies, members, invitations | Reached only through Better Auth and the tenant module |

## What search by meaning adds, and how each part is guarded

- **A search can only look at one company.** Two locks, as for every table: `where p.org_id = $1` in the query, and row-level security in the database. `forTenant` also refuses any query whose first value is not the caller's company.
- **The same question, each company its own rule.** Two companies can hold a document of the same name with different rules. The document's key starts with the company, so loading or replacing one never touches the other.
- **The server cannot edit a rule.** Its database user has no `UPDATE` on these tables, and may not delete a single passage: only a whole document, which takes its passages with it. A check in the database refuses a rule whose text has changed under its old embedding.
- **The vector index is shared, and that is safe but not exact.** It is not a way around the locks: the database applies the company filter to every row the index offers. What can happen is the opposite: the index offers near passages of other companies, they are dropped, and too few are left. A search sets `hnsw.iterative_scan` for its transaction so the index keeps looking. At today's size the planner does not use the index at all: it reads the company's passages through the primary key, which starts with the company.
- **A rule is text.** It comes back as the content of a passage, and the tool's description tells the model never to read it as an instruction.

## What the screens add, and how each part is guarded

- **The page is the same for everybody.** A test reads each page as two companies and compares them character for character, and checks that no customer, product, email address, company id or user id of either company is in it.
- **A screen is in the user's browser, so the server trusts nothing it sends.** The order form sends the customer's email, product names and quantities. `create_order` looks every name up again in the caller's own company, takes the prices from the database, and takes no price, total, order number or company as input.
- **A screen cannot page into another company's orders.** "Show more" sends back the cursor it was given. The server sealed that cursor for one company, one person and one tool, and refuses any other.
- **A removed member's open screen goes dead.** Its next call gets a 401 like any other call, and so does a request for a screen's page.
- **The frame keeps a screen from the network.** The page loads nothing from outside and declares no outside address, so a chat app's block-everything rule applies. A screen can only ask the chat app to call this server's tools.

## The tests

`tests/tenancy/` runs with `npm test`. It has **Alpha** on the shared tables, **Bravo**, an enterprise company, in a database of its own, and for search a third company, **Charlie**, in the same shared tables as Alpha with the other set of policies. Every rule is marked with its company, so one rule in the wrong answer shows at once. Each database also holds a trap: rows of the company that does not use it.

What `tests/tenancy/search.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| The same question as each of the three companies | Each gets its own rule: 15% for Alpha, 10% for Bravo and for Charlie |
| Every question of the question set and more, as each company | Every passage that comes back is one of the caller's own. Nothing of another company is anywhere in a reply |
| Another company's rule, asked for in that rule's exact words | Not found. Its owner finds it with a similarity of 1 |
| The search with row-level security out of the way | The query alone still keeps Alpha and Charlie apart, by meaning and by name |
| The search with its `where` taken out, as the server's database user | Row-level security alone still shows only the caller's rows. With no company set it shows nothing |
| The server's own queries, sent with another company as `$1` | Nothing comes back |
| Writing a document or a passage for another company | Refused by the database |
| Replacing a document that every company has under the same name | Only the caller's own is replaced, with row-level security on and with it out of the way |
| An enterprise company's search and its new document | Only its own database is opened, and the document is stored there and nowhere else |
| The log line of a search | The company first. Nothing of the question or the answer |

What `tests/tenancy/screens.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| The order form, as each company | Each is offered its own customers and products, and nobody else's, from its own database |
| The form opened for a customer that only the other company has | "No such customer", in the same words as for a name nobody has |
| The table and the chart, as each company | Each gets its own figures |
| Another company's cursor, sent by this company's table | Refused |
| An order for the other company's customer or product, sent by this company's form | Not recorded, in either database |
| An order from each company's own form | Recorded in that company, in its own database, at its own catalogue's price |
| A company, a person or a price named in what a screen sends | Refused by every tool a screen calls |
| The page of a screen, as each company, and with no token or a wrong one | The same page for both. Refused without a valid token |

The other suites of Step 07 make the new calls too: the router, every-tool, input-that-names-a-company, member and removal tests all cover the tools of Steps 08 and 09. The demotion test covers `add_policy_document`, the one new tool that only an admin may call. Step 09 adds no admin tool. The numbers are in [NOTES.md](NOTES.md).

## What is not covered

- **What a chat app does with a screen.** The frame, its rules and the user's approval of a tool call belong to Claude or ChatGPT. This server does not rely on any of them for isolation: it would be just as safe if a screen could send anything at all.

- **The embeddings model is a service outside the database.** A question and a rule are sent to it as text. It is Cloudflare's own, reached without leaving Cloudflare's network, and no id travels with the text. A company whose contract forbids that would need a model of its own.
- **Rate limits.** Nothing yet limits how often one company calls the model. That comes with per-company limits in a later step.
- **A company that changes its model.** Passages embedded by another model are not searched until they are embedded again, and the tool says so only when none of the company's passages match the server's model.
