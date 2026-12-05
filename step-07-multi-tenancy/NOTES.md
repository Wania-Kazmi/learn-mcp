**Live MCP URL:** https://learn-mcp-step-07.translator.workers.dev/mcp

# Step 07: Multi-Tenant Architecture, my notes

**Done when** every request is answered for one person in one company worked out once from the verified token, a shared-tier company and an enterprise company each reach their own database through the tenant router, the company tools work with admin-only rules, a removed member loses access on the next call, the cross-tenant suite passes for both tiers and catches every planted bug, and it works in Claude and ChatGPT as two users in two companies.

The decision record is in [TENANCY.md](TENANCY.md): the three ways to keep companies apart, the choice, every place that touches company data, and the test results. These notes are the short version, and how to run it.

## What I built

The Step 06 sales server, made multi-tenant by design:

- **One tenant context for each request.** The company, the person, the role and the company's database are worked out once, at the front door, and handed to every tool.
- **A tenant router.** Most companies share one set of tables. An enterprise company has a database of its own, behind its own Hyperdrive configuration. No tool knows which one it is using.
- **Six new tools.** `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` and `get_order`.
- **Joining by invitation.** An admin gets a link, and the invited person joins on the server's own page.
- **Removal that counts at once.** A removed member's very next call is refused, and no way back in is left open.
- **Helpers for later steps.** `tenantKey` for every key, `tenantObjectName` for Durable Objects, and a `TenantEnvelope` for work that runs later.
- **A cross-tenant suite,** `tests/tenancy/`, with one company on each tier. Every attempt to reach the other company must fail.

## Screenshots

Two accounts, two companies. In Claude I am the admin of my first company, on the shared tables. In ChatGPT I am the admin of a second company, which has a database of its own. Both companies have an order numbered SO-1124, and they are different orders.

**Claude, first company: a cross-company request is refused, and its own order is shown** (`claude.png`)

