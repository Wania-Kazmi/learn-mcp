# Releases: how a change goes out, and how it is undone

The two environments are in [PRODUCTION.md](PRODUCTION.md); what changed in each release, in [CHANGELOG.md](CHANGELOG.md). In short: CI tests every push, deploys `main` to staging and checks it there, a person approves, CI deploys the same commit to production, and either server can be put back in one command.

## The release checklist

Before the push to `main`:

- [ ] **The number.** Raise `RELEASE` in `src/release.ts` and `version` in `package.json` (a test checks they agree), and write the release in `CHANGELOG.md`: what a client would notice, any database migration, and any change to a tool's name, description, inputs or screen.
- [ ] **A database migration, if there is one,** works with the code before it as well as after it: add, do not rename or remove, in the same release (remove in a later one). A rollback puts back the code, never the data, so the old code must still work with the new tables. Apply it by hand, with that branch's owner address as `MIGRATION_DATABASE_URL`: to `step-21-dev` first, then to `step-21-staging` (`npm run db:migrate`, then `npm run db:check-roles`). CI does not migrate Neon: it holds no database owner's password.
- [ ] **Email, if the release touches the low-stock email:** each environment's `send_email` binding is there, `ALERT_EMAIL_FROM` is an address on a domain that is onboarded under **Email Service**, **Email Sending** in the Cloudflare dashboard (or empty, and then nothing is sent), and, on the Free plan, the addresses that should get mail are verified there under **Destination addresses**.
- [ ] **Stripe, if the release touches billing:** the prices in `wrangler.jsonc` are the test-mode prices `npm run stripe:setup` made, both webhook endpoints still point at their servers with their five events, and a new event type the code acts on is added to both.
- [ ] **The previous version's id of each server is written down,** so a rollback does not depend on remembering it: `npx wrangler deployments list --env staging` and `npx wrangler deployments list --env=""`.

The push, and staging (CI, `.github/workflows/step-21-ci.yml`):

- [ ] **The tests pass:** the architecture check, types, both bundles, the cross-tenant suite, every other test, the screens' tests.
- [ ] **Staging is deployed and checked,** by the same run:
  - `node scripts/smoke.ts --env=staging`: it answers, it asks for a token, and, signed in as the test person, it reads the plan and a row of stock, which reaches the database and a Durable Object;
  - `npm run check:isolation -- --env=staging`: two companies stay apart;
  - `npm run check:burst -- --env=staging`: of 24 changes that arrive together, exactly 20 pass the limit, and each one written is written once;
  - `npm run evals -- --env=staging`: at least 25 of 27, and never a confirmation the model sent by itself.

  If one fails, the run stops there and production is not offered. Fix it, or roll staging back (below).
- [ ] **A look in the chat apps,** when the release changes a tool's words or a screen: the parts of [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md) that it touches, against staging, in Claude and ChatGPT.

Production:

