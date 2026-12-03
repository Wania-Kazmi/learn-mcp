# The production setup (step 20, copied into step 21)

> **Step 21 starts as a copy of step 20's code, and this page is still step 20's, with only the Worker's name changed.** Nothing named here has been made for step 21 yet: no Worker, sign-in database, Hyperdrive configuration, cache or queue, and the Neon branches named are step 20's. The page is rewritten when Stockroom Inventory gets resources of its own.

Stockroom's sales server runs as one environment: production. This page is the plan: what runs where, what it needs, and how a change reaches customers. How a release is made and undone is in [RELEASES.md](RELEASES.md); how to test it in each chat app, in [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).

## One environment, not two

Step 18 ran staging and production as two Workers that share nothing. Step 19 ran production only, and the reason was a limit, not a design: its Cloudflare account's Free plan allows 10 Hyperdrive configurations, and each environment needs 2 (one for the shared database, one for the enterprise company's own). Step 20 is a copy of step 19 and keeps its one environment. Steps 18 and 19 stay live for their grading.

What staging did, this step does on its own server instead, as steps 17 and 19 did: the live checks run right after each release, in two companies of their own (the eval user's and the rival's, made by `npm run evals:user`), and a risky release goes out to a share of the traffic first (see [RELEASES.md](RELEASES.md)).

| | Dev | Production |
|---|---|---|
| **What it is for** | Building and trying things on your own computer | Paying customers, and the eval and rival companies of the live checks |
| **Runs** | `npm run dev` (`wrangler dev`) | Worker `learn-mcp-step-21` |
| **Address** | `http://localhost:8787/mcp` | `https://learn-mcp-step-21.<subdomain>.workers.dev/mcp` |
| **Deployed by** | nobody | `npm run deploy`, by hand, from a commit CI passed |
| **Sign-in database (D1)** | a local copy, in `.wrangler/` | `learn-mcp-step-21-auth` |
| **Sales data (Neon, project `learn-mcp-3`)** | branch `step-20-dev` | branch `step-20` |
| **Hyperdrive** | none: `wrangler dev` connects with the lines in `.env` | `learn-mcp-step-21` and `learn-mcp-step-21-stockroom-dedicated-1` |
| **Workers KV** (company settings cache) | a local copy | `learn-mcp-step-21-tenant` |
| **Queues** (imports, events, and their dead-letter queues) | local copies | `learn-mcp-step-21-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| **Workflow** (sales reports) | local | `learn-mcp-step-21-generate-sales-report` |
| **Durable Object** (drafts, counts) | local | its own, inside the Worker |
| **Call limit** (rate-limit namespace) | local | `2001` |
| **Secrets** | `.dev.vars` | `npx wrangler secret put` |

## Nothing shared with step 19

Step 19 is still being graded, so step 20 takes none of its resources: every name and address above is step 20's own, and a test (`test/environments.test.ts`) checks that they are all named after this step's Worker, with a call counter of its own. The Neon branch `step-20` was made from `step-19` on 2026-12-03 and then given a database owner password of its own; the server's own user (`stockroom_server`) got a new password on 2026-12-04, when the Hyperdrive configurations were made.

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
| `STRIPE_SECRET_KEY` (step 20) | `.dev.vars`: your Stripe **test** key, pasted by you | `npx wrangler secret put STRIPE_SECRET_KEY` (the same test key) |
| `STRIPE_WEBHOOK_SECRET` (step 20) | `.dev.vars`: any long random value, for the local tests' own events | `npx wrangler secret put STRIPE_WEBHOOK_SECRET`: the signing secret Stripe shows for the webhook endpoint |

Values of its own, never step 19's. The database password is in no secret: Hyperdrive holds it. The two Stripe prices and the customer portal's settings are settings, not secrets: `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM` and `STRIPE_PORTAL_CONFIGURATION` in `wrangler.jsonc`, written by `npm run stripe:setup`.

## Stripe (step 20)

Test mode only: the server refuses a live key. In Stripe's dashboard (test mode), **Developers**, **Webhooks**, one endpoint: `https://learn-mcp-step-21.<subdomain>.workers.dev/stripe/webhook`, sending `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. Its signing secret is `STRIPE_WEBHOOK_SECRET` above. Nothing else is set up at Stripe by hand: `npm run stripe:setup` makes the prices and the customer portal's settings, and every Checkout Session is made by the server for one company (see `src/billing-pages.ts`). A company that pays already changes its plan in Stripe's customer portal, so an upgrade never starts a second subscription beside the first.

## How a change reaches customers

1. **Dev.** Build it, run `npm test`.
2. **Push.** CI runs the architecture check, the type check, the bundle, the cross-tenant suite and every other test, on every push.
3. **Release, by hand,** from a commit CI passed: the checklist in [RELEASES.md](RELEASES.md). A Neon migration goes to `step-20-dev` first, and to `step-20` just before the release.
4. **Check it live,** right after: the smoke check, the cross-company check and the tool-selection eval, in the eval and rival companies.
5. **Watch.** The logs and traces of step 17 (see [OBSERVABILITY.md](OBSERVABILITY.md)), with a rollback ready.

## What the Free plans allow

Step 20 lives in a Cloudflare account of its own, a fourth (`translator4`), because step 19's (`translator3`) has used all 10 of its Hyperdrive configurations. In it, step 20 uses 1 D1 database, 2 Hyperdrive configurations (2 of 10), 4 queues, 1 KV namespace and 1 Worker. On Neon, the project `learn-mcp-3` holds `main`, step 18's three branches, step 19's two, and `step-20` and `step-20-dev` (8 of 10).
