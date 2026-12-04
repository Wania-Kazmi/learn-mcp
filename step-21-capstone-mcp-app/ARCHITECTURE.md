# Architecture: the boundaries of this server

Coding agents write most of the changes to this server now, and nobody can read every line of every change. So instead of reading everything, I govern its **shape**: a few boundaries that every change must stay inside, written here and checked on every push by `scripts/check-architecture.sh` (`npm run check:architecture`, run in CI). This is book lesson [15.10, Architecture is the control](https://agentfactory.panaversity.org/building-ai-workers/code-review/architecture-is-the-control/).

I decided each rule in step 17, on 2026-12-03, one at a time, from what the code already did, and steps 18 and 19 kept them unchanged. In step 20 I approved two changes, made before the code they govern: Stripe's two secrets joined rule 3, and rule 1 got its one exception, the webhook's lookup.

In step 21 the same code becomes a new product, Stockroom Inventory, and I approved three changes on 2026-12-04, again before the code they govern:

- **Rule 2** no longer names Workers KV. The product keeps nothing in KV: it has one database, so there is no route to look up, and settings are read in the call's own transaction.
- **Rule 4** lets `scripts/` import one file of `src/`, `widget-contract`. The other four it named belonged to search by meaning, which the product does not have.
- **Rule 5** covers tool inputs only. The product has no events, so there are no event inputs.

Release 1.1.0 adds low-stock alerts: a `stock.low` event and an email to a company's managers. I approved two changes for it on 2026-12-04, again before the code they govern:

- **Rule 5** covers an event's arguments again, as it did until step 20. The product has an event now.
- **Rule 6** is new: email leaves through one door.

`npm run check:architecture` says whether the code keeps all six.

## The shape

```
chat app ──/mcp──▶ src/index.ts             the front door: the token, then the tenant context (src/tenant.ts)
                      │
                      ▼
                   a tool (src/*-tool.ts, src/*-tools.ts), Stripe's webhook, a billing page
                      │  forTenant(...)
                      ▼
                   src/for-tenant.ts         BEGIN; set_config(the company); the tool's queries; COMMIT
                      │
                      ▼
                   src/connection.ts         the database driver (pg) ──▶ Hyperdrive ──▶ Neon

   Durable Object:  src/my-state.ts          names from tenantObjectName (src/tenant.ts)
   Email:           src/alert-email.ts       after a stock change is saved ──▶ src/alert-sending.ts ──▶ Cloudflare Email Service
   Screens:         widgets/   (they share only src/widget-contract.ts with the server)
   My computer:     scripts/   (the owner's database access lives here, never in src/)
```

## The rules

### 1. Only `src/for-tenant.ts` opens a database transaction and tells the database the company

- `set_config`, `BEGIN` and `ROLLBACK` appear only in `src/for-tenant.ts`. `COMMIT` is sent by `src/connection.ts`'s `commit()`, which only `src/for-tenant.ts` calls.
- `src/connection.ts` is the only file of the server that imports the database driver (`pg`), and only `src/for-tenant.ts` imports `src/connection.ts`.
- Every tool, resource and page reaches the database through `forTenant` (or its siblings in that file).
- **One exception, and only one (step 20):** Stripe's webhook arrives with no signed-in company. `companyOfStripeObject` in `src/for-tenant.ts` runs one fixed statement with no company set, which calls one of two database functions, `billing_company_of_session` and `billing_company_of_subscription`. Each returns the single company the server itself recorded for one Stripe id, and nothing else. The caller then sets that company as usual before it changes anything. These two are the only functions that run with their owner's rights, and `npm run db:check-roles` refuses any other, or either of them with a body other than its own (`NARROW_LOOKUPS` in `scripts/role-check.ts`).

**Why:** row-level security shows a row only to the company set for the transaction. One place that opens every transaction and always sets the company means no query can run for the wrong company, or for none. The webhook's lookup is the one query that runs for none, so it can return one thing only, a company id, for an id only the server could have recorded.

**The check fails on:** `set_config`, a `"begin"` or `"rollback"` statement outside `src/for-tenant.ts`; a `"commit"` outside `src/connection.ts` and `src/for-tenant.ts`; an import of `pg` (or another Postgres driver) outside `src/connection.ts`; an import of `./connection` outside `src/for-tenant.ts`.

### 2. Only `src/tenant.ts` builds a company's keys and Durable Object names

- `tenantKey` and `tenantObjectName` in `src/tenant.ts` build every key and name that starts with a company (a Durable Object's name, the key of a person's call counter, the tenant field of a log line), from the verified company and person, never from a tool's input.
- Only `src/my-state.ts` gets a Durable Object, and always by a `tenantObjectName(...)`.

**Why:** a name that starts with the right company is what keeps one company's drafts, counters and plan units away from another's.

**The check fails on:** `USER_STATE`, `getByName` or `idFromName` outside `src/my-state.ts`, or a `getByName` there without `tenantObjectName`; a key that starts with `org` built outside `src/tenant.ts`; a second `tenantKey` or `tenantObjectName`.

### 3. Each secret is read only by the files that use it

| Secret | May be read in |
|---|---|
| `BETTER_AUTH_SECRET` | `src/auth.ts`, `src/seal.ts` |
| `CONFIRMATION_SECRET` | `src/confirmations.ts` |
| the database address (Hyperdrive's `connectionString`, which holds its credentials) | `src/connection.ts` |
| `STRIPE_SECRET_KEY` (step 20, a test-mode key only) | `src/stripe.ts` |
| `STRIPE_WEBHOOK_SECRET` (step 20) | `src/stripe.ts` |

No secret goes into a log, a tool result or a screen.

**Why:** the fewer places hold a secret, the fewer places can leak it.

**The check fails on:** any of the secrets' names, or `connectionString`, in any other file of `src/` or `widgets/`. That no secret reaches a log or a result is not a thing a search can see: the tests in `test/` check it.

### 4. Which folders may import which

- `src/` (the Worker) imports only `src/`, the built screens (`dist/widgets.generated`) and `skills/`: never `scripts/`, the `widgets/` sources, `test/` or `tests/`.
- `widgets/` (the screens, which run in the chat app) imports only `widgets/` and `src/widget-contract.ts`.
- `scripts/` (run on my computer) imports from `src/` only `widget-contract`, and from no other folder.
- `test/` and `tests/` may import anything.

**Why:** the deployed Worker must never carry the owner's database access or test helpers, and the screens must never carry server code. A new import across these folders is a decision, so it changes this rule first.

**The check fails on:** any other relative import across these folders, naming the file and line.

### 5. No tool input or event argument takes a company or a person

- No `inputSchema` in `src/` has a field named like `orgId`, `org_id`, `companyId`, `company_id`, `tenantId`, `userId`, `user_id` or `memberId`, and neither do the shared input pieces in `src/tool-inputs.ts`.
- Every `inputSchema` is `z.strictObject(...)`: a field nobody declared is refused, not ignored.
- The same holds for what a subscription to an event may ask for: each event's arguments are a `const ...Args = z.strictObject(...)` in `src/events.ts`, with no such field.

**Why:** the company and the person come only from the verified token, through the tenant context (step 7). A model cannot send a company it was never given, and a chat app cannot subscribe to another company's events.

**The check fails on:** such a field in an input schema or in an event's arguments; an input schema or an event's arguments that are not strict.

### 6. Email leaves through one door

- Only `src/alert-sending.ts` touches the email binding (`env.EMAIL`).
- Only `src/alert-email.ts` imports `src/alert-sending.ts`. It decides what an email says and who gets it: the company's managers at that moment, read from the sign-in database, never an address from a tool's input.
- Only `src/movement-tools.ts` imports `src/alert-email.ts`, and it sends after its transaction has ended. The files that run inside a transaction (`src/alerts.ts`, `src/movements.ts` and the rest) never send.

**Why:** an email reaches people outside the chat, and it cannot be taken back. One file that sends means one place decides what may be sent, to whom and how often. And a send inside a transaction would hold the company's lock while a mail server answers.

**The check fails on:** `.EMAIL` outside `src/alert-sending.ts`; an import of `./alert-sending` outside `src/alert-email.ts`; an import of `./alert-email` outside `src/movement-tools.ts`.

## What the check cannot catch

A search sees text, not meaning. It cannot see a name built while the code runs (`env[name]`), where a value comes from (a key built by `tenantKey` from a company id that came from a tool's input looks like any other key), a key built by hand without the word `org`, or a secret written into a log. Its top comment lists them all. The tests cover those by behaviour: the cross-tenant suite in `tests/tenancy/`, the secret and injection tests in `test/`, and, from step 18, the live cross-company check against a deployed server.

The check also fails, rather than pass, when it cannot do its job: a folder or a file a rule names is missing, a search goes wrong, or a search finds nothing at all where a rule says the thing lives.

## Changing a rule

- An agent may **propose** a change to a rule. I decide it.
- **A rule and the code it governs never change in the same commit.** First the rule (this file and `scripts/check-architecture.sh` together, in a commit of their own), then the code. So a change that breaks a rule can never rewrite the rule to pass.
- When the check fails on code I did not change, I stop and decide whether the rule or the code is wrong, before changing either.
