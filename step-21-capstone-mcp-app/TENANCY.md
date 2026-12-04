# TENANCY.md: how Stockroom Inventory keeps companies apart

A **tenant** is one customer company: a distributor or a shop. Stockroom sells one server to many of them, and no company may ever see or change another's stockroom. This page says how, place by place, and which test proves each part. The whole threat model is in [SECURITY.md](SECURITY.md).

## The decision

- **Every company shares one set of tables, with row-level security.** Every business row carries its company (`org_id`), first in every key. The database itself shows a row only to the company set for the transaction, and the server's database user cannot switch that off.
- **No company has a database of its own.** Inventory's customers are small shops. A dedicated database is for a customer whose contract asks for one, and no such customer exists yet, so the server has no tenant router and nothing to choose. If one signs, a router goes in front of `forTenant`; the tools would not change.
- **The company comes only from the verified token.** A person chooses the company when they connect, on the consent page, and the token is made for that one company. No tool, screen or skill takes a company or a person as input. There is no switch-company tool: to work in another company, connect again.
- **Membership and role are read again on every request,** from the sign-in database. A person who was removed, or made staff, a moment ago is refused on their next call, with the token they already hold.
- **Every name starts with the company.** A person's Durable Object is `org:<orgId>:user:<userId>`, the company's own is `org:<orgId>`, and the call counter's key and the log's `tenant` field are built the same way, by one helper, from the verified ids.

## Every place that touches company data

| Place | What it holds or does | How it gets the company |
| --- | --- | --- |
| The front door (`src/index.ts`) | Checks the token, the scope, then membership | It builds the tenant context (`resolveTenant` in `src/tenant.ts`). Nothing before it has one |
| `src/for-tenant.ts` | Opens every transaction | `BEGIN`, then `set_config('app.tenant_id', $1, true)` with the context's company, then the tool's statements. A tool that only reads gets a read-only transaction |
| The 13 company tables in Neon | Settings, the audit log, the playbook, categories, suppliers, products, stock movements and their lines, purchase orders and their lines, plans, checkout sessions, Stripe's events | Forced row-level security, one policy each (`USING` and `WITH CHECK` on the company set for the transaction), and a server user without `BYPASSRLS`. Every statement also names the company as its first value |
| The stock and purchasing tools (19) | Look up stock, record movements, counts and deliveries, keep products and suppliers, make, approve and cancel orders | Each is registered with the context. A product, supplier or order is found by its name or number **inside** the caller's company |
| Each company's own numbers | Purchase orders from PO-1001, and the numbers of its movements, products, suppliers and categories | Counted per company, under that company's lock. There is no shared sequence, so a number says nothing about another company |
| A delivery, recorded once | The supplier's delivery note on one order | Unique together with the company and the order: the same note is another company's own first delivery |
| The approval limit | Whether an order waits for a manager | Read from the caller's company's settings, in the order's own transaction |
| A person's Durable Object | Their draft order, their changes in the last minute, the confirmations they used | Reached only through `myState(tenant)`, by the name `tenantObjectName` builds. Every method checks the caller's ids against the object's own name |
| The company's Durable Object | The units the company used this month | Reached only through `companyState(tenant)`, named from the verified company |
| The call limit | 120 units a minute for one person | Its key is `tenantKey(tenant, "user", userId)` |
| The screens' pages | Five `ui://` resources | They hold nothing of anybody's: one built page, the same for every company. A company's data reaches a screen only as the answer to that company's own tool call |
| What a screen sends back | "The next page", "record this order", "Approve PO-1044." | An ordinary tool call, or a line in the chat, made by the chat app with the person's own token. A screen has no token and names no company |
| The skills | The shared weekly review, and each company's playbook | Every company asks for its playbook under the same address, and gets its own. Lists and pages are answered with `cacheScope: "private"`, so no shared cache hands one company's answer to another |
| Page cursors and confirmations | Where the next page starts; a person's yes | Sealed for one company and one person (a confirmation also for one tool, its arguments, the app, and five minutes) |
| Company settings and the people tools | Currency, the approval limit; who belongs | The company in every query is the context's. Managers only, by the role read on this request |
| Plans and billing | The plan, the checkout sessions, Stripe's events | Tables like the others. Stripe's webhook arrives with no signed-in company: one narrow database function returns the single company the server itself recorded for that Stripe id, and the company is then set as usual before anything changes |
| The audit log | One row for each call | A company table. Only a manager of the company reads it |
| Logs and traces | One line for each call | The company as `org:<id>`, the person's id, the tool, the outcome. Never a name, a note, a figure or a token |
| The sign-in database (D1) | People, companies, members, invitations | Reached only through Better Auth and the tenant module |

