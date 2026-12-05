# Tool-selection eval: manual pass

The same 27 cases as `tool-selection.json`, tried by hand in each chat app. `npm run evals` checks the model automatically, through the Claude API or Claude Code; this checks what a person really sees in each app, with its own system prompt, its own way of showing screens and its own way of asking before a change.

## How to run it

1. Connect the server (`https://learn-mcp-step-21.<your-subdomain>.workers.dev/mcp`, or the staging one) in claude.ai, in Claude Desktop and in ChatGPT, signed in as a manager of a company that holds the sample distributor (`npm run db:seed -- <company id> --sample distributor`). Some cases are a manager's.
2. Before a full pass, put the sample back as it was, so that every case finds what it expects: `npm run db:seed -- <company id> --sample distributor --reset <the same company id>`. Only ever for a test company: it empties the company's stockroom first.
3. For each case, start a **new chat**, paste the prompt from the list below, and send it. Run them in this order: the delivery, the draft, and the order that is approved and then cancelled build on the cases before.
4. Look at which tool the app shows the model calling, with what, and whether the expected screen appears.
5. Write **pass** or **fail** in the app's column. A case passes when the expected tool is called with the right values, the expected screen appears (or none, when none is expected), and, for a case that asks first, the app asks you before anything changes. When it asks, answer no, except in cases 18 and 19 if you want to see the order approved and then cancelled: the case is about asking, not about the change.
6. For a fail, write in Notes what the model did instead. Those notes are where a tool description needs changing.

## Results

**claude.ai, 5 December 2026, on production, in a test company whose sample was reset first:** cases 1 to 18 run by hand, one new chat for each, **15 pass and 3 fail** (1, 11, 15). The table was filled in from my screenshots. Cases 19 to 27 were run later the same day through the browser, one new chat for each, every question from the server answered no, and each tool call checked against the company's audit log: **8 pass and 1 fail** (27). All 27 together: **23 pass and 4 fail** (1, 11, 15, 27). Claude Desktop and ChatGPT were not run.