![Claude using the tool "Get one order" twice. Asked for SO-1125, which exists only in the second company, it says the company has no order with that number. Asked for SO-1124, it shows the first company's own order: Lahore Traders, 10 Cooking Oil 5L, 31,500 rupees](claude.png)

**ChatGPT, second company: it records an order and sees its own SO-1124** (`chatgpt.png`)

![ChatGPT recording order SO-1125 for Quetta Stores, 1,600 rupees, then showing its own order SO-1124: Karachi Foods, 4 Basmati Rice 5kg, 7,400 rupees. Not the Lahore Traders order of the first company](chatgpt.png)

**ChatGPT, second company: cross-company requests are refused** (`chatgpt-2.png`)

![ChatGPT asking for order SO-1124 and being told the company has no such order, and asking to record an order for Quetta Stores and being told the company has no such customer. Both exist in the first company](chatgpt-2.png)

This picture was taken while the second company was still empty and both companies sat in the same shared tables. SO-1124 and the customer Quetta Stores existed, in the first company, and the second company could see neither.

**ChatGPT, second company: its own newest orders, and its own SO-1124 being recorded** (`chatgpt-3.png`)

![ChatGPT showing the three newest orders of the second company, SO-1123 to SO-1121, then recording order SO-1124 for Karachi Foods, 7,400 rupees](chatgpt-3.png)

**Claude, first company: settings set by its admin, and an order counted as a large sale** (`screenshots/claude-settings-and-large-sale.png`)

![Claude saving the company settings: PKR, fiscal year from July, a large sale is over 20,000. Then recording order SO-1124 for Lahore Traders, 31,500 rupees, which Claude says counts as a large sale under that threshold](screenshots/claude-settings-and-large-sale.png)

**Claude: one company, and no tool that switches** (`screenshots/claude-my-companies.png`)

![Claude using the tool "List my companies": I belong to one company, as its admin, and it is the company this connection works in](screenshots/claude-my-companies.png)

**Claude: one order by its number** (`screenshots/claude-own-order.png`)

![Claude using the tool "Get one order" for SO-1124: Lahore Traders, 10 Cooking Oil 5L at 3,150, 31,500 rupees](screenshots/claude-own-order.png)

## What changed from Step 06

| In Step 06 | In Step 07 | Why |
| --- | --- | --- |
| A "caller": company, person and role | A tenant context: also the tier, the database, the app and a request id | One place decides everything a request is answered for |
| One database | Two: the shared one, and an enterprise company's own | A big customer asks for it by contract |
| `forTenant` opened the one database | `forTenant` opens the database in the tenant context | Tools stay the same on both tiers |
| A cursor was a plain note | A cursor is sealed for one company, one person and one tool | A cursor from anybody else is refused |
| A log line for failures | One line for every tool call: company, person, tool, outcome, time | An audit trail that never holds an input, a result or a token |
| Three of the tools quietly dropped fields they did not know | Every tool refuses them | A company or a user sent as input gets an answer that says it had no effect |
| One member tool | Three, and a page for joining | Companies need more than one person |

## One tenant context for each request

| Field | Where it comes from |
| --- | --- |
| The company and the person | The verified token only. The person chose the company when they connected |
| The role | The membership table, read on every request. Never the token |
| The tier and the database | The `tenants` table, through the router |

- **A token speaks for one company for its whole life.** To work in another company, connect again and choose it. `list_my_companies` says so, and no tool switches.
- **Membership decides which company's data a call may touch. The role decides what the call may do there.**
- **No tool takes a company or a user as input.** All 12 tools refuse seven spellings of such a field.

## The tenant router

```
token -> membership check -> router: which database? -> tenant context -> tool -> forTenant
                                                                                    |
                                     shared database (most companies)  <------------+
                                     the company's own database (enterprise)  <-----+
```

- **One table, `tenants`:** the company, its tier, and the name of its database binding. A company with no row is on the shared tier.
- **Only the operator changes it,** with `npm run tenant:tier`. The server's database user can read its own company's row and nothing more.
- **The database must be on a list in the code.** An unknown name stops the call. It is never answered from the shared database instead.
- **The router is not the only lock.** Row-level security is on in every database. A test sends the enterprise company to the wrong database on purpose: it meets only rows with its own id.
- **The same migrations run on every database:** `npm run db:migrate:all`.

## Names that carry the company

Every key in Workers KV is built by `tenantKey`, and starts with the company: `org:<orgId>:settings`, `org:<orgId>:route`. A part of a key cannot hold a colon, so no name can be forged. A test reads the server's code and finds no key built by hand.

The copy of the settings in KV is **for showing, not for deciding**. Whether an order is a large sale is decided by the database, on its own row, in the same transaction as the order.

## The tools

| Tool | Who | What it does |
| --- | --- | --- |
| `describe_schema`, `answer_business_question`, `list_orders`, `get_sales_summary`, `create_order` | Every member | As in Step 06 |
| `get_order` (new) | Every member | One order with its lines, by its number. The same number in another company is "no such order" |
| `list_my_companies` (new) | Every member | The person's companies, and how to work in another one |
| `get_company_settings` (new) | Every member | Currency, start of the fiscal year, and the threshold for a large sale |
| `update_company_settings` (new) | Admins | Sets all three. `create_order` then says when an order is over the threshold |
| `list_company_members` | Admins | Who belongs to the company |
| `invite_member` (new) | Admins | Returns a link for one email address, good for 48 hours |
| `remove_member` (new) | Admins | Removes a member, or takes back a waiting invitation |

A member who calls an admin tool gets: "Not allowed (403 Forbidden): only an admin of your company can ..., and your role is member. Calling this tool again will give the same answer."

## Invitations, without email

The bootcamp has no email service. So `invite_member` returns a link, and the admin sends it themselves. The link works once, for 48 hours, and only for somebody signed in with the invited address. The page says the same words whatever is wrong with a link.

**The honest limit:** no address is verified. Whoever holds the link, and knows the address it was made for, can create an account with that address and join. The link must be treated like a password. A real deployment sends it by email and asks for a verified address.

## What a removal takes away

All of it as one change, or none of it: the membership, the refresh tokens and the consent for this company, the company chosen in the person's browser session, any invitation waiting for their address, and every invitation they made.

Three more ways back in were closed, each found by a test:

- **An invitation is its inviter's word.** If the inviter is removed, or made a member, nobody can join on it.
- **A removed founder does not get the company back by signing in again.**
- **An admin cannot remove themselves,** so a company always keeps an admin.

## The cross-tenant suite

`tests/tenancy/` has two companies: Alpha on the shared tables, and Bravo in a database of its own. Both hold a copy of the sample data, so their ids and order numbers are the same, and Bravo's copy is marked. Each database also holds a trap: rows of the company that does not use it.

| What is tried | Result |
| --- | --- |
| The router: every call of each company | Alpha's calls open the shared database only. Bravo's open its own only |
| Every tool, every kind of argument, 100 calls at once | Nothing of the other company in any reply |
| Guessed order numbers, customers, emails, products and ids | "Not found", in the same words as for something that exists nowhere |
| KV keys: planted values, guessed keys | Never read. Every key starts with the company |
| A query with no `WHERE`, on all seven tables, in both databases | Row-level security still shows only the company's own rows |
| An input that names a company or a user | Refused by all 12 tools |
| Switching company: a changed token, a header, a company one is not in | Refused |
| A cursor made for somebody else | Refused |
| A removed member, a demoted admin, a removed founder | Locked out on the very next call |

The full table is in [TENANCY.md](TENANCY.md#the-cross-tenant-suite).

## Planted bugs

A test that cannot fail proves nothing. So 86 bugs were planted in a copy of this step, one at a time, each a mistake a tired person could make. After each one the whole suite ran. **All 86 made at least one test fail.**

| Kind of bug | Planted | Caught |
| --- | --- | --- |
| Who a request is answered for: a removed person let through, everybody an admin, a header that names the company | 8 | 8 |
| Names that carry the company: a key without the company, one key for everybody | 5 | 5 |
| The router and the databases: everybody sent to the shared database, an unknown database falls back, both bindings open one database | 10 | 10 |
| Sealed cursors: not bound to the person, to the company or to the tool | 4 | 4 |
| Company settings: a member may change them, the copy is not cleared, an order measured against another company's threshold | 11 | 11 |
| The member tools: a member may invite or remove, a removal leaves a token, a consent or an invitation behind | 12 | 12 |
| Invitations and the page for joining: a dead link handed out again, joining on the word of a demoted admin, a closed route opened | 14 | 14 |
| Signing in: a removed founder put back into the company | 3 | 3 |
| Tool inputs, the log, the operator's script and the config | 9 | 9 |
| `get_order`: the look-up or a join forgets the company, "no such order" repeats the number | 10 | 10 |
| **Total** | **86** | **86** |

**Two locks, two suites.** A query that forgets its company still shows only its own rows while row-level security is on. So the cross-tenant suite alone does not notice it. The data matrix from Step 06 does: it runs every query again with row-level security out of the way, and reads every statement the server sends. Both suites are needed, and the planted bugs show which one catches what.

Two honest notes. One bug on the first list was not planted, because the list pointed at the wrong line. One was planted so badly that it broke the file instead of changing what it does. Both were planted again properly, and caught.

## Tried on Neon, from my computer

The real server ran on my computer against two real databases on a trial Neon branch. A script acted as two admins and a guest, the way Claude does: 34 checks, all passing.

| Check | Result |
| --- | --- |
| Where Alpha's 124 orders are | In the shared database only |
| Where Bravo's 124 orders are | In its own database only |
| Both companies record an order | Both get SO-1124, and each sees only its own |
| The same order of 31,500 against two thresholds | A large sale for Alpha (20,000). Not for Bravo (5,000,000) |
| A guest joins Alpha by link, as a member | Sees Alpha's data. Refused by all four admin tools |
| The guest is removed | The very next call: 401. A new token: refused |

The invitation page was also driven in a real headless Chrome: 19 checks, all passing. Its script runs under the page's content security policy, and the invitation's key is sent nowhere else.

## On the live server

Checked on 30 November 2026, right after the deploy, with two test companies: Alpha on the shared tables and Bravo in its own database.

| Check | Result |
| --- | --- |
| `/mcp` without a token | 401, with the address of the sign-in server |
| Where the Worker runs | Singapore, next to the database (`cf-placement: remote-SIN`) |
| Secrets in the Worker | One, `BETTER_AUTH_SECRET`. No database password |
| The same end-to-end check as on my computer | All 34 checks hold. 33 passed at once. The 34th was the checker's own stale number: it still expected 11 tools, and the server has 12. A second check confirmed the 12 |
| Where each company's orders are, on Neon | Alpha's 124 are in the shared database only. Bravo's 124 are in its own only |
| The same order number in two companies | Both have an SO-1124. `get_order` shows Alpha 31,500 and Bravo 22,050 |
| 100 calls at the same moment, 50 for each company | Every call got its own company's total |
| Joining by link, then removal | The guest joined, was refused by all four admin tools, and after removal got 401 on the very next call and no new token |
| A malformed invitation link | Turned away (400), and the sign-in server still answers afterwards |
| Time for one call, from Pakistan | About 250 to 310 ms, the same on both tiers |

### How I know which database a company's queries reached

Three proofs, each from a different side:

- **The rows.** A company's orders are counted in each database: they are in one and not in the other.
- **The connections.** Neon's own list of connections showed the server's user, `stockroom_server`, connected to `neondb` and to `stockroom_dedicated_1`, every one of them from "Cloudflare Hyperdrive".
- **The tests.** Each test records which database every call opened: the shared one only for Alpha, and Bravo's own only for Bravo.

The two test companies, their orders and a guest account are still on the live server and on the `step-07` branch.

### My own two companies, in Claude and ChatGPT

On 30 November 2026 I connected Claude as one account and ChatGPT as another. The second company was then moved into its own database with `npm run tenant:tier`.

| What I did | What happened |
| --- | --- |
| Claude, first company: set the settings, then recorded 10 Cooking Oil 5L for Lahore Traders | SO-1124, 31,500 rupees, counted as a large sale under my threshold of 20,000 |
| ChatGPT, second company, while it was still empty | No orders. "No order SO-1124", and "no customer named Quetta Stores", though both existed in the first company |
| ChatGPT, second company, after the move: recorded two orders | Its own SO-1124 (Karachi Foods, 7,400) and SO-1125 (Quetta Stores, 1,600) |
| Claude, first company: asked for SO-1125 | "Your company has no order numbered SO-1125" |
| Both: asked for SO-1124 | Each got its own order: Lahore Traders in Claude, Karachi Foods in ChatGPT |

Counted on Neon afterwards: the first company's 124 orders are in the shared database and nowhere else. The second company's 125 orders are in its own database and nowhere else. The server was connected to both, each time through Cloudflare Hyperdrive.

## The files

| File | What it holds |
| --- | --- |
| `TENANCY.md` | The decision record and the test results |
| `src/tenant.ts` | The tenant context, `tenantKey`, `tenantObjectName`, `TenantEnvelope` |
| `src/tenant-router.ts` | Which database a company's data lives in |
| `src/for-tenant.ts`, `src/connection.ts` | One transaction for one company in one database |
| `src/companies.ts` | Membership and role, read fresh every time |
| `src/settings.ts`, `src/settings-tools.ts` | A company's settings, and the copy in KV |
| `src/members.ts`, `src/admin-only.ts` | The member tools, and the check that keeps a tool for admins |
| `src/company-tools.ts`, `src/get-order-tool.ts` | `list_my_companies` and `get_order` |
| `src/seal.ts`, `src/cursor.ts` | Cursors sealed for one company, one person and one tool |
| `src/tool-call.ts` | Runs a tool and writes its one log line |
| `src/pages.ts`, `src/index.ts` | The pages, with the one for joining, and the front door |
| `db/migrations/0011`, `0012` | The `tenants` table and the settings table, both under row-level security |
| `scripts/` | Migrate every database, create the dedicated one, move a company, check the roles |
| `tests/tenancy/` | The cross-tenant suite |

## Tests

420 tests in 23 files, all passing. 90 of them are in `tests/tenancy/`. They need no Neon account: two Postgres databases run inside the test.

## How to run, test and deploy

```bash
cd step-07-multi-tenancy
npm install
npm test            # 420 tests
npm run typecheck   # wrangler types, then tsc
```

To run it against Neon on your own computer:

```bash
cp .env.example .env              # put the owner's direct address of a branch in it
cp .dev.vars.example .dev.vars    # put a real random secret in it
npm run db:create-dedicated       # make the enterprise company's own database on that branch
npm run db:migrate:all            # the same migrations on every database
npm run db:check-roles            # read the roles and locks back, in every database
npm run db:server-access          # give the server's user a password, written into .env
npm run auth:local                # create the sign-in tables in the local D1
npm run dev                       # local server at http://localhost:8787/mcp
```

A new account's company has no sales. Copy the sample data into it, where the company's data lives:

```bash
# Find the company id of an account. Use --remote for the deployed server.
npx wrangler d1 execute DB --local --command "SELECT member.organizationId FROM member JOIN user ON user.id = member.userId WHERE user.email = 'you@example.com'"

npm run db:seed -- <company id>                # a shared-tier company
npm run db:seed -- <company id> --dedicated    # an enterprise company: its rows go into its own database
npm run tenant:tier -- <company id> dedicated  # then point the company at it (add --deployed for the live server)
```

To confirm which database each company's queries reached:

```bash
# Count a company's orders in each database. They are in one and not in the other.
npm run db:query -- "select count(*) from orders where org_id = '<company id>'"
npm run db:query -- --dedicated "select count(*) from orders where org_id = '<company id>'"

# The router's own table.
npm run db:query -- "select org_id, tier, database_binding from tenants"

# The server's connections, by database. Both come from Hyperdrive.
npm run db:query -- "select datname, application_name, count(*) from pg_stat_activity where usename = 'stockroom_server' group by 1, 2"
```

To deploy, with `MIGRATION_DATABASE_URL` set to the owner's address of the `step-07` branch:

```bash
npx wrangler d1 create learn-mcp-step-07-auth        # once. Put the id it prints into wrangler.jsonc
npx wrangler kv namespace create TENANT_KV           # once. Put the id it prints into wrangler.jsonc
npm run db:create-dedicated
npm run db:migrate:all
npm run db:check-roles
npm run db:server-access -- --hyperdrive             # two Hyperdrive configurations, cache off, ids written into wrangler.jsonc
openssl rand -base64 32 | npx wrangler secret put BETTER_AUTH_SECRET
npm run auth:remote
npm run deploy
```

## Found while testing in ChatGPT

While I connected ChatGPT to the Step 05 server, the page that asks "Allow this app?" ended once in Cloudflare's raw error page. This step had the same pages, so it got the same three fixes.

- **What most likely happened.** To say which app is asking, the sign-in server reads the app's own description from the app's website on every request. That time ChatGPT's website did not answer within five seconds. No log was kept that day, so the cause was worked out from the timing.
- **Fix 1: keep trusting what was stored.** When an app's description cannot be fetched for a moment, the server keeps using what it stored when it last read it, for at most a day.
- **Fix 2: no raw error page, anywhere.** If a page still cannot be shown, the person gets the server's own page that says to connect again. If the door of `/mcp` cannot check who is calling, the app gets a proper error and is not told to sign in again.
- **Fix 3: a record for next time.** One log line records the kind of failure only. Workers Logs are on, and they keep the address of a request without the part after "?", which here can also carry the key of an invitation.
- **The page for joining got the same net.** When an invitation cannot be read for a moment, the page says to open the link again. It says "this invitation cannot be used" only when the sign-in server really refuses it.

Ten new tests cover it (`test/sign-in-pages.test.ts`). Each fix was taken away once, 20 ways in all, and a test failed every time.

Deployed with these fixes on 30 November 2026, and checked again on the live server: all 12 tools answer, and ChatGPT's connecting steps pass the page that asks to allow it.

**Still true:** ChatGPT's public keys are fetched from its website on every token request. If that fails for a moment, that one request gets a proper error and the app tries again.

## What is not covered

- **No email.** An invitation is a link that the admin sends, and no address is verified.
- **One compute for both databases.** In this step the dedicated database is a second database on the same Neon branch, to stay on the Free plan. For a real customer it would be its own Neon project. Only the address in its Hyperdrive configuration would change.
- **Moving a company is not seamless.** The route is remembered for five minutes, and copying the rows is done by hand. A company is moved in a quiet hour.
- **Closing a company is not built.**
- **A role is changed by removing and inviting again.**
- **The currency and the fiscal year are recorded, not applied.** Only the sales threshold changes an answer in this step.
- **Single sign-on for one company,** the step's optional part, is not built.
- **The gaps from earlier steps are still here:** fewer password rounds than OWASP recommends, and processor time on the Free plan.

## End-of-step check

All 420 tests pass, the type-check passes, and the live server was checked right after the deploy. The work went through two rounds. In the first, building the cross-tenant suite found five faults in the step's own code, listed in [TENANCY.md](TENANCY.md#what-the-tests-found). They are fixed, and each has a test. In the second, 86 planted bugs showed that the tests can fail.

| Area | Grade | Evidence |
| --- | --- | --- |
| Correctness | 9.5 | 420 tests pass, and all 86 planted bugs fail one. On the live server every tool gives the right figures on both tiers. `get_order` agrees with `list_orders` on every one of a company's 123 orders, and money is still worked out by the database |
| Security and tenant isolation | 9.0 | The cross-tenant suite passes for a shared-tier and a dedicated-tier company, with a trap in each database. No tool takes a company or a user as input. A removed member is refused on the very next call. On the live server, 100 calls at once for two companies on two tiers each got their own totals, and each company's rows are in its own database only. It is not higher because an invitation is a link and no address is verified, and because no second model has reviewed this step |
| Clarity | 9.0 | One job per file. Comments say why. `TENANCY.md` holds the decision, every place that touches company data, and the results |

**The gaps in security, accepted for now:** an invitation link must be treated like a password, a company is moved between tiers in a quiet hour, and the two gaps from Step 04's sign-in are still here (fewer password rounds than OWASP recommends, and email addresses are not verified).

**The gaps in clarity, accepted for now:** the member tools are one file of about 380 lines, and the cross-tenant suite is one file of about 650 lines, in numbered groups.

**Checklist:**

| Item | State |
| --- | --- |
| My fork is level with the bootcamp repo | Yes, checked against the bootcamp's `main` on 30 November 2026 |
| All code for this step is in its folder | Yes, pushed to my fork on 30 November 2026 |
| No secrets are committed | Yes. `.env` and `.dev.vars` are ignored by git, and a scan of the files found no address or password |
| The server is deployed and `/mcp` works | Yes. Without a token it answers 401, and with one it answers all 12 tools |
| `TENANCY.md` has the comparison, the decision and the test results | Yes |
| Tenant isolation: the suite passes for both tiers, and no tool accepts a company or user ID | Yes |
| The notes start with the live `/mcp` URL | Yes |
| It works in Claude, and in ChatGPT | Yes, on 30 November 2026, as two accounts in two companies on two tiers. Each saw only its own data, and each was refused the other's order |
| Screenshots `claude.png` and `chatgpt.png` | Yes, with `chatgpt-2.png`, `chatgpt-3.png` and three more of Claude in `screenshots/` |
| Tagged `step-07-done` and pushed | Yes: this commit carries the tag |

**Not verified:** Claude Desktop. Inviting, joining and removing a member were not tried by hand in Claude or ChatGPT: they were checked by the tests, by a script against the live server, and in a real Chrome on my computer. No independent review by a second model was done for this step. The real database driver and the real Hyperdrive run only on the live server and on my computer, not in the tests, which use two Postgres databases inside the test. The page for joining was driven in a real Chrome on my computer, not on the live server.

## What I did myself

I built this step with Claude Code as my coding partner. I did these parts myself:

- Agreed to invite people by a link, because the bootcamp has no email service.
- Deployed the server to Cloudflare with a command I ran myself. The same command set its secret and created its sign-in tables.
- Connected Claude as one account and ChatGPT as a second one, and ran the test prompts in both: settings, recording orders, and asking each company for the other's order.

## Tags

- `step-07-done` (2026-11-30): the step as built.
- `step-07-done-v2` (2026-12-04): the reflection below.

The code has not changed since `step-07-done`. Between the two tags, only these notes and the bootcamp's own `README.md` (synced from upstream) changed.

## Reflection

**Learned:** How we can keep companies apart using the tenant router (that sends its queries to the right database). A company's real settings are in the Neon database, whereas the copy is in KV just for showing, not deciding. If we revoke the membership of any member, his request will be refused immediately, because his token might be valid but his role will be missing, so his request will be refused. The cross-tenant test trap proves that one company never reaches another's data by any chance.

**Hard:** It was an easy one; the usage of the KV copies was thought-provoking. It was not that hard, and I understood it by the example of the office safe and the pinned photocopy picture.

**Next on my own:** Check `step-07-multi-tenancy/TENANCY.md`, book lesson 19.7 (the source in TENANCY.md), and Neon's multitenancy guide.

The full version, and every lesson I studied for this step: [study-notes/step-07-multi-tenancy.md](../study-notes/step-07-multi-tenancy.md)
