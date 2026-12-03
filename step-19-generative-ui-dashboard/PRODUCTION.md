# The production setup (step 19)

Stockroom's sales server, now with its intent-driven dashboard, runs as one environment: production. This page is the plan: what runs where, what it needs, and how a change reaches customers. How a release is made and undone is in [RELEASES.md](RELEASES.md); how to test it in each chat app, in [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).

## One environment, not two

Step 18 ran staging and production as two Workers that share nothing. Step 19 runs production only, and the reason is a limit, not a design: the Cloudflare account's Free plan allows 10 Hyperdrive configurations, steps 16 to 18 already use 8 of them, and each environment needs 2 (one for the shared database, one for the enterprise company's own). Staging would have needed 2 more than were left. Step 18's staging stays live for its grading.

What staging did, step 19 does on its own server instead, as step 17 did: the live checks run right after each release, in two companies of their own (the eval user's and the rival's, made by `npm run evals:user`), and a risky release goes out to a share of the traffic first (see [RELEASES.md](RELEASES.md)).

| | Dev | Production |
|---|---|---|
| **What it is for** | Building and trying things on your own computer | Paying customers, and the eval and rival companies of the live checks |
| **Runs** | `npm run dev` (`wrangler dev`) | Worker `learn-mcp-step-19` |
| **Address** | `http://localhost:8787/mcp` | `https://learn-mcp-step-19.<subdomain>.workers.dev/mcp` |
| **Deployed by** | nobody | `npm run deploy`, by hand, from a commit CI passed |
| **Sign-in database (D1)** | a local copy, in `.wrangler/` | `learn-mcp-step-19-auth` |
| **Sales data (Neon, project `learn-mcp-3`)** | branch `step-19-dev` | branch `step-19` |
| **Hyperdrive** | none: `wrangler dev` connects with the lines in `.env` | `learn-mcp-step-19` and `learn-mcp-step-19-stockroom-dedicated-1` |
| **Workers KV** (company settings cache) | a local copy | `learn-mcp-step-19-tenant` |
| **Queues** (imports, events, and their dead-letter queues) | local copies | `learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| **Workflow** (sales reports) | local | `learn-mcp-step-19-generate-sales-report` |
| **Durable Object** (drafts, counts) | local | its own, inside the Worker |
| **Call limit** (rate-limit namespace) | local | `1901` |
| **Secrets** | `.dev.vars` | `npx wrangler secret put` |

## Nothing shared with step 18

Step 18 is still being graded, so step 19 takes none of its resources: every name and address above is step 19's own, and a test (`test/environments.test.ts`) checks that they are all named after this step's Worker, with a call counter of its own. The Neon branch `step-19` was made from `step-18` on 2026-12-03 and then given a database owner password of its own; the server's own user (`stockroom_server`) got a new password when the Hyperdrive configurations were made.

## The domain

The server uses its free `workers.dev` address. A custom domain (such as `mcp.stockroom.example`) would keep the address the same if the hosting moved, and carry the client's own name. To add one later, the domain must be on the Cloudflare account; then add to `wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "mcp.stockroom.example", "custom_domain": true }],
```

and set `BETTER_AUTH_URL` to `https://mcp.stockroom.example`, because every token is made for that exact address. Chat apps already connected must then connect again with the new address.

## Secrets

| Secret | Dev | Production |
|---|---|---|
| `BETTER_AUTH_SECRET` | `.dev.vars` | `npx wrangler secret put BETTER_AUTH_SECRET` |
| `CONFIRMATION_SECRET` | `.dev.vars` | `npx wrangler secret put CONFIRMATION_SECRET` |

Values of its own, never step 18's. The database password is in no secret: Hyperdrive holds it.

## How a change reaches customers

1. **Dev.** Build it, run `npm test`.
2. **Push.** CI runs the architecture check, the type check, the bundle, the cross-tenant suite and every other test, on every push.
3. **Release, by hand,** from a commit CI passed: the checklist in [RELEASES.md](RELEASES.md). A Neon migration goes to `step-19-dev` first, and to `step-19` just before the release.
4. **Check it live,** right after: the smoke check, the cross-company check and the tool-selection eval, in the eval and rival companies.
5. **Watch.** The logs and traces of step 17 (see [OBSERVABILITY.md](OBSERVABILITY.md)), with a rollback ready.

## What the Free plans allow

On the Cloudflare account (`translator3`), step 19 adds 1 D1 database (5 of 10 used), 2 Hyperdrive configurations (**10 of 10: the account is full**), 4 queues, 1 KV namespace and 1 Worker. The next step's Hyperdrive needs another account, or another choice. On Neon, the project `learn-mcp-3` holds `main`, step 18's three branches and `step-19` and `step-19-dev` (6 of 10).