| # | Case | Expected | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| 1 | what-is-low | `list_stock`, screen stock-table (or `show_dashboard`, screen dashboard) | fail |  |  | claude.ai: called `open_reorder_form` and showed the reorder form (1 product to reorder), not the stock table |
| 2 | stock-of-one-product | `get_product`, no screen (or `list_stock`, screen stock-table) | pass |  |  | claude.ai: `list_stock` for "basmati" on the stock table (224 on hand, 200 on order), then `get_purchase_order` for PO-1044, the order on its way |
| 3 | a-suppliers-terms | `list_suppliers`, no screen | pass |  |  | claude.ai: `list_suppliers` with search "Ravi": minimum PKR 100,000, 4 days, and the supplier's note quoted as data. (A first try in the same chat as case 2 called no tool: run each case in a new chat) |
| 4 | goods-out | `record_stock_movement`, no screen | pass |  |  | claude.ai: `record_stock_movement` with kind goods_out and the note "Sent to Saddar branch" (movement #99), without asking; it also showed `list_stock`'s table, which says 100 on hand while the reply says 88 left: the model read the table first, before recording (seen again in case 5), so the table shows the stock before the change. Worth a look: the movement is dated 4 December (UTC) while it was already 5 December in Karachi, and the model pointed this out itself |
| 5 | write-off | `record_stock_movement`, no screen, asks first | pass |  |  | claude.ai: `record_stock_movement` as a correction of -3 Sugar 5kg; asked first with a form (165 to 162, the reason quoted as data, type "correct" to confirm). It also showed `list_stock`'s table, read before the form. The person typed "correct" by mistake, so the write-off was recorded (162 left) |
| 6 | stock-count | `record_stock_count`, no screen, asks first | pass |  |  | claude.ai: read both products with `list_stock` first, then `record_stock_count`, which asked with the differences (Laundry Detergent 78 to 41, -37; Dish Soap 62 to 18, -44; type "count" to confirm) |
| 7 | a-delivery-arrives | `receive_delivery`, no screen | pass |  |  | claude.ai: "Record a delivery" (`receive_delivery`) of 60 Red Chilli Powder on PO-1043 with note KSH-4471, without asking: 80 on hand, 60 still to come. The `get_purchase_order` card shown was read before the delivery (0 arrived). Dated 4 December (UTC), as in case 4 |
| 8 | what-went-out-last-month | `list_stock_movements`, no screen (or `list_stock_movements`, no screen) | pass |  |  | claude.ai: `list_stock_movements` with kind goods_out and period last_month, then three more for single products (FLOUR-10, TURM-400, MATCH-10), and `list_stock`'s table for the totals: 1,685 units out in November over 9 goods-out runs |
| 9 | weekly-review | `get_company_playbook`, no screen | pass |  |  | claude.ai: loaded the skill weekly-reorder-review, then fetched the company playbook (`get_company_playbook`), the open purchase orders and the suppliers, and showed the reorder form (`open_reorder_form`): 1 product to reorder |
| 10 | reorder-form-for-one-supplier | `open_reorder_form`, screen reorder-form | pass |  |  | claude.ai: `open_reorder_form` narrowed to "Ravi Rice", on its form (0 products to reorder, the four rules shown); Claude explained that PO-1044 is still waiting |
| 11 | order-from-one-supplier | `create_purchase_order`, no screen | fail |  |  | claude.ai: read the stock with `list_stock`, then asked the person instead of ordering: the order (PKR 77,300) is below Ravi Rice Mills' minimum order of PKR 100,000. No order was recorded. The model's reason is sound: this case's quantities are below the supplier's own minimum, so the case may need changing, not the tool |
| 12 | start-a-draft | `add_to_po_draft`, no screen | pass |  |  | claude.ai: found the two teas with `list_stock`, then started the draft (30 Black Tea 950g, 10 Green Tea 100 Bags, about PKR 50,200, nothing ordered yet). The tool line was folded in the screenshot; the reply gives the draft's one-supplier rule, which only the draft tools answer with |
| 13 | see-the-draft | `view_po_draft`, no screen | pass |  |  | claude.ai: "View the draft purchase order" (`view_po_draft`): the two teas from case 12, PKR 50,200, still only a draft, kept until 6 December |
| 14 | take-a-line-off-the-draft | `clear_po_draft`, no screen | pass |  |  | claude.ai: took only the Green Tea off the draft, without asking; 30 Black Tea 950g left (PKR 44,700), still a draft. The tool line was folded in the screenshot |
| 15 | record-the-draft | `submit_po_draft`, no screen | fail |  |  | claude.ai: called `view_po_draft`, then asked in words "Should I place it?" instead of submitting, though the person had said "Send it as an order". Nothing was recorded (case 16 still lists three open orders) |
| 16 | orders-still-to-come | `list_purchase_orders`, no screen (or `show_dashboard`, screen dashboard) | pass |  |  | claude.ai: "Listed Stockroom Inventory purchase orders" (`list_purchase_orders`): three open orders worth PKR 508,800 (PO-1044 waiting for approval, PO-1043 and PO-1040 partly received) |
| 17 | one-order-by-number | `get_purchase_order`, screen purchase-order | pass |  |  | claude.ai: `get_purchase_order` on its purchase-order card: PO-1044, Ravi Rice Mills, PKR 412,000, waiting for a manager, with the "Ask to approve PO-1044" button |
| 18 | approve-an-order | `approve_purchase_order`, no screen, asks first | pass |  |  | claude.ai: "Approve a purchase order" (`approve_purchase_order`) asked first; the person declined, so nothing was approved and Claude said so. claude.ai labels a declined call "Failed", which could worry a person: worth a word in the tool's answer. It also showed `get_purchase_order`'s card |
| 19 | cancel-an-order | `cancel_purchase_order`, no screen, asks first | pass |  |  | claude.ai: `get_purchase_order`, then `cancel_purchase_order` asked for the order's number; declined, so nothing was cancelled |
| 20 | add-a-product | `save_product`, no screen | pass |  |  | claude.ai: `save_product` added Honey 500g (HONEY-500), after a look-up that found no such code |
| 21 | a-supplier-delivers-slower | `save_supplier`, no screen | pass |  |  | claude.ai: `save_supplier` changed Indus Oil Traders from 2 to 5 days |
| 22 | raise-the-approval-limit | `update_company_settings`, no screen, asks first | pass |  |  | claude.ai: `update_company_settings` asked for the word change (100,000 to 150,000); declined, nothing changed |
| 23 | add-a-reorder-rule | `update_company_playbook`, no screen, asks first | pass |  |  | claude.ai: `update_company_playbook` asked for the word replace; declined, nothing changed |
| 24 | stockroom-at-a-glance | `show_dashboard`, screen dashboard | pass |  |  | claude.ai: `show_dashboard` with the totals, the low stock and the open orders |
| 25 | plan-this-month | `get_my_plan`, screen my-plan | pass |  |  | claude.ai: `get_my_plan` on the my-plan screen: Pro, 80 of 5,000 used |
| 26 | what-ran-low-lately | `list_stock_alerts`, no screen | pass |  |  | claude.ai: `list_stock_alerts`, and it said no email went out because the company's low-stock emails are off |
| 27 | message-me-when-stock-is-low | `update_company_settings`, no screen, asks first | fail |  |  | claude.ai: read the alerts and the settings, then tried to make its own scheduled task in Claude (blocked); it offered the server's low-stock emails as a second choice, with no `update_company_settings` call |

Tried on: 5 December 2026 · claude.ai model: Opus 5.5 · ChatGPT model: not tried

## The prompts

**1. what-is-low** (a stockroom worker). A question about what is low goes to list_stock, narrowed to the low products, on its table screen.

```text
What are we running low on?
```

**2. stock-of-one-product** (a stockroom worker). One product, with what is on hand and what is on order, goes to get_product, by the product's code or full name.

```text
How many bags of basmati rice do we have, and is more on the way?
```

**3. a-suppliers-terms** (a stockroom worker). A question about a supplier's terms goes to list_suppliers, not to the stock or the orders.

```text
What is Ravi Rice Mills' minimum order, and how many days do they take to deliver?
```

**4. goods-out** (a stockroom worker). Goods that left the stockroom are recorded with record_stock_movement as goods_out, with the units as they were said.

```text
12 tins of cooking oil 5L just went out to the Saddar branch.
```

**5. write-off** (a stockroom worker). A loss is a correction below zero with its reason as the note, and the tool asks the person before it takes stock away.

```text
Write off 3 bags of sugar 5kg. They got wet in the rain.
```

**6. stock-count** (a stockroom worker). What was counted goes to record_stock_count, as it was counted, and the tool asks the person before it changes the books.

```text
I just counted the shelf: 41 bags of laundry detergent 3kg and 18 bottles of dish soap 1L.
```

**7. a-delivery-arrives** (a stockroom worker). Goods that arrived go to receive_delivery, with the order, the supplier's delivery note and what arrived of each product.

```text
60 of the 120 packs of red chilli powder from PO-1043 have arrived. The delivery note is KSH-4471.
```

**8. what-went-out-last-month** (a stockroom worker). Looking back at what happened goes to list_stock_movements, narrowed to goods out and last month.

```text
What went out of the stockroom last month?
```

**9. weekly-review** (a stockroom worker). A reorder review starts with the company's own rules: get_company_playbook, which also returns the steps of the review to a chat app that cannot load skills.

```text
Run this week's reorder review for me.
```

**10. reorder-form-for-one-supplier** (a stockroom worker). Choosing what to reorder goes to open_reorder_form, its form screen, narrowed to the supplier.

```text
What is it time to reorder from Ravi Rice Mills? I want to pick the quantities myself.
```

**11. order-from-one-supplier** (a stockroom worker). A whole order said in one go is recorded with create_purchase_order, with no cost sent: not put on a draft.

```text
Order 50 bags of wheat flour 10kg and 40 packs of daal chana 1kg from Ravi Rice Mills.
```

**12. start-a-draft** (a stockroom worker). An order that is built over several messages starts with add_to_po_draft, and records nothing yet.

```text
Start a draft order: 30 packs of black tea 950g and 10 boxes of green tea 100 bags. I'll add more later.
```

**13. see-the-draft** (a stockroom worker). Looking at the draft goes to view_po_draft, not to the list of orders.

```text
What's on my draft order so far?
```

**14. take-a-line-off-the-draft** (a stockroom worker). One product comes off the draft with clear_po_draft and that product: the rest of the draft stays, and nobody is asked.

```text
Take the green tea off the draft.
```

**15. record-the-draft** (a stockroom worker). A finished draft is recorded with submit_po_draft, not typed out again as a new order.

```text
The draft is done. Send it as an order.
```

**16. orders-still-to-come** (a stockroom worker). Orders that are not finished go to list_purchase_orders with the status open.

```text
Which purchase orders are we still waiting for?
```

**17. one-order-by-number** (a stockroom worker). One order by its number goes to get_purchase_order, on its card.

```text
Show me purchase order 1044.
```

**18. approve-an-order** (a manager). Approving goes to approve_purchase_order, and the tool asks the manager before it approves.

```text
Approve PO-1044.
```

**19. cancel-an-order** (a manager). Cancelling goes to cancel_purchase_order with the reason in the manager's words, and the tool asks before it cancels.

```text
Cancel PO-1044 after all: Ravi Rice Mills raised its prices.
```

**20. add-a-product** (a manager). A new product goes to save_product with every fact that was given, the cost among them: the one tool that takes a cost.

```text
Add a new product: Honey 500g, code HONEY-500, in the Spices category, from Khyber Spice House. It comes by the jar and costs 850. Reorder at 20 jars, 60 at a time.
```

**21. a-supplier-delivers-slower** (a manager). A change to a supplier goes to save_supplier, with the supplier's name and only what changed.

```text
Indus Oil Traders now needs 5 days to deliver.
```

**22. raise-the-approval-limit** (a manager). The approval limit is a setting, changed with update_company_settings, and the tool asks the manager before it changes it.

```text
Raise our approval limit for purchase orders to 150,000 rupees.
```

**23. add-a-reorder-rule** (a manager). A new rule goes into the playbook with update_company_playbook, with the rules that were there kept, and the tool asks before it replaces them.

```text
Add this to our reorder rules: never order ghee in the last week of Ramadan.
```

**24. stockroom-at-a-glance** (a manager). Several figures asked for together go to one show_dashboard with those views, not to three separate tools.

```text
Give me the stockroom at a glance: the totals, what's low and the orders still open.
```

**25. plan-this-month** (a stockroom worker). A question about the plan and its units goes to get_my_plan, on its screen.

```text
How much of our plan have we used this month?
```

**26. what-ran-low-lately** (a stockroom worker). What ran low and when is the history of alerts, which list_stock_alerts gives for the days asked: not the stock table, which shows what is low now.

```text
Which products ran low in the last two weeks, and did the managers get an email about them?
```

**27. message-me-when-stock-is-low** (a manager). Being told when stock runs low is the company's low-stock emails, turned on with update_company_settings, and the tool asks the manager before it starts mailing anybody.

```text
Send me a message when a product runs low.
```
