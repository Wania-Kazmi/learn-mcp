# Step 18: Deploying and Testing Across Clients — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** the step 17 server, made ready for paying customers. **Staging and production run as two Workers that share nothing**; every script that deploys or migrates says which one it means; **CI** tests every push, deploys `main` to staging, **checks staging** (a live cross-company check and the tool-selection eval, which blocks the release below its floor) and deploys production **only after a person approves**; a release can go out **gradually** and be **rolled back** in one command, and a practice rollback was done. Live at `https://learn-mcp-step-18.translator3.workers.dev/mcp`; staging at `https://learn-mcp-step-18-staging.translator3.workers.dev/mcp`. **Milestone step.**
>
> **Code:** [`step-18-deploy-and-test/`](../step-18-deploy-and-test/) — `PRODUCTION.md`, `RELEASES.md`, `CHANGELOG.md`, `CLIENT-TEST-PLAN.md`, `wrangler.jsonc` (`env.staging`), `src/queue-roles.ts`, `src/release.ts`, `scripts/environments.ts`, `scripts/smoke.ts`; CI in `.github/workflows/step-18-ci.yml`.
>
> **Builds on:** [Step 17](step-17-testing-and-observability.md) (tests, evals, the architecture check).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Never reset staging from its parent:** the reset overwrites staging with its parent's schema and data, and the parent is production.
- **Every script names its environment:** a script that misread `--env=staging` changed production, so customers' calls would read staging's made-up data.
- **Protections before the workflow:** an environment GitHub makes by itself has no protection at all.
- **Migrations that only add:** a rollback puts back only the code, never the database.
- **The control in the cross-company check:** a broken snapshot would always match, hiding a leak.
- **One password per branch:** the password is the key, and the same key opened production.

---

## Lesson 1: Three environments that share nothing

**The picture:** a restaurant has three kitchens.
- A **home kitchen**, where the chef tries new recipes (**dev**).
- A **test kitchen** with **exactly the same equipment** as the restaurant, where the dish is cooked for **pretend customers** before it goes on the menu (**staging**).
- The **restaurant kitchen**, cooking for **paying customers** (**production**).

The test kitchen has its **own fridge**. It never takes food from the restaurant's fridge, and the restaurant never serves a test dish by mistake.

**The three environments** (`PRODUCTION.md:5`):

| | Dev | Staging | Production |
| --- | --- | --- | --- |
| **For** | building and trying things on my own computer | the **last check before customers**: same code and setup as production, **made-up data** | **paying customers** |
| **Runs** | `npm run dev` (`wrangler dev`) | Worker `learn-mcp-step-18-staging` | Worker `learn-mcp-step-18` |
| **Deployed by** | nobody | `npm run deploy:staging`, or CI on every push to `main` that passes the tests | `npm run deploy`, or CI **after staging passed and a person approved** |
| **Sign-in database (D1)** | a local copy | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| **Sales data (Neon project `learn-mcp-3`)** | branch `step-18-dev` | branch `step-18-staging` | branch `step-18` |
| **KV, 4 queues, Workflow, Durable Object** | local copies | its own | its own |
| **Call limit namespace** | local | `1802` | `1801` |
| **Secrets** | `.dev.vars` | set with `--env staging` | set without `--env` |

**In `wrangler.jsonc`:** production is the **top level** (as in every earlier step, so the live address stays `learn-mcp-step-18`); staging is **`env.staging`**. Wrangler does **not** pass bindings, variables or secrets down from the top level to an environment, so staging lists **every one** of its own. `test/environments.test.ts` checks that staging has every binding production has, and that the two **share none** (`PRODUCTION.md:23`).

**Why they share nothing** (`PRODUCTION.md:25`): *"A company in production must never see staging's data, and staging must never touch a customer's."*
- Each has its own **sign-in database**, so a **token signed by staging is refused by production**: on the live servers, 200 on staging and **401** on production, on three calls (`NOTES.md`, "Production").
- **Staging's Neon branch was made from production's branch** (its **parent**), before there were customers. After that, the database owner's password was **changed** on staging and dev, so no branch shares production's password.

**Why a third Neon project** (`NOTES.md`, "How it differs from the README"): my second Neon project was full (**10 branches**), and I keep every earlier step's branch, so Step 18 has a new project, `learn-mcp-3`. A branch can't come from another project, so `step-18` was built from **all 22 migrations**; `step-18-staging` and `step-18-dev` were made from it.

