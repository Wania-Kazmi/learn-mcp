# Step 07: Multi-Tenancy — Study Notes

> **Status:** complete — 8 lessons and my reflection.
>
> **What this step builds:** the server becomes properly **multi-tenant**: most companies share tables protected by row-level security, an enterprise company gets **its own database**, one **tenant router** decides which, and every request carries one **tenant context**. New company tools manage settings and members. Live at `https://learn-mcp-step-07.translator.workers.dev/mcp`.
>
> **Code:** [`step-07-multi-tenancy/`](../step-07-multi-tenancy/) — `src/tenant.ts`, `src/tenant-router.ts`, `src/settings.ts`, `src/settings-tools.ts`, `src/company-tools.ts`, `src/admin-only.ts`, `src/get-order-tool.ts`; the decision record `TENANCY.md`; the cross-tenant suite in `tests/tenancy/`.
>
> **Builds on:** [Step 04](step-04-auth.md), [Step 05](step-05-relational-databases.md) and [Step 06](step-06-neon-production.md).

---

## How I studied this step

*3 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Three ways to keep companies apart** — shared tables, a schema each, a database each — and why Stockroom uses shared tables for small distributors and an own database only for the retailer whose contract demands it.
- **The tenant context:** one "badge" per request; `tier` and `database` come from the tenants table, never from the pass or Claude.
- **The tenant router:** one place sends each company's queries to the right database; only the operator can move a company, by script.
- **Migrations on every database:** if a migration runs only on the shared database, the enterprise company's tables no longer match and tools could break there.
- **Settings with a KV copy:** a 70,000 order after the threshold drops to 50,000 counts as a large sale, because the decision reads the database, not the possibly-old KV copy.
- **Removal:** a removed member's next call is refused even with a still-valid pass, because membership is checked on every request.
- **The envelope carries no role:** work that runs later re-checks the role fresh from the database.

---

## Lesson 1: What a tenant is, and three ways to keep companies apart

**A tenant** is one customer company. Stockroom sells **one** server to **many** companies, and no company may ever see another's data (`step-07-multi-tenancy/TENANCY.md:5`).

**The picture: where people live.**

| | Picture | In a database |
| --- | --- | --- |
| **1. Shared tables** | One apartment building; every flat has its own locked door | One set of tables; every row carries `org_id`, and row-level security keeps companies apart (what Step 6 built) |
| **2. A schema for each company** | One building, but each company gets its own floor | One database, with a separate set of tables for each company |
| **3. A database for each company** | Each company gets its own house | A separate database for each company |

**What each costs** (`TENANCY.md:16`):

| | Shared tables | Schema each | Database each |
| --- | --- | --- | --- |
| Safety | Strong, if the policies are right (proven by the data matrix) | Only as safe as the code that picks the floor, every time | Strongest — nothing is shared but the code |
| One more company costs | A few rows | A whole set of tables | A whole database |
| Changing the tables | Once | Once per company | Once per company |

**Stockroom's decision** (`TENANCY.md:7`):

- **Small distributors → shared tables.** Many, small, cheap to add, one migration serves them all.
- **The large retailer → its own database.** It demands it in its contract — a reason that can be written down.
- **Nobody gets a schema.** It costs almost as much as a database and protects less.
- **The tools don't know which a company uses.** One place, the **tenant router**, decides (Lesson 3).

### My discussion

> **Question:** a big retailer's contract says "our data must be in its own database". Which of the three ways does Stockroom use for them, and which for the small distributors?
>
> **I asked:** "How many lessons?" — 8 in Step 7.
>
> **My answer:** "Own database for the retailer, shared tables for the small distributors."
>
> **Feedback:** Correct. And the reason matters: the retailer gets its own database because a **contract demands it** — a reason that can be written down — not because it is big.

---

## Lesson 2: One "tenant context" for every request

