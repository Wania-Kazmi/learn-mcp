# Releases: how a change goes out, and how it is undone (step 18)

The environments are in [PRODUCTION.md](PRODUCTION.md); what changed in each release, in [CHANGELOG.md](CHANGELOG.md). In short: every change goes through staging, a person approves it, and production can be put back in one command.

## The release checklist

Before the release:

- [ ] **The number.** Raise `RELEASE` in `src/release.ts` and `version` in `package.json` (a test checks they agree), and write the release in `CHANGELOG.md`: what a client would notice, any database migration, and any change to a tool's name, description, inputs or screen.
- [ ] **A database migration, if there is one,** works with the code before it as well as after it: add, do not rename or remove, in the same release (remove in a later one). A rollback puts back the code, never the data, so the old code must still work with the new tables. Apply it to `step-18-staging` first, and to `step-18` just before production.
- [ ] **CI passed** for the commit: types, both bundles, the cross-tenant suite, every other test, retrieval.
- [ ] **Staging passed**, deployed by CI from `main`: the live cross-company check, and the tool-selection eval at or above its floor (`mustPass` in `evals/tool-selection.json`; CI keeps the results as an artifact).
- [ ] **A look in the chat apps.** The parts of [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md) that the release touches, on staging, in Claude and ChatGPT.
- [ ] **The previous version's id is written down,** so a rollback does not depend on remembering it: `npx wrangler deployments list --env=""`.

The release:

- [ ] **Approve** the production job in GitHub (**Actions**, the run, **Review deployments**). CI then migrates production's sign-in database and deploys the same commit that passed staging.
- [ ] **Or, by hand** (a gradual release, below, is always by hand): from the commit that passed staging, with nothing else changed (`git status` clean, `git log -1` that commit), run `npm run auth:remote` first, then `npm run deploy` or the gradual release. A deploy from your computer sends what is on your computer, not what CI tested.
- [ ] **Write the new version's id and the date** in `CHANGELOG.md`.

After the release, for 15 to 30 minutes:

- [ ] **Watch** (below). If something is wrong, **roll back first** and look for the cause after.

## Versions

Every deploy makes a new version of the Worker, with an id, and Cloudflare keeps the last 100 versions. `npx wrangler deployments list --env=""` shows production's 10 most recent deployments (`--env staging` for staging's), and `npx wrangler deployments status --env=""` says which version is answering now. A deploy can carry a note: `npx wrangler deploy --env="" --message "18.1.0: ..."`.

## A gradual release

For a change that could go wrong in ways tests do not show (a reworded tool description, a new screen), production can take it a share of the traffic at a time, instead of CI's all-at-once deploy:

1. Upload the new version without sending it any traffic: `npx wrangler versions upload --env="" --message "18.1.0"`. It prints the new version's id.
2. Send it 10% of requests: `npx wrangler versions deploy <new-id>@10% <current-id>@90% --env="" --message "18.1.0 at 10%" -y`.
3. Watch for 15 to 30 minutes (below), the new version's lines beside the old one's.
4. Then all of it: `npx wrangler versions deploy <new-id>@100% --env="" --message "18.1.0" -y`. Or none of it: `npx wrangler versions deploy <current-id>@100% --env="" -y`.

Two things to know about this server:

- **Its Durable Object** (drafts and counts): only one version of each Durable Object runs at a time, so during a gradual release each person's draft object runs one version or the other throughout. But a request handled by the new version of the Worker may call an object still on the old one, and the other way round; and a queue message sent by one version may be handled by the other. So a release that changes what `UserState` stores or how it is called, or what a queue message holds, must work both ways, or go out with a plain `npm run deploy`.
- **A release that adds, renames or deletes a Durable Object class** cannot go out gradually: it needs `npm run deploy`, which applies the migration. That is why the class is declared under `migrations` (see `wrangler.jsonc`): with `exports`, Cloudflare allows no gradual release at all.

## A rollback

`npx wrangler rollback <previous-id> --env="" --message "why"` puts production back on a version it ran before, at once, for all traffic, after asking you to confirm. Without an id, Wrangler picks the version that ran before the current one. Staging is the same with `--env staging`.

A version holds its own variables, and perhaps its own secret values: Wrangler warns when secrets changed after the version you go back to. So after a rollback past a rotated secret (say, a `CONFIRMATION_SECRET` replaced because it leaked), set that secret again (`npx wrangler secret put ... --env=""`).

What a rollback does **not** put back: anything outside the code. The sign-in database and Neon keep their migrations and data, the cache its entries, the queues their messages, the Workflow its runs, and each Durable Object its storage. So migrations must work with the code before them (above). And a rollback cannot go back past a version that added, renamed or deleted a Durable Object class.

## What to watch after a release

Where each is, and what it means, is in [OBSERVABILITY.md](OBSERVABILITY.md). Count in Workers Logs, not in `npx wrangler tail`: a tail is for watching live, and in a burst of several calls a second it showed only some of them, without saying so (seen on staging, step 18).

- **Failed calls:** Workers Logs, `event = tool_call` with `outcome = failed`, compared with the hour before. Their `kind` and `code` say what failed.
- **The model and the descriptions:** `kind = InvalidArguments` or `UnknownTool` by tool. A jump after a reworded description means the model no longer understands it.
- **The server's own faults:** any `tool_answer_refused`, `request_failed` or `mcp_handler_failed` line.
- **Speed:** the 95th percentile of `ms` by tool, and the `postgres connect` and `postgres transaction` spans in Traces.
- **Limits:** the Worker's metrics for errors and CPU time (an `exceededCpu` outcome is the Free plan's 10 ms limit).
- **Background work:** the dead-letter queues' backlog, and errored Workflow runs.

## CI's secrets

What `.github/workflows/step-18-ci.yml` needs from GitHub, and never from a file in the repository. Make both environments, with these settings, **before** the workflow is first pushed: GitHub makes an environment that a workflow names but that does not exist yet, with no protection.

| Where | Secret | What it is |
|---|---|---|
| Environments `staging` and `production` | `CLOUDFLARE_API_TOKEN` | A Cloudflare API token that may deploy Workers and migrate D1 (the "Edit Cloudflare Workers" template, plus D1, Queues and Workflows edit rights). An **environment** secret, not a repository one: then only a job of that environment, from `main`, and for production after approval, ever gets it |
| Environments `staging` and `production` | `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account's id |
| Environment `staging` | `EVAL_EMAIL`, `EVAL_PASSWORD`, `EVAL_CLIENT_ID` | The eval user on staging (`npm run evals:user -- --env=staging`) |
| Environment `staging` | `RIVAL_EMAIL`, `RIVAL_PASSWORD` | The second company's admin on staging (`npm run evals:user -- --env=staging --rival`) |
| Environment `staging` | `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` | What the eval runs with: a Claude plan (`claude setup-token`) or the Claude API (with credits) |
| Environments `staging` and `production` | (a setting) | **Deployment branches**: `main` only |
| Environment `production` | (a setting) | **Required reviewers**: the person who approves each release |
