# TENANCY.md: how this server keeps companies apart

A decision record for Step 07. It says which way of keeping companies apart this server uses, for whom, and why. It also lists every place the server touches a company's data, and how each one learns which company it is working for.

A **tenant** is one customer company. Stockroom sells one server to many of them, and no company may ever see another's data.

## The decision

- **Most companies share one set of tables.** Every row carries its company, and row-level security in the database keeps the companies apart. This is what Step 06 built.
- **An enterprise company gets a database of its own.** The server routes that company's queries there. It is for a customer who asks for it by contract.
- **No company gets a schema of its own.** That middle way costs almost as much as a database for each company and protects less.
- **The tools do not know which of the two a company uses.** One place, the tenant router, decides.

A company starts on shared tables. It moves to its own database only for a reason that can be written down: a contract that demands it, data that must stay in one country, a size that would slow the others, or its own backup schedule.

## The three ways to keep data apart

| | 1. Shared tables | 2. A schema for each company | 3. A database for each company |
| --- | --- | --- | --- |
| **What it is** | One set of tables. Every row carries `org_id` | One named set of tables for each company, inside one database | A separate database, or a separate Neon project, for each company |
| **What keeps companies apart** | Row-level security, forced, on every table | Which schema the connection is told to use | Which database the connection opens |
| **A query that forgets its filter** | Still sees only its own company's rows | Reads whichever schema the connection points at | Reads whichever database was opened |
| **Isolation** | Strong, if the policies and the one place that sets the company are right. Proven by the data matrix | Depends on setting the right schema on every connection, every time | Strongest. Nothing is shared but the code |
| **Cost for one more company** | A few rows | A whole set of tables | A database, and on Neon a project with its own compute |
| **Migrations** | Run once | Run once for each company | Run once for each company |
| **Noisy neighbours** | One company's heavy queries can slow the others | The same: they share one database | None, when each has its own compute |
| **Backups and restore** | One backup for everybody. One company is restored by copying its rows | One schema can be copied or dropped. On Neon, restoring to a point in time still restores them all | Each company is backed up and restored alone |
| **Compliance** | Hardest to show: the data sits side by side. The proof is tests and policies | A little easier to show, no safer in fact | Easiest: a region for each company, and a clean answer to "where is our data?" |
| **Leaving** | Delete by `org_id`, then prove zero rows are left | Drop the schema | Drop the database |
| **What limits it** | Very large tables need care | Thousands of schemas strain the database's own catalog | Connection limits, and a bill for each database |

Sources: the book's lesson 19.7, and Neon's multitenancy guide. Neon recommends a project for each tenant where full isolation, a region of its own or its own restore history is needed. It does not recommend a schema for each tenant: "it doesn't reduce operational complexity or costs" and it "does introduce additional risks".

## Why this choice for Stockroom

Stockroom is signing many small distributors and one large retailer.

- **The small distributors go on shared tables.** There will be many, each is small, and none has asked for more. One more company costs a few rows. One migration serves them all. Row-level security means a forgotten filter still shows a company only its own rows.
- **The large retailer gets its own database.** It insists on it. That is a reason that can be written down, so it qualifies.
- **Nobody gets a schema.** It needs a migration for each company, like a database does, but all the schemas still share one database, one compute and one restore history. And it is only as safe as the code that picks the schema on every connection.

**The same code serves both.** Both databases get the same migrations, the same roles and the same policies. Row-level security stays on in the dedicated database too. There it is a second wall, not the only one.

## An honest limit of this step

In this step the dedicated database is a second database on the step's own Neon branch. That keeps the bootcamp inside Neon's Free plan, and it proves the routing: the enterprise company's queries reach a different database through a different Hyperdrive configuration.

It does not give that company everything a real enterprise customer would get. Two databases on one Neon branch share one compute and one restore history. For a real customer the dedicated database would be its own Neon project: its own compute, its own region and its own point-in-time restore. Only the address in the Hyperdrive configuration would change. The code would not.

## One tenant context for each request