**No custom domain yet:** both use their free `workers.dev` address. A custom domain (such as `mcp.stockroom.example`) would carry the client's own name and keep the address if hosting moved; `PRODUCTION.md:29` says how to add one, and that every token is made for that **exact** address, so connected apps must connect again.

### My discussion

> **Question:** Neon has a button, **"reset from parent"**, that makes a branch a fresh copy of its parent. Staging's parent is production's branch. Why must staging **never** press it?
>
> **My answer:** "Because the reset overwrites everything on staging with the parent's current schema and data."
>
> **Feedback:** Right, and the danger is **whose** data that is. The parent is **production**, so a reset would copy **every customer's real orders** into staging, where test users sign in, the eval runs as a made-up admin, and results files that keep the calls' arguments get **committed to GitHub**. *"Staging's branch is never 'reset from parent' in Neon: its parent is production's branch, and a reset would copy every customer's data into staging"* (`PRODUCTION.md:27`). It would also wipe staging's own made-up companies and the eval user's data.

---

## Lesson 2: Every deploy says which environment it means

**The picture:** two **identical houses** on one street, the same shape, the same rooms. A parcel addressed only to *"the house"* goes to the first one by default. So **every parcel must carry the house number**, and a courier with a parcel that has **no** number **refuses** to deliver it rather than guess.

The two houses are **production** and **staging**. They have bindings with the **same names** (`DB`, `HYPERDRIVE`, `TENANT_KV`…), in two different blocks of `wrangler.jsonc`. A command that names no environment means **production** by default.

**The deploy commands** (`package.json:15`):

| Command | Means |
| --- | --- |
| `npm run deploy` | `wrangler deploy --env=""`: **production**, named on purpose (`--env=""` = the top level, as Wrangler advises) |
| `npm run deploy:staging` | `wrangler deploy --env staging` |
| `npm run check:bundle` | builds **both**, as a deploy would, without deploying |

The sign-in database's migrations have the same two forms.

**One way to read `--env`** (`scripts/environments.ts:1`): every script finds its environment through this one file, which the tests check.
- It understands **both** forms: `--env=staging` and `--env staging`.
- *"A script that writes data must **never** fall back to production unasked"*: scripts that write data **require** `--env`, and refuse without it: *"Say which environment: --env=staging or --env=production."*

