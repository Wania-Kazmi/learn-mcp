# Changelog

What changed in each release of Stockroom Inventory, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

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

**Production: not released yet.** Its Neon branch, sign-in database and Hyperdrive configuration were made on 2026-12-04, like staging's, and so were the two test-mode prices and the customer portal's settings at Stripe, which both environments use. It is deployed once its secrets are set and its deploy is run (see [PRODUCTION.md](PRODUCTION.md) and [RELEASES.md](RELEASES.md)). When it is, the version's id and the day go here.
