# Releases: how a change goes out, and how it is undone (step 19)

The environment is in [PRODUCTION.md](PRODUCTION.md); what changed in each release, in [CHANGELOG.md](CHANGELOG.md). In short: CI tests every push, a person releases from a commit CI passed, the live checks run right after, and production can be put back in one command.

Step 18 checked every release on staging first. Step 19 dropped staging and step 20 keeps it that way (see PRODUCTION.md), so the live checks run on production itself, in companies made for them, right after the release; a release that could go wrong in ways tests do not show goes out to a share of the traffic first.

## The release checklist

Before the release:

- [ ] **The number.** Raise `RELEASE` in `src/release.ts` and `version` in `package.json` (a test checks they agree), and write the release in `CHANGELOG.md`: what a client would notice, any database migration, and any change to a tool's name, description, inputs or screen.
- [ ] **A database migration, if there is one,** works with the code before it as well as after it: add, do not rename or remove, in the same release (remove in a later one). A rollback puts back the code, never the data, so the old code must still work with the new tables. Apply it to `step-20-dev` first, and to `step-20` just before the release.
- [ ] **CI passed** for the commit: the architecture check, types, the bundle, the cross-tenant suite, every other test, retrieval.
- [ ] **The previous version's id is written down,** so a rollback does not depend on remembering it: `npx wrangler deployments list`.
- [ ] **Stripe, if the release touches billing** (step 20): the prices in `wrangler.jsonc` are the test-mode prices `npm run stripe:setup` made, the webhook endpoint in Stripe's dashboard (test mode) still points at this server with its five events, and a new event type the code acts on is added there.

The release:

- [ ] **From the commit CI passed,** with nothing else changed (`git status` clean, `git log -1` that commit): `npm run auth:remote`, then `npm run deploy`, or a gradual release (below). A deploy from your computer sends what is on your computer, so it must be that commit.
- [ ] **Right after, the live checks,** in the eval and rival companies (made once with `npm run evals:user -- --env=production`, and again with `--rival`):
  - `node scripts/smoke.ts --env=production`: it answers, and asks for a token;
  - `npm run check:isolation -- --env=production`: two companies stay apart;
  - `npm run evals -- --env=production --via=claude-code`: at or above its floor, and never a confirmation the model sent by itself. The eval company is on Team (`npm run plan -- set <company id> team`, step 20): one run of both sets uses about a Free company's whole month.

  If one fails, **roll back first** (below) and look for the cause after.
- [ ] **A look in the chat apps.** The parts of [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md) that the release touches, in Claude and ChatGPT.
- [ ] **Write the new version's id and the date** in `CHANGELOG.md`.

After the release, for 15 to 30 minutes:

- [ ] **Watch** (below). If something is wrong, **roll back first** and look for the cause after.

## Versions

Every deploy makes a new version of the Worker, with an id, and Cloudflare keeps the last 100 versions. `npx wrangler deployments list` shows the 10 most recent deployments, and `npx wrangler deployments status` says which version is answering now. A deploy can carry a note: `npx wrangler deploy --message "19.1.0: ..."`.

## A gradual release

For a change that could go wrong in ways tests do not show (a reworded tool description, a new screen), production can take it a share of the traffic at a time, instead of all at once:

1. Upload the new version without sending it any traffic: `npx wrangler versions upload --message "19.1.0"`. It prints the new version's id.
2. Send it 10% of requests: `npx wrangler versions deploy <new-id>@10% <current-id>@90% --message "19.1.0 at 10%" -y`.
3. Watch for 15 to 30 minutes (below), the new version's lines beside the old one's.
4. Then all of it: `npx wrangler versions deploy <new-id>@100% --message "19.1.0" -y`. Or none of it: `npx wrangler versions deploy <current-id>@100% -y`.

Two things to know about this server:

- **Its Durable Object** (drafts and counts): only one version of each Durable Object runs at a time, so during a gradual release each person's draft object runs one version or the other throughout. But a request handled by the new version of the Worker may call an object still on the old one, and the other way round; and a queue message sent by one version may be handled by the other. So a release that changes what `UserState` stores or how it is called, or what a queue message holds, must work both ways, or go out with a plain `npm run deploy`.
- **A release that adds, renames or deletes a Durable Object class** cannot go out gradually: it needs `npm run deploy`, which applies the migration. That is why the class is declared under `migrations` (see `wrangler.jsonc`): with `exports`, Cloudflare allows no gradual release at all.

## A rollback

`npx wrangler rollback <previous-id> --message "why"` puts production back on a version it ran before, at once, for all traffic, after asking you to confirm (`-y` answers for you). Without an id, Wrangler picks the version that ran before the current one. Step 18 practised it on staging.

A version holds its own variables, and perhaps its own secret values: Wrangler warns when secrets changed after the version you go back to. So after a rollback past a rotated secret (say, a `CONFIRMATION_SECRET` replaced because it leaked), set that secret again (`npx wrangler secret put ...`).

What a rollback does **not** put back: anything outside the code. The sign-in database and Neon keep their migrations and data, the cache its entries, the queues their messages, the Workflow its runs, and each Durable Object its storage. So migrations must work with the code before them (above). And a rollback cannot go back past a version that added, renamed or deleted a Durable Object class.

## What to watch after a release

Where each is, and what it means, is in [OBSERVABILITY.md](OBSERVABILITY.md). Count in Workers Logs, not in `npx wrangler tail`: a tail is for watching live, and in a burst of several calls a second it showed only some of them, without saying so (seen on staging, step 18).

- **Failed calls:** Workers Logs, `event = tool_call` with `outcome = failed`, compared with the hour before. Their `kind` and `code` say what failed.
- **The model and the descriptions:** `kind = InvalidArguments` or `UnknownTool` by tool. A jump after a reworded description means the model no longer understands it.
- **The server's own faults:** any `tool_answer_refused`, `request_failed` or `mcp_handler_failed` line.
- **Speed:** the 95th percentile of `ms` by tool, and the `postgres connect` and `postgres transaction` spans in Traces.
- **Limits:** the Worker's metrics for errors and CPU time (an `exceededCpu` outcome is the Free plan's 10 ms limit).
- **Background work:** the dead-letter queues' backlog, and errored Workflow runs.

## CI

`.github/workflows/step-21-ci.yml` runs the architecture check, the type check, the bundle, the cross-tenant suite, every other test, the screens' tests and the retrieval question set on every push that touches this step. It deploys nothing and needs no secrets: releases are by hand (above).
