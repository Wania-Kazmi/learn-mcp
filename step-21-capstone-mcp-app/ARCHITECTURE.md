# Architecture: the boundaries of this server

Coding agents write most of the changes to this server now, and nobody can read every line of every change. So instead of reading everything, I govern its **shape**: a few boundaries that every change must stay inside, written here and checked on every push by `scripts/check-architecture.sh` (`npm run check:architecture`, run in CI). This is book lesson [15.10, Architecture is the control](https://agentfactory.panaversity.org/building-ai-workers/code-review/architecture-is-the-control/).

I decided each rule in step 17, on 2026-12-03, one at a time, from what the code already does, and steps 18 and 19 keep them unchanged. In step 20 I approved two changes, made before the code they govern: Stripe's two secrets join rule 3, and rule 1 gets its one exception, the webhook's lookup. Step 18's new files (`src/release.ts`, `src/queue-roles.ts`, `scripts/environments.ts`, `scripts/smoke.ts`, `scripts/isolation-check.ts`) cross no boundary. Today the code keeps all five.

## The shape

```
chat app ──/mcp──▶ src/index.ts             the front door: the token, then the tenant context (src/tenant.ts)
                      │
                      ▼
                   a tool (src/*-tool.ts, src/*-tools.ts), a queue consumer, a Workflow step
                      │  forTenant(...)
                      ▼
                   src/for-tenant.ts         BEGIN; set_config(the company); the tool's queries; COMMIT
                      │
                      ▼
                   src/connection.ts         the database driver (pg) ──▶ Hyperdrive ──▶ Neon

   KV cache:        src/settings.ts, src/tenant-router.ts   keys from tenantKey (src/tenant.ts)
   Durable Object:  src/my-state.ts                         names from tenantObjectName (src/tenant.ts)
   Screens:         widgets/   (they share only src/widget-contract.ts with the server)
   My computer:     scripts/   (the owner's database access lives here, never in src/)
```

## The rules

### 1. Only `src/for-tenant.ts` opens a database transaction and tells the database the company

- `set_config`, `BEGIN` and `ROLLBACK` appear only in `src/for-tenant.ts`. `COMMIT` is sent by `src/connection.ts`'s `commit()`, which only `src/for-tenant.ts` calls.
- `src/connection.ts` is the only file of the server that imports the database driver (`pg`), and only `src/for-tenant.ts` imports `src/connection.ts`.
- Every tool, resource, queue consumer and Workflow step reaches the database through `forTenant` (or its siblings in that file).
- **One exception, and only one (step 20):** Stripe's webhook arrives with no signed-in company. `companyOfStripeObject` in `src/for-tenant.ts` runs one fixed statement with no company set, which calls one of two database functions, `billing_company_of_session` and `billing_company_of_subscription`. Each returns the single company the server itself recorded for one Stripe id, and nothing else. The caller then sets that company as usual before it changes anything. These two are the only functions that run with their owner's rights, and `npm run db:check-roles` refuses any other, or either of them with a body other than its own (`NARROW_LOOKUPS` in `scripts/role-check.ts`).

**Why:** row-level security shows a row only to the company set for the transaction. One place that opens every transaction and always sets the company means no query can run for the wrong company, or for none. The webhook's lookup is the one query that runs for none, so it can return one thing only, a company id, for an id only the server could have recorded.

**The check fails on:** `set_config`, a `"begin"` or `"rollback"` statement outside `src/for-tenant.ts`; a `"commit"` outside `src/connection.ts` and `src/for-tenant.ts`; an import of `pg` (or another Postgres driver) outside `src/connection.ts`; an import of `./connection` outside `src/for-tenant.ts`.

### 2. Only `src/tenant.ts` builds KV keys and Durable Object names

- `tenantKey` and `tenantObjectName` in `src/tenant.ts` build every key and name, from the verified company and person, never from a tool's input.
- Only `src/settings.ts` and `src/tenant-router.ts` use the KV namespace (`TENANT_KV`).
- Only `src/my-state.ts` gets a Durable Object, and always by a `tenantObjectName(...)`.

**Why:** a key or a name that starts with the right company is what keeps one company's cached settings and drafts away from another's.

**The check fails on:** `TENANT_KV` outside those two files; `USER_STATE`, `getByName` or `idFromName` outside `src/my-state.ts`, or a `getByName` there without `tenantObjectName`; a key that starts with `org` built outside `src/tenant.ts`; a second `tenantKey` or `tenantObjectName`.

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
- `scripts/` (run on my computer) imports from `src/` only `widget-contract`, `embedding-check`, `policy-text`, `search-sql` and `test-embedder`, and from no other folder.
- `test/` and `tests/` may import anything.

**Why:** the deployed Worker must never carry the owner's database access or test helpers, and the screens must never carry server code. A new import across these folders is a decision, so it changes this rule first.

**The check fails on:** any other relative import across these folders, naming the file and line.

### 5. No tool or event input takes a company or a person

- No `inputSchema` in `src/` has a field named like `orgId`, `org_id`, `companyId`, `company_id`, `tenantId`, `userId`, `user_id` or `memberId`, and neither do the shared input pieces in `src/tool-inputs.ts`.
- Every `inputSchema` is `z.strictObject(...)`, and so are the event subscription arguments: a field nobody declared is refused, not ignored.

**Why:** the company and the person come only from the verified token, through the tenant context (step 7). A model cannot send a company it was never given.

**The check fails on:** such a field in an input schema; an input schema, or event arguments, that are not strict.

## What the check cannot catch

A search sees text, not meaning. It cannot see a name built while the code runs (`env[name]`), where a value comes from (a key built by `tenantKey` from a company id that came from a tool's input looks like any other key), a key built by hand without the word `org`, or a secret written into a log. Its top comment lists them all. The tests cover those by behaviour: the cross-tenant suite in `tests/tenancy/`, the secret and injection tests in `test/`, and, from step 18, the live cross-company check against a deployed server.

The check also fails, rather than pass, when it cannot do its job: a folder or a file a rule names is missing, a search goes wrong, or a search finds nothing at all where a rule says the thing lives.

## Changing a rule

- An agent may **propose** a change to a rule. I decide it.
- **A rule and the code it governs never change in the same commit.** First the rule (this file and `scripts/check-architecture.sh` together, in a commit of their own), then the code. So a change that breaks a rule can never rewrite the rule to pass.
- When the check fails on code I did not change, I stop and decide whether the rule or the code is wrong, before changing either.