Every request to `/mcp` is answered for one person in one company. The `tenant` module works that out once, at the front door, and hands the result to every tool:

| Field | What it is | Where it comes from |
| --- | --- | --- |
| `orgId` | The company | The verified token. The person chose it when they connected, from the companies they belong to |
| `userId` | The person | The verified token |
| `role` | `admin` or `member` | The membership table, read on every request. Never the token |
| `tier` | `shared` or `dedicated` | The tenants table, by `orgId` |
| `database` | Which database the company's data lives in. Only `forTenant` reads it, never a tool | The tenants table, by `orgId`. It must be on a fixed list in the code |
| `app` | The app the token was given to, such as Claude. It is written to the log | The verified token |
| `requestId` | One id for this request, for logs and for work that runs later | Made at the front door |

Rules, from the book's lessons 18.10 and 18.12:

- **The company comes only from the verified token.** Never from a header, a tool's input, the address, or anything the model writes.
- **A token speaks for one company for its whole life.** To work in another company, a person connects again and chooses it. No tool switches.
- **Membership and role are checked on every request.** A removed member, or an admin made a member, loses access on the very next call, not when the token runs out.
- **Membership decides which company's data a call may touch. The role decides what the call may do there.**
- **No tool takes a company or a user as input.** A field that names one is refused, not quietly dropped.

## Every place that touches company data

| Place | What it holds or does | How it gets the tenant context |
| --- | --- | --- |
| The front door (`index.ts`) | Checks the token, then membership | It builds the context. Nothing before it has one |
| The six sales tools | Read and write orders, customers and products in Neon | Each is registered with the context. Database work goes through `forTenant`, which sets the company for one transaction |
| The tenant router (new) | Picks the shared or the dedicated database | It is asked once, at the front door, with the `orgId` from the verified token. Its answer goes into the context. Tools never choose |
| The router's copy in KV (new) | A company's route, remembered for five minutes | The key is `tenantKey(ctx, "route")`, which starts with `org:<orgId>:`. A copy that is not what the server writes is ignored |
| Company settings (new) | Currency, start of the fiscal year, sales threshold | A table in Neon under row-level security, read and written through `forTenant` |
| The settings copy in KV (new) | A copy of the settings, to save a query | The key is `tenantKey(ctx, "settings")`. No key is ever built by hand, and a test reads the code to check that |
| The member tools (new and old) | List, invite and remove members | The company in every query is the context's. No tool takes a company as input |
| The invitation page (new) | Lets an invited person join | It has no tenant context: the person is not connected yet. It shows an invitation only to the signed-in person it was made for, and joining goes through Better Auth, which checks again |
| The page cursors of `list_orders` and `list_company_members` (change in this step) | Where the next page starts | Sealed for one company, one person and one tool. A cursor from anybody else is refused |
| Logs (change in this step) | One line for each tool call and each failure | Written by one helper that takes the context: company, person, tool, outcome and time taken. Never a token, an input or a row |
| Sign-in data in D1 | Users, sessions, companies, members, invitations | Reached only through Better Auth and the tenant module, by the ids in the verified token |
| Later steps | Durable Objects, queue messages, Workflow runs, tasks, events | `tenantObjectName(ctx)` names an object, and a `TenantEnvelope` (`orgId`, `userId`, `requestId`) travels with every message and is checked again when it is handled |

This server has no resources and no prompts since Step 05, so there are none to cover. If one is added, it is registered with the context like a tool.

## The tenant router

- **One table, `tenants`:** the company, its tier, and the name of the database binding it uses. A company with no row is on the shared tier.
- **Only the operator changes it,** with a script on their own computer. The server's database user may read its own company's row and nothing more.
- **Only bindings on a fixed list can be chosen.** The table names a binding, and the router looks that name up in a list written in the code. A name that is not on the list is an error, never a guess.
- **Both paths end in `forTenant`.** The company is set for one transaction in either database, so nothing about a tool changes.
- **`npm run db:migrate:all`** runs the same numbered migrations on every tenant database, shared first.
- **The router is never the only lock.** Row-level security is on in every database. So if a route were ever wrong, a company would meet rows with its own id in the wrong database, and nobody else's. A test sends the enterprise company to the shared database on purpose and checks exactly that.
- **A route is remembered in Workers KV for five minutes,** to save a query on every request. The operator's script clears that entry when it moves a company.
- **If the route cannot be found, the call stops.** A table that cannot be read, or a database name that is not on the list, ends the request with an error. It is never answered from the shared database instead.

