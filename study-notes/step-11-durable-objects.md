# Step 11: Per-user State with Durable Objects — Study Notes

> **Status:** complete — 5 lessons and my reflection.
>
> **What this step builds:** a user can build an order **over several messages** (a draft), see it, and submit it as one real order that is never recorded twice; every tool that writes turns away the **21st call in a minute**; each person's draft and count are their own, in the company they connected as; and an untouched draft is gone after a day. Live at `https://learn-mcp-step-11.translator2.workers.dev/mcp` (on the second Cloudflare account).
>
> **Code:** [`step-11-durable-objects/`](../step-11-durable-objects/) — `src/user-state.ts` (the Durable Object), `src/draft-tools.ts`, `src/write-limit.ts`, `src/my-state.ts`; migration 0016.
>
> **Builds on:** [Step 01](step-01-hello-world.md) (stateless), [Step 02](step-02-tool-design.md) (KV), [Step 07](step-07-multi-tenancy.md) (tenant helpers).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Why a draft can't live in KV:** KV can be a minute behind, so a draft I just changed might not show the change.
- **What a Durable Object is:** one instance per name, its own storage, one piece of work at a time, and alarms.
- **Whose object it is:** named `org:<orgId>:user:<userId>` from the verified ids; a person in two companies has two drafts, and a draft left in one company waits in its own object.
- **One draft, one order:** the draft's key is saved on the order, and the database allows one order per key, so a second press after a lost answer finds the first order and records nothing.
- **The exact limit:** Cloudflare's built-in limiter is approximate and can be exceeded; one object per person gives an exact count.

---

## Lesson 1: What a Durable Object is, and where state is allowed

**Remember Step 1's rule:** never keep anything in the Worker's memory — the next request may reach a different copy. So far, anything to remember went into **storage**: KV, D1 or Neon.

**Step 11 has two new kinds of thing to remember** (`src/user-state.ts:9`):

- **A draft order** — a user builds it over several messages: *"add 10 rice… and 5 oil… now submit"*. It isn't an order yet, so it doesn't belong in the sales database. And it must be **exactly** what the user last made it — but KV can be a minute behind (Step 2).
- **A count of calls** — *"at most 20 calls that change something per minute"*. If two calls arrive together, they must not **both** read "19 so far".

**The picture:** a **personal locker with its own attendant**. Every person has **one** locker, and its attendant serves **one request at a time** — so the locker always holds exactly what was last put in. KV, by comparison, is a **photocopy** in many cities that can be a minute old.

A **Durable Object** is exactly that (`step-11-durable-objects/NOTES.md:21`):

| Feature | Means |
| --- | --- |
| **One instance per name** | The same name always reaches the **same** object, wherever the call arrives |
| **Its own storage** | Each object has a small private store |
| **One piece of work at a time** | Two calls that arrive together are handled **one after the other**, so both can't read "19 so far" |
| **Alarms** | It can ask to be woken later — here, to delete a draft a day after its last change |

**It doesn't break Step 1's rule:** the object keeps **nothing in memory** — every method reads and writes its **storage**. When nobody calls, Cloudflare takes it out of memory after about ten seconds, and nothing is lost.

**Where each kind of state lives now** (`NOTES.md:32`):

| State | Where | Why |
| --- | --- | --- |
| Orders, customers, products, playbooks | Neon | The business records, under row-level security |
| Sign-in data | D1 | Users, sessions, companies, members |
| A company's route and settings | KV | Read often, changed rarely; a minute old is fine |
| **A draft order, and a count of calls** | **A Durable Object** | **Small, one person's own, and must be exact right now** |

### My discussion

> **Question:** why can't the draft order live in KV, like the notes did in Step 2?
>
> **My answer:** "Because it is one minute late."
>
> **Feedback:** Correct. For example: you add rice, then straight away ask to see the draft — KV might still show the old draft without the rice. And two quick changes could overwrite each other. A draft must be exact right now.

---

## Lesson 2: Whose locker? Naming each object

**The picture:** the locker's **label is printed by reception from your badge** — your company and your name. You can't write your own label, so you can't open someone else's locker.

Each Durable Object is reached **by its name**, and the name is built **in one place only**, from the verified tenant context (`src/my-state.ts:1`):

```ts
// THE NAME IS BUILT HERE AND NOWHERE ELSE, from the tenant context that the
// front door verified: "org:<orgId>:user:<userId>" (see tenantObjectName in
// tenant.ts). No tool passes a name, and nothing a tool was sent is part of one.

export function myState(tenant: TenantContext) {
  return env.USER_STATE.getByName(tenantObjectName(tenant));
}
```

This is **Step 7's helper**, `tenantObjectName`, built ahead of time "for Step 11" — now in use.

```
org:KarachiFoods:user:Ayesha      ← Ayesha's locker in Karachi Foods
org:AyeshasCompany:user:Ayesha    ← a DIFFERENT locker: same person, other company
org:KarachiFoods:user:Bilal       ← Bilal's locker
```