**The picture:** at a big office, reception prints **one visitor badge** when you arrive: your name, your company, your role, and which floor you may go to. Every door you reach afterwards just **reads the badge** — nobody asks you again, and you cannot write on it yourself.

In Step 7 the server prints that badge **once per request**, at the front door, and hands it to every tool. It is called the **tenant context** (`src/tenant.ts:1`):

| Field | Means | Comes from |
| --- | --- | --- |
| `orgId` | The company | The verified pass (token) — chosen when connecting |
| `userId` | The person | The verified pass |
| `role` | `admin` or `member` | The membership table, **read on every request** |
| `tier` | `shared` or `dedicated` | The **tenants** table (new in Step 7) |
| `database` | Which database the company's data lives in | The tenants table — and it must be on a fixed list in the code |
| `requestId` | One id for this request | Made at the door; it ties the log lines of one call together |

The rule, from the top of `src/tenant.ts`:

```ts
// The result is handed to every tool. Nothing in it ever comes from what a
// tool is sent, a header, the address or anything the model writes.
```

**Two safety locks inside the badge:**

- **A fixed list of databases** (`src/tenant.ts:33`): `DATABASES = ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"]`. A database that is not on this list can never be chosen, whatever a table says.
- **Tier and database must agree** (`src/tenant.ts:65`): shared tier ↔ the shared database. A badge saying "shared" but pointing at the dedicated database is refused.

This is Step 4's `caller` (user, company, role) grown up: it now also knows **where the company's data lives**.

### My discussion

> **Question:** where does the badge's `tier` (shared or dedicated) come from: the pass, Claude's input, or the tenants table?
>
> **My answer:** "The tenants table."
>
> **Feedback:** Correct. The pass says **who** and **which company**; the tenants table says **where that company's data lives**.

---

## Lesson 3: The tenant router — shared tables or its own database

**The picture:** a **post office sorter** reads the address on each letter and puts it in the right van. The letter itself doesn't know which van it rides in.

The **tenant router** reads the company on the badge and sends its queries to the right database. **Tools never know** which one — they just do their work (`src/tenant-router.ts:1`):

```ts
// This file is the one place that knows there are two kinds of company. The
// front door asks it once for each request, puts the answer into the tenant
// context, and forTenant opens that database. No tool ever asks.
```

**How it decides:** one row in a new **`tenants`** table (`tenant-router.ts:24`):

```sql
select tier, database_binding from tenants where org_id = $1
```

| `tenants` row for the company | Where its queries go |
| --- | --- |
| **No row** (every company starts here) | **Shared** database — Hyperdrive binding `HYPERDRIVE` |
| `tier = dedicated`, `database_binding = HYPERDRIVE_DEDICATED_1` | **Its own** database — a second Hyperdrive binding |

Both are bindings in `wrangler.jsonc`, just like Step 6's Hyperdrive.

**Safety rules** (`TENANCY.md:91`):

- **Only the operator changes the table**, with a script on their own computer (`npm run tenant:tier`). No tool can move a company.
- **Only names on the fixed list** can be chosen. An unknown name is an error, never a guess.
- **If the route can't be found, the call stops** — it never falls back to the shared database.
- **Row-level security stays on in both databases.** So even if a route were ever wrong, a company would only meet rows with **its own** id — a test sends the enterprise company to the shared database on purpose to check exactly that.
- **The answer is remembered in KV for 5 minutes**, to save a query on every request; the operator's script clears it when a company moves.

### My discussion

> **Question:** can Claude move a company from the shared tables to its own database by calling a tool? Why or why not?
>
> **My answer:** "No, only the operator can move it with a script."
>
> **Feedback:** Correct. And even the server's own database user may only **read** its own company's row in `tenants` — so no tool call could change it, whatever Claude asked.

---

## Lesson 4: Changing the tables in every database at once

**The picture:** a shop chain changes its **price-list form**. Every branch must switch to the **same new form**, in the same order — or one branch's records won't fit the others.

