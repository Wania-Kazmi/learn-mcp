**Live MCP URL:** https://learn-mcp-step-15.translator2.workers.dev/mcp

# Step 15: Events, my notes

**Done when** the server lists two events, `order.created` and `sales.threshold_reached`, to a chat app that asks; records each in the same transaction as its order; gives them by `events/poll` from a cursor, and by signed webhooks, through a queue, to addresses that first showed they want them; never gives one company's events to another, nor takes a cursor or a subscription across companies or people; stops delivering to a member who was removed; offers `list_recent_events` to chat apps without Events; and the step 14 tools still work.

How the companies and the people are kept apart, with every place that touches their data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server, in a company that holds the sample data.

**Claude: a monthly sales target is set, and an order reaches it** (`claude.png`)

![Claude asked to set the monthly sales target to Rs 20,000. The company had no settings yet, so it asks for the fiscal year's first month and the large-sale amount, then updates the company settings. Asked to record an order for Lahore Traders of 10 Cooking Oil 5L, it records order SO-1124, Rs 31,500, and notes that December has now reached the target](claude.png)

**Claude: the company's recent events** (`claude-2.png`)

![Claude asked what happened lately in the company. It lists the recent events of Stockroom Step 15: order SO-1124 for Lahore Traders was recorded, worth Rs 31,500, and December reached its Rs 20,000 monthly target with that order](claude-2.png)

Claude does not support the Events extension yet, so it reads the two events with the tool `list_recent_events`, the way in for a chat app without Events.

**ChatGPT, second company: the target saved, an order recorded, the events listed** (`chatgpt.png`)

![ChatGPT told to use Rs 10,000 as the large-order amount and save the Rs 20,000 monthly target: Stockroom saved it. Asked to record an order for Lahore Traders of 10 Cooking Oil 5L, it records order SO-1125, Rs 31,500, a large sale. Asked what happened lately, it shows the two orders of the past 7 days, SO-1124 and SO-1125, Rs 63,000 together](chatgpt.png)

In ChatGPT the first order (SO-1124) was recorded before the target was saved, so December was already over Rs 20,000 when the target arrived. The event `sales.threshold_reached` is recorded only by the order that takes a month from under its target to it or over it, so this company's log holds two `order.created` events and no target event. That is the rule working, and the target event was seen in Claude.

## What I built

The step 14 server, with the MCP Events extension (`io.modelcontextprotocol/events`):

- **Two events.** `order.created`: an order was recorded, by `create_order` or by placing a draft. `sales.threshold_reached`: a month's sales reached the company's monthly sales target, once for that month and target.
- **The company's event log,** a table in Neon (migration 0021), written in the same transaction as the order. Each event has a position in its company's log, counted per company.
- **`events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`,** on the same `/mcp` as the tools. `events/stream` (push) answers "Unsupported".
- **Webhooks:** a chat app gives an `https` address and a secret, and the server POSTs each event to it, signed, through a new queue (`learn-mcp-step-15-events`). The subscriptions are kept in each person's own Durable Object, as the README asks.
- **`list_recent_events`,** a plain tool with the same events, for chat apps without the extension. The server has 29 tools.
- **A monthly sales target,** a new company setting: `update_company_settings` takes an optional `monthly_sales_target`.
- **The shared skill `monthly-sales-review`** (step 10, now version 1.1.0) says what to do when a review starts from a `sales.threshold_reached` event.

## The Events extension, in plain words

- **Until now the model only learned something when it asked.** An event is the server telling the chat app that something happened, without being asked.
- **A chat app finds out what events there are** with `events/list`: each event's name, what a subscription may ask for (its arguments) and what an event holds (its payload).
- **Three ways to deliver,** each optional. **Poll:** the chat app asks "anything after this cursor?" every so often, and the server keeps nothing for it. **Push:** the chat app keeps one request open, and the server sends events down it. **Webhook:** the chat app gives an address, and the server POSTs each event there.
- **A cursor** is a position in the stream of events. The chat app keeps it, and starts from it again after a break, so it misses nothing.
- **An event id** is the same every time the same event is delivered, so a chat app that gets it twice can drop the copy.
- **Events are data, not instructions.** A customer's name in an event is whatever somebody typed in.

The spec is [ext-events](https://github.com/modelcontextprotocol/ext-events) (Beta, for protocol 2026-07-28), and the overview is [MCP: Events](https://modelcontextprotocol.io/extensions/events/overview).

## The two events

| Event | When | What it holds |
| --- | --- | --- |
| `order.created` | an order is recorded, by `create_order` or by placing a draft | `order_no`, `ordered_on`, `customer` (the name), `total` |
| `sales.threshold_reached` | an order takes its month's sales to the company's `monthly_sales_target` | `month`, `total` (the month's sales then), `threshold` |

- **Small on purpose:** ids and figures to decide what to do next, never a customer's email or address. A model that wants the whole order calls `get_order`, under its own sign-in.
- **`order.created` takes one argument,** `min_total`: only orders worth at least that much.
- **`sales.threshold_reached` happens once a month for a target.** Orders are recorded one at a time in a company (the lock on its order numbers, see `recordOrder`), so only the order that crosses the target sees the month go from under it to over it. A new target can be reached again in the same month.
- **The event ids** are `order.created:SO-1125` and `sales.threshold_reached:2026-12:5000000.00`.
- **A bulk import records no `order.created`.** One import can add hundreds of orders, and a subscriber wants one message about it, not hundreds. Its orders do count towards the monthly target: an imported row that takes its month to the target records `sales.threshold_reached` in the row's own transaction, and the import hands it out.

## The event log

- **One table, `company_events`,** under row-level security like every company table. An event is written in the same transaction as its order: it exists exactly when its order does.
- **Positions are the company's own,** counted in `company_event_heads`, one row per company. A sequence shared by every company would let one company count another's orders.
- **Kept for 7 days.** Older events are deleted as new ones come, and `first_kept` says from where the log is whole. A cursor older than that is told it may have missed some (`truncated`).
- **A cursor is a position, sealed** with the company, the person, the event name and the subscription's arguments (`seal.ts`). Anybody else's cursor, or one for other arguments, or a changed one, is refused, in the same words.

## Polling: `events/poll`

- **A first poll with a null cursor starts from now:** no events, and a cursor.
- **Then each poll gives the events after the cursor,** in order, 50 at a time or `maxEvents` (1 to 100), with `hasMore` when there are more. The new cursor moves on to everything looked at, even when nothing matched.
- **`nextPollMs` is 30 seconds.** A new order is news within the minute, not the second.
- **`maxAgeMs`** skips events older than it, and says so (`truncated`).
- **A value out of range is not refused.** A `maxEvents` of 0 or 1,000 is taken as 1 or 100, and a `maxAgeMs` over 7 days as 7 days: the spec treats them as wishes, with no way to refuse them.
- **A cursor ahead of the log** (the company moved to another database, whose log is shorter) starts again from the log's head, and says `truncated`.

## Webhooks: `events/subscribe` and `events/unsubscribe`

1. **The address.** It must be `https`, a host name rather than an IP address, and on the public internet (no `localhost`, `.local`, `.internal` and the like). The secret must be a Standard Webhooks secret (`whsec_` and 24 to 64 random bytes). Anything else is "Invalid params". The same address in another spelling (capital letters, `:443`) is the same address.
2. **The address shows that it wants deliveries** before the first one: it gets a signed challenge and must send it back. Otherwise anybody could point a subscription at a stranger's address. This is checked once a day for each person and address. A host gets at most 10 challenges an hour from one company's people, so that nobody can use the server to flood an address with them.
3. **The subscription is kept in the person's own Durable Object,** keyed by the event, its arguments and the address. Asking again with the same three refreshes it. It lasts an hour unless the chat app asks; at least 5 minutes, at most a day (a request for no expiry, or a longer one, gets a day). A person may have 10, and an 11th is refused before any challenge goes out.
4. **When an order is recorded,** `create_order` puts one message on the queue and answers. The queue's consumer asks the company's own object who subscribes, reads the new events once, notes in each person's object which events go out (one call for each person), and puts one delivery on the queue for each. One message looks after at most 5 people and 100 deliveries; the rest goes in messages of their own. A person stays on the company's list until their subscription runs out, and every refresh puts them on it again.
5. **Each delivery** checks that the subscriber is still a member of the company, looks up the address again, refuses it unless it is on the public internet, signs the event (Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature`, and `X-MCP-Subscription-Id`), and POSTs it, without following redirects.
6. **A failure is tried again,** after 30 seconds, then 1, 2 and 4 minutes, then given up. Any answer but a 2xx is tried again (a receiver may answer 404 until it knows the subscription); a 410 or 413 is given up at once. The subscription's status says so at its next refresh (`lastError`, `failedSince`), and the event stays in the log for 7 days, for `list_recent_events` and for a poll from an earlier cursor.
7. **Each event carries a cursor,** the newest position that is safe to keep: from before any earlier event that is still on its way. If the subscription runs out, the chat app subscribes again with it, and carries on.
8. **One event has one `webhook-id`** on a subscription, however often it is planned or tried, so an endpoint that gets it twice can drop the copy.
9. **A member who was removed** gets nothing more. `remove_member` ends their subscriptions at once, and each endpoint gets a signed "terminated" message ("Access revoked"). A delivery also checks their membership right before its POST.
10. **A log that was replaced.** `npm run tenant:tier` moves no data, so a company that moves to another database finds a shorter or a longer log there. A subscription found ahead of it starts again from its head, and its address gets one signed `gap` message with a cursor from there, as the spec asks. A refresh says `truncated: true`.
11. **Replacing the secret:** for ten minutes both the old and the new secret sign each delivery.
12. **`events/unsubscribe`** ends a subscription at once.

**What a Worker cannot do.** The spec asks the server to connect to the very address it checked, so that the address cannot change between the check and the POST. A Worker's `fetch()` takes a host name and looks it up again by itself, and refuses a raw IP address. So the check runs before every POST, and that gap is the platform's.

## Push: not built

`events/stream` answers "Unsupported". A push stream keeps one request open for as long as the chat app listens. On the Free plan one request has 10 ms of CPU, and a stream that sends a heartbeat every 30 seconds for hours would spend far more. No client in the extensions' client matrix uses push with a remote server, and the spec makes no way of delivery mandatory.

## For a chat app without Events

The extensions' [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 2026-12-01 (from the page itself: its text copy leaves out the check marks):

| Client | Events |
| --- | --- |
| Claude (web) | not marked |
| Claude Desktop | not marked |
| Claude Code | not marked |
| ChatGPT | Partial (webhook) |
| MCP Inspector | not marked |

The step's README says the same of November 2026: no Events support in Claude yet, and webhook-only support in ChatGPT. So:

- **In Claude,** `list_recent_events` answers "what happened lately?", newest first, from the same log.
- **In ChatGPT,** a webhook subscription is the way in, if ChatGPT makes one for this server.
- **The MCP Inspector** has no Events methods. The events were checked with this step's own check script instead (below).

## From an event to a report task or a screen

An event tells the model something happened. What it does next goes through the tools, under the person's own sign-in: an event is no permission to act.

1. **Stockroom's admin sets a monthly target:** "Set our monthly sales target to Rs 5,000,000."
2. **During the month, orders come in.** The order that takes December to Rs 5,000,000 records `sales.threshold_reached` with `month: "2026-12"`.
3. **The chat app hears of it:** by webhook in a chat app that subscribes, or when the manager asks "what happened lately?" (`list_recent_events`).
4. **The model reviews the month.** The `monthly-sales-review` skill says what to do when a review starts from this event: review that month, take the figures from the tools (the month may have grown since), and in a chat app that supports Tasks offer `generate_sales_report` with `from_month` and `to_month` set to `2026-12`: a report task with its TaskStatus screen (step 14). `get_sales_summary` for the month shows the sales chart (step 9).
5. **For `order.created`,** the description says to call `get_order` with the number, or `list_orders` to see it in the orders table.

## Who may do what

| Method | Who may | What it uses |
| --- | --- | --- |
| `events/list` | anybody signed in | nothing of a company's |
| `events/poll` | any member of the company: they see its orders and sales anyway | the company's log, and the person's own cursor |
| `events/subscribe`, `events/unsubscribe` | any member, for themselves; counted with their calls that write (20 a minute) | the person's own Durable Object |
| `list_recent_events` | any member | the company's log |

The company and the person always come from the verified token. No method takes a company or a person.

## Tenant isolation

- **Every event row carries its company,** under row-level security, in the company's own database, and every new query names the company as `$1`.
- **Positions are counted per company,** so no company can tell how many events another has.
- **A cursor is sealed** with the company and the person: it does not work for anybody else.
- **Subscriptions are kept in the person's own object** (`org:<company>:user:<person>`), and the list of who subscribes in the company's own object (`org:<company>`). An event is handed only to the people on its own company's list.
- **Every queue message carries the tenant envelope,** and a delivery looks the subscriber up in the database right before the POST.

The full table is in [TENANCY.md](TENANCY.md).

## What the Free plan allows

- **Queues: 10,000 operations a day** ([pricing](https://developers.cloudflare.com/queues/platform/pricing/)), and a message takes about 3. An order with one webhook subscriber takes two messages (the hand-out and one delivery): about 6 operations. A retry adds a read.
- **One message for each invocation** (the events queue's batch size is 1), within the 50 calls out that an invocation may make. A delivery makes about 6 (the person's object twice, the sign-in database, two DNS lookups and the POST). A hand-out makes about 20 (the sign-in database and two calls to the object for each of its 5 people, the company's object, the database and the queue), and up to about 35 when it also ends the subscriptions of people who were removed.
- **Polling every 30 seconds** is 2,880 requests a day for one subscription, of the 100,000 a day the Free plan allows for all requests.
- **Durable Object writes:** about three for each delivery (queued, begun, done), of the 100,000 rows a day the account may write.

## How it differs from the README

- **The threshold.** The README's `sales.threshold_reached` fires "when monthly sales cross a configurable threshold". The existing `sales_threshold` setting says which single order is a large sale, so the monthly figure is a new setting, `monthly_sales_target`.
- **"The last threshold sent" is kept in the event log,** not in each person's object: the event is the company's, it happens once per month and target, and its id lets nobody get it twice. What each person's object keeps is their subscriptions and where each delivery stands.
- **Push is not built** (above), and the README's own note says to plan for all three: poll and webhook are here.
- **Bulk imports record no `order.created`** (above), but they do reach the monthly target.
- **The compatibility date** is 2026-12-01, the day this step was created. Until 2026-12-06 it stayed 2026-11-30, the newest the pinned runtime accepted; wrangler is now 4.170.0, which accepts the real day (see "Tags").

## Queue, Workflow, Durable Object, Task, Event

- **An event** is the server telling a chat app that something happened. Here it is a row of the company's log, handed out by a queue.
- **A task** (step 14) is how a chat app follows long work it started itself.
- **A Workflow** (step 13) is one job with ordered steps and waits.
- **A queue** (step 12) is many independent pieces of work: here, the deliveries.
- **A Durable Object** (step 11) is small per-person state that must always be exact: here, the webhook subscriptions.

## Checked on a running server

A check script acted as a chat app that supports Events, against the real bundled Worker on this computer (`wrangler dev`), with the trial branch `step-15-dev`, as two new test companies, the second one in its own database. For the webhooks, a small receiver on this computer was put on the internet through a temporary Cloudflare tunnel (`cloudflared`). It took a POST only when its signature checked out with the secret the check had chosen and its time was fresh, and it sent a verification's challenge back.

- **The events check: 30 of 30 passed** in the final run, after the review's fixes.
  - **The server.** `server/discover` lists the Events extension. 29 tools are listed, `list_recent_events` among them, and it only reads. `events/list` gives the two events, by poll or webhook.
  - **Polling.** From now: no events, and a cursor. After `create_order`, the poll gave its `order.created`, with the order's number, day, customer and total (SO-1158, Rs 9,450), and asked to be polled again in 30 seconds. The next poll gave nothing new. `list_recent_events` showed the same event first.
  - **The monthly target.** An admin set it just above the month's sales so far (Rs 37,224,101). The order that reached it made one `sales.threshold_reached` (December 2026, Rs 37,227,250), and the next order none. The target was then removed again.
  - **Refused.** An `Mcp-Name` header that names another event (400, `-32020`), push (`-32026`), an event type there is not (`-32023`), and a changed cursor (`-32602`). A request with no token is 401 whatever its header names: sign-in is checked first. A `maxEvents` of 1,000 and a `maxAgeMs` of 30 days were not refused.
  - **Two companies.** The first company's poll gave its own order only. Its cursor was refused to the second company, in the same words as a changed cursor. The second company's order was in its own events, from its own database.
  - **Webhooks.** Each company's subscription passed the receiver's challenge and got an hour. Each company's order reached its own path at the receiver about 2 seconds later, through the queue, signed, with a cursor in it, and the receiver refused nothing and got no copies. A refresh kept the id and reported the delivery. After unsubscribing, nothing more came.
- **The screens, in headless Chrome: 89 of 89,** as in step 14. The report screen showed a progress bar for a report of January to March 2026, asked for its status twice, and then showed the report.

**What failed on the way, all in my check scripts, not in the server:**

- **Two webhook runs, before the review.** The receiver's count of refused POSTs included two unsigned test POSTs of mine from before the run, and the next run found the first run's events at the same receiver paths. The script now counts only what happens during its own run, at receiver paths of its own.
- **The monthly target, in the first run after the review.** The script set the target just above the sales "up to today" in UTC. But five orders were dated 2 December: the screens check had placed them through the order form, which dates an order by the browser's clock, already 2 December in Pakistan (the server allows a day ahead for that). So December was past the target before the check began, and no order could cross it. The script now takes this month's sales as the server counts them (`period: "this_month"`).
- **The report screen, in the same round.** The test company already had a report of the months the script asked for, so the same report came back at once, made, and the screen had nothing to ask. The script now tries three-month windows of the last year until a report is really being made. (My first try of that used months of 2025, before the sample sales begin: the report had no months to show.)

## Planted bugs

After the review's fixes, 79 bugs were planted one at a time, each in a fresh copy of this step (the step itself never changed), and the tests run against it: one bug for each thing the event log, polling, cursors, webhooks and their safety, the queue's hand-outs and deliveries, the review's fixes and the settings must get right. The events test files ran first, and the whole suite for any bug they missed.

**All 79 were caught in the final run.** Getting there:

- **A first run of 76 reported 67 caught, and 9 got through,** each because no test looked at that one thing. Each now has a test that catches it:
  - a month's sales added up over one day only (today is the first of the month in UTC, so the two were the same: the test now orders in the middle of a month);
  - a filtered poll's cursor left behind the events that did not match;
  - `list_recent_events` ignoring the kind asked for, when that kind was also the newest;
  - an order placed from a draft not handed out;
  - a 2xx answer with the wrong challenge taken as the right one;
  - the object's own limit of 10 subscriptions (the server checks first, so only a direct call reaches it);
  - "no expiry" kept for ever;
  - a subscription whose time ran out still delivered to, before its clean-up;
  - two hand-outs that both find a subscription ahead of a replaced log, sending two `gap` messages.
- **One of the 67 was not a real catch.** With the membership check before a delivery removed, only an unrelated test failed, under the load of two runs at once. `remove_member` now ends webhooks at once, so that check is reached only when a person leaves some other way. Two new tests take the membership away without `remove_member`, before the hand-out and before the delivery, and a bug in the hand-out's own check was added to the list.
- **A test that failed now and then:** "refuses a cursor that was changed" changed the cursor's last character, two of whose bits do not count, so about one time in 16 nothing changed. It now changes a character in the middle.
- **A failure that followed another:** a test that failed halfway left messages on the tests' stand-in queue, and the next test sent them and counted their POSTs. Every events test now starts with an empty queue.

## On the live server

Deployed to the second Cloudflare account as version `c43d37ef-9569-4ebf-a221-8a140b3e9076`, with the event queue and its dead-letter queue made for this step. The data is on the `step-15` branch of the second Neon project, with migration 0021 on both its databases and the role check passing. Two new test companies, the second one in its own database for the checks, and the same webhook receiver behind a new tunnel.

- **The first minute.** The log stream ran from before the deploy. One sign-in request, 10 seconds into it, failed with `TypeError: Callback returned incorrect type; expected 'Promise'`: it was answered by version `28dd3a08`, the empty placeholder that `wrangler secret put` makes for a new Worker, while the real version spread. My first try at signing up the test companies failed on it, and the second, a moment later, worked. The real version threw nothing.
- **The events check: 30 of 30 passed.** The poll gave order SO-1130 with its number, day, customer and total. The order that reached the monthly target (Rs 47,251) made one `sales.threshold_reached` (December 2026, Rs 50,400). Each company's order reached its own path at the receiver, signed, through the real queue, about 10 seconds after the order, and the receiver refused nothing and got no copies.
- **The screens, in headless Chrome: 89 of 89 for each company,** the second one reading its own database. Each report screen showed a progress bar for a report of January to March 2026, and asked for its status once.
- **The MCP Inspector,** which has no Events methods: `list_recent_events` answered it as a plain tool, and its skills check said "Verified 1 skill and 2 files: no conformance errors" for each company, with the shared skill at version 1.1.0.
- **The earlier steps' checks, on this server.** Step 12's import check: 17 of 18. Step 11's draft and write-limit check: 29 of 30. In each, the one that failed counts the tools and expects that step's number (24 and 22): this server has 29.
- **From the log stream:** 788 invocations. `/mcp` requests: 465, all "ok", 16 ms of CPU at the median and 85 ms at most. Queue invocations: 50, all "ok", 2 ms at the median and 165 ms at most. 38 hand-outs, each for at most one person here, took up to 2.1 seconds, and all 4 webhook deliveries were delivered. The only exception was the placeholder's, above, and the only "canceled" invocation a report's run going to sleep while it waited for an admin, as in step 14.
- **Afterwards** the second test company was moved back to the shared tables, so that the dedicated database is free for a company of my own when I try the step in Claude and ChatGPT.

**Two checks failed at first, both because of my computer's clock,** which is about 2 seconds behind Cloudflare's (Apple's time server agrees with Cloudflare). The server counts a subscription's hour and a draft's day by its own clock, and the scripts measured them against mine: a hair over an hour in the events check, and a hair over a day in step 11's check. The scripts now allow a minute of difference, and both passed.

## Trying it in Claude and ChatGPT

After signing up on the server and the sample data is copied into your company:

1. `Set our monthly sales target to 20,000 rupees above this month's sales so far.` (Check this month's sales first with `get_sales_summary`.)
2. `Record an order for Lahore Traders: 10 Cooking Oil 5L.`
3. `What happened lately in my company?` (`list_recent_events`: the order, and the target reached.)
4. `Prepare the monthly sales review for the month that just reached its target.` (The skill, then a report task in Claude.)
5. In ChatGPT, see whether it offers to subscribe to the server's events. The webhook is ChatGPT's own; what it shows goes here once tried.

## The files

| File | What it holds |
| --- | --- |
| `src/events.ts` | The two event types, the event log's queries, recording with an order, polling, cursors |
| `src/event-methods.ts` | `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe`, `events/stream`, and the `Mcp-Name` check |
| `src/webhooks.ts` | A safe POST to a webhook: the address checks, signing, the verification |
| `src/webhook-book.ts` | A person's webhook subscriptions, in their Durable Object, and the company's list of subscribers |
| `src/event-queue.ts`, `src/event-sending.ts` | The queue: hand-out and delivery, and putting messages on it |
| `src/event-tools.ts` | `list_recent_events` |
| `src/user-state.ts`, `src/my-state.ts` | The Durable Object's new methods, and the two new ways to reach an object |
| `src/settings.ts`, `src/settings-tools.ts` | The monthly sales target |
| `db/migrations/0021_company_events.sql` | The event log, the heads, the target |
| `skills/monthly-sales-review/SKILL.md` | A review that starts from an event |
| `test/events.test.ts`, `tests/tenancy/events.test.ts` | The tests of this step |

## Tests

In a clean copy that holds only the files git would commit (221 files, no secret among them), after a fresh `npm ci`: the type check passes, the Worker bundles (1,036.29 KiB gzipped), **1010 tests in 48 files pass**, 165 of them in `tests/tenancy/`, and the retrieval question set passes (10 of 10 found in the top three, 2 of 2 abstained).

The tests of this step:

- **`test/events.test.ts`, 52 tests.**
  - **The extension:** the capability, the two event types, the refusals, the `Mcp-Name` header after sign-in, and only known event names in the log.
  - **The log:** `order.created` with its order (a draft's too, an import's not), `sales.threshold_reached` once a month and target (on a mid-month day, and from an import), and 7 days kept.
  - **Polling:** from now, in order, in pages, `min_total`, a filtered cursor that moves on, values out of range, `maxAgeMs`, and cursors that were changed or belong to somebody else. `list_recent_events`: the kind asked for, the last 7 days.
  - **Subscribing:** the address, the secret and the challenge, addresses inside a network, lifetimes, the same address spelled another way, 10 subscriptions, 10 challenges a host an hour.
  - **Delivery:** signed, through the queue, with a cursor; replay limits; copies; retries and give-ups; a batch; filters; unsubscribe; two secrets at once.
  - **Hand-outs:** a new subscription, one `webhook-id` an event, the take-back, paging by people and by events, the list put right at a refresh, the cursor while an earlier event is on its way, the busy POST, the dead-letter queue, the clean-up, a subscription whose time ran out, and a replaced log with its one `gap` message.
  - **Authority:** a member removed by `remove_member`, one who left another way, and a delivery already on the queue.
- **`tests/tenancy/events.test.ts`, 5 tests,** in [TENANCY.md](TENANCY.md).
- **Changed for this step:** `test/data-matrix.test.ts` (the event queries, each naming the company), `test/settings.test.ts` (the monthly target), `test/skills.test.ts` and `test/playbook.test.ts` (the shared skill is version 1.1.0), `tests/tenancy/company-life.test.ts` (`remove_member` says how many webhooks ended), and the lists of tools, migrations and object lookups.
- **Two fixes to the test helpers.** `test/connect.ts` now gives each test browser an address of its own among 65,536: the old 256 ran out in `test/events.test.ts`, and sign-ups were then refused as too many. And the test that opens a way around the locks now holds the test database while it looks (`asOwnerAlone`), because another file's role check could land in that moment and fail now and then. The second fix went back to steps 08 to 14 too (test files only), and their suites all pass with it.

## How to run, test and deploy

```bash
cd step-15-events
npm install
npm run auth:local     # the sign-in tables, on this computer
npm run db:migrate:all # migration 0021, in every company database of the branch in .env
npm run dev            # the server on this computer
npm test               # every test
npm run check:bundle   # bundle the Worker as a deploy does, without deploying
npm run deploy         # only when it is meant to be published
```

## What is not covered

- **Push** (`events/stream`), above.
- **An event for an import.** An `import.finished` event would be the way.
- **`notifications/events/list_changed`:** the list of event types never changes while the server runs.
- **Suspending a failing webhook.** Deliveries are given up one by one; the subscription stays active until it runs out.
- **A `gap` message for a given-up delivery.** After 5 tries an event is given up, and the subscription's status says so (`lastError`, `failedSince`). The `gap` message is sent only when the log itself was replaced.
- **Signing with the server's own key** (`v1a`), which the spec makes optional.

## The second model's review

An independent review by another Claude model, in a separate session that could only read: the code and tests, step 14 to compare with, the step's README, `AGENTS.md`, `SUBMITTING.md`, and the Events extension's spec. It ran nothing. It graded correctness 7/10, security and tenant isolation 8.5/10, conformance with the Events spec 7.5/10, and clarity for a learner 7/10. It found no way for events to cross companies. What it found, and what was done:

| # | Finding | What was done |
| --- | --- | --- |
| F1 | A subscription could fall off the company's list of subscribers for good: a hand-out took people off the list as it had read it, and only a new subscription put them on it. Every refresh would then report a healthy delivery, and nothing would come | Nobody is taken off by a hand-out. Each entry runs out with the person's subscription, and every subscribe and refresh puts them on again, until its new end. Test: the list loses a person; their next refresh puts them back, and hands them the order they missed |
| F2 | The queue did not fit the Free plan's 50 calls out of one invocation: 5 messages a batch, one call to the object for each subscription, and the "terminated" messages POSTed in the hand-out | The events queue takes one message an invocation. A hand-out makes one call to each person's object for all their subscriptions, and at most 100 deliveries a message. Each "terminated" message is a queue message of its own, and the secret stays in the object. Tests: a hand-out for 6 people, and a backlog of 121 events |
| F3 | A bulk import that took a month past the target made no `sales.threshold_reached`, and no later order could make it | An imported row checks the target in its own transaction, and the import hands the event out. Test: an import that reaches the target, delivered to a subscriber |
| F4 | Two hand-outs of the same events put each on the queue twice, each copy with a `webhook-id` of its own | Only the positions a hand-out noted itself go on the queue, and the `webhook-id` comes from the subscription and the position. A group that goes again keeps its place. Tests: a second hand-out that read the subscription before the first noted anything; a queue that was down, then up |
| F5 | A cursor ahead of the log's head was trusted: after a company moved databases, polls and webhooks would skip new events without saying so | Both start again from the head and say `truncated`. A webhook also gets a `gap` message, as the spec asks. Test: a log replaced by an empty one |
| F6 | A `ttlMs`, `maxAgeMs` or `maxEvents` out of range was refused, and most 4xx answers were given up at once | They are taken as the nearest value given. Every answer but a 2xx is tried again, except 410 and 413. Tests: values out of range; a 404, 401, 429 and a redirect tried again, a 413 not |
| F7 | Challenges were not limited for each host, and a person at their 10 subscriptions could still make the server POST a challenge | A host gets at most 10 challenges an hour from a company's people, and the limit of 10 subscriptions is checked before any challenge. Tests: the 11th challenge, from a colleague, refused, while another host and another company go on; no POST for an 11th subscription |
| F8 | A new subscriber could miss an event recorded just as they subscribed, until the next order | A new subscription is always handed out once. Test: the hand-out after a new subscription, and none after a refresh that is not behind |
| F9 | The riskiest paths had no tests: the cursor while an earlier event is on its way, the clean-up alarm, the dead-letter queue, the take-back, the busy lease, paging, truncation at subscribe, batches of more than one message | A test for each: 19 new tests in `test/events.test.ts`, and new checks in six of its old ones |
| F10 | `list_recent_events` showed events older than 7 days in a company with no new orders | It lists only the last 7 days. Test: an 8-day-old event is not listed |
| Nits | Comments that described what the code no longer did; the `Mcp-Name` check before sign-in; any event name a chat app sent written in the log; failures of the object or the queue called a sales database failure; a list written when nothing changed; `now()` for an event's time; payload schemas that refused new fields; a long customer name that would make an order fail; the address taken as typed; `remove_member` leaving webhooks running | All done. The header is checked after sign-in, only the server's own event names are logged, failures are answered in fixed words of their own, the event's time is the moment it was written, a customer name is cut to 200 characters in the event, and `remove_member` ends the removed person's webhooks at once and says how many |

## Project defence

Step 15 is a milestone.

## Tags

- `step-15-done`: the step as built.
- `step-15-done-v2` (2026-12-06): the compatibility date is now 2026-12-01, the day the step was made, in UTC. The Examination Board's feedback asked for it. The date had been 2026-11-30 because the pinned wrangler (4.168.0) refused a later one, so Claude raised wrangler to 4.170.0, the version steps 19 to 21 use, and ran the step's checks again: all 1,010 tests, the type check and the deploy dry run pass. No tool, table or test changed. After my commit (`18dd1ac`) and GitHub's tests on it, Claude deployed the step again that day, as version `82a8bdf8-61fd-4d84-9e9b-1e63165fea5a`, and the server answers as before: it asks for sign-in.

## Reflection

**Learned:** Till now we learned about the tool, model call a tool and it give answer and end. An event is server keep telling you that something just happened. All event types are listed in `events/list`. It has per-company line numbers so the gaps don't give away other companies order. Every company comes from the sign-in token so other only gets its event. Polling vs webhook: In polling the chat app asks the server whereas in webhook server call the app address. Polling ask for is anything new since my bookmark (sealed cursor) whereas webhook sends the event as soon as it happened.

**Hard:** realising that anyone can type any address, so server goes wherever someone tell it to so it can cause several risk so to get secure from that the server first sends a challenge to the address, and for receiver every event is signed to make sure that it is sent by our server. The picture of the shop phoning my number first, to check it's really mine, helped me understand it.

**Next on my own:** MCP Events docs (modelcontextprotocol.io/extensions/events), Book 20.1, 20.14

The full version, and every lesson I studied for this step: [study-notes/step-15-events.md](../study-notes/step-15-events.md)