**Why both ids:** a person who belongs to **two companies** has **two objects**, so a draft made in one company can't be seen from the other (`src/user-state.ts:21`).

**A second lock:** every method of the object also **checks that it was called for its own name** — so even a mistake that reached the wrong object would be refused.

`USER_STATE` is a binding in `wrangler.jsonc`, just like KV, D1 and Hyperdrive.

### My discussion

> **Question:** Ayesha belongs to two companies. She builds a draft while connected as Karachi Foods, then reconnects as her own company. Can she see that draft? Why or why not?
>
> **My answer:** "No. While she's connected as her own company, she can't see the Karachi Foods draft. The draft isn't deleted, though — it's waiting in a different object."
>
> **Feedback:** Correct, and a sharp detail: the draft is still there, in `org:KarachiFoods:user:Ayesha`. If she reconnects as Karachi Foods, she gets it back — unless nobody touches it for a day and the alarm (Lesson 5) cleans it up.

---

## Lesson 3: Building a draft, and one draft = one order

**The picture:** a **shopping basket**. You add things over several minutes, look at it, take something out — and at the till it becomes **one** receipt. Pressing "pay" twice must **not** charge you twice.

**Four draft tools** (`step-11-durable-objects/NOTES.md:9`):

| Tool | Does |
| --- | --- |
| `add_to_draft` | Puts a customer and/or products on the draft (all the products named, in one call) |
| `view_draft` | Shows the draft with **today's** prices |
| `clear_draft` | Takes a product off, or clears it all |
| `submit_draft` | Records it as a **real order** — with the same code as `create_order` (Step 6) |

