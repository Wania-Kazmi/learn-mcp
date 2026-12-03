**Live MCP URL:** https://learn-mcp-step-21.translator4.workers.dev/mcp

# Step 21: Stockroom Inventory, my capstone notes

**Done when** every Core row of the step's table is built, the extras I chose are justified here, two sample companies are proven to stay apart, the product works in Claude and ChatGPT, and `CLIENT.md` holds a real client's acceptance tests.

**Not built yet.** This file holds the design I agreed on 2026-12-04 (instruction 2). Nothing is deployed, so the address above does not answer yet. The folder is still a renamed copy of step 20.

## The product and the client

**Stockroom Inventory** is Stockroom's next product: stock and purchasing for the same small distributors and retailers that use its sales assistant. Their people run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat.

- **Staff** look up stock, record goods out and corrections, count stock, build a purchase order and send it for approval, and record a delivery.
- **Managers** do all that, and also approve or cancel purchase orders, keep the products and suppliers, set the company's rules, manage people and change the plan.

My client for `CLIENT.md` will be a classmate, playing the owner of a small grocery business.

## My decisions

Each was asked with options in the design interview.

- **Product:** Stockroom Inventory, the bootcamp's brief.
- **What the client needs, in my reading of the brief:** each company's own reorder rules, purchase orders built bit by bit, and paid plans that companies buy by themselves.
- **What it does not need yet:** answers from supplier papers, stock counts from big files, approval that waits and reminds, and alerts.
- **Sample data:** a grocery wholesaler and a corner shop, with the 15 products of my sales server.
- **One change I made.** Claude first recommended keeping the big customer's own database (the enterprise tier of step 7), because the copied code already had it, and I picked it. A second review pointed out that the step's customers are small shops, and that "cheap to keep" is not a client need. I dropped it, and Workers KV went with it.

My classmate's interview checks these choices. If it disagrees with one, I change the choice and say so here.

## The extras, and why

| Extra | Whose need | The need | Why something simpler is not enough | Cost to run |
|---|---|---|---|---|
| **Know-how** (Skills over MCP, step 10) | the shop's | Each company has its own reorder rules, its own words for stock and its own sign-off steps, and the assistant must follow them | Rules written into tool descriptions would be the same for every company | None: text in Neon and in the Worker |
| **Durable Objects** (step 11) | the shop's and Stockroom's | Counters that must be exact on every call: 20 changes a minute per person, confirmations used once, the plan's units. And the purchase-order draft a buyer builds over several messages | A counter in Postgres or KV can be passed by calls that arrive at once. An unfinished draft is not a business record | Cloudflare's Free plan covers it |
| **Self-serve plans** (Stripe in test mode, step 20) | Stockroom's | It sells to many small companies, which sign up and pay by themselves | Invoicing each company by hand does not scale past a few customers | Stripe takes 2.9% + 30¢ a charge |

## Left out, and why

- **Enterprise tier:** no enterprise customer has asked for Inventory yet. Shared tables with row-level security serve every customer.
- **Workers KV:** with one database there is nothing to look up before a call, and settings are read in the call's own transaction.
- **Search by meaning:** a supplier's terms are a few fields on the supplier, not documents to search.
- **Queues:** a stock count of up to 100 lines fits in one call and one transaction.
- **Workflows:** a manager approves in the chat, and a delivery is recorded when it arrives. Nothing has to wait or remind.
- **Tasks:** no long-running work is left once Workflows are out.
- **Events:** chat apps barely support them yet, and low stock shows on the dashboard and the stock table.
- **Resources and prompts:** the skill covers the reusable procedure.
- **Company sign-in (SSO):** small shops sign in with email.
- **Directory listing:** the product is sold directly first.

## Fallbacks

- **Skills over MCP** is still arriving in chat apps. `get_company_playbook` is a plain tool that always returns the steps of the weekly review and the company's own rules, so the job gets done without the extension.
- **Screens:** an app without MCP Apps gets each tool's text and data.
- **Confirmations:** a form where the chat app has one, and two calls with a sealed confirmation where it does not.
- **Paying:** the chat app opens Stripe's page where it can, and gets the link as text where it cannot.

## The design

### Who is who

