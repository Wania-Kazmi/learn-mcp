# Step 15: Events — Study Notes

> **Status:** complete — 5 lessons and my reflection.
>
> **What this step builds:** the server can **tell** the chat app that something happened, without being asked. It lists two events, `order.created` and `sales.threshold_reached`; records each in the same transaction as its order; delivers them by **polling** from a cursor and by signed **webhooks** through a queue; never gives one company's events to another; stops delivering to a member who was removed; and offers `list_recent_events` to chat apps without Events. Live at `https://learn-mcp-step-15.translator2.workers.dev/mcp`. **Milestone step.**
>
> **Code:** [`step-15-events/`](../step-15-events/) — `src/events.ts`, `src/event-methods.ts`, `src/event-sending.ts`, `src/event-queue.ts`, `src/webhooks.ts`, `src/webhook-book.ts`, `src/event-tools.ts`; migration 0021.
>
> **Builds on:** [Step 06](step-06-neon-production.md) (transactions), [Step 11](step-11-durable-objects.md) (Durable Objects), [Step 12](step-12-queues.md) (queues).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Tool or event:** a tool is something you ask for (checking your mailbox); an event is something you're told (a phone notification).
- **Per-company line numbers:** so other companies can't count our orders from the gaps.
- **The webhook challenge:** anyone can type any address, so the address must first show it really wants the events — otherwise the server could flood a stranger.
- **Keeping events to one company:** the company comes from the sign-in token (the pass), so a member of company B only ever gets B's events.

---

## Lesson 1: What an event is — the server speaks first

**Until now, the model only learned something when it asked.** It called a tool, and got an answer. If a new order arrived in the meantime, nobody told it.

**The picture: a doorbell.** Without a doorbell you have to **keep opening the door** to see if anyone's there. With one, the visitor **tells you** they've arrived. An **event** is the server ringing the doorbell: *"something just happened"* (`step-15-events/NOTES.md:21`).

**The two events** (`NOTES.md:32`):

| Event | When | What it holds |
| --- | --- | --- |
| `order.created` | An order is recorded — by `create_order` or by placing a draft | `order_no`, `ordered_on`, `customer` (the name), `total` |
| `sales.threshold_reached` | An order takes the month's sales to the company's **monthly sales target** (a new company setting) | `month`, `total`, `threshold` |

- **Small on purpose:** ids and figures to decide what to do next — **never** a customer's email or address. A model that wants the whole order calls `get_order`, under its own sign-in.
- `order.created` takes one option, `min_total`: only orders worth at least that much.
- **Events are data, not instructions:** a customer's name in an event is whatever somebody typed (the prompt-injection idea from Steps 3 and 10).

**How a chat app finds out what events there are:** `events/list` — each event's name, what a subscription may ask for, and what an event holds.

**Which apps support Events** (client support matrix, read 1 December 2026, `NOTES.md:84`):

| Client | Events |
| --- | --- |
| Claude (web, Desktop, Code) | not marked |
| ChatGPT | Partial (webhook) |
| MCP Inspector | not marked |

**The fallback** (`NOTES.md:94`): in Claude, a plain tool, **`list_recent_events`**, answers "what happened lately?", newest first, from the same log.

### My discussion

> **Question:** what's the difference between a tool like `list_orders` and an event like `order.created`?
>
> **My answer:** "A tool is something you ask for. An event is something you're told. A tool is checking your mailbox. An event is a phone notification."
>
> **Feedback:** Correct — a neat picture of my own. The one nuance (Lesson 2): with **polling**, the chat app still has to ask "anything new?" now and then — but it asks the server's **event stream**, from a bookmark, instead of re-reading everything.

---

## Lesson 2: The event log, and "polling" with a bookmark

### The event log

**The picture:** a **shop's daybook** — every sale is written on the next numbered line, at the moment it happens.

Every event is saved in a table in Neon, **`company_events`** (`step-15-events/NOTES.md:45`):

- **Written in the same transaction as its order** (Step 6): the event exists **exactly when** its order does — never an event for an order that wasn't saved, never a saved order with no event.
- **Each company has its own line numbers**, counted per company (`company_event_heads`). One shared counter for everybody would let a company see from the gaps how many orders **other** companies made.
- **Under row-level security**, like every company table.
- **Kept for 7 days**, then deleted.

### Polling — "anything new since line 41?"

**The picture:** you keep a **bookmark** in the daybook. Every so often you ask: *"what's been written after my bookmark?"* — and move the bookmark on.

| Poll | What happens (`NOTES.md:52`) |
| --- | --- |
| The first poll (no cursor) | **Starts from now**: no events, and a cursor (bookmark) |
| Each later poll | The events **after** the cursor, in order, up to 50 at a time, with `hasMore` if there are more — and a new cursor |
| How often | `nextPollMs` is **30 seconds** — a new order is news within the minute |
| A cursor older than 7 days | Told it **may have missed some** (`truncated`) |

