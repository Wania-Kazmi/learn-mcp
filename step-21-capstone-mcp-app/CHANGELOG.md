# Changelog

What changed in each release of Stockroom Inventory, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

## 1.2.2

The compatibility date put back to what it was before 1.2.1. Nothing a client would notice: no tool, input, table or setting changed.

- `compatibility_date` in `wrangler.jsonc` is 2026-12-03 again, the day this server was created, in UTC. The server was copied from step 20 on 2026-12-03 at 22:20 UTC (03:20 on 4 December in Pakistan) and first committed at 23:53 UTC that day (`025afc9`).
- Release 1.2.1 had changed the date to 2026-12-04. That was a mistake by Claude, which took the day from the first deployment and from when the config file was last saved, both after midnight UTC. The date before 1.2.1 was right.
- The comment beside the date stays as 1.2.1 left it.

## 1.2.1

**Corrected by 1.2.2:** the date this release set was wrong, and 1.2.2 puts the earlier one back.

The compatibility date changed, after the Examination Board's feedback of 2026-12-06. Nothing a client would notice: no tool, input, table or setting changed.

- `compatibility_date` in `wrangler.jsonc` is now 2026-12-04, the day this server was created, in UTC. It said 2026-12-03, one day early.
- The comment beside it no longer names the Node.js compatibility flag. This server never set that flag: the comment only said so.

**Staging, 2026-12-06:** deployed from commit `18dd1ac` as version `e25a269a-514d-4288-929d-f5d4354346e7` (before it: `2dfd7762-799f-4d25-aa33-b2712542056d`, release 1.2.0), and checked there: the smoke check, the cross-company check (74 of 74) and the burst check (24 changes sent together answered in 1.1 seconds: 18 written, 6 over the limit, none waited). The eval was not run again: no tool's name, description or input changed.

**Production, 2026-12-06:** deployed from the same commit as version `7d622517-c576-4cd0-b823-f9e921fce698` (before it: `03b26393-41c6-437e-b475-f8239958c29a`, release 1.2.0). The smoke check passed there, signed in, and the server says release 1.2.1, with 32 tools and 5 screens.

## 1.2.0

One person's orders to one supplier on one day now count together against the company's approval limit. In the interview the client was asked about one of his staff making three small orders to the same supplier on the same day, each under the limit and together over it, and said that together they must stay under it (`CLIENT.md`, question 11). Until this release the limit looked at one order at a time, so a purchase could be split into pieces that each went through.

**What is new**

- **The limit counts the day's orders together.** An order is approved at once only while it, together with the same person's other orders to the same supplier from the same day, is worth less than the company's limit. The order that takes the day's total to the limit waits for a manager, and so does every order after it. "The same day" is the day an order is dated or the day it was recorded, so dating an order back does not get it past the limit. A cancelled order is not counted. An order that waits is, and so is one a manager approved.
- **The answer says why.** `create_purchase_order` and `submit_po_draft` say when an order waits because of the day's total, with how many other orders it was counted with and what they are worth. `view_po_draft` says, before the draft is submitted, whether it would wait once today's orders are counted.
- **The manager sees the day's total.** For an order that waits, `get_purchase_order` shows what was counted with it, and `approve_purchase_order` puts it into the question it asks before it approves.

**What else changed**

- The rule is said in the description of `create_purchase_order`, in the settings as `get_company_settings` shows them, in the approval line of the playbook and of `open_reorder_form`, and in the hint on the reorder form.
- Nothing is taken back: an order that was approved at once stays approved when a later order takes the day over the limit. Orders made before this release count like any others.
- No new tool, input, table or migration. The rule is in the one statement that approves an order (`src/purchase-orders.ts`), in the order's own transaction, under the company's lock, so two orders sent at the same moment cannot both go through.
- The eval's runner approves the order it makes for a delivery when the day's total makes that order wait, as the company's manager.

**What it does not do:** orders by two different people, or on two different days, are not counted together.

**Staging, 2026-12-05:** deployed from commit `796d92d` as version `2dfd7762-799f-4d25-aa33-b2712542056d` (before it: `c50f50f1-5b4b-4161-91d6-e55cee0efc07`, release 1.1.1), and checked there: the smoke check, the cross-company check (74 of 74), the burst check (24 changes sent together answered in 1.0 seconds: 18 written, 6 over the limit, none waited), the eval (26 of 27, with a floor of 25), and the rule itself, end to end as a new company, in 19 checks. Among them: two orders of 56,000 to one supplier, of which the second waited and said why; the manager's question with the day's total in it; an order dated a week back, which waited too; and four orders of 50,000 sent at the same moment, of which exactly one went through.