Now there are **two kinds of database** (shared, and the enterprise company's own), and both must always have **the same tables, roles and row-level security rules**. Otherwise the same tool code would break in one of them.

So the same numbered **migrations** (Step 5) run on **every** database (`scripts/migrate.ts:1`):

```
npm run db:migrate                 the shared database
npm run db:migrate -- --dedicated  the database of the enterprise company
npm run db:migrate:all             every database, one after another
```

```ts
// Every database gets the SAME numbered files, in the same order. So the
// shared database and a company's own database have the same tables, the
// same roles and the same policies, and the server's code never has to know
// which one it is talking to.
```

- It works **one database at a time** and **stops at the first failure**, saying where it stopped — the databases after it are left untouched.
- Step 7 adds two migrations: `0011_tenants.sql` (the router's table) and `0012_company_settings.sql` (Lesson 5).
- **Row-level security is on in the enterprise database too** — there it is a second wall, not the only one.

### My discussion

> **Question:** someone adds a new migration but only runs it on the shared database. What could go wrong for the enterprise company?
>
> **My answer:** "Its tables wouldn't match, so tools could break there."
>
> **Feedback:** Exactly — the same tool code expects the same tables everywhere. That is why `npm run db:migrate:all` exists.

---

## Lesson 5: Company settings, with a fast copy in KV

**What's new:** each company now has its own **settings** — currency, the month its year starts, and a "large sale" threshold — with two tools: `get_company_settings` (anyone) and `update_company_settings` (**admins only**).

**The picture:** a shop keeps its **price list in the office safe** (the real one), and a **photocopy pinned at the counter** so staff don't walk to the safe every time someone asks. When the price list changes, the old photocopy is **taken down**.

| | Where | What it is |
| --- | --- | --- |
| 🔒 The real settings | Neon, table `company_settings`, under row-level security | The **source of truth** |
| 📄 A copy | Workers KV, key `org:<orgId>:settings` | Saves a database trip each time settings are **shown** |

The rules, from the top of `src/settings.ts`:

```ts
// WORKERS KV HOLDS A COPY, to save a database query each time the settings
// are shown. The key is built by tenantKey, so it starts with the company:
// "org:<orgId>:settings". Setting new values clears the copy, and a copy is
// thrown away by itself after ten minutes in any case.
//
// THE COPY IS FOR SHOWING, NOT FOR DECIDING. Where a setting decides
// something, such as whether an order is a large sale, the query reads the
// row from the database itself ...
```

- **The KV key starts with the company** — the same `org:` prefix idea as Step 4's notes.
- **Updating clears the copy**, and any copy expires after 10 minutes anyway.
- **Decisions never use the copy.** Whether an order is a "large sale" is checked against the **real** row in the database, in the same transaction as the order — never against a copy that could be minutes old (KV's "up to a minute stale", from Step 2).
- The currency is a **dropdown** (`PKR`, `USD`, `AED`, `SAR`, `GBP`, `EUR`), and the threshold has limits — the input rules from Step 2.

### My discussion

> **Question:** an admin changes the "large sale" amount from 100,000 to 50,000. One second later, an order of 70,000 is saved. Is it a large sale? Why does it matter that the check uses the database, not the KV copy?
>
> **My answer:** "Yes, it's a large sale. The database has the new amount; it does not check in KV because KV will have the old amount — it updates after 1 minute."
>
> **Feedback:** Correct. The KV copy could still say 100,000 for a while, and the order would wrongly not count as a large sale. Deciding from the database avoids that.

---

## Lesson 6: Company tools — invite and remove members

**The picture:** a company **office keycard system**. The office manager (admin) can **issue a new card** to a new employee, and **cancel** a card when someone leaves — and a cancelled card stops opening doors **straight away**, not at the end of the month.

Step 7 adds tools for the company's own life (`TENANCY.md:102`):

| Tool | Who may use it | What it does |
| --- | --- | --- |
| `list_my_companies` | Anyone | Lists the companies you belong to, and says: to work in another one, **connect again** — no tool switches company |
| `invite_member` | **Admins** | Returns an **invite link** for one email address, good for 48 hours, usable once |
| `remove_member` | **Admins** | Removes a person from the company |

**What a removal takes away — all at once** (`TENANCY.md:116`):

- their **membership**, so their **very next call** is refused — even though their pass would have worked for up to 10 more minutes (the role check from Step 4, every request);
- their **refresh tokens**, so their app gets **no new pass**;
- any **invitations** they made as an admin.

**Holes the tests found and closed** (`TENANCY.md:125`):

- An invitation is only as good as the **admin who made it** — if that admin is removed, nobody can join on their invitation any more.
- A removed founder can't get the company back just by signing in again.
- An admin **cannot remove themselves**, so a company always keeps at least one admin.

**An honest limit:** there is no email service in the bootcamp, so `invite_member` returns a **link** for the admin to send. Whoever holds the link (and knows the address) can join, so the link must be treated **like a password**. A real deployment would email it and verify the address.

### My discussion

> **Question:** Ali is removed from the company at 10:00. His pass was made at 9:58, so it is valid until 10:08. He calls a tool at 10:01. What happens, and why?
>
> **My answer:** "His membership will be cancelled right away and he won't be able to call the tool any longer, and his call will be refused; their refresh token has been removed so that they can't access any tool."
>
> **Feedback:** Correct. The *why*: the server doesn't trust the pass alone — on **every** request it checks the membership table (Step 4's role check). His pass is still valid until 10:08, but his membership row is gone, so the call is refused. And with his refresh tokens removed, his app can't get a new pass either.

---

## Lesson 7: Tenant helpers — built now, used in later steps

**The picture:** a **label printer** that only prints labels **starting with the company's name**. Nobody writes labels by hand, so nobody can mislabel a box with another company's name.

Later steps store things in many places — KV keys, Durable Objects (Step 11), queue messages (Step 12), Workflow runs (Step 13). Step 7 builds **three helpers** so the company is **always** put into those names the same, safe way (`src/tenant.ts`):

**1. `tenantKey` — every KV key and cache entry** (`src/tenant.ts:127`):

```ts
export function tenantKey(ctx, ...parts) {
  // each part: only letters, digits, dots, dashes or underscores — no ":"
  return ["org", ctx.orgId, ...parts].join(":");     // → "org:<orgId>:settings"
}
```

The company is always **first**, and a part **can't contain `:`**, so nobody can forge another company's key.

**2. `tenantObjectName` — the name of a Durable Object** (Step 11, `src/tenant.ts:140`):

```
org:<orgId>:user:<userId>     one person's own state in one company
org:<orgId>                   state for the whole company
```

Built from the **verified ids**, never from a tool's input.

**3. `TenantEnvelope` — the label on work that runs later** (Steps 12–15, `src/tenant.ts:149`):

```ts
{ orgId, userId, requestId }      // company, person, and the request that started it
```

It **holds no role on purpose**: work can run long after it started, and the person may have been removed or demoted since. So the worker **looks the role up again** right before it acts (`tenantFromEnvelope`) — and if the person no longer belongs, it stops and writes down why. This is the "authority at run time" rule that Steps 12–14 test.

### My discussion

> **Question:** a queue job starts at 10:00 for Ali (an admin). At 10:30 Ali is removed, and the job reaches its "save the data" step at 10:45. What should the job do, and why doesn't the envelope just carry Ali's role?
>
> **My answer:** "The envelope doesn't carry the role because it could change before the action, as it might run hours later, so the role is always checked fresh from the DB."
>
> **Feedback:** Exactly right on the *why*. And the *what*: at 10:45 the fresh check finds Ali is no longer a member, so the job **stops, writes down why, and saves nothing**.

---

## Lesson 8: The cross-tenant tests, and decision cards

### The proof: two companies try to break into each other

**The picture:** hire **two burglars**, one from each company, and pay them only if they **fail**.

`tests/tenancy/` (run with `npm test`) has two companies (`TENANCY.md:146`):

- **Alpha** — on the **shared** tables;
- **Bravo** — the enterprise company, in **its own** database.

Like Step 6's rival, Bravo's copy of the data is marked: every name ends in **"(bravo)"** and every quantity is **1,000×** Alpha's, so one leaked row would stand out at once. Each test acts as one company and tries to reach the other — **a test passes only when the attempt fails**.

**A trap in each database:** Bravo also has rows left in the shared database, and Alpha in Bravo's — as a careless move would leave them. Only a **wrong route** could ever show them, and no test may ever see one.

What the burglars try (12 groups, `TENANCY.md:156`), for example:

| Attempt | Result |
| --- | --- |
| Call every tool, ask for what only the other company has | Nothing of the other company in any reply |
| Guess the other company's order number, customer, product | "Not found" — the same words as for something that exists nowhere |
| Send `org_id`, `company_id`, `tenant_id`, `user_id`… to all 12 tools | Refused by every tool — no tool has such a field |
| Switch company: a tool, a changed token, a header | No such tool; the changed token is refused (401); the header is ignored |
| Run queries with `WHERE` removed, in both databases | Row-level security still shows only the company's own rows |
| Reuse another company's cursor | Refused |

**Results** (`TENANCY.md:169`): **420 tests**, all passing (90 on tenancy). **86 of 86 planted bugs caught.** Tested live in Claude and ChatGPT with two companies on two tiers: both had an order numbered **SO-1124**, and each saw **only its own**. Building the suite also found and fixed **5 real faults** (`TENANCY.md:180`), such as a removed founder being able to get their company back by signing in again.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **17** | **Shared tables for most, an own database for enterprise; no schema per company** | 📘 Bootcamp (`AGENTS.md`: shared tables with row-level security by default, dedicated Neon databases for an enterprise tier); details in `TENANCY.md` | Cheap for many small companies; strong isolation for a customer who demands it | Two kinds of database to keep in step |
| **18** | **One tenant router decides; tools never know** | 📘 Bootcamp (`AGENTS.md`: tools never know which tier they use) | One place to get right, so tools can't route wrongly | A route lookup per request (cached in KV for 5 minutes) |
| **19** | **The same migrations on every database** (`db:migrate:all`) | 📘 Bootcamp (`AGENTS.md`: migrations run across every tenant database) | Same tables, roles and rules everywhere, so the same code works in both | Every change must run on every database |
| **20** | **One tenant context per request; helpers for every name; an envelope with no role** | 📘 Bootcamp (`AGENTS.md`: one tenant context per request, names built with the tenant helpers, the envelope re-checked) | The company can never be mistyped or forged, and later work re-checks authority | Later steps must always use the helpers |

**My defence point for Step 7:** *the company comes only from the pass; the tenant router sends its queries to the right database; row-level security is on in both — and the cross-tenant suite, with a trap in each database, proves one company never reaches another.*

---

## My reflection (in my own words)

**Learned:** How we can keep companies apart using the tenant router (that sends its queries to the right database). A company's real settings are in the Neon database, whereas the copy is in KV just for showing, not deciding. If we revoke the membership of any member, his request will be refused immediately, because his token might be valid but his role will be missing, so his request will be refused. The cross-tenant test trap proves that one company never reaches another's data by any chance.

**Hard:** It was an easy one; the usage of the KV copies was thought-provoking. It was not that hard, and I understood it by the example of the office safe and the pinned photocopy picture.

**Next on my own:** Check `step-07-multi-tenancy/TENANCY.md`, book lesson 19.7 (the source in TENANCY.md), and Neon's multitenancy guide.