## A company's life

| Moment | What happens | Who does it |
| --- | --- | --- |
| A company is created | A person signs up and becomes the admin of a new company, on the shared tier | The person |
| Someone is invited | An admin calls `invite_member`. The tool returns a link for one email address, good for 48 hours. Inviting the same address again returns the same link | A company admin |
| An invitation is taken back | An admin calls `remove_member` with the invited address. The link stops working | A company admin |
| The invitation is accepted | The invited person opens the link, signs in with that address, and joins on the server's own page. The link works once | The invited person |
| Working in another company | Connect again and choose the other company. `list_my_companies` says so. No tool switches | The person |
| A role changes | The next call is answered with the new rights. This step has no tool for it: an admin removes the person and invites them again with the other role | A company admin |
| Someone is removed | An admin calls `remove_member`. The next call with that person's token is refused, and their app gets no new token | A company admin |
| A company moves to its own database | The operator creates the database, runs the migrations, copies the company's rows and changes its row in `tenants` (`npm run tenant:tier`) | The operator, by script |
| A company closes | The operator stops its tokens, deletes its rows and proves that none are left | The operator, by script. Not built in this step |

### What a removal takes away

`remove_member` does all of this as one change in the sign-in database, or none of it:

- the membership, so the very next call with the person's token is refused (the token itself would have worked for up to ten more minutes),
- the refresh tokens and the consent for this company, so their app gets no new token,
- the company chosen in their browser session, so the company picker does not offer it,
- any invitation still waiting for their address, and every invitation they made as an admin.

Three more ways back in were found by the tests and closed:

- **An invitation is the word of the admin who made it.** If that admin is removed, or made a member, nobody can join on their invitation any more. The sign-in server checks this at the moment somebody tries to join, not only when the invitation was made.
- **A founder who is removed does not get the company back by signing in again.** Signing in gives a person a company when they have none. It used to finish a company that carried the person's own name, which is exactly the company a founder was removed from. Now it only finishes an empty one, and a removed founder starts again with a new, empty company.
- **An admin cannot remove themselves,** so a company always keeps at least one admin.

### Invitations without email

This bootcamp has no email service. The server cannot send an invitation, and it cannot prove that an address belongs to somebody. So:

- `invite_member` returns a link, and the admin sends it to the person themselves.
- The link holds a long random key (122 random bits). It works once, for 48 hours, and only for somebody signed in with the invited address.
- The page says the same words whatever is wrong with a link, so it does not tell a stranger whether an invitation exists.
- Nobody can list the invitations waiting for an address. That route of Better Auth stays closed, so signing up with somebody else's address finds nothing.

**The honest limit:** because no address is verified, whoever holds the link, and knows the address it was made for, can create an account with that address and join. So the link must be treated like a password. A real deployment sends the invitation by email and asks for a verified address before joining. Better Auth supports both. Only the email service is missing here.

### Why the member tools write the tables themselves

The step asks for `invite_member` and `remove_member` "using Better Auth's organization plugin". The plugin's own routes for inviting and removing each need a browser session, and a tool call has an access token instead. So the tools write the plugin's tables (`member`, `invitation`) in the plugin's own shape, with the company and the person taken from the tenant context. Joining stays with the plugin: its route accepts the invitation, and its hook is where this server checks the inviter's right again.

## The cross-tenant suite

`tests/tenancy/` runs with `npm test`. It has two companies: **Alpha** on the shared tables and **Bravo**, an enterprise company, in a database of its own. Each test acts as one of them and tries to reach the other. A test passes only when the attempt fails.

