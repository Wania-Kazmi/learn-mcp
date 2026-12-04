# The production setup: staging and production

Stockroom Inventory runs as two environments that share nothing: **staging**, where every change is checked first, and **production**, which customers use. This page says what runs where, what each needs, and how a change reaches customers. How a release is made and undone is in [RELEASES.md](RELEASES.md); how to try it in each chat app, in [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).

## What runs where

| | Dev | Staging | Production |
|---|---|---|---|
| **What it is for** | Building and trying things on your own computer | Checking a release before customers get it: the smoke check, the cross-company check, the burst check and the eval | Paying customers |
| **Runs** | `npm run dev` (`wrangler dev`) | Worker `learn-mcp-step-21-staging` | Worker `learn-mcp-step-21` |
| **Address** | `http://localhost:8787/mcp` | `https://learn-mcp-step-21-staging.<subdomain>.workers.dev/mcp` | `https://learn-mcp-step-21.<subdomain>.workers.dev/mcp` |
| **Deployed by** | nobody | CI, on every push to `main` that passed the tests (once deploys are switched on) | CI, after a person approves in GitHub |
| **Sign-in database (D1)** | a local copy, in `.wrangler/` | `learn-mcp-step-21-staging-auth` | `learn-mcp-step-21-auth` |
| **Stock and orders (Neon, project `learn-mcp-4`)** | branch `step-21-dev` | branch `step-21-staging` | branch `step-21` |
| **Hyperdrive** (query cache off) | none: `wrangler dev` connects with the line in `.env` | `learn-mcp-step-21-staging` | `learn-mcp-step-21` |
| **Durable Object** (drafts, counts, plan units) | local | its own, inside the Worker | its own, inside the Worker |
| **Call limit** (rate-limit namespace) | local | `2102` | `2101` |
| **Secrets** | `.dev.vars` | `npx wrangler secret put <NAME> --env staging` | `npx wrangler secret put <NAME> --env=""` |
| **Stripe** (test mode) | the same sandbox | its own webhook endpoint and signing secret | its own webhook endpoint and signing secret |
| **Email** (Cloudflare Email Service, release 1.1.0) | a simulator: `wrangler dev` prints each email and sends nothing | the `EMAIL` binding, and `ALERT_EMAIL_FROM` | the `EMAIL` binding, and `ALERT_EMAIL_FROM` |

In `wrangler.jsonc`, production is the top level and staging is `env.staging`, which repeats every binding with staging's own ids. Wrangler passes no binding, variable or secret from the top level to an environment, so nothing of production can reach staging by being left out. `test/environments.test.ts` checks that the two share no sign-in database, no Hyperdrive configuration, no call counter and no address, and that neither has a queue, a Workflow, a KV namespace or an AI binding: the server only answers requests.

The three Neon branches were each made from the empty `main` branch, each has an owner password of its own, and each has its own password for `stockroom_server`, the database user the Worker connects as. The Worker holds no connection string: it reaches Neon only through Hyperdrive.

## The domain

Both servers use their free `workers.dev` addresses. A custom domain (such as `mcp.stockroom.example`) would keep the address the same if the hosting moved, and carry the client's own name. To add one later, the domain must be on the Cloudflare account; then add to `wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "mcp.stockroom.example", "custom_domain": true }],
```

and set `BETTER_AUTH_URL` to `https://mcp.stockroom.example`, because every token is made for that exact address. Chat apps already connected must then connect again with the new address.

## Email

The server's one email is the low-stock alert to a company's managers (`src/alert-email.ts`). It goes through Cloudflare Email Service, by the `send_email` binding named `EMAIL` in each environment. The binding needs no key, so email adds no secret.