**The hard part again: a lost answer** (Step 2's bank-app rule, Step 6's honest replies, Step 9's form). `submit_draft` saves the order **first**, and empties the draft **only after** the order is saved.

**The new trick: a key on every draft.** Each draft carries a unique **key**, and the key is stored on the order it becomes (migration 0016). The database keeps **one order per key** — so one draft can only ever become **one** order.

What happens when things go wrong (`NOTES.md:64`):

| What happens | The user is told | A second try |
| --- | --- | --- |
| The database refuses or can't be reached | "The order was not recorded … your draft is as it was" | Records it, once |
| The order is saved, the answer is lost | "It may or may not be recorded. Call `submit_draft` again…" | **Finds the first order, records nothing** — the key matches |
| The answer is lost, the order was NOT saved | The same words (the server can't tell the two apart) | Records it, once |

**Also tested:** three tries **at the same moment** make **one** order.

**One try at a time** (`src/user-state.ts:33`): a chat app can send `submit_draft` twice — a double press, a retry while the first is slow, or the same person in two chat apps sharing one object. So the object lets **one try run at a time**; a second call while one is running is told so and does nothing.

`create_order` is unchanged: it has no key, so two calls still record two orders.

### My discussion

> **Question:** you press `submit_draft`, your Wi-Fi drops, and you press it again. The first try was actually saved. How does the second try know not to record it again?
>
> **My answer:** "Because the draft is saved with a key, and the database allows one order per key."
>
> **Feedback:** Correct.

**A fuller version of the answer** (added after the lesson, and checked against the code):

The draft carries a key, and the database allows only one order per key. The second try finds the order already saved under that key, so it doesn't record another.

1. **The draft gets a key when it's started.** When you start a draft, the object gives it a random id — its key (`src/user-state.ts:96–101`). Every try to submit this draft sends the same key.

2. **The saved order stores the key, and the database allows only one per key.** The order is saved with `submission_key = <the draft's key>` (`src/orders.ts:205`). Migration 0016 adds a unique index on `(org_id, submission_key)` (`db/migrations/0016…sql:27`), so the database itself refuses a second order with the same key. The code says it: *"however often submitting is tried, one draft becomes one order."*

3. **The second press asks before it acts.** After the Wi-Fi drop, the draft is still marked *submitting*, because the object never learned how the first try ended. So on the second press:
   - the server asks the database: *"Is there an order with this key?"* (`src/orders.ts:211`, `ORDER_OF_SUBMISSION_SQL`);
   - yes — say it's SO-1131 — so the draft is marked done, and the user is told it was already recorded as SO-1131. Nothing new is saved;
   - if the first try were **still running**, the second press would be told it's **under way** and do nothing, because the object allows one try at a time (`src/user-state.ts:33–38`).

**Picture:** a **cloakroom ticket**. However many times you hand in ticket #47, there's only one coat on hook #47.

**A link worth noticing:** Step 9's order form had no such key — it had to look for a matching order, and its notes said *"The full answer is a key that the form makes once for each press and the server remembers… That belongs with the idempotent writes of a later step"* (`step-09-generative-ui-mcp-apps/NOTES.md:253`). Step 11 adds that key — an **idempotency key** — for **drafts** (`submit_draft`). The Step 9 form still calls `create_order`, which has no key, so its look-first approach still applies to the form (`step-11-durable-objects/NOTES.md:79`).

---

## Lesson 4: The limit of 20 changes a minute

**The picture:** a **ticket machine at a busy counter** that only lets each person take **20 tickets a minute**. It counts **exactly**, because it's **one machine per person** — not a guess.

Every tool that **writes** checks the limit **before** doing anything else. The 21st call in a minute is turned away with a message that says **when to try again** — a recoverable error, as in Step 1.

**Why count in the Durable Object, not Cloudflare's built-in limiter?** (`step-11-durable-objects/NOTES.md:81`)

- Cloudflare's rate-limiting binding is **approximate**: each Cloudflare location counts on its own, the counts catch up in the background, and **requests can exceed the limit**. It only knows 10- and 60-second periods.
- For a count that must be **exact**, the same docs point to a **Durable Object**.
- The person's object holds their draft anyway — so the count lives there too.

**How it counts:** a list of the times of the person's last writing calls, at most 20, each dropped when it is a minute old. Because the object does **one thing at a time**, two calls that arrive together can't both read "19 so far".

**What it costs** (`NOTES.md:87`): on the Free plan, all the Durable Objects of one Cloudflare account may write **100,000 rows a day** between them, and each counted call writes one row. Past that allowance, the count can't be checked until 00:00 UTC — and a call that writes then does not go ahead, and says so.

### My discussion

> **Question:** why wouldn't Cloudflare's built-in rate limiter be good enough here?
>
> **My answer:** "Because it's approximate, and requests can exceed the limit."
>
> **Feedback:** Correct — each location counts on its own, so a burst can slip over 20. One Durable Object per person gives one exact count.

---

## Lesson 5: Cleaning up, proving it, and decision cards

### The alarm — a draft nobody touches is gone after a day

**The picture:** a **left-luggage office** that throws away a bag nobody has collected after **a day** — so the room never fills up with forgotten things.

A Durable Object can ask to be **woken at a time it chooses** — an **alarm**. This one asks to be woken when the oldest thing it holds stops being needed (`NOTES.md:28`):

| It keeps | For how long (`src/user-state.ts`) |
| --- | --- |
| The draft | Until a day after its last change |
| The times of writing calls | A minute |
| The number of the last order submitted | A day |

When the alarm rings, it deletes what's expired — and **leaves nothing behind when nothing is left**.

### Proof

`tests/tenancy/user-state.test.ts` tries to break it, for example:

| Test | Proves |
| --- | --- |
| *"shows each company's admin their own draft, and nothing of the other's"* (line 73) | Companies kept apart |
| *"is not seen, changed or submitted by a colleague in the same company"* (line 83) | **Colleagues** kept apart too — each person has their own object |
| *"is two drafts for one person who belongs to two companies"* (line 113) | Lesson 2's Ayesha case |
| *"is refused by the object itself when the call is made for somebody else"* (line 127) | The object's own name check |
| *"is built in one place only, and no tool takes anything that could become a name"* (line 194) | No tool can choose a locker |

- **806 tests** pass, 144 of them on tenancy (`NOTES.md:171`).
- **All 86 planted bugs were caught** (`NOTES.md:118`).

**A practical note** (`NOTES.md:152`): Cloudflare's Free plan allows only 10 Hyperdrive configurations and 10 D1 databases per account, and Steps 4–10 had used most of them — so from Step 11 on, the server runs on a **second free Cloudflare account** (subdomain `translator2`). Nothing was upgraded, and nothing costs money.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **33** | **A Durable Object for drafts and counts** — not KV, not Neon | 📘 Bootcamp (`AGENTS.md`: Durable Objects for small per-key state that must be strongly consistent, such as drafts and rate limits) | Exact right now, one thing at a time; a draft isn't an order yet | Free-plan row limits per account |
| **34** | **Named `org:<orgId>:user:<userId>`, built in one place from the verified ids** | 📘 Bootcamp (`AGENTS.md`: name each object with the tenant helper, never from tool input) | A call can only reach the caller's own object, per company | A person in two companies has two separate drafts |
| **35** | **A key on every draft, and one order per key** | 🤖 Built in this step (migration 0016) | However often submitting is tried, one draft becomes one order | `create_order` still has no key |
| **36** | **An exact per-person limit in the object**, not Cloudflare's approximate limiter | 🤖 Built in this step, following Cloudflare's own advice for exact counts | 20 means 20, even in a burst | Each counted call costs a storage row |

---

## My reflection (in my own words)

**Learned:** Durable Objects that are one per name, one thing at a time; naming from verified ids. One draft becomes one order (the draft's key is saved on the order, and the database allows one order per key). They have the exact limit of 20 changes a minute per person, and drafts that are outdated are deleted by the Durable Object.

**Hard:** How do Durable Objects behave, and what is their usage in our step? So what I learned is that Durable Objects are one tiny room with their own storage, and there is one room per name, where only one visitor at a time is allowed, and it sleeps and wakes.

**Next on my own:** The Cloudflare Durable Objects docs (developers.cloudflare.com/durable-objects).