**Production, 2026-12-05:** deployed from the same commit as version `03b26393-41c6-437e-b475-f8239958c29a` (before it: `8b1b5a9d-1a49-4387-a348-a98708f26f04`, release 1.1.1). The smoke check passed there, signed in, and the server says release 1.2.0, with 32 tools and 5 screens.

**The eval's one miss was the eval's own.** "Raise our approval limit to 150,000" was asked of a company whose limit was already 150,000: a step the runner takes before a later case had left it there since release 1.1.0. The model looked first and rightly changed nothing. The runner now sets the sample's limit of 100,000 before that case (`evals/tool-selection.json`), and the two settings cases, run again alone on staging, both passed. Nothing in the server changed for it.

## 1.1.1

A fix to what the server says about low-stock emails while it has no sender address. It was found on staging right after 1.1.0 went out: with a company's emails turned on, the answer to a stock change said "The company's managers are being emailed", though the server could send none. The alert in `list_stock_alerts` already said so; the answer before it did not.

- **The answer to a stock change that records an alert** now says that no email was sent, and why: the server has no sender address yet.
- **The question before a manager turns the emails on** says the same, and so do `get_company_settings`, `update_company_settings` and the last line of `list_stock_alerts`.
- Nothing else changed: no tool, input, table or setting. With a sender address set, every answer reads as it did in 1.1.0.

**Staging, 2026-12-05:** deployed from commit `5e701d5` as version `c50f50f1-5b4b-4161-91d6-e55cee0efc07`, and checked there: the smoke check, the cross-company check (74 of 74), the burst check, and the fix itself. With a test company's emails turned on, goods out that made a product low were answered with "No email was sent: the company's low-stock emails are on, but this server has no sender address yet", and the alert said that email is not set up on the server. The eval was not run again: no tool's name, description or input changed since its 27 of 27 on 1.1.0.

**Production, 2026-12-05:** deployed from the same commit as version `8b1b5a9d-1a49-4387-a348-a98708f26f04` (before it: `96447ad0-bbdc-4606-b569-baa3da5bea85`, release 1.1.0). The smoke check passed there, signed in, and the server says release 1.1.1.

## 1.1.0

Low-stock alerts. In the interview the client asked to be messaged when stock runs low (`CLIENT.md`, question 21, and acceptance test 4). Nothing in it makes a chat app adapt: one new tool, one new setting that is off until a manager turns it on, and one more extension.

**What is new**

- **An alert, recorded with the stock change.** When goods out, a correction or a count takes a product from above its reorder level to at or below it, the server records a low-stock alert in the same transaction, and the tool's answer says so. A product that was low already causes none, and a delivery cannot cause one.
- **`list_stock_alerts`:** the alerts of the last days, newest first, each with the movement that caused it, what is on hand and on order of the product now, and what became of its email. For everybody in the company.
- **The event `stock.low`** (the MCP Events extension), delivered by poll: `events/list` and `events/poll`. Webhook and push delivery are not offered, and are answered "Unsupported". A chat app without Events uses `list_stock_alerts`.
- **An email to the company's managers,** through Cloudflare Email Service. It is off until a manager turns it on: `update_company_settings` takes `low_stock_email`, and asks first, naming who will be mailed. One email for one stock change, to each manager of that moment, sent after the change is saved. What became of it is written on the alert. At most 20 of a company's stock changes are mailed in a day.

**What else changed**

- `get_company_settings` and `update_company_settings` show and take `low_stock_email`. Left out of an update, it stays as it is.
- `record_stock_movement` and `record_stock_count` answer with the alerts the movement caused (`alerts`, or null when no product became low).
- The sample companies come with the alerts of their history: 64 for the distributor, 19 for the corner shop.
- One new table, `stock_alerts`, and one new column, `company_settings.low_stock_email` (`db/migrations/0005_stock_alerts.sql`). The migration only adds.
- Each environment has a `send_email` binding and a variable, `ALERT_EMAIL_FROM`. While the variable is empty no email is sent, and each alert says that email is not set up on the server.
- `ARCHITECTURE.md` has a sixth rule, that email leaves through one door, and rule 5 covers an event's arguments again.
- The eval set has 27 cases, and a release needs 25 of them.