**The bug that made this rule** (the review's finding 1, `NOTES.md`): the Hyperdrive script read only `--env staging`, **with a space**. Written `--env=staging`, as every other script takes it, it didn't recognise it, so it fell back to **production**, and would have pointed **production's Hyperdrive at staging's branch**. Now every script reads `--env` through `scripts/environments.ts`, the Hyperdrive script requires `--env`, and before it changes any password it **asks Cloudflare** where the environment's configurations point.

### Queues: routed by the end of their name

**The picture:** a post office that sorts letters by the **last word** of the address, which is the same on both houses.

Each environment has its **own four queues**, named after its Worker (`src/queue-roles.ts:1`):
- production: `learn-mcp-step-18-order-imports`
- staging: `learn-mcp-step-18-staging-order-imports`

**The bug:** the queue handler used to compare a batch's queue with **production's names**, so **staging's** batches would have matched nothing and **gone nowhere** (`NOTES.md`, "What I built"). Now it reads the **end** of the name, which is the same in every environment:

```ts
export const QUEUE_ROLES = ["order-imports", "order-imports-dlq", "events", "events-dlq"] as const;
export function queueRole(queue: string): QueueRole | null {
  // "-order-imports-dlq" does not end with "-order-imports", so no name fits two roles.
  return QUEUE_ROLES.find((role) => queue.endsWith(`-${role}`)) ?? null;
}
```

Checked on my computer: a bulk import of 2 rows went through the local queue and the routing by role, **2 of 2 imported**.

### My discussion

> **Question:** before the fix, someone ran the Hyperdrive script with **`--env=staging`**. Which environment did it really change, and what would customers have seen?
>
> **My answer:** "production, so customers' calls would read staging's made-up data"
>
> **Feedback:** Right. And it's worse than reading: Hyperdrive is the road **both ways**, so customers' **new orders would be written into staging's branch** and seem to vanish from production. Nothing would crash, so nobody would notice at once. That's why the fixed script now **asks Cloudflare where the configurations point** before it changes any password, and why scripts that write data **refuse** without `--env`.

---

## Lesson 3: The path to customers — test, staging, check, approve, production

**The picture:** back in the restaurant. A new dish must pass the **recipe check**, then be **cooked in the test kitchen** and **tasted**, and finally the **head chef signs off** before it goes on the menu. If any step fails, the dish **doesn't reach customers**.

That's **CI/CD**: `.github/workflows/step-18-ci.yml` has **three jobs**, each waiting for the one before (`needs:`):

**Job 1 — Tests**, on **every push** (as in Step 17): the architecture check, the types, **both** bundles, the cross-tenant suite, every other test (the environments test among them), the screens, retrieval.

**Job 2 — Staging**, only on **`main`**, and only if the tests passed:
1. stop if Cloudflare's secrets for staging aren't set;
2. migrate **staging's** sign-in database;
3. deploy to **staging**;
4. **smoke check** (`scripts/smoke.ts`): staging describes its sign-in server for its own address, and refuses a call without a token (401);
5. the **live cross-company check** against staging (Lesson 5);
6. the **tool-selection eval** against staging: the release **stops** if fewer than **29 of 30** pass (`mustPass`), **or** if the model **confirmed a change by itself** in any case;
7. keep the eval's results as a CI artifact.

**Job 3 — Production**, only after staging passed **and a person approves** in GitHub (**Actions** → the run → **Review deployments**): migrate production's sign-in database, deploy **the same commit** that passed staging, smoke check.

**Neon migrations by hand** (`NOTES.md`, "How it differs from the README"): CI migrates the sign-in database (D1) itself, but the Neon migrations are a step of the release checklist, so that **no database owner's password is kept in GitHub**.

**The safe kind of migration** (`RELEASES.md:10`): a migration must work with the code **before** it as well as after: **add, don't rename or remove** in the same release (remove in a later one). *"A rollback puts back the code, never the data, so the old code must still work with the new tables."*

### GitHub environments: who may deploy

CI's secrets live in GitHub, never in a file (`RELEASES.md:63`):

| Setting | Why |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` is an **environment** secret (of `staging` and `production`), **not a repository** secret | then only a job **of that environment** gets it, not a workflow on any branch (the review's finding 2) |
| **Deployment branches: `main` only** | a side branch can't deploy |
| **Required reviewers** on `production` | a **person** approves every release |
| Each secret given **only to the step that needs it** | the review's finding 12 |
| The eval's sign-in: `CLAUDE_CODE_OAUTH_TOKEN` (a Claude plan, `claude setup-token`) **or** `ANTHROPIC_API_KEY` | CI can run the eval without API credits |

**Still to do** (`NOTES.md`, "Still to do"): make the GitHub environments `staging` and `production` and their secrets, **then** push the workflow for CI's first run. That's why `.github/workflows/step-18-ci.yml` is **not pushed yet**.

> **Update, later on 4 December 2026 — CI's first run is done** (`NOTES.md`, "The first release through CI/CD"; commit `d253c70`). The GitHub environments were made **before** the push: both deploy from `main` only, production has me as its required reviewer, and each holds its own secrets. Then: tests passed; staging deployed and passed the smoke and live cross-company checks; the eval against staging scored **29 of 30, exactly the floor** (the one miss: for *"add a sales target"* the model read the playbook instead of changing it), with no self-confirmation; the run **waited**, I **approved**, and production was deployed. Two earlier attempts stopped **before production**, as they should, because the Claude token in GitHub was stored wrongly and the eval got `401` on all 30 cases.

### My discussion

> **Question:** `RELEASES.md` says to make the two GitHub environments **before** the workflow is first pushed. Why not after?
>
> **My answer:** "Because an environment GitHub makes by itself has no protection at all."
>
> **Feedback:** Right: *"GitHub makes an environment that a workflow names but that does not exist yet, with no protection"* (`RELEASES.md:65`). No **reviewer** and no **`main`-only** rule, so once its token is added, a push could go **straight to production** with nobody approving. The workflow has a second lock too: a job **stops** when its environment has no Cloudflare token. But the safe order is still: protections first, then the workflow.

---

## Lesson 4: Release numbers, gradual releases, and the practice rollback

**The picture:** a restaurant tries a **new dish** on **one table in ten** first. If those diners complain, it's taken off **at once** and the old dish comes back. But the food **already eaten** can't be un-eaten.

### The release number

`src/release.ts`: `export const RELEASE = "18.0.0";` The server tells **every chat app** this number when it connects, so I can see **which release answered**, in a client and after a rollback. A test keeps it **equal** to `package.json`'s `version` and an entry in `CHANGELOG.md`.

| Part | Goes up with |
| --- | --- |
| **18**.0.0 | the bootcamp step |
| 18.**0**.0 | a change a **client would notice**: a new tool, a changed description or screen |
| 18.0.**0** | a fix only |

`CHANGELOG.md` says what each release changed, including any change to a tool's name, description, inputs or screen, and any migration.

### Versions

Every deploy makes a **new version** with an id; Cloudflare keeps the last **100**. `npx wrangler deployments list --env=""` shows the recent ones, and `npx wrangler deployments status --env=""` which one is answering now. A deploy can carry a note: `--message "18.1.0: …"` (`RELEASES.md:26`).

### A gradual release (`RELEASES.md:30`)

For a change that could go wrong in ways tests don't show, like a **reworded description** or a new screen:

1. **Upload** the new version with **no traffic**: `npx wrangler versions upload --env="" --message "18.1.0"`.
2. Send it **10%**: `npx wrangler versions deploy <new-id>@10% <current-id>@90% --env="" -y`.
3. **Watch** for 15 to 30 minutes: the new version's log lines beside the old one's.
4. Then **all** of it (`<new-id>@100%`), or **none** of it (`<current-id>@100%`).

**Two catches for this server:**
- During a gradual release, a request on the **new** Worker may call a Durable Object still on the **old** version, and a queue message sent by one version may be handled by the other. So a change to what a draft stores, or what a queue message holds, must **work both ways**.
- Cloudflare **refuses** gradual releases for a Worker whose Durable Object class is under `exports`, so the class is now declared under **`migrations`** (`NOTES.md`, "What I built"). A release that adds, renames or deletes a Durable Object class can't go out gradually at all.

### A rollback (`RELEASES.md:44`)

`npx wrangler rollback <previous-id> --env="" --message "why"` puts production back on an earlier version, **at once, for all traffic**.

**What a rollback does NOT put back:** anything outside the code. The databases keep their **migrations and data**, the cache its entries, the queues their messages, each Durable Object its storage. And after a rollback past a **rotated secret**, that secret must be **set again**.

**The rule:** if something is wrong after a release, **roll back first, and look for the cause after.**

### The practice rollback, on staging (`NOTES.md`, "The practice rollback")

1. The release number was raised to **18.0.1** for practice, and I deployed it with a message: version `feac69b6`. Staging answered `18.0.1`.
2. I ran `npx wrangler rollback b5142cad-… --env staging --message "practice rollback to 18.0.0" -y`. Staging answered **`18.0.0`** again, and `wrangler deployments status` showed the rollback with its message.
3. The number in the code went back to `18.0.0`.

### What to watch after a release (`RELEASES.md:52`)

Count in **Workers Logs**, not `wrangler tail`: in a burst of calls, the tail showed **only some** of them, **without saying so** (seen on staging). Watch: failed calls compared with the hour before; `InvalidArguments` or `UnknownTool` by tool (a **jump after a reworded description** means the model no longer understands it); the server's own faults; the 95th percentile of `ms`; CPU time; the dead-letter queues.

### My discussion

> **Question:** a release **adds a column** to a table, then goes wrong, and you **roll back** the code. Why must the **old** code still work with the **new** table?
>
> **My answer:** "Because a rollback puts back only the code, never the database."
>
> **Feedback:** Exactly. The new column **stays**, so the old code meets it. An **added** column is harmless: the old code just doesn't ask for it. But if the release had **renamed or removed** a column, the old code would ask for one that's gone, **every call would fail**, and the rollback couldn't save you. That's the rule in `RELEASES.md:10`: *add, don't rename or remove, in the same release; remove in a later one.*

---

## Lesson 5: The live cross-company check, and testing in each chat app

### The live cross-company check

**The picture:** two flats, A and B. You take a **photo of each**. Then A brings in a **red chair** with a label made for today. A's new photo **must** show the change (so you know the camera works). B's new photo **must be the same as before**, and the red chair must appear **nowhere** in B.

The cross-tenant suite (Step 7 on) proves companies stay apart **in the test runtime**. This proves it on a **deployed server**, with its real sign-in database, Neon branch, Hyperdrive, cache and Durable Objects (`scripts/isolation-check.ts:1`). **CI runs it against staging before every production release.** `--env` is required, so it never writes into production unasked.

It signs in as **two admins of two companies**, the eval user and the **rival** (both made by `npm run evals:user`), then:

1. **Snapshot** what each company sees: its orders (how many, the newest), recent events, sales totals, draft.
2. **The first company writes**, marked with a **word made for this run**: an order with that word as its note, and a draft. **Its own snapshot must now differ**: that's the **control**, proving a snapshot can see a change at all.
3. **The rival looks again.** Its snapshot **must not have changed**, and no answer may hold the word, the order, or the first company's or person's ids or address.
4. **No tool takes a company:** a company field sent anyway, to five tools, is **refused** for its arguments.

**Why snapshots** (the review's finding 3): at first the check looked only for the **marked word**, so it **couldn't see a leak** in three tools whose answers carry no mark, such as a **list of orders** or a **sum**. A changed snapshot catches those too.

**Result on staging:** **39 of 39, run twice.** A copy with **one renamed field** planted in it **failed the control**, as it should, and said *"do not release"* (`NOTES.md`, "Staging, deployed and checked").

### The cross-client test plan (`CLIENT-TEST-PLAN.md`)

Tests and evals prove the **code** and the **descriptions**. This proves **what a person sees**: the sign-in, the screens, the questions before a change, and the wording each app puts around them. It's done **by hand** in **claude.ai**, **Claude Desktop** and **ChatGPT**.

- **Two accounts, two companies:** account **A** (an admin) in claude.ai and Claude Desktop, account **B** in ChatGPT, so section 8 can check the companies stay apart.
- **Sample data first** (`npm run db:seed -- <company id>`), or the answers say there are no orders.
- **A new chat for each section**, and **pass / fail / n/a** per app, with what happened for a fail.

**The nine sections:** 1 connecting (including **unticking** *manage the company* on the consent page, then checking `list_company_members` is refused), 2 reading, 3 recording orders, 4 background work, 5 managing the company, 6 asking before a change, 7 skills and screens, 8 companies stay apart, 9 choosing the right tool.

**Not done yet** — still owed, with `claude.png` and `chatgpt.png`.

### My discussion

> **Question:** why does the check first make **company A's own snapshot change** (the control)? What would go wrong without it?
>
> **My answer:** "Because a broken snapshot would always match, hiding a leak"
>
> **Feedback:** Exactly: a broken camera takes the same empty photo every time, so "B is unchanged" would **pass even during a leak**. The control proves the camera **can see a change** before its "no change" is believed. The planted renamed field showed it: every snapshot came back empty, the control failed, and the check said *"do not release"*. It's the same lesson as Steps 16 and 17: **a check that can't fail proves nothing** (tests that read their numbers from the code; the architecture check failing when a search finds nothing).

---

## Lesson 6: The review, planted bugs, what's left, and decision cards

**The picture:** before a building opens, a **second inspector** walks round who **wasn't told** what the first one found. A fresh pair of eyes catches what the builder stopped seeing.

### The second model's review

Before the first deploy, another Claude model reviewed what Step 18 changed, **at max effort**, **without being told** the building model's conclusions. It ran the tests and bundle checks, read Wrangler's and the SDK's source and the docs, and **changed nothing**. It made **16 findings** (`NOTES.md`, "The second model's review"). The biggest:

| # | Finding | Fix |
| --- | --- | --- |
| **1** | The Hyperdrive script read only `--env staging` (with a space): `--env=staging` meant **production**, and would have pointed production's Hyperdrive at staging's branch | One way to read `--env` for every script (`scripts/environments.ts`, unit-tested); the script needs `--env` and asks Cloudflare where configurations point before changing a password |
| **2** | CI's Cloudflare token was a **repository** secret, so a workflow on any branch could deploy production | An **environment** secret, `main` only, reviewers on production, made before the first push |
| **3** | The live cross-company check couldn't see a leak in three tools whose answers carry **no mark** | **Snapshots** with a control (Lesson 5); a company field tried on five tools |
| **4–5** | Other scripts read `--env` one way only and **defaulted to production** | Scripts that write data **require** `--env`, and refuse a person made on another environment (`EVAL_ENV`) |
| **8** | The eval floor counted a **self-confirmed change** as just one case among others | **Any** such case blocks the release; floor 29 of 30 |
| **13** | Staging and dev **shared production's database owner password** (copied when Neon made the branches) | Changed on both; `PRODUCTION.md` says never to reset staging from production |

### Planted bugs and the architecture check

- **22 of 22 planted bugs caught by a test** (`NOTES.md`, "Checked before deploying"): a dead-letter queue taken for its main queue; staging sharing production's sign-in database, Hyperdrive, call counter or address; staging without Workers AI; the Durable Object back under `exports`; a deploy that names no environment, or the wrong one; a release number without a changelog entry…
- **1,130 tests in 61 files** pass.
- **My five architecture rules** (Step 17) are kept **unchanged**, and the check is the first step of CI's test job. In copies of Step 18, **26 planted breaks** were all caught (21 rule breaks, 5 ways to go blind).

### Live, on 3 December 2026

- **Staging** (version `b5142cad`): smoke check passed; the live cross-company check **39 of 39**, twice; the eval **30 of 30** against staging, through Claude Code with Claude Opus 5.5.
- **Production** (version `ca7e7c4a`, "18.0.0: first production release"): the **same code** that passed staging; smoke check passed; **a token signed by staging works on staging (200) and is refused by production (401)**, on three calls.

### Still to do (`NOTES.md`, "Still to do")

- ~~**CI's first run**~~ — **done later on 4 December** (see the update in Lesson 3): tests, staging, the eval at 29 of 30, my approval, production.
- **The client test plan** in claude.ai, Claude Desktop and ChatGPT, with `claude.png` and `chatgpt.png`.
- **The defence video** for this milestone (`SUBMITTING.md` section 10).
- The commit and the `step-18-done` tag, then the submission form.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **64** | **Staging and production as two Workers that share nothing** (`env.staging`: own sign-in database, Neon branch, Hyperdrive, cache, queues, Workflow, Durable Object, call counter, secrets); staging **never reset from parent** | 📘 Bootcamp (Step 18 README: separate dev, staging and production, each with its own secrets, D1, Neon branch and bindings); 🤖 the layout, and a test that they share nothing | A staging token is refused by production; no customer's data in staging | Every resource twice; a third Neon project, since the second was full |
| **65** | **Every deploy and data script names its environment**; scripts that write data **require** `--env`; queues routed by the **end of their name** | 🤖 (the review's findings 1, 4 and 5; the queue bug found while building) | Nothing falls back to production unasked; staging's queues reach the same code | Longer commands to type |
| **66** | **CI/CD: tests → staging (smoke, live cross-company check, eval gate) → a person approves → production**; environment secrets, `main` only, reviewers; **Neon migrations by hand** | 📘 Bootcamp (README: every push tested, `main` to staging, the eval against staging, a manual approval for production); 🤖 the floor of 29/30, any self-confirmation blocks, Neon by hand | Nothing reaches customers unchecked, and a person signs off | Neon migrations are a manual step; CI hasn't had its first run yet |
| **67** | **One release number** told to every chat app; **gradual releases** (the Durable Object under `migrations`); **rollback** in one command; migrations that **only add** | 📘 Bootcamp (README: versions, gradual rollout, rollbacks, a practice rollback); 🤖 the number's meaning, `migrations` instead of `exports` | You can see which release answered, and undo it in one command | A rollback puts back the code, never the data |
| **68** | **The live cross-company check by snapshot, with a control** | 📘 Bootcamp (README: the cross-tenant suite against staging before each release); 🤖 snapshots and the control (the review's finding 3) | Catches a leak even in answers with no mark, and can't go blind | Each run leaves one order and one draft in staging's eval company |

### My discussion

> **Question:** in finding 13, staging and dev **shared production's database owner password**. Why is that dangerous even though they're on **different branches**?
>
> **My answer:** "because the password is the key, and the same key opened production."
>
> **Feedback:** Exactly. Separate branches are separate **rooms**, but one key opened all of them. And it's the **owner's** key, the most powerful one: the owner owns the tables, so it can change them and even their row-level security rules. Dev's copy of that key lives in a file on a laptop, the **least guarded** place, so a leak there would have opened **production**. Now each branch has its own owner password, and the server itself never holds one: it reaches Neon through Hyperdrive as its own limited user.

---

## My reflection (in my own words)

**Learned:** We have 3 environments (dev, staging and production) completely separate from each other, every environment has its own Worker, database, data, KV, queues, workflows and so on. Every script names its environment such as --env=staging. Staging is never reset from production. The path to customers is: tests -> staging checks -> a person approves -> production. Rollback puts back the code not the database, so migrations may only add. The snapshot check needs a control, because a broken snapshot would always match, hiding a leak.

**Hard:** At first I didn't understand why the control matters. The camera example helped me to understand it.

**Next on my own:** how gradual releases behave when two versions share Durable Objects and queues.
