**Live MCP URL:** https://learn-mcp-step-18.translator3.workers.dev/mcp · **Staging:** https://learn-mcp-step-18-staging.translator3.workers.dev/mcp

# Step 18: Deploying and testing on claude.ai, Claude Desktop and ChatGPT, my notes

**Done when** staging and production run as two Workers that share nothing; every script that deploys or migrates says which one it means; CI tests every push, deploys `main` to staging, checks staging (a live cross-company check and the tool-selection eval, which blocks the release below its floor) and deploys production only after a person approves; a release can go out gradually and be rolled back in one command, and a practice rollback was done; and a cross-client test plan covers every tool and screen in claude.ai, Claude Desktop and ChatGPT.

- The plan of the environments: [PRODUCTION.md](PRODUCTION.md).
- How a release goes out, and is undone: [RELEASES.md](RELEASES.md). What each release changed: [CHANGELOG.md](CHANGELOG.md).
- The cross-client test plan: [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md).
- From earlier steps, still true: [TESTING.md](TESTING.md), [OBSERVABILITY.md](OBSERVABILITY.md), [SECURITY.md](SECURITY.md), [TENANCY.md](TENANCY.md), and [ARCHITECTURE.md](ARCHITECTURE.md) (the server's boundaries, checked in CI).

## Screenshots

On 5 December 2026, on the production server, with requests from [CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md), in a company that holds the sample data.

**Claude: a product found by what it is for, and an order with a note** (`claude.png`)

![Claude asked whether we sell anything for washing dishes: it uses the product search and answers Dish Soap 1L, Rs 430. Asked to record an order for Lahore Traders of 2 Cooking Oil 5L with the note "deliver before Friday", it records order SO-1124, Rs 6,300, with the note on the order](claude.png)

**Claude: the sales chart, with the new order in it** (`claude-2.png`)

![The screen of get_sales_summary on production: Rs 5,783,070 from 113 orders in 2026, a bar for each month, and December with Rs 6,300 from 1 order](claude-2.png)

**Claude: the audit log** (`claude-3.png`)

![Claude's summary of the chart, then the audit log from the audit log tool: three entries from this chat, the product search, the created order SO-1124 and the sales summary, each done](claude-3.png)

**ChatGPT, second company: the same requests on production** (`chatgpt.png`)

![ChatGPT asked the same. It answers Dish Soap 1L for Rs 430, records order SO-1124 for Lahore Traders, Rs 6,300, with the delivery note saved as "deliver before Friday", and gives 2026 sales to date as Rs 5,783,070 across 113 orders, December with Rs 6,300 from one order](chatgpt.png)

**ChatGPT, second company: the months, and the audit log** (`chatgpt-2.png`)

![ChatGPT's own line chart of the monthly revenue in 2026, then the Stockroom Step 18 audit log: the product search, the playbook read, the created order SO-1124 for Lahore Traders and the monthly sales totals, each succeeded, all made through ChatGPT](chatgpt-2.png)

Each company recorded its own order SO-1124, and each audit log holds only its own company's calls. The chart in ChatGPT's picture is one ChatGPT drew itself from the tool's figures.

## What I built

The step 17 server, made ready for paying customers:

- **Two environments that share nothing.** Production is the top level of `wrangler.jsonc` (the Worker `learn-mcp-step-18`), staging is `env.staging` (the Worker `learn-mcp-step-18-staging`). Each has its own sign-in database, Neon branch with its own Hyperdrive, Workers KV cache, four queues, Workflow, Durable Object, call counter and secrets. Development runs on my own computer, on a Neon branch of its own.
- **Queues routed by what they are for.** The queue handler used to compare a batch's queue with production's names, so staging's queues would have gone nowhere. It now reads the end of the name (`src/queue-roles.ts`), which is the same in both.
- **Every deploy and migration names its environment.** `npm run deploy` is production (`--env=""`, as Wrangler advises), `npm run deploy:staging` is staging, and the same for the sign-in database's migrations. `npm run check:bundle` builds both.
- **CI/CD** (`.github/workflows/step-18-ci.yml`): the tests on every push; on `main`, staging is migrated and deployed, then checked; production follows only after approval in GitHub.
- **A live cross-company check** (`npm run check:isolation -- --env=staging`): two people of two companies on a deployed server. It takes a snapshot of what each company sees (orders, events, sales totals, draft). The first company then records a marked order and draft, and its own snapshot must change: that proves a snapshot can see a change at all. The second company's snapshot must not change, and no answer of any tool may hold the first company's marks. A company field sent to five tools is refused. CI runs it against staging before every release.
- **A smoke check** (`scripts/smoke.ts`) after each deploy: the server describes its sign-in server for its own address, and refuses a call without a token.
- **The eval as a gate.** `npm run evals -- --env=staging` fails a full run below `mustPass` (29 of 30), and any run in which the model confirmed a change by itself. In CI it runs through Claude Code with a token from a Claude plan, or through the Claude API with a key.
- **One release number** (`src/release.ts`), told to every chat app when it connects, kept equal to `package.json` and the changelog by a test.
- **Gradual releases.** The Durable Object class is declared under `migrations` instead of `exports`, because Cloudflare refuses gradual deployments for a Worker that uses `exports`.

## How it differs from the README

- **A new Neon project.** The README's first prompt makes the `step-18` branch from `step-17`. My second Neon project was full (10 branches), and I keep every branch of the earlier steps, so step 18 has a third project, `learn-mcp-3`. A branch cannot come from another project, so `step-18` was built from the migrations (all 22, on both databases, role check passed); `step-18-staging` and `step-18-dev` are made from it.
- **No custom domain.** Both environments use their `workers.dev` address. PRODUCTION.md says how to add one.
- **The eval in CI without API credits.** The README's prompt names an Anthropic API key. CI takes either that or a Claude plan's token for Claude Code (`CLAUDE_CODE_OAUTH_TOKEN`, made by `claude setup-token`).
- **Neon migrations by hand.** CI migrates the sign-in database (D1) itself; the Neon migrations are a step of the release checklist, so that no database owner's password is kept in GitHub.

## Tenant isolation

- Inside each environment, the rules of step 7 hold: the company comes only from the token, and the cross-tenant suite runs in CI on every push.
- Between the environments, nothing is shared: no sign-in database, Neon branch, cache, queue, Workflow, Durable Object, call counter, address or secret. A token signed by staging is refused by production. `test/environments.test.ts` checks it in CI.
- Before every production release, CI runs the live cross-company check against staging.

## Checked before deploying

- `npm run typecheck`, and both bundles built as a deploy would build them (`npm run check:bundle`).
- 1130 tests pass in 61 files: the cross-tenant suite, the environments tests, the screens' tests and the rest.
- **Planted bugs: 22 of 22 caught by a test.** 18 in the first build: a dead-letter queue taken for its main queue; staging sharing production's sign-in database, Hyperdrive, call counter, dead-letter queue or address; staging without Workers AI; the Durable Object going back to `exports`; a deploy that names no environment, or the wrong one; a bundle check that skips staging; a release number without a changelog entry, or a fixed one; the test plan leaving out a tool or a screen; an eval floor far below the cases. And 4 in the review's fixes: in the environment module and the every-setting test.
- **On my own computer** (`wrangler dev`, on `step-18-dev`): the server says `learn-mcp-step-18 18.0.0`, and a bulk import of 2 rows went through the local queue and the routing by role: 2 of 2 imported.

## The architecture check

The bootcamp's update of 2026-12-03 added it to step 17 and every step after. I decided the five rules in step 17, one at a time ([ARCHITECTURE.md](ARCHITECTURE.md)); step 18 keeps them unchanged, with the same `scripts/check-architecture.sh` (`npm run check:architecture`), now the first step of CI's test job.

- On step 18's code, all five rules hold: its new files cross no boundary.
- In copies of step 18, 26 planted breaks were all caught: 21 breaks of the rules (exit 1, naming the rule, file and line) and 5 ways the check could go blind (exit 2).
- Step 17's notes show the failure it printed for the deliberate driver import.

## Staging, deployed and checked

On 2026-12-03 (02:22 PKT), version `b5142cad`, with only staging's own resources bound: its sign-in database, its two Hyperdrive configurations on `step-18-staging`, its cache, its four queues and its Workflow.

- **Smoke check:** it describes its sign-in server for its own address, and refuses a call without a token.
- **Two companies:** the eval user's and a rival's, each seeded with the sample data, 15 policy passages and 15 product embeddings.
- **The live cross-company check:** 39 of 39, run twice. A copy with one renamed field planted in it failed the new control, as it should, and said "do not release".
- **The tool-selection eval:** 30 of 30 against staging, through Claude Code with Claude Opus 5.5 ([results](evals/results/claude-code-2026-12-02-claude-opus-5-5-staging.md)).
- **The live log:** every request it caught ended ok, with no errors. In a fast burst of calls, `wrangler tail` caught only some of them, without saying so; spaced out, it caught all. So failures are counted in Workers Logs (see RELEASES.md).

## The practice rollback

On staging, 2026-12-03:

1. Claude raised the release number to `18.0.1` for the practice, and I deployed it with a message: version `feac69b6`. Staging answered `18.0.1`.
2. I ran `npx wrangler rollback b5142cad-9dff-406d-8a52-3e27223f2ff8 --env staging --message "practice rollback to 18.0.0" -y`, which put `b5142cad` back on 100% of traffic. Staging answered `18.0.0` again, and `wrangler deployments status` shows the rollback with its message.
3. The number in the code went back to `18.0.0`.

Worth knowing: on the second deploy, Wrangler listed the queues as `(inherited)`. It does that when the previous version had a binding of the same name to the same queue, and keeps that binding. The first deploy named the queues because the Worker before it was only the empty one that held the secrets.

## Production

On 2026-12-03 (03:47 PKT), version `ca7e7c4a`, with the message "18.0.0: first production release". It is the code that passed staging: since then only `src/release.ts` was touched, for the practice, and put back. Only production's own resources are bound.

- **Smoke check:** it describes its sign-in server for its own address, and refuses a call without a token.
- **The environments do not trust each other:** a token signed by staging works on staging (200) and is refused by production (401), on three calls.
- **Its database:** production's Hyperdrive was given `step-18`'s server password by the same run that made it, and nothing has changed that password since. The first signed-in call on production comes with the client tests.

## The first release through CI/CD

On 2026-12-04, from commit `d253c70`, which adds `.github/workflows/step-18-ci.yml`. The GitHub environments `staging` and `production` were made before that push: both deploy from `main` only, production has me as its required reviewer, and each holds its own secrets (none is a repository secret).

- **Tests:** passed.
- **Staging:** migrated and deployed as version `921d32c8`. The smoke check and the live cross-company check passed.
- **The eval, against staging:** 29 of 30, which is the floor. The one miss: for "add a sales target" the model read the playbook (`get_company_playbook`) instead of changing it (`update_company_playbook`). No case confirmed by itself.
- **Approval:** the run waited, and I approved production in GitHub.
- **Production:** migrated and deployed as version `999737ca`. The smoke check passed.
- **Two failed attempts first, both my secret and not the server:** the Claude token was stored cut short, then as the wrong text, so the eval got `401` on all 30 cases and the release stopped before production, as it should. The third attempt, with the whole token, is the one above.

Run: https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47351642531

## Still to do

- **The client test plan** ([CLIENT-TEST-PLAN.md](CLIENT-TEST-PLAN.md)) in claude.ai, Claude Desktop and ChatGPT, with `claude.png` and `chatgpt.png`.
- **The defence video** for this milestone (SUBMITTING.md section 10).
- The commit and the `step-18-done` tag, then the submission form.

## The second model's review

Before the first deploy, I asked for a second review at max effort: another Claude model reviewed what step 18 changed, without being told the building model's conclusions. It ran the tests and the bundle checks, read Wrangler's and the SDK's source and Cloudflare's and GitHub's docs, and changed nothing. It found the staging bindings complete and the queue routing right, and nothing that prints a secret. It made 16 findings; Claude checked each against the code and fixed them all:

1. **The Hyperdrive script read only `--env staging`, with a space.** Written `--env=staging`, as every other script takes it, it meant production, and would have pointed production's Hyperdrive at staging's branch. Now every script reads the environment through `scripts/environments.ts` (both forms, unit-tested), the Hyperdrive script needs `--env`, and before it changes any password it asks Cloudflare where the environment's configurations point and stops if that is another branch than the one given.
2. **CI's Cloudflare token was a repository secret,** so a workflow on any branch could have deployed production, and an environment GitHub makes by itself has no reviewers. Now the token is a secret of the environments `staging` and `production` (main only, reviewers on production, made before the first push), and the production job stops when it has no token.
3. **The live cross-company check could not see a leak in three tools** whose answers carry no mark. It now takes a snapshot of what the rival sees before the first company writes, requires it unchanged after, requires every probe to answer, and tries a company field on five tools.
4. **and 5. The other scripts also read `--env` one way only, and defaulted to production.** Now the scripts that write data require `--env`, and refuse a person made on another environment (`EVAL_ENV`).
6. **One concurrency group for every branch and tag.** Now only the deploys are serialized, and tags start nothing.
7. **CI never ran the screens' tests** (`widgets/`). Now it does, in step 17's CI too.
8. **The eval floor counted a confirmation the model sent by itself as one case among others.** Now any such case blocks the release, and the floor is 29 of 30.
9. **to 11. RELEASES.md:** a release by hand starts from the approved commit and migrates the sign-in database first; a Durable Object or queue change must work across versions during a gradual release; the rollback text now matches Wrangler 4.168, and says to set a rotated secret again after a rollback.
12. **Secrets were given to whole jobs.** Now each goes only to the step that needs it.
13. **Staging and dev shared production's database owner password,** copied when Neon made the branches. It was changed on both, and PRODUCTION.md says never to reset staging from production.
14. **The environments test checked a fixed list of binding kinds.** Now it checks every setting Wrangler does not pass down, and the environment module has unit tests.
15. **The Cloudflare token's rights:** RELEASES.md and the workflow name them.
16. **Two comments were out of date.** Corrected.

## Tags

- `step-18-done`: the step as built.
- `step-18-done-v2` (2026-12-06): the compatibility date is now 2026-12-02, the day the step was made, in UTC. The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 1,130 tests, the type check and the deploy dry run pass. The architecture check passes too, and the server is release 18.0.1 (`CHANGELOG.md`). No tool, table or test changed. After my commit (`18dd1ac`) the pipeline ran the tests, deployed staging and checked it there, and, after my approval, deployed production (`CHANGELOG.md`, 18.0.1).

## Reflection

**Learned:** We have 3 environments (dev, staging and production) completely separate from each other, every environment has its own Worker, database, data, KV, queues, workflows and so on. Every script names its environment such as --env=staging. Staging is never reset from production. The path to customers is: tests -> staging checks -> a person approves -> production. Rollback puts back the code not the database, so migrations may only add. The snapshot check needs a control, because a broken snapshot would always match, hiding a leak.

**Hard:** At first I didn't understand why the control matters. The camera example helped me to understand it.

**Next on my own:** how gradual releases behave when two versions share Durable Objects and queues.

The full version, and every lesson I studied for this step: [study-notes/step-18-deploy-and-test.md](../study-notes/step-18-deploy-and-test.md)