- **The sender.** `ALERT_EMAIL_FROM` in `wrangler.jsonc`, for each environment: an address such as `alerts@your-domain.example`, on a domain that is on the Cloudflare account and onboarded in the dashboard under **Compute**, **Email Service**, **Email Sending**, **Onboard Domain**. Cloudflare adds the SPF and DKIM records itself. While the variable is empty the server sends nothing, and each alert says that email is not set up on the server. Both environments are in one Cloudflare account, so they use one address.
- **Who it reaches.** On the Workers Free plan, only addresses that are verified in the account: **Email Service**, **Email Routing**, **Destination Addresses**, add the address, and its owner clicks the link in the mail Cloudflare sends. Up to 200. An address that is not verified is refused, and its alert says so. On the Workers Paid plan the service delivers to any address: 3,000 emails a month are in the plan's $5, then $0.35 per 1,000. Before that, sign-up must prove each address (`SECURITY.md`, "What is left").
- **On your own computer** nothing is sent: `wrangler dev` simulates the binding and prints each email. To see one there, give it a sender: `npx wrangler dev --env="" --var ALERT_EMAIL_FROM:alerts@your-domain.example`.
- **Read on 2026-12-04:** [Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/), [limits](https://developers.cloudflare.com/email-service/platform/limits/), [destination addresses](https://developers.cloudflare.com/email-service/configuration/destination-addresses/).

## Secrets

Each environment has its own four, with values of its own:

| Secret | Dev | Staging and production |
|---|---|---|
| `BETTER_AUTH_SECRET` | `.dev.vars` | `openssl rand -base64 32 \| npx wrangler secret put BETTER_AUTH_SECRET` (with `--env staging`, or `--env=""` for production) |
| `CONFIRMATION_SECRET` | `.dev.vars` | the same way, another value |
| `STRIPE_SECRET_KEY` | `.dev.vars`: your Stripe **test** key, pasted by you | `npx wrangler secret put STRIPE_SECRET_KEY` (the same test key for both: one Stripe sandbox) |
| `STRIPE_WEBHOOK_SECRET` | `.dev.vars`: any long random value, for the local checks' own events | `npx wrangler secret put STRIPE_WEBHOOK_SECRET`: the signing secret Stripe shows for **that environment's** webhook endpoint |

The database password is in no secret: Hyperdrive holds it. The two Stripe prices and the customer portal's settings are settings, not secrets: `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM` and `STRIPE_PORTAL_CONFIGURATION` in `wrangler.jsonc`, written for both environments by `npm run stripe:setup`.

CI holds none of these four. It holds a Cloudflare API token and the test people's sign-in, as secrets of the two GitHub environments (see the top of `.github/workflows/step-21-ci.yml`). Staging's test people are needed for its checks. Production's one test person is optional: with it, the check after a release also signs in and reads, which is the only check there that reaches the database.

## Stripe

Test mode only: the server refuses a live key. In Stripe's dashboard (test mode), **Developers**, **Webhooks**, two endpoints, one for each server: `https://learn-mcp-step-21-staging.<subdomain>.workers.dev/stripe/webhook` and `https://learn-mcp-step-21.<subdomain>.workers.dev/stripe/webhook`, each sending `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. Each endpoint's signing secret is that environment's `STRIPE_WEBHOOK_SECRET`.

Both endpoints get every event of the sandbox. That is safe: a server acts only on a Checkout Session it recorded itself, for the company it recorded it for, and answers any other event without changing anything. A real launch would give production a Stripe account of its own, in live mode.

Nothing else is set up at Stripe by hand: `npm run stripe:setup` makes the prices (lookup keys `stockroom_inventory_pro_monthly` and `stockroom_inventory_team_monthly`) and the customer portal's settings, and every Checkout Session is made by the server for one company.

## How a change reaches customers

1. **Dev.** Build it, run `npm test`.
2. **Push.** CI runs the architecture check, the type check, both bundles, the cross-tenant suite, every other test and the screens' tests, on every push.
3. **Staging, automatically,** on a push to `main` that passed: the sign-in database's migrations, the deploy, then the checks against staging: it answers, two companies stay apart, changes that arrive together are counted and written exactly, and the model still picks the right tools (the eval, which blocks the release below 25 of 27).
4. **Production, after approval.** GitHub asks the reviewer of the `step-21-production` environment. The same commit is deployed, and the smoke check runs against production: it answers, it asks for a token, and, with a test person there, a signed-in read reaches the database.
5. **Watch.** The logs and traces of [OBSERVABILITY.md](OBSERVABILITY.md), with a rollback ready.

A migration of the Neon database is not CI's: CI holds no database owner's password. It is applied by hand, to `step-21-dev` first, to `step-21-staging` before the push, and to `step-21` before approving production (see [RELEASES.md](RELEASES.md)).

## What the Free plans allow

Everything here runs on free plans. In the Cloudflare account, the two environments use 2 of its 10 D1 databases and 2 of its 10 Hyperdrive configurations (with the sales server of an earlier step beside them: 3 and 4 of 10). On Neon, the project `learn-mcp-4` holds four of its 10 branches: `main` (empty), `step-21`, `step-21-staging` and `step-21-dev`. What a paying customer needs beyond that is in the price, in `NOTES.md`.