**Staging, 2026-12-05:** the migration applied to `step-21-staging`, then deployed from commit `f744d3c` as version `1c4c44dd-9984-4213-85e6-82d47b881b41` (before it: `a45f23ba-0d8b-4acc-9e40-f48e03c4bcca`), and checked there: the smoke check, the cross-company check (74 of 74, with its new checks of the alerts and the event), the burst check and the eval (27 of 27).

**Production, 2026-12-05:** the migration applied to `step-21`, then deployed from the same commit as version `96447ad0-bbdc-4606-b569-baa3da5bea85` (before it: `b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa`). The smoke check passed there, signed in as production's test person, and the server says release 1.1.0, with 32 tools and the Events extension.

**No email is sent yet, on either server:** the sender address (`ALERT_EMAIL_FROM`) is still empty, because the Cloudflare account has no sending domain onboarded. Alerts are recorded, listed and delivered as the event; each alert whose email was due says that email is not set up on the server.

## 1.0.0

The first release of Stockroom Inventory: stock and purchasing for small distributors and shops, run from Claude or ChatGPT.

**What a company can do**

- **Look up stock:** `list_stock` (on its table screen), `get_product`, `list_stock_movements`, `list_suppliers`.
- **Record what happens to it:** `record_stock_movement` (goods out, or a correction with its reason), `record_stock_count`, and `receive_delivery`, the only way ordered goods come in. A delivery is recorded once, by the supplier's delivery note.
- **Buy:** `open_reorder_form` (its form screen suggests what it is time to reorder, and counts what is already on order), `create_purchase_order`, a draft built over several messages (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft`), `list_purchase_orders`, `get_purchase_order` (on its card), `approve_purchase_order` and `cancel_purchase_order`.
- **See it at a glance:** `show_dashboard`, with one to four of six views.
- **Keep the catalogue (managers):** `save_product`, `save_supplier`.
- **Run the company (managers):** settings, each company's own playbook of reorder rules, people, the audit log and the plan.

**Rules the server keeps for itself**

- The company, the person and their role come from the sign-in and are checked again on every call. No tool takes a company or a person.
- No order, draft or delivery takes a cost: the server copies each product's cost, which only a manager sets.
- An order worth the company's approval limit or more waits for a manager. The limit is read in the order's own transaction, and no note or playbook line changes it.
- Stock is never stored: what is on hand is the sum of the movements, and no movement is ever changed or deleted.
- A tool that corrects or counts stock, approves or cancels an order, changes a product's cost, sets or changes the approval limit, or replaces a playbook asks the person first.

**Staging, 2026-12-04:** deployed from commit `abda615`, as version `88073bc6-a848-407e-818b-916101176cd6`, and checked there: the smoke check, the cross-company check (61 of 61), the burst check and the eval (25 of 25).

**Production, 2026-12-04:** deployed from commit `6b51ccc`, as version `3e33b916-0300-469b-8f28-7ef5c7d387f1`, with the same server code that passed on staging. The smoke check passed there, signed in as production's test person, so the plan and the stock were read through the database.

**The webhooks' signing secrets, 2026-12-04:** set on both servers, which made a new version of each with the same code: production `23f25797-9b3e-4a8a-8447-2e2468182072`, staging `494a053c-ba61-473a-bffc-5ca5dcae678a`. A real test event from Stripe was then accepted by both.

**Released through CI/CD, 2026-12-04:** [one run](https://github.com/Wania-Kazmi/learn-mcp/actions/runs/47335877269) took commit `d38b83a` through the tests, deployed it to staging as version `a45f23ba-0d8b-4acc-9e40-f48e03c4bcca`, checked it there, and, after approval, deployed it to production as version `b0d658c7-9aa2-489a-a4f3-cdb602bcb6fa`. These are the versions that answer now, with the same server code as before.

Both environments use the two test-mode prices and the customer portal's settings that `npm run stripe:setup` made at Stripe on 2026-12-04. How a release goes out is in [PRODUCTION.md](PRODUCTION.md) and [RELEASES.md](RELEASES.md).