**The cursor is sealed** (`NOTES.md:50`): it's locked to the **company, the person, the event name and its options** (`seal.ts`). Anybody else's cursor, or a changed one, is refused — so a cursor can't be used to read another company's events. (Step 6's cursor held no company; this one goes further and is **sealed**.)

**An event id** is the same every time the same event is delivered, so a chat app that gets it **twice** can drop the copy (`NOTES.md:27`).

### My discussion

> **Question:** why does each company have its own line numbers, instead of one counter shared by everyone?
>
> **My answer:** "So other companies can't count our orders from the gaps."
>
> **Feedback:** Correct — with one shared counter, a company that saw its own events jump from 41 to 57 would know 15 orders were made somewhere else in between.

---

## Lesson 3: Webhooks — the server calls you

**The picture:** instead of checking the daybook yourself (polling), you leave **your phone number** with the shop, and they **call you** each time something happens. But first, the shop rings that number once to **check it's really yours** — so nobody can leave a stranger's number and have the shop flood them with calls.

A **webhook** is that: the chat app gives the server an **`https` address** and a **secret**, and the server **POSTs each event** to that address, **signed** with the secret (`step-15-events/NOTES.md:61`).

**How it works, step by step:**

| | What happens |
| --- | --- |
| **1. Subscribe** (`events/subscribe`) | The address must be `https`, a real public host (no `localhost`, no raw IP), and the secret in the standard webhook format |
| **2. Prove you want it** | Before the first delivery, the address gets a **signed challenge** and must send it back — so nobody can point deliveries at a stranger |
| **3. Kept per person** | The subscription is stored in the **person's own Durable Object** (Step 11), lasting an hour unless renewed (at most a day); up to **10** per person |
| **4. An order is recorded** | `create_order` puts **one message on a queue** (`learn-mcp-step-15-events`, Step 12's idea) and answers at once — a slow receiver never slows down the order |
| **5. Each delivery** | Checks the subscriber is **still a member**, signs the event, and POSTs it |
| **6. A failure** | Tried again after 30 seconds, then 1, 2 and 4 minutes, then given up; the event stays in the log for 7 days |

**Signed:** each delivery carries a standard signature (`webhook-signature`), made with the secret, so the receiver can check it **really came from my server** and wasn't changed. One event has **one `webhook-id`**, so a receiver that gets it twice can drop the copy.

**A removed member gets nothing more** (`NOTES.md:72`): `remove_member` ends their subscriptions at once, and each endpoint gets a signed **"Access revoked"** message. Each delivery also checks membership right before it's sent — Step 12's authority at run time again.

### Push — not built (`NOTES.md:78`)

The third way, **push** (`events/stream`), keeps one request open for as long as the chat app listens. On the Free plan one request has **10 ms of CPU**, and a stream open for hours would spend far more. No client in the support matrix uses push with a remote server, and the spec makes no way of delivery compulsory — so `events/stream` answers **"Unsupported"**.

### My discussion

> **Question:** why does the server send a challenge to the address before the first real event?
>
> **My answer:** "To check that the address really wants the events. Anyone can type any address when subscribing, even a stranger's. Without a check, someone could make your server flood a stranger's machine with events it never asked for."
>
> **Feedback:** Correct — and the server also limits a host to 10 challenges an hour from one company's people, so the challenge itself can't be used to flood anyone (`step-15-events/NOTES.md:63`).

---

## Lesson 4: Who may do what, and keeping events to one company

**The picture:** a **company notice board** in the staff room. Every **member of staff** may read it — they see the company's orders and sales anyway. Each person can sign up **for themselves** to get a text when something is pinned. Nobody from **another company** can read it or sign up.

**Who may do what** (`NOTES.md:110`):

| Method | Who may | Uses |
| --- | --- | --- |
| `events/list` | Anybody signed in | Nothing of a company's (just the names of the two events) |
| `events/poll` | Any member of the company | The company's log, and the person's own sealed cursor |
| `events/subscribe`, `events/unsubscribe` | Any member, **for themselves** — counted with their writing calls (20 a minute, Step 11) | The person's own Durable Object |
| `list_recent_events` | Any member | The company's log |

**The company and the person always come from the verified token** — no method takes a company or a person (the rule since Step 4).

**Keeping events to one company** (`NOTES.md:121`):

- **Every event row carries its company**, under row-level security, in the company's own database (Steps 6–7), and every query names the company as `$1`.
- **Line numbers are counted per company** (Lesson 2), so nobody can tell how many events another company has.
- **The cursor is sealed** with the company and the person.
- **Subscriptions live in the person's own object** (`org:<company>:user:<person>`), and the list of who subscribes in the **company's own** object (`org:<company>`). An event is handed only to the people on **its own company's** list.
- **Every queue message carries the tenant envelope**, and a delivery looks the subscriber up in the database **right before** sending (authority at run time).

**An event is no permission to act** (`NOTES.md:102`): an event only tells the model that something happened. Whatever it does next goes through the **tools**, under the person's own sign-in.

### My discussion

> **Question:** a member of company B tries to subscribe to company A's `order.created` events. What stops them?
>
> **My answer:** "The company comes from their pass, so they only see B's."
>
> **Feedback:** Correct — no events method takes a company, so a B member's subscription is always for B, kept in their own object, and an A event is only ever handed to A's own list.

---

## Lesson 5: From an event to a report or a screen, limits, testing, and decision cards

### How the pieces of Steps 9–15 work together (`step-15-events/NOTES.md:100`)

**The picture:** a **smoke alarm** doesn't put out the fire — it **tells you**, and **you** pick up the extinguisher. An event tells Claude; Claude uses the **tools**.

1. **The admin sets a monthly target:** *"Set our monthly sales target to Rs 5,000,000."* (`update_company_settings`, Step 7.)
2. **Orders come in.** The order that takes December to Rs 5,000,000 records **`sales.threshold_reached`** with `month: "2026-12"`.
3. **The chat app hears of it:** by **webhook**, or when the manager asks *"what happened lately?"* (`list_recent_events`).
4. **Claude reviews the month** with the **`monthly-sales-review` skill** (Step 10, now version 1.1.0), which says what to do when a review starts from this event — and in an app with Tasks, offers **`generate_sales_report`** for December (Step 14), with its **TaskStatus screen**.
5. For **`order.created`**, Claude calls `get_order` with the number, or `list_orders` to see it in the **orders table** (Step 9).

### What the Free plan allows (`NOTES.md:131`)

- **Queues: 10,000 operations a day**; an order with one webhook subscriber takes about 6.
- **Polling every 30 seconds** is 2,880 requests a day for one subscription, out of 100,000 for all requests.
- **Durable Object writes:** about 3 per delivery, out of 100,000 rows a day.

### Which tool when — the full set (`NOTES.md:146`)

| | Is | In my server |
| --- | --- | --- |
| **Durable Object** (11) | Small per-person state that must be exact | Drafts, call counts, **subscriptions** |
| **Queue** (12) | Many independent pieces of work | Import rows, **event deliveries** |
| **Workflow** (13) | One job with ordered steps and waits | The year-end report |
| **Task** (14) | The standard way to follow long work | The report's face |
| **Event** (15) | The server telling the app something happened | `order.created`, `sales.threshold_reached` |

### Proof

- **1,010 tests** pass, 165 of them on tenancy (`NOTES.md:235`).
- **All 79 planted bugs were caught** in the final run (`NOTES.md:177`).
- The **MCP Inspector** has no Events methods, so the events were checked with the step's own check script (`NOTES.md:97`).

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **50** | **Two small events**, recorded in the **same transaction** as the order | 📘 Bootcamp (Step 15 README: the two events, never full personal data) | An event exists exactly when its order does; no personal data travels | A model that wants more must call a tool |
| **51** | **Poll with a sealed cursor, and signed webhooks through a queue**; push not built | 📘 Bootcamp (README: through a queue); 🤖 no push, because of the Free plan's CPU limit | Delivery never slows an order down; a cursor can't cross companies | No instant push stream |
| **52** | **Per-company line numbers, subscriptions in each person's own object** | 📘 Bootcamp (README: subscriptions in each user's `UserState`); 🤖 per-company counting | No company can count another's orders or receive its events | One more table of positions |
| **53** | **A removed member gets nothing more**, and every delivery re-checks membership; **`list_recent_events`** as the fallback | 📘 Bootcamp (`AGENTS.md`: authority at run time; README's fallback tool) | Works in Claude today; a removed person is cut off at once | Claude users poll by asking, not by notification |

---

## My reflection (in my own words)

**Learned:** Till now we learned about the tool, model call a tool and it give answer and end. An event is server keep telling you that something just happened. All event types are listed in `events/list`. It has per-company line numbers so the gaps don't give away other companies order. Every company comes from the sign-in token so other only gets its event. Polling vs webhook: In polling the chat app asks the server whereas in webhook server call the app address. Polling ask for is anything new since my bookmark (sealed cursor) whereas webhook sends the event as soon as it happened.

**Hard:** realising that anyone can type any address, so server goes wherever someone tell it to so it can cause several risk so to get secure from that the server first sends a challenge to the address, and for receiver every event is signed to make sure that it is sent by our server. The picture of the shop phoning my number first, to check it's really mine, helped me understand it.

**Next on my own:** MCP Events docs (modelcontextprotocol.io/extensions/events), Book 20.1, 20.14
