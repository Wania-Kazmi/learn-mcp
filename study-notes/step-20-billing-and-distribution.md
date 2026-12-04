# Step 20: Billing and Distribution — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** each company has a **plan** with **monthly limits** that the server checks **on every call**; payment happens on **Stripe's page** in test mode and reaches the server **only through Stripe's signed webhook**; the billing attacks of the README are proven impossible by tests; and `DISTRIBUTION.md` holds the checklist and materials for listing in Claude's and ChatGPT's directories. Live at `https://learn-mcp-step-20.translator4.workers.dev/mcp` (a fourth free Cloudflare account).
>
> **Code:** [`step-20-billing-and-distribution/`](../step-20-billing-and-distribution/) — `src/plans.ts`, `src/plan-check.ts`, `src/plan-tools.ts`, `src/stripe.ts`, `src/stripe-webhook.ts`, `widgets/` (the my-plan screen), migration 0023, `DISTRIBUTION.md`.
>
> **Builds on:** [Step 11](step-11-durable-objects.md) (Durable Objects), [Step 16](step-16-security-hardening.md) (the call limit's units, confirmations), [Step 17](step-17-testing-and-observability.md) (my architecture rules).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Free leaves out imports and reports:** they're the two most expensive kinds of work, and a Free company pays nothing.
- **Units in a Durable Object:** a Durable Object counts one call at a time, and KV can't.
- **The upgrade link is not a pass:** opened by someone else, it gives "This upgrade link was made for someone else" (403), and Stripe is never opened.
- **The company from the server's own record:** a label on Stripe's message saying company B is ignored; the checkout was recorded for A.
- **An event twice:** the event is noted first, so a repeat does nothing.
- **ChatGPT:** only the upgrade offer changes; the limit is the same in every app.

---

## Lesson 1: Plans and units — what a company pays for

**The picture:** a **mobile data bundle**. You pay for a monthly package of so many MB. A text message uses a little, a video uses a lot. When the bundle runs out, you wait for next month or buy a bigger one.

Stockroom now sells **plans** to its customer companies. **I approved the plan** in plan mode (`NOTES.md`, "The plans"):

| Plan | Price | Units a month | Imports and sales reports |
| --- | --- | --- | --- |
| **Free** | $0 | 300 | no |
| **Pro** | $29 a month | 5,000 | yes |
| **Team** | $99 a month | 25,000 | yes |

**A unit** is what Step 16's call limit already counts (`src/call-limit.ts:25`):

| Call | Units |
| --- | --- |
| most calls | 1 |
| a summary (`get_sales_summary`, `answer_business_question`) | 2 |
| a search by meaning (`search_sales_policy`, `find_products`) | 5 |
| a dashboard (`show_dashboard`, new) | 8 |
| a sales report | **30 for each month it covers** (a year: 360) |
| an import | 1 for each 10 rows |

Units are counted **per company**, per **calendar month** (UTC).

**Why these numbers** (prices read on 2026-12-04 from each provider's page; `NOTES.md`, "Why these numbers"):
- A unit costs Cloudflare about **$0.001 per 1,000** on Workers Paid. So even Team's 25,000 units cost **a few cents**.
- What really costs money is the **fixed** part: Workers Paid is **$5 a month**, and Neon Launch about **$15 a month** for a small database. **One Pro customer covers both.**
- Stripe takes **2.9% + 30¢** a charge (plus a Billing share): about **$1.30 of $29**.
- **Free leaves out the two kinds of work that cost the most**, the Workflow (reports) and the queue (imports), and stays inside the Free plans' daily allowances for many companies.

**A fourth Cloudflare account** (`NOTES.md`, "Set up from step 19"): **my decision, asked with options**. The third account had used all **10** of its Hyperdrive configurations (Step 19), so Step 20 runs on `translator4`. Wrangler stays signed in with my first login, which I made a **member** of `translator4`, so one sign-in reaches both. I learned that an account's **Members** page lists who may enter **that account** only.

### My discussion

> **Question:** why does the **Free** plan leave out **imports** and **sales reports**, but allow everything else?
>
> **My answer:** "imports and reports are the two most expensive kinds of work, and a Free company pays nothing."
>
> **Feedback:** Right. Imports run on the **queue** (Step 12) and reports on the **Workflow** (Step 13): background work that keeps running after the call, and a year's report alone is 360 units. Leaving them out keeps the Free plan inside the Cloudflare and Neon Free plans' daily allowances, even with many Free companies. Everything else is cheap reading and recording, which lets a Free company really try the product.

---

## Lesson 2: The plan check on every call

**The picture:** a **family data plan** with **one meter** for the whole family. Every time anyone uses data, the operator checks the meter **live**, not yesterday's printout. And the meter counts **one use at a time**, so if five phones start a video at the same second, they can't all slip through on the last 100 MB.

**Where it runs** (`src/plan-check.ts:4`): in `runCall`, which **every tool goes through**, so no tool can be added without it. *"Not in a screen, a skill or a tool's description: anybody can read those, and a model can be wrong"* (book lesson 17.9: *the server checks who has paid, on every call*).

**What it checks, for the company the token names:**

| # | Check | Why |
| --- | --- | --- |
| 1 | The company's **plan, read from Neon now** | *"a plan that ended a minute ago no longer counts"*; never from a copy (KV could be a minute stale) |
| 2 | **Background work** (imports, reports) only on a plan that includes it | Free leaves them out (Lesson 1) |
| 3 | The call's **units**, spent in the **company's own Durable Object** (`org:<orgId>`) | it counts **one call at a time**: *"twenty calls at once cannot go past the month's units between them"* |

**A refusal is a tool's answer, not an HTTP error** (`src/plan-check.ts:18`): it says **what ran out**, **when it starts again**, and **the one thing that fixes it**:
- an **admin** (in an app that may be offered one) gets a **link to Stripe's page**, outside the chat;
- a **member** is told an **admin** can change the plan;
- an app that may not be offered upgrades gets the page that only **describes** the plans.

*"The model can pass that on; nothing else gets the call through."*

**Units given back** (`src/plan-check.ts:25`): a call that only **asked** the person to confirm, was **declined**, or **failed on the server's side** gets its units back: it did no work.

**A large share is confirmed first** (`src/plans.ts:50`, `ASK_FIRST_SHARE = 0.05`): a report or import that costs **5% or more** of the plan's month asks the person **what it costs** first, with Step 16's sealed form or the two-call way.

**A cancellation stops queued work** (`NOTES.md`, "What was built"): imports and reports **re-check the plan before each step**, like Step 12's authority at run time. A company that cancels while an import waits on the queue gets no more of it.

### My discussion

> **Question:** why are a company's units counted in its **Durable Object**, not as a number in **KV**?
>
> **My answer:** "a Durable Object counts one call at a time, and KV can't."
>
> **Feedback:** Right, the same reason as Step 11's write limit. KV can be **up to a minute stale**, so twenty calls arriving at the same second could each read *"1 unit left"* and **all** get through. One Durable Object per company (`org:<orgId>`) handles one call after another, so the twenty-first sees the count the twentieth left. The **meter** is exact; only the **plan** itself is read fresh from Neon.

---

## Lesson 3: Paying happens outside the chat, on Stripe's page

**The picture:** a **shop assistant** can tell you the price and point you to the **till**, but never takes your card in the aisle. You pay at the till yourself, and the receipt the shop trusts comes from the **till**, not from what the assistant says.

The **model is the shop assistant**, and **Stripe's page is the till**. *"No card number, no price to agree to, nothing to buy ever passes through the chat or a screen"* (`src/plan-tools.ts:10`; book lessons 17.9 and 20.15).

### Two new tools (`src/plan-tools.ts:1`)

| Tool | Who | What |
| --- | --- | --- |
| `get_my_plan` | everybody in the company | the plan, this month's units, when they start again, what it includes, on a small **my-plan** screen |
| `upgrade_plan` | **admins only** | the way to **Stripe's page** to pay for a bigger plan |

**Neither changes a plan.** *"Only Stripe's webhook does, after the person has paid on Stripe's own page."* When the chat app comes back after Stripe, `upgrade_plan` reads the plan again and says *paid* only if **Stripe** has said so, *"never on the model's word."*

**Both cost no units and always answer**, so a company that has used up its month can still see where it stands, and pay for more.

### How `upgrade_plan` opens Stripe's page

- In a chat app that can open a link for the person, it asks the app to open it through **MCP elicitation, URL mode** (Step 16 used **form** mode; URL mode is for payments and anything sensitive).
- Anywhere else, it answers with the **link** (the fallback).

### The link is not a pass (`src/billing-links.ts:4`)

The link points at **the server's own page**, `/billing/checkout`, never straight at Stripe. That page goes on to Stripe **only** for a browser signed in as **the same person** the link was made for, who must **still be an admin**. *"So a link that is forwarded, read from a conversation or guessed does nothing."* It works for **30 minutes**. (MCP's rule for a URL in an elicitation: never pre-authenticated, and the server checks who opens it.)

Checked locally: for the same person, the checkout door went on; **a stranger got 403**; nobody signed in got the **sign-in page** (`NOTES.md`, "Checked before deploying").

### A company that already pays goes to the customer portal

Reviewed against **Stripe's own advice, at my request**: a company on **Pro** asking for **Team** goes to Stripe's **customer portal**, which changes the **running** subscription. *"A second Checkout would have billed a second subscription beside the first."*

### The my-plan screen

It shows the plan and units. For an admin it has a **button** that asks the chat app to open the link **outside the chat** (MCP Apps `openLink`); where the app can't open links, the link is shown **as text**. **There is no checkout in the screen.**

### The ChatGPT setting (`src/billing-links.ts:15`)

*"A plugin listed in ChatGPT's directory may not show plans, promote upgrades or link to a checkout"* (OpenAI's plugin guidelines, 5.1). So apps from `chatgpt.com` and `openai.com` are **never offered an upgrade** (`upgrade_plan` isn't even listed for them), and `UPGRADE_OFFERS: "off"` does the same for every app. **The limits stay the same either way.**

### My discussion

> **Question:** someone copies an admin's upgrade link from the chat and opens it in their **own** browser. What happens, and why?
>
> **My answer:** "They get the page "This upgrade link was made for someone else" (403), and Stripe is never opened."
>
> **Feedback:** Right, and that's the **exact** wording in the code (`src/billing-pages.ts:50`): the answer came from reading the code. One step before that: if they're **not signed in at all**, they first get the **sign-in page** (`src/billing-pages.ts:46`); once signed in as themselves, the page sees they're not the person the link was made for and answers **403**. And a member of the same company signed in with the right link still gets *"Only an admin can change the plan"* (line 55). The link only **points**; the server checks **who opened it**.

---

## Lesson 4: Stripe's webhook — how the server learns someone paid

**The picture:** a **bank's SMS** confirming a payment. The shop doesn't believe a customer who **says** *"I've paid"*; it waits for the **bank's message**, and checks it really came from the bank. It also ignores the **same SMS arriving twice**, and an **old SMS** that turns up after a newer one.

A **webhook** = Stripe **calls my server** (`POST /stripe/webhook`) to say what happened. *"That request, and nothing else, changes a company's plan: not a tool, not a screen, not a model saying 'they paid'"* (`src/stripe-webhook.ts:1`).

**For each event, in this order** (`src/stripe-webhook.ts:8`):

| # | Step | Stops |
| --- | --- | --- |
| 1 | **The signature**, on the body **exactly as it came**: HMAC-SHA256 with the webhook's secret, `v1` only, at most **5 minutes** old (`src/stripe.ts:25`). Without a signature that fits, **nothing is read: 400** | a **forged** event, or an old one **replayed** |
| 2 | **The company, ONLY from the server's own record**: the Checkout Session the server made for that company, or the subscription Stripe started from it. The session's **metadata** and `client_reference_id` are **never read** | an event whose metadata **names another company** |
| 3 | **One transaction for that company**: the event is noted, and if it was **noted before, nothing more happens**; the plan is set **only if the event isn't older** than the one that last changed it | an event sent **twice**; events arriving **out of order** |
| 4 | **200** when done (or when the event isn't for this server); **500** when it failed, so Stripe **sends it again later** | a lost update |

**One log line per event:** its type, how it ended and the company. Never an amount, a name or an email.

**Test mode only** (`src/stripe.ts:6`): only `sk_test_` or `rk_test_` keys; **a live key is refused**. No Stripe library: Checkout Sessions by one form POST, and the signature checked by hand.

**The five events** (added in Stripe's dashboard **by me**): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`. A payment that **settles later** (a bank debit) counts when it **succeeds**; a failed one changes nothing (from the review against Stripe's advice).

### The one exception to my rule 1

The webhook has **no signed-in person**, so it can't set a company **before** it knows which one. It finds the company by **one narrow lookup**, the **only query in the server with no company set**: two `SECURITY DEFINER` functions that take a **Stripe id** and return **one company id** (`NOTES.md`, "What was built"). Then it sets that company, as for any call.

**Two rules changed, which I approved with the plan, in a commit of their own, before the code** (Step 17's rule: a rule and its code never in the same commit):
- `ARCHITECTURE.md` **rule 3** now names Stripe's two secrets.
- **Rule 1** gets its one exception, the webhook's lookup. The role check allows the two lookup functions **only with their exact bodies**, a fixed `search_path`, and run by nobody but the server's user.

### My discussion

> **Question:** a Stripe event's **metadata** says `company: B`, but the Checkout Session it's about was made by the server for **company A**. Which company's plan changes, and why?
>
> **My answer:** "Company A's plan changes, and B's doesn't.
>
> Why:
> - The server never reads the label (Stripe's metadata or client_reference_id).
> - When the server created the checkout, it saved its own record: "checkout cs_… belongs to company A, for plan Pro" (the checkout_sessions table).
> - When Stripe's message arrives, the server looks up that checkout id in its own record and finds A.
> - So the label saying B is simply ignored (src/stripe-webhook.ts:11–15)."
>
> **Feedback:** Exactly, with the right table (`checkout_sessions`, migration 0023) and the right lines. It's the same rule as Step 4 and Step 7, in a new place: **the company never comes from input**. For a tool, it comes from the **token**; for a webhook, which has no token, it comes from the **server's own record**. Metadata is input: whoever creates a checkout can write anything there. `tests/tenancy/billing.test.ts` proves it: *"a session recorded for one company cannot change another's, even when its metadata names the other."*

---

## Lesson 5: Proving the billing attacks can't work

**The picture:** before a bank opens a new cash machine, testers **try every trick** on it: a fake card, pressing the button twice, two people withdrawing at once, a cancelled card. Each trick gets its own written test.

**The README's attacks** (instruction 5) and the tests that prove each one fails (`test/billing.test.ts`, 34 tests; `NOTES.md`, "Checked before deploying"):

| Attack | The test proves |
| --- | --- |
| **The wrong person:** a **member** tries to upgrade the company | refused |
| **The wrong company:** a webhook for a session recorded against A, with metadata naming **B** | B's plan doesn't change (`tests/tenancy/billing.test.ts`, 5 tests) |
| **A repeated event:** the same event delivered **twice** | the plan changes **once**, even when a cancellation came in the **same second** |
| **A late event:** an **older** event after a newer one | changes nothing |
| **A race:** **twenty calls at once** | they **stop at the limit** (the Durable Object counts one at a time) |
| **A cancellation** while an import or report is **queued** | the work **stops** at its next run-time check |

Plus: a company already paying goes to the **customer portal**, and a payment that **settles later** counts when it succeeds. `widgets/my-plan.test.tsx` (5 tests) checks the screen.

**1,245 tests pass**, with the type check and the architecture check (5 of 5 rules).

**Honest note** (`NOTES.md`): *once in four full runs*, two import tests failed under the whole suite's load; they passed alone, beside the billing tests, and in the next full run. *"CI will show whether this happens there too."*

### Planted bugs: 15 of 15 caught

Among them: a payment that settles later ignored; a company that pays already given a **second subscription**; the webhook **trusting metadata**; **no signature check**; an event acted on **twice**; an **older event applied**; the units counted **outside** the Durable Object; **Free allowed reports**; a **member allowed to upgrade**; the checkout page sending a **stranger** on, or a **demoted** admin; a **live key** taken; a cancellation **not stopping** an import.

### Checked in more places

| Where | Result |
| --- | --- |
| The screen in a real browser (headless Chrome, stand-in host, sandboxed frame, light and dark) | the button asked the host to open **exactly** the server's link; where links can't open, the link shows as text |
| Local end to end, against `wrangler dev` and the real Neon branch `step-20-dev` | **17 of 17**: a new person's plan; a report refused on Free; the upgrade link; the checkout door (a stranger 403, nobody signed in → sign-in page); signed events (a **forged** one refused, one applied, a duplicate, a cancellation, an older one ignored) |
| **Real Stripe, in test mode**, through `wrangler dev` | **6 of 6**: Stripe accepted the server's Checkout Session; it was recorded for the company; a company on Pro was sent to Stripe's real customer portal; the test customer was deleted again |
| Migration 0023 on both databases of `step-20-dev` and `step-20` | the role check passes, with the two narrow lookups accepted |

### Live (4 December 2026)

- **I deployed** with my one command (four secrets, sign-in tables, deploy): version `ee4c77aa`.
- **I added the webhook in Stripe's dashboard myself** (five events) and put its signing secret on Cloudflare.
- The live checks: the webhook **refuses an unsigned and a forged event (400)**, and `/mcp` asks for a token (401); the smoke check passes; the cross-company check **50 of 50**, including the rival's `get_my_plan`, which shows only its own company; the tool-selection eval **33 of 33**; the dashboard eval **20 of 20**.
- **Not seen live yet:** a **real Stripe event** through the webhook. My **test purchase** will be the first.

### My discussion

> **Question:** the same `checkout.session.completed` event arrives **twice** (Stripe may do that). What stops the server from acting on it twice?
>
> **My answer:** "the event is noted first, so a repeat does nothing"
>
> **Feedback:** Right. The note is a row in `stripe_events`, keyed by the company and **Stripe's event id** (`evt_…`), written with `on conflict do nothing` (`src/billing.ts:58`). If the row already exists, nothing comes back, and the webhook stops there. And because the note and the plan change are in the **same transaction**, they happen together or not at all: a crash can't leave the event noted but the plan unchanged. It's Step 12's idea again: **at-least-once delivery needs idempotent writes**.

---

## Lesson 6: Getting listed in the directories, what's left, and decision cards

**The picture:** before a new product goes on a **supermarket shelf**, the supermarket has a **checklist**: the label, the ingredients, the safety tests, the price tag rules. Each supermarket has its **own** rules, and some don't allow a price promotion on the shelf at all.

`DISTRIBUTION.md` checks Stockroom against each directory's **own rules** (read on 2026-12-04). *"Nothing here has been submitted: step 20 asks for the materials and the checklist, not the submission."*

### A public listing, or a custom connector? (`DISTRIBUTION.md:5`)

| | Public listing | Custom connector |
| --- | --- | --- |
| Who finds it | anyone browsing the directory | only people given the URL |
| Review | the directory's, before listing | none |
| Fits | small distributors and retailers who sign up on their own | one enterprise client's server, set up by its admin |

**Stockroom's choice: both.** The shared server is listed, so new companies can find it and start on Free. An enterprise client gets the same server as a **custom connector**, with an operator-given plan (`npm run plan -- set`) and an **invoice**, not Stripe Checkout.

### Claude's Connectors Directory: the review criteria, checked

Among them: a remote `https://` server; **OAuth 2.0** (Better Auth, PKCE, consent with scopes); **every tool has a title and `readOnlyHint` or `destructiveHint`** (all 33); tool names of 64 characters or fewer (the longest is 24); **no tool mixes reading and writing**; descriptions match behaviour with **no hidden instructions**; doesn't read Claude's memory, history or files; **not for money transfers** (`upgrade_plan` only sends the person to Stripe). Each row names the **test** that shows it.

**The submission fields** are drafted: the name, a one-liner, a description, categories, the slug `stockroom`, and the badge **"Interactive"** for a connector with screens.

### ChatGPT's plugin directory (OpenAI's guidelines, 5.1)

A listed plugin **may not** show plans, start subscriptions, promote upgrades or link to a checkout. It **may** say a feature isn't in the user's plan, and link to a page that **only describes** the plans. So for an app from `chatgpt.com` or `openai.com`: `upgrade_plan` **isn't registered**, a limit message names no checkout, and `get_my_plan` points only to `/plans`. **The limits are the same in every app**, because the plan is checked on the server.

### The other materials

- **A privacy policy and terms**, as **drafts** (not legal advice): what's kept (never the conversations), where (Cloudflare and Neon, in Singapore), who sees it (never another company), how long.
- **A test account for reviewers:** a company of its own (never a client's) with sample data on the Team plan; an admin **and** a member, so admin-only tools can be seen refusing; credentials **only through the directory's secure field**.
- **Screenshots:** 3 to 5 PNGs, 1,000 px or wider, of the screens.

### What's still missing before a real submission (`DISTRIBUTION.md:106`)

The manual pass and screenshots; the privacy policy and terms at **stable addresses**; a support email and an icon; **live payments** (a business, activation, taxes, then a release that takes a live key **on purpose**); a "manage billing" link for paying admins; ChatGPT's submission page; a product page; and, from Stripe's advice, Stripe Tax, the dispute and refund events, and a restricted key.

### Still to do (mine, `NOTES.md`, "Still to do")

- **The test purchase in Claude and ChatGPT** (`CLIENT-TEST-PLAN.md`, section 11): a limit reached, an upgrade with **Stripe's test card**, `get_my_plan` after it, Pro to Team in the customer portal; then `claude.png` and `chatgpt.png`.
- The commits (**the rules first, then the code**), the `step-20-done` tag and the form.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **75** | **Three plans** (Free, Pro $29, Team $99) in **units** per company per calendar month; Free leaves out imports and reports | **Me** (I approved the plan, in plan mode); 🤖 the numbers, from each provider's prices | One Pro customer covers the fixed costs; Free stays inside the free allowances | Units are one more idea for a customer to learn |
| **76** | **The plan check on every call**, in `runCall`: the plan from Neon **now**, units in the **company's Durable Object**; a refusal is a tool's answer; **ask first** at 5% or more | 📘 Bootcamp (README: limits checked on every call, the Durable Object counting one at a time, approving a cost first); 🤖 the 5% share, units given back | No tool can skip it; twenty calls at once can't pass the limit | One Neon read and one Durable Object call on every call |
| **77** | **Paying only on Stripe's page**; the link points to the server's own checkout door (same person, still an admin, 30 minutes); a paying company goes to the **customer portal** | 📘 Bootcamp (README: a URL-mode link to Stripe Checkout, so card details never pass through the chat); 🤖 the checkout door; the portal from the review against Stripe's advice, **at my request** | A forwarded link does nothing; no second subscription | One more page before Stripe |
| **78** | **Only Stripe's signed webhook changes a plan**; the company **only from the server's own record**; each event once; an older one changes nothing | 📘 Bootcamp (README: the billing attacks); 🤖 the design; **Me**: the exception to rule 1 (the narrow lookup) and rule 3's Stripe secrets, approved with the plan, **in a commit of their own before the code** | Metadata can't move a plan to another company; repeats and late events are harmless | One exception to rule 1, guarded by the role check |
| **79** | **Test mode only** (a live key refused), and **no upgrade offers in ChatGPT** (OpenAI's guidelines, 5.1) | 🤖 | No real money by accident; the ChatGPT listing stays within its rules | Live payments need a new release, on purpose |
| **80** | **A fourth Cloudflare account**, `translator4`, reached from my first login as a member | **Me** (asked with options) | The third account had used all 10 Hyperdrive configurations | One more account to keep track of |
| **81** | **Both a public listing and custom connectors** | 🤖 (`DISTRIBUTION.md`) | Small companies find it and start on Free; an enterprise gets its own server and an invoice | Two ways of selling to keep up |

### My discussion

> **Question:** a Free company uses Stockroom in **ChatGPT** and reaches its limit. It's never shown an upgrade link there. Is the limit still enforced, and why isn't it offered an upgrade?
>
> **My answer:** "Yes, exactly the same.
> - The plan check runs on every call, in every app.
> - When the Free company reaches its limit, the call is refused in ChatGPT just as in Claude.
> - Only the offer changes; the limit never does (src/billing-links.ts:20: "The limits stay the same either way.")."
>
> **Feedback:** Right, with the exact line. And the **why** of the second half: **OpenAI's plugin guidelines, section 5.1**. A plugin listed in ChatGPT's directory may not show plans, promote upgrades or link to a checkout. It **may** say a feature isn't in the current plan, and link to a page that **only describes** the plans, so a ChatGPT user is pointed to `/plans`, which has no checkout. An admin can still upgrade from Claude, where `upgrade_plan` is offered. The **rule** (no offer) lives with each directory; the **limit** lives on the server.

---

## My reflection (in my own words)

**Learned:** Each company pays for a plan, free, pro or team. According to plan the company gets units per month. Free plan can't do heavy tasks such as imports and reports because they are most expensive work. Every request is counted in units and when all units used up further calls are refused, except seeing the plan and upgrading. If 20 calls come at once, they are counted one by one. Payment method is Stripe not inside the chat. The upgrade link works only for the admin it was made for, anyone else who copy it won't get anything from it. Only Stripe's signed message changes the plan.

**Hard:** First I was confused about why the units can't live in KV. Then I remembered my Step 11 answer: KV is one minute late. A Durable Object is like one teller at a time: the 20 calls wait their turn.

**Next on my own:** How Stripe's customer portal lets a paying admin cancel or change their card.