- [ ] **The migration, if there is one, on `step-21`,** by hand, as above, before approving.
- [ ] **Approve** the waiting deployment in GitHub (the run's page, **Review deployments**). CI then migrates production's sign-in database, deploys the same commit, and checks that production answers. With a test person on production (below), that check also signs in and reads, so a migration that was forgotten on `step-21` fails the release there, not at a customer.
- [ ] **Write the new version's id and the date** in `CHANGELOG.md`.
- [ ] **Watch** for 15 to 30 minutes (below). If something is wrong, **roll back first** and look for the cause after.

### Releasing by hand

Before the GitHub environments and their secrets exist, or when GitHub is down, the same steps by hand, from the commit CI's tests passed, with nothing else changed (`git status` clean):

```bash
npm run auth:remote:staging && npm run deploy:staging
node scripts/smoke.ts --env=staging && npm run check:isolation -- --env=staging && npm run check:burst -- --env=staging
npm run evals -- --env=staging --via=claude-code
npm run auth:remote && npm run deploy
node scripts/smoke.ts --env=production
```

A deploy from your computer sends what is on your computer, so it must be that commit.

## The test people, and their companies

Each environment has two people made for the checks, each a manager of a company of their own, both holding the sample distributor: `npm run evals:user -- --env=staging`, then again with `--rival`, then the seed command each prints (with that environment's branch as `MIGRATION_DATABASE_URL`). Their sign-in goes into `.dev.vars` on your computer and, for CI, into the secrets of the GitHub environment `step-21-staging`.

- **Put the eval company on Team and the rival's on Pro** (`npm run plan -- set <company id> team`, and `pro`): every push to `main` runs the checks, and a few runs use up Free's 300 units. The cross-company check and the burst check together spent 55 of the rival's units in one run on staging (2026-12-04), so Free's 300 would last five runs, and a company with none left is refused its reads, which would fail the checks. The rival is on Pro, not Team, so that its plan still offers an upgrade: the cross-company check looks at that link.
- **Put its sample back when you want it tidy** (`npm run db:seed -- <company id> --sample distributor --reset <the same company id>`): every run records movements and orders, which stay. The eval does not need it: before the cases that would find an earlier run's traces, the runner puts the company right itself (see `TESTING.md`).
- **Production may have one test person,** made the same way with `--env=production`, whose sign-in goes into the secrets of `step-21-production`. It is used only to read, by the smoke check after a release. Without one, that check says so, and reaches neither the database nor a Durable Object.
- The checks that write (`check:isolation`, `check:burst`, `evals`) require `--env`, so none writes into production unasked.

## Versions

Every deploy makes a new version of the Worker, with an id, and Cloudflare keeps the last 100 versions. `npx wrangler deployments list --env staging` (or `--env=""`) shows the 10 most recent deployments, and `npx wrangler deployments status` says which version is answering now.

## A gradual release

For a change that could go wrong in ways tests do not show (a reworded tool description, a new screen), production can take it a share of the traffic at a time, instead of all at once:

1. Upload the new version without sending it any traffic: `npx wrangler versions upload --env="" --message "1.1.0"`. It prints the new version's id.
2. Send it 10% of requests: `npx wrangler versions deploy <new-id>@10% <current-id>@90% --env="" --message "1.1.0 at 10%" -y`.
3. Watch for 15 to 30 minutes (below), the new version's lines beside the old one's.
4. Then all of it: `npx wrangler versions deploy <new-id>@100% --env="" --message "1.1.0" -y`. Or none of it: `npx wrangler versions deploy <current-id>@100% --env="" -y`.

Two things to know about this server:

- **Its Durable Object** (drafts, counts, plan units): only one version of each Durable Object runs at a time, so a request handled by the new version of the Worker may call an object still on the old one, and the other way round. A release that changes what `UserState` stores or how it is called must work both ways, or go out all at once.
- **A release that adds, renames or deletes a Durable Object class** cannot go out gradually: it needs a plain deploy, which applies the migration. That is why the class is declared under `migrations` in `wrangler.jsonc`.

## A rollback

`npx wrangler rollback <previous-id> --env="" --message "why"` puts production back on a version it ran before, at once, for all traffic, after asking you to confirm (`-y` answers for you). `--env staging` does the same for staging. Without an id, Wrangler picks the version that ran before the current one.

A version holds its own variables, and perhaps its own secret values: Wrangler warns when secrets changed after the version you go back to. So after a rollback past a rotated secret, set that secret again.

What a rollback does **not** put back: anything outside the code. The sign-in database and Neon keep their migrations and data, and each Durable Object its storage. So migrations must work with the code before them (above). And a rollback cannot go back past a version that added, renamed or deleted a Durable Object class.

## What to watch after a release

Where each is, and what it means, is in [OBSERVABILITY.md](OBSERVABILITY.md). Count in Workers Logs, not in `npx wrangler tail`: a tail is for watching live, and in a burst of calls it can show only some of them.

- **Failed calls:** `event = tool_call` with `outcome = failed`, compared with the hour before. Their `kind` and `code` say what failed. `57014` in a burst means changes waited too long for their company's lock.
- **The model and the descriptions:** `kind = InvalidArguments` or `UnknownTool` by tool. A jump after a reworded description means the model no longer understands it.
- **The server's own faults:** any `tool_answer_refused`, `request_failed` or `mcp_handler_failed` line.
- **Speed:** the 95th percentile of `ms` by tool, and the `postgres connect` and `postgres transaction` spans in Traces.
- **Limits:** the Worker's metrics for errors and CPU time (an `exceededCpu` outcome is the Free plan's 10 ms limit).
- **Payments:** `stripe_event` lines with an outcome other than `applied`, `duplicate`, `older` or `not-ours`.
- **Emails:** `alert_email` lines with an `outcome` other than `sent`, by their `why`, and the email service's own Activity log in the Cloudflare dashboard for bounces.

## CI/CD

`.github/workflows/step-21-ci.yml` has three jobs: the tests (every push), staging (pushes to `main`), and production (after approval). The two deploy jobs run only while the repository variable `STEP_21_DEPLOYS` is `on`, so the file can be in the repo before the GitHub environments and their secrets exist, and a push then only runs the tests. Its top comment lists what to set up, once: the two environments, their secrets, the reviewers of `step-21-production`, and the variable.
