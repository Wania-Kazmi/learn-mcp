# Distribution: listing Stockroom in Claude's and ChatGPT's directories (step 20)

What it would take to list this server publicly, checked against each directory's own rules (read on 2026-12-04; sources at the end). Nothing here has been submitted: step 20 asks for the materials and the checklist, not the submission.

## A public listing, or a custom connector?

| | Public listing | Custom connector |
|---|---|---|
| Who finds it | anyone browsing the directory | only the people given the URL |
| Review | the directory's review, before listing | none |
| Fits | Stockroom's small distributors and retailers, who sign up on their own | one client's own server (an enterprise company with a database of its own), set up by its admin |

**Stockroom's choice: both.** The shared server is listed in Claude's directory, so new companies can find it and start on Free. An enterprise client gets the same server as a custom connector (its admin adds the URL), with an operator-given plan (`npm run plan -- set`) and an invoice, not Stripe Checkout.

## Claude's Connectors Directory

### The review criteria, checked

| Criterion (claude.com/docs/connectors/building/review-criteria) | Stockroom | How it is known |
|---|---|---|
| Remote server, reached over `https://` | `https://learn-mcp-step-20.translator4.workers.dev/mcp`, Streamable HTTP | deployed (step 20's NOTES.md) |
| OAuth 2.0 for an authenticated service | Better Auth's OAuth server: CIMD and dynamic registration, PKCE, consent with scopes | `test/auth.test.ts`, `test/scopes.test.ts` |
| Every tool has a title and `readOnlyHint` or `destructiveHint` | all 33 tools | `test/sales.test.ts` ("tells the client truthfully what each tool does") |
| Tool names of 64 characters or fewer | the longest is 24 (`answer_business_question`) | |
| No tool mixes reading and writing | each tool reads, or adds, or changes; `upgrade_plan` changes nothing here (it opens Stripe's page) | the same test |
| Descriptions match behaviour; no hidden or encoded instructions; no interfering with other tools | descriptions are plain text, tested as the model sees them; no description mentions another server | `test/tool-selection.test.ts`, the eval runs |
| Every tool answers with valid parameters; clear errors | every tool is called with good arguments in the tests | `test/every-tool.ts`, `tests/tenancy/cross-tenant.test.ts` |
| Does not query Claude's memory, chat history or files | it reads only its own database | |
| First-party API | Stockroom's own server and data | |
| Not for money transfers | no money moves through a tool: `upgrade_plan` sends the person to Stripe's page, and the webhook changes the plan | `test/billing.test.ts` |
| Tested in MCP Inspector and as a custom connector | the manual passes (`evals/manual-pass.md`, `evals/dashboard-manual.md`, `CLIENT-TEST-PLAN.md`) | **still owed: the step 20 manual pass** |

### The submission (claude.com/docs/connectors/building/submission)

| Field | Stockroom |
|---|---|
| Server name (100 characters) | Stockroom |
| One-liner (200) | Ask about your company's sales, orders and stock in plain words, with dashboards, reports and order forms on screen. |
| Description (2,000) | Stockroom connects Claude to your company's own sales data: orders, customers, products, policies and reports. Ask how last quarter went and get a dashboard; record an order with a form; import a CSV of orders; make a year-end report that an admin approves. Every company sees only its own data, every change is in an audit log, and nothing destructive happens without the person's yes. Free to start; Pro and Team add units, bulk imports and sales reports. |
| Categories | Sales; Business operations |
| Documentation URL | the GitHub page of this step (to be replaced by a product page) |
| Privacy policy URL | **still owed**: the draft below, published at a stable address |
| Support contact | **still owed**: a support email of Stockroom's |
| Icon | **still owed** |
| URL slug (permanent) | `stockroom` |
| Authentication | OAuth 2.0 (this server's own) |
| Screenshots (MCP Apps: 3 to 5 PNG, at least 1,000 px wide, no video or GIF) | see "Screenshots" below |
| Test & launch | every tool run, through the manual passes; no credentials in the portal |
| Badge | "Interactive", for a connector with screens |

## ChatGPT's plugin directory

OpenAI's plugin guidelines, section 5.1, read on 2026-12-04:

- a listed plugin may not **show subscription plans, start subscriptions or promote upgrades**, nor link to a checkout or a page that starts one;
- it **may** say that a feature is not in the user's current plan, and link to a page that only describes the plans;
- people may use what they already pay for, signed in to their account.

**What Stockroom does for it.** The limits are the same in every app: the plan is checked on the server. An app from `chatgpt.com` or `openai.com` (named by its CIMD address) is never offered an upgrade: `upgrade_plan` is not registered for it, a limit message names no checkout, `get_my_plan` carries no upgrade link, and both point only to `/plans`, which describes the plans and has no checkout. For a separate listing build, `UPGRADE_OFFERS: "off"` in `wrangler.jsonc` does the same for every app. Tests: `test/billing.test.ts` ("never offers an upgrade to an app from ChatGPT's sites", "describes the plans on a page with no checkout on it").

The submission itself (developers.openai.com/plugins/deploy/submission) was not read for this step: read it before submitting.

## The privacy policy (draft)

> **Stockroom privacy policy** (draft, not yet in force)
>
> **Who we are.** Stockroom provides a sales assistant that a company connects to Claude or ChatGPT.
>
> **What we keep.** Your account (name, email, a hashed password), the companies you belong to and your role; your company's sales data that your company puts in (orders, customers, products, policies, reports, settings); a log of who did what in your company (which tool, when, what it acted on, never what was typed or answered); and, if your company pays, its plan and the ids Stripe gives it. We do not keep card numbers: payment happens on Stripe's page, and Stripe keeps them under its own privacy policy.
>
> **What we do not keep.** Your conversations with Claude or ChatGPT. The chat app sends us only the tool calls the model makes.
>
> **Where.** On Cloudflare (the server and the sign-in database) and Neon (the sales database), in Singapore. Searches by meaning use Cloudflare Workers AI.
>
> **Who sees it.** People of your own company, as their role allows. Never another company: each company's data is kept apart by row-level security, and an enterprise company may have a database of its own. Our operators only to run the service.
>
> **How long.** As long as your company uses Stockroom; events after 7 days; the audit log as long as the company's data. Ask us to delete your company's data and we do, within 30 days.
>
> **Contact.** (support email)

## The terms (draft)

> **Stockroom terms** (draft, not yet in force)
>
> 1. Stockroom is offered as it is. Check figures that matter before you act on them: a forecast is an estimate.
> 2. Your company's data is yours. You give us the right to store and process it only to run the service for you.
> 3. Plans: Free, Pro and Team, as described at `/plans`. A paid plan renews monthly through Stripe until it is cancelled; it ends at the end of the paid month. Units start again on the first day of each month (UTC); unused units do not carry over.
> 4. You may not use Stockroom to reach another company's data, to flood it with calls, or to resell it without our agreement.
> 5. We may change these terms with 30 days' notice by email.

## A test account for reviewers

- **A company of its own**, made by signing up on the production server, never a client's: `npm run db:seed -- <company id>` gives it the sample data, `npm run embed -- <company id> --policies standard` its policies, and `npm run plan -- set <company id> team` the Team plan, with no Stripe involved.
- **Two people**: an admin and a member, so that the admin-only tools can be seen refusing the member.
- **Credentials only through the directory's own secure field**, never in this repo, a prompt or an email; a password used nowhere else, changed after the review.
- **What to try**, in the reviewer notes: `CLIENT-TEST-PLAN.md`, sections 2, 3, 7, 10 and 11, with Stripe's test card in test mode.

## Screenshots

| Directory | What | Shots |
|---|---|---|
| Claude (3 to 5 PNG, 1,000 px or wider) | the screens | the dashboard (CLIENT-TEST-PLAN 10.1), the sales chart (2.3), the order form (3.2), the report (4.4), the plan screen (11.5) |
| ChatGPT | the same screens, from ChatGPT | the dashboard, the sales chart, the plan screen without an upgrade button |
| This step's submission | `claude.png` and `chatgpt.png` | a usage limit reached (11.3, 11.7) and `get_my_plan` after a test-mode upgrade (11.5) |

## What is still missing before a real submission

1. **The step 20 manual pass** in claude.ai, Claude Desktop and ChatGPT (`CLIENT-TEST-PLAN.md`, section 11), and the screenshots.
2. **A privacy policy and terms at stable addresses**, reviewed by someone who knows the law where Stockroom is registered: the drafts above are not legal advice.
3. **A support email and an icon.**
4. **Live payments.** Stripe runs in test mode only, and the server refuses a live key. A live account needs a business in a country Stripe supports, its own activation, and a decision on taxes; then a new release that takes a live key, on purpose.
5. **Cancelling and changing a card.** Stripe's customer portal is set up (`npm run stripe:setup`), but the chat opens it only when a company on Pro upgrades to Team. A "manage billing" link for the admins of a paying company, in `get_my_plan`, would let them cancel or change a card themselves.
6. **ChatGPT's submission page**, to read before submitting.
7. **A product page** for the documentation link, instead of the GitHub folder.
8. **Before live payments, Stripe's advice:** Stripe Tax set up with a registration where Stockroom must collect tax (turning on `automatic_tax` alone collects nothing); the events about disputes, refunds and early fraud warnings handled; and a restricted key (`rk_`) with only the permissions the server uses, instead of a secret key.

## Sources (read on 2026-12-04)

- Claude: [review criteria](https://claude.com/docs/connectors/building/review-criteria), [submission](https://claude.com/docs/connectors/building/submission), [directory or custom connector](https://claude.com/docs/connectors/building/directory-vs-custom).
- OpenAI: [plugin guidelines, Commerce and monetization](https://developers.openai.com/plugins/plugin-guidelines#commerce-and-monetization).
- MCP: [elicitation, URL mode](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation).
- The book: [17.9 How do you charge for a connector?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/charging-for-a-connector/), [20.15 Where does the check of who has paid go?](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/how-the-pieces-fit/#where-does-the-check-of-who-has-paid-go), [field guide F2](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/field-guide-mcp-apps/#f2-the-interactive-connector-checklist).
