# Changelog

What changed in each release of Stockroom Inventory, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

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

**Not deployed yet (2026-12-05).** Staging and production still answer as 1.0.0.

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