Roles are Better Auth's: owner and admin are the **manager**, member is **staff**. The company, the person and the role come from the verified token, and the role is checked again in the sign-in database on every request. No tool takes a company or a person as input.

### Data (Neon, third normal form)

A new Neon project with one branch for production, one for staging and one for local work. Every table has `org_id` first in every key, forced row-level security and one policy for the server's user.

| Table | Holds | Key |
|---|---|---|
| `company_settings` | currency, the approval limit | (org_id) |
| `company_playbooks` | reorder rules, stock terms, sign-off steps | (org_id) |
| `audit_log`, `company_plans`, `checkout_sessions`, `stripe_events` | as in step 20 | as in step 20 |
| `categories` | name | (org_id, category_id) |
| `suppliers` | name, contact, city, lead time, minimum order, payment terms, note | (org_id, supplier_id) |
| `products` | SKU, name, category, supplier, unit, unit cost, reorder level, reorder quantity | (org_id, product_id) |
| `stock_movements` | one movement of goods: its kind, day, note, who, the purchase order of a receipt | (org_id, movement_id) |
| `stock_movement_lines` | product and signed quantity | (org_id, movement_id, product_id) |
| `purchase_orders` | number, supplier, who asked, who approved and how, who cancelled and why | (org_id, po_id) |
| `purchase_order_lines` | product, quantity, the cost agreed | (org_id, po_id, product_id) |

- **Nothing derived is stored.** The quantity on hand is the sum of a product's movement lines. What has arrived on an order is the sum of its receipts. An order's status follows from its approval and cancellation fields.
- **A company's stock changes one at a time.** One lock per company opens every stock and purchase-order write. So stock cannot go below zero, a delivery cannot exceed what is still open, and of two approvals at once only one wins.
- **The approval limit cannot be talked around.** The cost of an order is copied from the product, never taken as input. An order at or above the company's limit waits for a manager. Below it, it is approved at once and marked as under the limit. With no limit set, every order needs a manager.

### Tools (31) and screens (5)

| Tools | Who | Screen | Asks first |
|---|---|---|---|
| `list_stock`, `get_product`, `list_stock_movements`, `list_suppliers` | everyone | **stock-table** (`list_stock`) | no |
| `record_stock_movement` | everyone | | a correction that takes stock away |
| `record_stock_count` | everyone | | always, with the differences |
| `save_product`, `save_supplier` | manager | | no |
| `open_reorder_form`, `create_purchase_order` | everyone | **reorder-form** | no |
| `add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft` | everyone | | to clear a whole draft |
| `list_purchase_orders`, `get_purchase_order` | everyone | **purchase-order** card (`get_purchase_order`) | no |
| `approve_purchase_order` | manager | | always |
| `cancel_purchase_order` | manager, or the person who asked while it waits | | always |
| `receive_delivery` | everyone | | no: a delivery is recorded once |
| `show_dashboard` | everyone | **dashboard** | no |
| `get_company_playbook`, `update_company_playbook` | everyone / manager | | when replacing |
| `get_company_settings`, `update_company_settings` | everyone / manager | | when changing |
| `list_my_companies`, `list_company_members`, `invite_member`, `remove_member`, `list_audit_log` | as in step 20 | | invite and remove |
| `get_my_plan`, `upgrade_plan` | everyone / manager | **my-plan** | Stripe's page, outside the chat |

- **The dashboard** follows step 19's rule: the model picks 1 to 4 of six views (stock totals, low stock, stock by category, movements by month, open purchase orders, slow-moving stock), and the server fills them. The model never sends a figure.
- **Suggested reorders** subtract what is already on order, so a review does not order the same goods twice.
- **Plans:** Free, Pro and Team, counted in units for each company. Recording what happened (a delivery, goods out, a count) is never refused at the limit, so the stock stays true.

### Environments

Production is the Worker `learn-mcp-step-21`, and staging is `learn-mcp-step-21-staging`. Each has its own sign-in database, database connection, call counter and secrets. CI runs the tests on every push; a push to `main` goes to staging and is checked there, and production waits for my approval.

## Still to do

Everything after the design: the build (instructions 3 to 8), my classmate's interview and acceptance tests (`CLIENT.md`), the deploys, the tests in Claude and ChatGPT, the screenshots, the videos, and my reflection.
