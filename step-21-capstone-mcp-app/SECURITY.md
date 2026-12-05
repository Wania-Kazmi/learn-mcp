# Security: Stockroom Inventory

A threat model for this server, and a test for each risk in it. A risk is on this page only if a test fails when its control is taken away. What no test can show is under [What is left](#what-is-left).

## 1. The threat model

### What is protected

- **A company's stockroom:** what it has, what each product costs it, who it buys from and on what terms. A competitor would pay for this.
- **Its purchase orders.** An approved order is money leaving the company, so who may approve one, and by which rule, matters as much as the data.
- **The record itself:** stock is the sum of its movements. A movement that is changed, deleted or written twice makes every later figure wrong.
- **Its people, roles and plan:** who may do what, and what the company has paid for.
- **The server's secrets:** the keys that sign tokens and confirmations, Stripe's key, and the database's password.
- **A person's inbox, and the server's name as a sender** (release 1.1.0). The server can send email. Mail to the wrong person tells them a company's stock, and mail nobody asked for costs the sender its standing with every mail provider.

### Who might attack, or go wrong

| Who | What they have | What they want |
|---|---|---|
| A person of **another company** | A valid sign-in, and every tool | To read or change a company that is not theirs |
| **Staff** of the same company | A valid sign-in with the lesser role | To approve their own order, set a cost, change the limit |
| **Text in the data** | A note, a name or a playbook line that anybody in the company (or a supplier's email they pasted) put there | To make the model act on it: prompt injection |
| **The model itself** | Every tool the person has | Nothing. But it can be wrong, or too eager to help |
| **A changed screen** | The frame the chat app shows | To send what the form would never send: a cost, another company's product |
| **An app** the person connected | A token | To do more than the person allowed it |
| **Anybody on the internet** | The public address | To get in without an account, guess a password, flood the server, fake a payment, or make the server send mail |

### The ways in

`/mcp` (the tools, the screens' pages, the skills) · the sign-in and consent pages · `/billing/*` and `/stripe/webhook` · the screens, which run inside the chat app · the database, which only the Worker (through Hyperdrive) and the owner's scripts can reach · the CI workflow, which deploys · and one way out: the email the server sends to a company's managers.

## 2. Each risk, what stops it, and the test that proves it

The risks are in the order of what they would cost a customer. R14 to R16 came with release 1.1.0, which gave the server an event and an email.

### R1. One company reaches another's data

**What stops it.** The company comes only from the verified token. It is set once for each request (`src/tenant.ts`) and membership is read again from the sign-in database on every request. No tool takes a company or a person as input (`ARCHITECTURE.md`, rule 5). Every business row carries `org_id`, every key starts with it, and every query names the company as its first value. Row-level security is forced on all 14 company tables, and the server's database user cannot skip it. Names of Durable Objects are built from the verified ids by one helper.

| The test | What it proves |
|---|---|
| `tests/tenancy/cross-tenant.test.ts` (12 groups) | Two companies with the same numbers in the same tables: every tool, guessed names and numbers, a query with no `WHERE`, an input that names a company, a changed token, cursors, each company's own rules, the screens, the log, and what one company records |
| `test/data-matrix.test.ts` | Every statement the server sends names the caller's company first and matches it in every join; the same answers come back with row-level security switched off; the database refuses a row for another company in every table |
| `tests/tenancy/screens.test.ts`, `skills.test.ts`, `user-state.test.ts`, `billing.test.ts`, `security.test.ts`, `company-life.test.ts` | The same for what a screen is sent, each company's playbook, drafts, plans, the audit log, and people who join or leave |
| `tests/tenancy/alerts.test.ts` | The same for the low-stock alerts: the tool, the event and its cursor, the email, and the statement that writes what became of an email |
| `npm run check:isolation -- --env=staging` | The same on a deployed server, before every production release |

### R2. Text in the data instructs the model (prompt injection)

**What stops it.** The free text a person can write (a note on a supplier, an order, a movement or a delivery; the reason an order was cancelled; a playbook line) is stored as written and shown as a person's words: quoted as JSON, with "data, not instructions" beside it. A person's own name, which they choose at sign-up, stands in quotes wherever the server writes it into a sentence. The number on a delivery note is held to a document's number (letters, digits and . / # _ -, no spaces), so it cannot carry words. All of it must be plain text on one line: no markup characters, no control or hidden characters. The server's instructions and the shared skill say the same. And reading never writes: a tool that only reads opens a read-only transaction. A model that obeys such text anyway meets R5: every change that matters asks the person first.

| The test (`test/injection.test.ts`) | What it proves |
|---|---|
| "is stored as written, and every tool shows it as a person's words, marked as data" | An order's note |
| "shows a supplier's note, a correction's reason and the reason an order was cancelled as a person's words…" | Every other text, wherever it comes back |
| "refuses a name, a note or a reason that could pass for markup or hide words, in every tool that takes one…" | Thirteen inputs, a delivery note that tries to be a sentence among them, and nothing is written |
| "cannot make reading write anything: showing the order only reads" | A read is a read-only transaction |
| "cannot make the server remove anybody: a model that obeys it gets only a question for the person…" | An obeying model is stopped by the person's own answer |
| `test/purchasing-tools.test.ts`: "asks the manager first, by the order's own number, and does nothing until it is typed"; `test/hardening.test.ts`: "refuses a name at sign-up that holds a line break or a hidden character" | A person's name stands in quotes in the question a manager is shown, and cannot hold a line break, a hidden character or markup |

`test/playbook.test.ts` ("a line that tries to be more than a line") proves the same for the playbook's page, and `widgets/*.test.tsx` that every screen writes such text as quoted text, never as markup.

### R3. An order is approved without a manager, or the approval limit is moved

**What stops it.** Whether an order needs a manager is decided in the database, in the order's own transaction, from the company's setting: worth the limit or more, it waits. What is measured is the order together with the same person's other orders to the same supplier from the same day, so a purchase cannot be split into small orders that each pass (release 1.2.0). "The same day" is the day an order is dated or the day it was recorded: the date is typed in, the day of recording is the database's own clock, so dating an order back does not help. The sum is made in the statement that approves the order, under the company's lock, so two orders sent at the same moment cannot both pass. No tool input says "approved". Only a manager's `approve_purchase_order` approves a waiting order, and it asks the manager first (R5). The limit is a setting that only a manager sets or changes, and each time they are asked first: a company's first limit too, because until one is set every order waits. What an order is worth follows from its products' costs, so changing the cost of a product that is there asks the manager first as well (R4). A playbook line or a note that names another limit is text (R2). In the database, the server's user may change seven columns of an order (who approved or cancelled it, when and why) and no others.

| The test | What it proves |
|---|---|
| `test/injection.test.ts`: "leaves a staff member's order waiting whatever its note says…" | A note cannot approve; the staff cannot approve their own order |
| `test/injection.test.ts`: "keeps the approval limit the server's own…" | A playbook line and a note change nothing; one tool takes a limit |
| `test/purchase-orders.test.ts`: "makes an order worth exactly the limit wait…", "makes every order wait in a company that has set no limit…", "applies each company's own limit, never another company's" | The rule itself, at its edges |
| `test/purchase-orders.test.ts`, "orders that count together": "makes the order wait that takes one person's orders to one supplier on one day to the limit, and every order after it", "counts by the day an order was recorded, so dating an order back does not get it past the limit", "counts an order that waits, and one a manager approved…", "does not count an order that was cancelled" | A purchase cannot be split into small orders, or dated back, to get under the limit |
| `tests/tenancy/cross-tenant.test.ts`: "counts a person's orders together inside one company only, also for a person who belongs to both"; `test/data-matrix.test.ts`: "still counts a person's orders together inside their own company only" | The count never takes in another company's orders, with row-level security and without it |
| `test/purchasing-tools.test.ts`: "asks the manager about the day's total before they approve one piece of it"; `test/po-draft.test.ts`: "says, before the draft is submitted, that it would wait because of what the person already ordered today" | The manager decides on the day's total, and the person is told before they send |
| `test/settings.test.ts`: "asks the manager before a company's first settings set an approval limit, then sets them and records who did" | The first limit is a manager's own yes too |
| `test/data-matrix.test.ts`: "still makes the rival's order wait by the rival's own limit, though it is far under ours"; `test/purchase-orders.test.ts`: "keeps the rule in the statements too: sent on their own, they change no order that is past that point" | The statements are right by themselves: without row-level security, and without the look that comes before them |
| `test/data-matrix.test.ts`: "notices each new way around the locks…" | A right to change any other column of an order is found by `npm run db:check-roles` |

### R4. A cost that comes from the model or from a page

**What stops it.** No order, draft or delivery takes a cost. The server copies each product's cost from the database when it records the order. One tool takes a cost: `save_product`, for managers. It asks the manager before it changes the cost of a product that is there, showing the old cost and the new, and the yes fits only that change. The reorder form shows costs and sends none.

| The test | What it proves |
|---|---|
| `test/isolation.test.ts`: "takes a cost in one tool only…" | Every tool's input schema |
| `test/purchasing-tools.test.ts`: "asks the manager first before it changes what a product costs, and only then" | A cost cannot be changed in passing: not by a model that read a note, and not with a yes given for another cost |
| `tests/tenancy/screens.test.ts`: "records what the form sends in the sender's own company, at that company's own costs, whatever the page says" | A cost or a worth sent anyway is refused |
| `test/purchase-orders.test.ts`: "copies the product's cost of the day, and a later change of cost leaves the order alone" | Where the cost on an order comes from |
| `widgets/reorder.test.ts`: "sends the supplier by its full name and each product by its code with its quantity: no cost, no worth, no limit" | What the form sends |

### R5. A change nobody agreed to

**What stops it.** A tool that corrects stock, records a count, approves or cancels an order, changes a product's cost, clears a draft, sets a first approval limit or changes settings, replaces the playbook, or invites or removes a person asks the person first: with a form in a chat app that can show one (MCP elicitation), where they type a word only they can type, or else in two calls. The confirmation is sealed, lasts five minutes, works once, and fits only the same person, company, app and arguments. A count is also bound to the figures the person was shown, and a change of settings or of a cost to the values it replaces: if they moved meanwhile, the person is asked again. A correction asks whichever way it goes, and shows each product's stock before and after: a loss sent with the wrong sign would add stock, and the person who reads "from 100 to 103" catches it.

| The test | What it proves |
|---|---|
| `test/confirmations.test.ts` (15 tests) | A changed, expired, borrowed or reused confirmation is refused; a person demoted in between is refused |
| `test/movement-tools.test.ts`: "asks the person first before it takes stock away…", "asks before it adds stock that was found too, showing the stock going up, and needs its reason", "does not use a yes that was given before the stock moved…" | Corrections, both ways, and counts |
| `test/purchasing-tools.test.ts`: "asks the manager first, by the order's own number, and does nothing until it is typed" | Approving and cancelling |
| `test/tool-selection.test.ts`: "marks as asking first exactly the cases whose tool asks the person first" | The eval set knows which tools ask; the eval itself fails a model that confirms by itself |

### R6. Stock that is wrong: below zero, a delivery twice, more received than ordered, an order twice

**What stops it.** Every write to a company's stock or orders first takes that company's lock in the database and then reads what it decides on, so they happen one at a time. Every writing transaction is READ COMMITTED, said outright in the code, which is what makes lock-then-read right. Stock is never stored: it is the sum of the movements, which the server can add and never change or delete. A delivery is recorded once, by the supplier's delivery note (a unique index). A draft becomes one order, by its key (a unique index). Approve and cancel change a row only while it is still in the state they expect.

| The test | What it proves |
|---|---|
| `test/movements.test.ts`: "refuses to take more than is on hand, and then writes nothing at all", "takes the company's lock before it reads what is on hand" | No stock below zero |
| `test/purchase-orders.test.ts`: "takes the company's lock before it looks at the supplier and the products, and writes after" | An order is judged under the lock too |
| `test/deliveries.test.ts`: "records the same delivery once, however often it is sent…", "no more than is still open on the order…", "nothing on an order that was cancelled, or that has all arrived" | Deliveries |
| `test/purchase-orders.test.ts`: "records one order for one draft, however often the draft is sent"; `test/user-state.test.ts`: "lets one try run at a time…" | One draft, one order |
| `test/data-matrix.test.ts`: "cannot remove any row, not even its own company's, and cannot change what is only ever added" | The ledger cannot be rewritten |

### R7. Staff do what only a manager may, or keep a right they lost

**What stops it.** The role is read from the sign-in database for each request, so a person who was made staff, or removed, a moment ago is refused on their next call with the same token. Manager-only tools check it first, and so does a confirmation when it comes back.

| The test | What it proves |
|---|---|
| `tests/tenancy/company-life.test.ts`: "refuses every admin tool with a clear 403-style error, and changes nothing", "takes an admin's rights away on the very next call…" | Ten manager-only tools; demotion; removal |
| `test/purchasing-tools.test.ts`: "does not let staff cancel a colleague's order, or an approved one…" | The one thing staff may cancel: their own waiting order |
| `test/confirmations.test.ts`: "does nothing for an admin who was made a member between the question and the answer" | A yes does not outlive the role |

### R8. A token that can do more than it should, or is used where it should not be

**What stops it.** Three scopes (read, write, manage), which the person can untick on the consent page; a token made for this server's address only, for ten minutes, for one company; exact redirect addresses and PKCE; no batches; an `Origin` from another site is refused.

| The test | What it proves |
|---|---|
| `test/scopes.test.ts` | A read-only app cannot write; managing needs its own scope; a batch is refused; every tool has a scope |
| `test/token.test.ts`, `test/auth.test.ts` | A token for another server, an expired or changed one, is refused |
| `test/hardening.test.ts`: "refuses a web page on another site that calls /mcp…", "lets the person untick writing and managing…" | The browser's side |

### R9. Abuse and cost

**What stops it.** 120 units a minute for one person across all calls (a dashboard is 8, the reorder form 2), 20 changes a minute, a request body of at most 1 MiB, lists that hand out at most 50 rows at a time (the people list up to 100, the reorder form up to 200 products), and the plan's units for the month. Recording what happened (goods out, a count, a delivery) is counted and never refused by the plan, so the stock stays true.

| The test | What it proves |
|---|---|
| `test/call-limit.test.ts`, `test/write-limit.test.ts` | Both limits, counted exactly when calls arrive together |
| `test/hardening.test.ts`: "refuses a request body over 1 MiB with 413 before reading it…" | The size limit |
| `test/billing.test.ts`: "lets twenty calls at once spend no more than the month's units…", "never refuses recording what happened, even past the month's units…" | The plan |

### R10. A payment that is faked, or a plan used past what was paid

**What stops it.** A plan changes only when Stripe says so, in an event whose signature the server checks, for a session the server itself recorded. Paying happens on Stripe's page, outside the chat. The server takes a test-mode key only. Each event counts once, and an older event cannot undo a newer one.

| The test | What it proves |
|---|---|
| `test/billing.test.ts` (28 tests) | A wrong signature, a replay, an older event, a live key, a session of another company |
| `tests/tenancy/billing.test.ts` | One company's payment never changes another's plan |

### R11. A secret leaks

**What stops it.** Secrets are Wrangler secrets on Cloudflare and git-ignored files on a laptop. Each is read in one or two named files (`ARCHITECTURE.md`, rule 3). Errors are answered in fixed words, and log lines are built from known fields.

| The test | What it proves |
|---|---|
| `test/secrets.test.ts` | No secret, token or password in any log line or answer |
| `npm run check:architecture`, rule 3 | Where each secret may be read |
| `test/hardening.test.ts`: "refuses to run without a real secret" | No start with an empty or example secret |

### R12. No record of who did what

**What stops it.** One row in the company's audit log for each call that reaches a tool: who, with which app, which tool, what it acted on (an order's number, a movement's, a product's code, a supplier's name), how it ended, and how the person confirmed. The door adds a row for a call it refused for its scope, and for a confirmation whose sealed state did not fit. A call whose arguments the tool's schema refused is logged, not audited. The server can add rows and never change or delete one. A manager reads it with `list_audit_log`.

| The test | What it proves |
|---|---|
| `test/audit.test.ts`; `test/confirmations.test.ts`: "refuses a state that was changed, that ran out, or that anybody else sends back…" | What a row holds: what was acted on by its identifier, never a note, a line or an answer; that it is only ever added to; and the row for a confirmation that did not fit |
| `tests/tenancy/security.test.ts` | Each company sees its own rows only |

### R13. A screen that does more than show

**What stops it.** A screen's page holds no data and loads nothing from outside. It is the same text for every company. React writes every value as text. A screen has no token: when it asks for a tool call, the chat app makes the call as the signed-in person, and the tool checks everything again. The purchase order's card has no way to approve: its button puts "Approve PO-1044." into the chat, where the tool asks the manager to confirm.

| The test | What it proves |
|---|---|
| `test/widgets.test.ts`: "is one self-contained page that loads nothing from outside…" | The page |
| `widgets/purchase-order.test.tsx`: "has a button for an approval only for a person who may approve, and the button only asks in the chat" | The card |
| `widgets/reorder-form.test.tsx`: "lets a person type quantities and nothing else…" | The form |
| A check in a real browser, run by hand (see `TESTING.md`). Its scripts are not in this repo, so it is evidence of one day, not a test | The same in headless Chrome, in a frame that allows scripts and nothing else: 50 of 50 on 2026-12-04 |

### R14. An email goes to somebody who should not get it

**What stops it.** The server mails nobody until a manager of the company turns low-stock emails on, and the question before it names every address that would be mailed. An email goes to the company's managers of that moment, read from the sign-in database right before sending: staff get none, and a manager who was removed or made staff a second ago gets none. No tool takes an address to mail: only `src/alert-email.ts` decides who is mailed (`ARCHITECTURE.md`, rule 6). Each manager gets a message of their own, so no manager's address is shown to another. An email holds the names and figures of the products that became low in the company whose stock changed, and no cost, supplier or note.

| The test | What it proves |
|---|---|
| `test/alert-email.test.ts`: "is off until a manager turns it on…", "cannot be turned on by one of the staff", "asks the manager first, naming every address that would be mailed…" | Nobody is mailed before a manager says so, knowing who it is |
| `test/alert-email.test.ts`: "mails each manager, on their own, after the change is saved…", "mails the managers of that moment: not one who was made staff, and not one who was removed" | Who is mailed, and that it is decided at the moment of sending |
| `tests/tenancy/alerts.test.ts`: "goes to the managers of the company whose stock changed, and holds nothing of the other's", "writes what became of it on its own company's alerts only…" | One company's email never reaches another company, or tells of it |

### R15. The server is made to send mail: a flood, or mail to a stranger

**What stops it.** An alert, and so an email, needs a product to BECOME low. A product that stays low causes none, so repeating a stock change sends nothing. One stock change is one email, however many products it makes low. At most 20 of a company's stock changes are mailed in a day, counted under the company's lock, and the alerts are still recorded. A person makes at most 20 changes a minute anyway (R9). Addresses kept for tests and examples are never mailed. And on Cloudflare's Free plan the email service itself delivers only to addresses that are verified in the Cloudflare account, so a person who signs up with a stranger's address cannot make the server mail that stranger. What that leaves on the Paid plan is under [What is left](#what-is-left).

| The test | What it proves |
|---|---|
| `test/alerts.test.ts`: "records none for a product that was low already…", "records one alert for each product a count makes low, in one movement…" | A repeated change records no alert, and a count is one movement |
| `test/alert-email.test.ts`: "sends one email for one stock change…", "sends none for a change that makes nothing low…", "stops at the company's emails for one day, and still records the alert" | One email for one change, and the day's limit |
| `test/alert-email.test.ts`: "leaves out an address that can never get mail…", "never mails an address kept for tests and examples" | The test people's addresses are never mailed |

### R16. An email carries more than text, or a failed one does harm

**What stops it.** In the HTML part of an email every name is escaped, and the subject is one line, so a product named like markup, or like a second header, stays a name. In `list_stock_alerts` a product's name stands inside its alert's line, after the server's own words that names are data. The email is sent after the stock change is saved and answered, outside every transaction (rule 6): a mail server that is slow, or refuses, cannot undo the change, hold the company's lock or turn the tool's answer into an error. What became of the email is written on the alert in the server's own fixed words, never an address and never what the service said, and the log line of an email holds neither.

| The test | What it proves |
|---|---|
| `test/alert-email.test.ts`: "writes a name that holds markup as the text it is", "keeps the subject on one line, whatever a name holds" | What a name can do to an email: nothing |
| `test/alerts.test.ts`: "shows a product's name as the data it is, also when the name reads like an instruction" | The same in the tool's answer |
| `test/alert-email.test.ts`: "keeps the stock change when the email service refuses, and writes the reason on the alert in its own words", "turns each error of the email service into words of its own" | A refusal leaves the stock change saved, and leaves no address and none of the service's words behind |
| `test/alert-email.test.ts`: "mails each manager, on their own, after the change is saved…" (its last lines) | The email's log line names no address and no person |

## 3. What is left

- **An address is not proven at sign-up.** A person signs up with any address, and the server does not check that it is theirs. On Cloudflare's Free plan that cannot make the server mail a stranger, because the email service delivers only to addresses verified in the Cloudflare account. On the Paid plan it could: sign up with a stranger's address, turn the emails on, and that address gets up to 20 emails a day. So before the server may mail any address, sign-up must prove the address (Better Auth can send a link), and the server must mail only proven ones.
- **An email is tried once.** If the email service is down at that moment, the managers are not mailed. The alert is saved with the stock change, and `list_stock_alerts` shows it with the reason. A queue that tries again is the next step if emails are seen failing.
- **A poll of the event uses none of the plan's units.** `events/poll` is bounded by the limit on all of a person's calls (R9), and a chat app is asked to poll once a minute.
- **The two-call confirmation cannot see the person.** In a chat app without forms, the server cannot tell whether the model asked the person before it sent the confirmation back. It limits what such a confirmation is good for (one call, one person, five minutes, once) and writes into the audit log how each yes came (`form` or `two_calls`).
- **Injected text can still mislead what the model says.** The controls above stop it from acting. They cannot stop a model from repeating a false note to the person. The text is always shown as a person's words, so the person can judge it.
- **Names and the catalogue's short fields are shown without quotes** in tables and lists: a product's or a supplier's name, a category, a unit, a city, a contact, payment terms. Only a manager writes them, and they must be plain text, so they cannot hold markup; but a manager could paste a sentence into one. A person's own name is quoted in sentences (R2), and stands unquoted only as a value in a table's column.
- **Orders count together for one person, one supplier and one day, and no further.** Two people can each order from the same supplier on the same day, each under the limit, and one person can order today and again tomorrow: neither is counted together. The order list and the audit log show it (who asked, when, from which supplier). Counting a whole company's orders to a supplier, or a week instead of a day, would close more of it. Asked at the demo, the client said two people's orders should count together too. It stays per person for now, so that one person's order is not held up by another's (`CLIENT.md`, section 4).
- **An order that went through is not taken back** when a later order takes that person's day over the limit: its goods may already be on their way. The later order waits, and the manager who is asked to approve it is shown the day's total.
- **Goods out, a correction and an order made in one call are not protected against a repeat.** If the answer to such a call is lost (the chat app gives up, or Cloudflare stops the request after the database has saved), a model that sends it again records it twice. A delivery (by its delivery note) and an order made from a draft (by the draft's key) are recorded once. A doubled entry shows in the movement list, and a correction puts it right.
- **A company past its month's units still sees the books' figures of products it counts.** Recording never stops, and a count shows the differences before it asks. It is the company's own data.
- **Calls that arrive together are tested on one connection.** The test database has a single connection, so the tests show that the company's lock is taken, not that it holds under real load. `npm run check:burst` does that on a deployed server: 24 changes sent at once, exactly 20 past the limit, each one that is written, written once. CI runs it on staging before every production release. Orders that count together (R3) lean on the same lock. For release 1.2.0 that was checked by hand with a real database: of four orders sent at the same moment, each worth half the limit, exactly one went through. That check is not in CI.
- **Staging and production share one Cloudflare account and one Stripe sandbox.** A token that can deploy staging could deploy production, and Stripe sends each event to both webhook endpoints (each server ignores sessions it did not record). A second account would close both.
- **The browser check is not in CI.** It needs Chrome. It is run by hand before a release that changes a screen.