Both companies hold a copy of the sample data, so their rows have the same ids and the same order numbers. Bravo's copy is marked: every name ends in "(bravo)" and every quantity is a thousand times Alpha's. Each company also has a customer, a product and an order that nobody else has. One row of the wrong company in an answer would show at once.

**There is a trap in each database.** Bravo also has rows in the shared database, and Alpha has rows in Bravo's database, as a careless move would leave them. Only a wrong route could ever show them. No test may ever see one.

| # | What is tried | Result |
| --- | --- | --- |
| 1 | **The router.** Does each company's every call reach its own database, and no other? What if the table names a database the server does not have? Can the server's own database user move a company? What if the remembered route is wrong? | Alpha's calls open the shared database only, and Bravo's its own only. An unknown database stops the call with an error, and nothing is answered from another database. The server's user cannot write the table. With a wrong route, a company meets only rows with its own id |
| 2 | **Every tool,** with every kind of argument, including ones that ask for what only the other company has. All of a company's orders, page by page. Fifty pairs of calls at the same moment | Nothing of the other company is in any reply. Each company pages through its own 124 orders exactly once. All 100 calls at once got their own company's figures |
| 3 | **Guessing.** The other company's order number, customer, email address and product, by every tool that takes one. A guessed id, straight in the database | "Not found", in the same words as for something that exists nowhere. `get_order` finds a company's own SO-1001 and never the other company's SO-1001 |
| 4 | **Keys in Workers KV.** Each company's settings and route. A value planted under a guessed key. A copy that is not what the server writes | Every key starts with `org:<orgId>:`. Planted values are never read. A test reads the server's code and finds no key built by hand, and no listing of keys |
| 5 | **A query with its `WHERE` clause removed,** as the server's database user, on all seven tables with company data, in both databases | Row-level security still shows a company only its own rows, and nothing at all when no company is set. A row written for another company is refused |
| 6 | **An input that names a company or a user:** `org_id`, `orgId`, `company_id`, `tenant_id`, `tenant`, `user_id`, `userId`, on all 12 tools | Refused by every tool, with the fields the tool does take. No tool has such a field |
| 7 | **Switching company.** A tool for it. Connecting as a company one does not belong to. A token with its company changed. A header that names another company | There is no such tool. The sign-in server refuses the company. The changed token is refused (401). The header is ignored |
| 8 | **A cursor made for somebody else:** another company, a colleague in the same company, another tool | Refused, with words that say how to start again |
| 9 | **One company's rule on another's order.** The same order in both companies, with different thresholds for a large sale | Each order is measured against its own company's threshold. A company with no settings has no rule, and none is borrowed |
| 10 | **Resources and prompts.** Listing them, and reading guessed addresses of the other company's data | The server has none. Every such request is refused or lists nothing |
| 11 | **The log.** What one line for a call holds | The caller's own company, person, tool and outcome. No input, no result, no token |
| 12 | **A company's life** (`company-life.test.ts`). Joining by invitation, a member's limits, a demotion, a removal, and every way back in after a removal | See "What a removal takes away" above. A removed member's very next call is refused (401), with the same token that worked a moment before |

## Test results

Run on 30 November 2026.

