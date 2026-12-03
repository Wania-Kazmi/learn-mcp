# The production setup (step 18)

Stockroom goes live with paying customers. This page is the plan: three environments that share nothing, how a change travels from a laptop to production, and what each needs. How a release is made and undone is in [RELEASES.md](RELEASES.md); how to test it in each chat app, in [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).

## Three environments

| | Dev | Staging | Production |
|---|---|---|---|
| **What it is for** | Building and trying things on your own computer | The last check before customers: the same code and setup as production, with made-up data | Paying customers |
| **Runs** | `npm run dev` (`wrangler dev`) | Worker `learn-mcp-step-18-staging` | Worker `learn-mcp-step-18` |
| **Address** | `http://localhost:8787/mcp` | `https://learn-mcp-step-18-staging.<subdomain>.workers.dev/mcp` | `https://learn-mcp-step-18.<subdomain>.workers.dev/mcp` |
| **Deployed by** | nobody | `npm run deploy:staging`, or CI on every push to `main` that passes the tests | `npm run deploy`, or CI after staging passed and a person approved |
| **Sign-in database (D1)** | a local copy, in `.wrangler/` | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| **Sales data (Neon, project `learn-mcp-3`)** | branch `step-18-dev` | branch `step-18-staging` | branch `step-18` |
| **Hyperdrive** | none: `wrangler dev` connects with the lines in `.env` | `learn-mcp-step-18-staging` and `...-staging-stockroom-dedicated-1` | `learn-mcp-step-18` and `...-stockroom-dedicated-1` |
| **Workers KV** (company settings cache) | a local copy | `learn-mcp-step-18-staging-tenant` | `learn-mcp-step-18-tenant` |
| **Queues** (imports, events, and their dead-letter queues) | local copies | `learn-mcp-step-18-staging-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` | `learn-mcp-step-18-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| **Workflow** (sales reports) | local | `learn-mcp-step-18-staging-generate-sales-report` | `learn-mcp-step-18-generate-sales-report` |
| **Durable Object** (drafts, counts) | local | its own, inside the staging Worker | its own, inside the production Worker |
| **Call limit** (rate-limit namespace) | local | `1802` | `1801` |
| **Secrets** | `.dev.vars` | set with `--env staging` | set without `--env` |

Production is the top level of `wrangler.jsonc`, as in every earlier step, so the step's live address stays `learn-mcp-step-18`. Staging is `env.staging`. Cloudflare names its Worker `learn-mcp-step-18-staging` and gives it its own Durable Object. Wrangler does not pass bindings, variables or secrets from the top level down to an environment, so staging lists every one of its own. A test (`test/environments.test.ts`) checks that staging has every binding production has, and that the two share none.

## Why they share nothing

A company in production must never see staging's data, and staging must never touch a customer's. So staging's branch is never "reset from parent" in Neon: its parent is production's branch, and a reset would copy every customer's data into staging. (Staging and dev were made from `step-18` before there were customers, and the database owner's password was then changed on each, so that no branch shares production's.) So each environment has its own sign-in database (people, companies, tokens), its own Neon branch (sales data), its own cache, queues, Workflow, Durable Object and call counts. And its own secrets: a token signed by staging's sign-in server is refused by production's, since the key and the address it was made for both differ. The tenant rules of step 7 hold inside each environment; this keeps the environments themselves apart.

## The domain

Both environments use their free `workers.dev` address. A custom domain (such as `mcp.stockroom.example`) would keep the address the same if the hosting moved, and carry the client's own name. To add one later, the domain must be on the Cloudflare account; then add to production in `wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "mcp.stockroom.example", "custom_domain": true }],
```

and set `BETTER_AUTH_URL` to `https://mcp.stockroom.example`, because every token is made for that exact address. Chat apps already connected must then connect again with the new address.

## Secrets

The same two secrets as step 17, with values of its own in each environment, never shared:

| Secret | Dev | Staging and production |
|---|---|---|
| `BETTER_AUTH_SECRET` | `.dev.vars` | `npx wrangler secret put BETTER_AUTH_SECRET [--env staging]` |
| `CONFIRMATION_SECRET` | `.dev.vars` | `npx wrangler secret put CONFIRMATION_SECRET [--env staging]` |

The database password is in no secret: Hyperdrive holds it. For CI, GitHub keeps its own secrets, as secrets of its environments `staging` and `production` (a Cloudflare API token, the staging eval user, and what the eval runs with); they are listed in [RELEASES.md](RELEASES.md).

## How a change reaches customers

1. **Dev.** Build it, run `npm test`.
2. **Push.** CI runs the type check, the bundle, the cross-tenant suite and every other test, on every push.
3. **Staging.** A push to `main` that passed is deployed to staging, with its sign-in database migrated. The same job then checks staging: the smoke check, the live cross-company check, and the tool-selection eval, which stops the release below its floor or if the model confirmed a change by itself. A Neon migration goes to the `step-18-staging` branch first, by hand.
4. **Approval.** A person looks at staging and approves the production deploy in GitHub.
5. **Production.** CI deploys the same commit to production. A Neon migration goes to the `step-18` branch first.
6. **Watch.** The logs and traces of step 17 (see [OBSERVABILITY.md](OBSERVABILITY.md)), and a rollback ready (see [RELEASES.md](RELEASES.md)).

## What the Free plans allow

On the Cloudflare account, step 18 adds 2 D1 databases (4 of 10 used), 4 Hyperdrive configurations (8 of 10), 8 queues (16 of 10,000), and 2 Workers. Hyperdrive is the tight one: steps 19 to 21 have 2 configurations left between them. On Neon, the project `learn-mcp-3` holds `main` and step 18's three branches (4 of 10).