## Who a call acts for, and when that is checked

The server does no work later: there is no queue, scheduled job or long-running job, so nothing runs on a role that was captured earlier. Three things happen outside the moment of a call, and each checks again:

- **A confirmation that comes back** (up to five minutes after the question): the person's role is the one read on the request that brings the answer. A manager made staff in between is refused, and nothing is done.
- **An invitation that is accepted** (up to two days later): it counts only while the manager who made it is still a manager of the company.
- **Stripe's webhook**: no person is behind it. It can do one thing, set the plan of the company the server recorded for that Stripe session, and its log line says it was Stripe's event.

## The tests

From `npm test`, on every push. The cross-tenant suite is `tests/tenancy/`.

| Test | What it proves |
| --- | --- |
| `tests/tenancy/cross-tenant.test.ts` | Two companies holding the same numbers in the same tables. 12 groups: every tool as one company with the other's data one step away; guessed names and numbers; each company's own settings and names; a query with its `WHERE` removed; an input that names a company or a person; a token that speaks for one company; a cursor made for somebody else; one company's rule never applied to another; resources and prompts; the log; and what one company records in its stockroom (its stock, its delivery notes, its own numbers) |
| `test/data-matrix.test.ts` | Each table as the server's database user; writes that must be refused; one connection lent to one company after another; the roles, locks and keys read from the database's own catalog; every tool with one company's token; the same answers with row-level security out of the way (so the queries are right by themselves); and every statement the server sends, checked for the company as its first value |
| `tests/tenancy/screens.test.ts` | What each screen is sent, and that an order sent from a form is recorded in the sender's company at that company's costs |
| `tests/tenancy/skills.test.ts` | Each company gets its own playbook; the shared skill is the same for all |
| `tests/tenancy/user-state.test.ts` | A draft belongs to one person in one company; how an object gets its name; a removed person |
| `tests/tenancy/billing.test.ts` | One company's payment never changes another's plan or units |
| `tests/tenancy/security.test.ts` | The audit log, and a confirmation made in one company |
| `tests/tenancy/company-life.test.ts` | Joining by invitation, what staff may not do, and removing a person: refused on the very next call |
| `tests/tenancy/tenant-helpers.test.ts` | The tenant context and the two name helpers |
| `npm run check:architecture` | The five rules of [ARCHITECTURE.md](ARCHITECTURE.md): one file opens transactions and sets the company, one file builds names, no tool input takes a company or a person |
| `npm run db:check-roles` | On a real database: forced row-level security on every company table, the server user's exact rights, and the two narrow functions unchanged |
| `npm run check:isolation -- --env=staging` | The same promise on a deployed server, with two real accounts, before every production release |

## What is not covered

- **The operator.** Whoever holds the database owner's password, or the Cloudflare account, can read every company. The scripts in `scripts/` run as the owner, on one computer, and take the company as an argument.
- **Backups and Neon's own staff** are Neon's promise, not this server's.
- **A company's own people.** Everybody in a company sees its whole stockroom. Staff and managers differ in what they may change, not in what they may read (the people list and the audit log apart).
- **What the model does with what it read.** A person connected to two companies in two chats could have a model carry text from one chat into the other. The server cannot see that.