- **`npm test`: 420 tests in 23 files, all passing.** 90 of them are in `tests/tenancy/`: 40 in the cross-tenant suite, 27 on a company's life, 19 on the helpers and 4 on the databases and their bindings.
- **Planted bugs: 86 of 86 caught.** Each was planted alone in a copy of the step, and the whole suite ran each time. The list is in `NOTES.md`. A query that forgets its company is caught by the data matrix, which runs every query with row-level security out of the way. The cross-tenant suite alone cannot see it, because row-level security still hides the other company's rows.
- **On Neon, with the server running on my computer:** 34 checks, all passing, against two real databases on a trial branch. Alpha's 124 orders were in the shared database and nowhere else. Bravo's 124 were in its own database and nowhere else. Both companies recorded an order numbered SO-1124, and each saw only its own.
- **In a real browser:** 19 checks of the invitation page in headless Chrome, all passing. The page's own script runs under its content security policy, signs a person in without sending the invitation's key anywhere else, and joins the company.
- **In Claude and ChatGPT,** on 30 November 2026, as two accounts in two companies: the first company on the shared tables in Claude, the second in its own database in ChatGPT. Both have an order numbered SO-1124, and each saw only its own. Claude was refused the second company's SO-1125. ChatGPT was refused the first company's SO-1124 and its customer, while both companies still sat in the same shared tables. On Neon, the first company's 124 orders are in the shared database only and the second company's 125 in its own only.
- **On the live server,** on 30 November 2026, right after the deploy: the same 34 checks hold, with two test companies on two tiers. Alpha's 124 orders are in the shared database only, and Bravo's 124 in its own only. Both have an order SO-1124, and `get_order` shows each company its own. 100 calls at the same moment, 50 for each company, each got its own company's total. Neon's list of connections showed the server's user connected to both databases, every time through Cloudflare Hyperdrive.

### What the tests found

Building the suite found five faults in this step's code. Each has a test now.

| Found | What was wrong | Fixed by |
| --- | --- | --- |
| A founder could come back | Signing in finished a company that carried the person's name. That is exactly the company a removed founder was removed from | Only an empty company is finished. A removed founder gets a new, empty one |
| An invitation outlived its inviter's right | Better Auth's route for joining does not check that the inviter is still an admin | A check in Better Auth's own hook, at the moment of joining, and removal takes the person's invitations back |
| An invitation could not be taken back | An admin who invited the wrong address had no way to stop the link for 48 hours | `remove_member` takes back a waiting invitation |
| A dead end on two pages | A person signed in with the wrong account, or left with no company, was told to sign out and given no way to do it | Both pages have a sign-out button |
| The sign-in server built and not used | The invitation page built the sign-in server before checking the link. On a bad link it returned without using it. Harmless on Cloudflare (checked with the real bundle), but it froze the test runtime | The link is checked first |

## What is not covered

- **No email.** An invitation is a link that the admin sends. See "Invitations without email".
- **One compute for both databases.** See "An honest limit of this step".
- **Moving a company is not seamless.** The route is remembered for five minutes, and the script clears the entry. A call in between still goes to the old database, so a company is moved in a quiet hour. Copying the rows is done by hand.
- **Closing a company is not built.** Deleting a company's rows and proving none are left is the operator's work, with no script yet.
- **A role is changed by removing and inviting again.** There is no tool to change it in place.
- **The currency and the fiscal year are recorded, not applied.** The sales tools still report amounts as they were recorded, in rupees. Only the sales threshold changes an answer in this step.
- **Single sign-on for one company** (the step's optional prompt 6) is not built.
- **Free-plan limits.** Workers KV allows 1,000 writes a day. The router writes at most once for a company every five minutes, and if a write fails the server simply asks the database again.

## What was built, in the order of the step's prompts

| Prompt | What was built |
| --- | --- |
| 3 | `src/tenant.ts`: the context, `tenantKey`, `tenantObjectName` and `TenantEnvelope`, with unit tests. Tests for a removed member, a demoted admin and an argument that names another company |
| 4 | Migration `0011`: the `tenants` table. `src/tenant-router.ts`. A dedicated database, `stockroom_dedicated_1`, with its own Hyperdrive configuration. `npm run db:migrate:all`, `npm run db:create-dedicated`, `npm run tenant:tier` |
| 5 | Migration `0012`: company settings. The tools `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member` and `remove_member`. A KV namespace for the copies of settings and routes. A page for joining by invitation |
| 6 | Optional single sign-on for one company: not built |
| 7 | `tests/tenancy/`, and the results above. Also `get_order`, a tool that finds one order by its number, so that "ask for another company's order by its number" can really be asked |
| 8 | Deploy, then prompts to try in Claude and ChatGPT as two users in two companies |
