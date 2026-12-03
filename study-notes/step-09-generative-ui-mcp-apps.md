# Step 09: Generative UI with MCP Apps — Study Notes

> **Status:** complete — 6 lessons and my reflection.
>
> **What this step builds:** three real **screens inside the chat**, built in React: an **orders table** (for `list_orders`), a **sales chart** (for `get_sales_summary`) and an **order form** (a new tool, `open_order_form`, whose button records the order with `create_order`). Each shows only the signed-in company's data, and every tool still answers in words in an app that shows no screens. Live at `https://learn-mcp-step-09.translator.workers.dev/mcp`.
>
> **Code:** [`step-09-generative-ui-mcp-apps/`](../step-09-generative-ui-mcp-apps/) — the screens in `widgets/`, `src/widgets.ts`, `src/widget-contract.ts`, `src/order-form-tool.ts`, the build `scripts/widget-build.ts`.
>
> **Builds on:** [Step 01](step-01-hello-world.md) (`structuredContent`), [Step 06](step-06-neon-production.md) (the order tools).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **What a widget is:** asking "show me last month's orders" makes Claude call `list_orders`, and the chat shows an orders table — or words, in an app without screens.
- **How a tool points to its screen:** a `ui://` page with type `text/html;profile=mcp-app`, linked by `_meta.ui.resourceUri`.
- **Why the data stays private:** the page is an empty shell, the same for every company; its data comes only from the company's own tool call, with its own pass.
- **Why everything is packed into one page:** the frame blocks outside loading.
- **The contract:** if a tool's result and its screen disagree, the screen shows a short notice and the tool's own words — never a broken table.
- **Safe recording from the form:** after a lost answer, check whether the order was already saved before trying again.

---

## Lesson 1: What a widget is — a small screen inside the chat

**Until now**, every answer came back as **words**: *"You have 124 orders: SO-1124 for Karachi Foods, 12,500 rupees; SO-1123…"* — fine for three orders, hard work for fifty.

**The picture:** asking a shop assistant about sales and getting either a **long spoken list**, or a **printed chart handed across the counter**. Step 9 lets the server hand over the chart.

**MCP Apps** is the standard MCP extension for this: a tool can come with a **small web page** that the chat app (Claude or ChatGPT) shows **inside the conversation**, in a locked-down frame (`step-09-generative-ui-mcp-apps/NOTES.md:22`).

| You ask | Tool | Screen you see |
| --- | --- | --- |
| "Show me this month's orders" | `list_orders` | 📋 an **orders table**, with a "Show more" button |
| "How are sales by month?" | `get_sales_summary` | 📊 a **sales chart**, with buttons to split by product or customer |
| "I want to enter an order" | `open_order_form` (new) | 📝 an **order form** — pick customer and products, see the total, press a button to record it |

**Who picks the screen?** Claude does — it picks the **tool** from what you ask (Step 1), and the tool brings its screen. This is the **"fixed" kind of generative UI**: the screens are built ahead of time, and the model chooses which one to show.

**One rule kept:** every tool **still answers in words** too, so an app that shows no screens still works.

### My discussion

> **Question:** you ask Claude "show me last month's orders". Which tool does Claude call, and what do you see in the chat?
>
> **My answer:** "list_orders, and I see an orders table."
>
> **Feedback:** Correct — and in an app that shows no screens, you'd see the same orders in words instead.

---

## Lesson 2: How a tool points to its screen

**The picture:** a **museum audio guide**. Each exhibit has a small sign: *"For the story of this painting, press 12."* The painting doesn't contain the recording — it just **points** to it, and the guide device plays it.

Three parts, from the top of `src/widgets.ts`:

**1. The page is a resource with a `ui://` address** (Step 3's resources come back!):

```ts
screenUri("orders-table")  →  "ui://stockroom/<build>/orders-table.html"     // src/widgets.ts:34
```

Its type, **`text/html;profile=mcp-app`**, tells the chat app: *"this is a page to show in a frame, not text to read."*

**2. The tool points to its page** (`src/list-orders-tool.ts:57`):

```ts
_meta: { ui: { resourceUri: screenUri("orders-table") } },
```

The tool still returns its normal result — words plus `structuredContent`.

**3. The chat app puts them together:** it calls the tool, fetches the page, shows it in a **locked-down frame**, and hands the tool's result to the page.

```
Claude calls list_orders ──► result (words + structuredContent)  ┐
          │                                                       ├─► page shows the table
          └─► sees resourceUri ──► fetches ui://…/orders-table.html ┘
```

**Two safety facts:**

- **The page holds no data** (`src/widgets.ts:17`): it is the same page for every company — a script, some styles and the screen's name. A company's data reaches it only as the result of that company's **own** tool call.
- **The page can't reach the internet or your server by itself.** It can only ask the chat app: *"call this tool for me"*. The chat app makes the call with the signed-in user's own pass — so every Step 4–7 check still applies.

**And:** an app that shows no screens just ignores `_meta.ui` and shows the tool's words.

### My discussion

> **Question:** the orders-table page is the same for Karachi Foods and for Lahore Traders. So how does each company see only its own orders in the table?
>
> **My answer:** "Using auth and the pass, which won't allow fetching any other company's data. The data comes from the company's own tool call. The page is just a shell that holds no data."
>
> **Feedback:** Exactly — all three points. The page is an empty shell; the rows come from the company's own `list_orders` call, made with its own pass, through all the Step 4–7 checks.

---

## Lesson 3: Building the screens — React, one bundle, three screens

**The picture:** a **packed lunch box**. The frame in the chat is like a school with **no canteen** — it can't fetch anything from outside (no script from the internet, no font, no stylesheet). So everything the screen needs must be **packed inside one box** before it leaves home.

The screens are written in **React** (in `widgets/`). A build script packs them (`scripts/widget-build.ts:1`):

```ts
//   1. esbuild bundles widgets/main.tsx with everything it imports (React,
//      the MCP Apps library, the code of the three screens) into one script.
//   2. The script and widgets/styles.css are written into one HTML page.
//   3. The page goes to dist/ … and dist/widgets.generated.ts, which hands the
//      page to the Worker as text (see src/widgets.ts).
```

**One bundle, three screens** (`widget-build.ts:16`): React plus the MCP Apps library is about **860 kB**, and each screen adds only a few kB. Three separate bundles would put the same 860 kB into the Worker three times. So there is **one page**, and a small **mark** inside it says which screen to draw (orders table, sales chart or order form).

**When it runs:** `npm run build:widgets`, and automatically before **every** test run, type check, `npm run dev` and deploy. The output (`dist/`) is not committed — it is always rebuilt.

**A fresh address for each build.** Each screen's address contains a short **fingerprint of the build**: `ui://stockroom/<build>/orders-table.html`. When the screens change, the address changes, so a chat app doesn't keep showing an old copy. And because chat apps keep **old** addresses in old messages, the server also answers any older build's address with **today's** page (`src/widgets.ts:86`).

### My discussion

> **Question:** why can't the screen just load React from the internet when it opens, instead of packing it all into one page?
>
> **My answer:** "Because the frame blocks outside loading, everything must be packed."
>
> **Feedback:** Correct — the frame is locked down for safety, so the page must be self-contained.

---

## Lesson 4: The contract — the same data shape for the tool and the screen

**Remember Step 1, Lesson 3:** a tool's reply has **words** (`content`) for reading, and **data** (`structuredContent`) for programs. I learned then that *"the React widgets in Step 9 read `structuredContent`, not the sentence."* This is that moment.

**The picture:** a **delivery note** that the warehouse and the shop agreed on in advance — "box number, item, quantity, price, in this order". The warehouse fills it in; the shop checks it against the agreed form before shelving anything. If a note doesn't match the form, the shop doesn't guess.

`src/widget-contract.ts` is that agreed form. Each result shape is **written once** and **used twice** (`src/widget-contract.ts:8`):

```ts
//   - the tool gives it to the MCP server as its outputSchema, so the server
//     checks what the tool returns, and the model can read what to expect;
//   - the screen checks what it received against the same shape before it
//     draws anything. If the two ever disagree, the screen says so and shows
//     the tool's text instead of a broken table.
```

| Side | Uses the shape as |
| --- | --- |
| 🖥️ The tool (on the server) | Its **`outputSchema`** — the promise from Step 1 |
| 📱 The screen (in the browser) | A **check** before drawing: `shape.safeParse(answer.structuredContent)` (`widgets/answers.ts:66`) |

**If they ever disagree**, the screen doesn't draw a broken table — it shows the tool's **words** instead.

**Why one file for both:** if the tool and the screen each had their own copy of the shape, one could change and the other not — the same "one rule, one place" idea as Step 2's storekeeper and Step 3's `format.ts`. The file imports nothing else from the project, so both the Worker and the browser screens can use it.

### My discussion

> **Question:** a developer renames the field `customer` to `customerName` in the tool's result but forgets to update the screen. What does the user see, and why?
>
> **My answer:** "No broken table. The user sees a short notice followed by the tool's own text answer."
>
> **Feedback:** Correct — that is exactly what `read()` does (`widgets/answers.ts:59`). The check fails, so the screen shows this notice and then the tool's words:

```ts
export const UNREADABLE = "This screen could not read what the tool sent, so it shows the tool's own words instead.";
```

> It even tells two faults apart: *"could not read what the tool sent"* (the shape is wrong) and *"the chat app did not hand this screen the tool's data, only its words"* (no `structuredContent` at all) — so a screenshot shows which one happened. And because the shape lives in **one shared file**, a rename there updates both sides at once, and the type checker flags any screen code still using the old name.

---

## Lesson 5: The order form — recording an order from inside the screen, safely

**The picture:** a **paper order form** at a shop counter: you tick the customer, write the products and quantities, see the total, and hand it to the cashier, who **records** it. The form doesn't write in the ledger itself.

`open_order_form` (a new tool) opens the form. The user picks a customer, products and quantities, sees the total, and presses **"Record the order"**. The button doesn't save anything by itself — it asks the chat app: *"call `create_order` for me"* — the same Step 6 tool, with the same checks, made with the user's own pass.

**The hard part: what if the answer gets lost?** (the Step 2 bank-app rule, and Step 6's honest replies).

A **fresh-eyes test** of the live server found a real fault: through the form's own "look, then record again" path, the **same order was recorded twice** — SO-1130 and SO-1131, in a test company (`step-09-generative-ui-mcp-apps/NOTES.md:297`). It was fixed:

- A screen that asks for a **change** never reads "no answer" as "nothing happened". `attemptOf` in `widgets/draft.ts:187` tells apart four outcomes: **refused**, **unreadable**, **no answer**, **not sent**.
- When the save is uncertain, the form shows the server's own words — **"may or may not be recorded"** — and before recording again it looks for **that very order**: the customer's orders of that one day, compared line by line, and the **person decides**.
- The record call is **patient**: it waits up to 5 minutes for an answer before calling it lost (`PATIENT_MS = 5 * 60_000`, `widgets/host.tsx:53`).

**Two more details:**

- The form names a customer by **email**, because two shops can have the same name (Step 5's decision; `src/widget-contract.ts:177`: *"No two customers of a company share one, so it is what the form sends to create_order as customer."*).
- In a frame without permission to submit forms, a normal `<form>` submit button does nothing — so the screens use plain buttons (`type="button"`) with a click handler.

### My discussion

> **Question:** you press "Record the order", and the answer is lost (your Wi-Fi drops). Why must the form not simply offer "Try again"?
>
> **My answer:** "Because first it needs to check whether that order took place, because without knowing, pressing try again means you might record it twice in the DB. So first check, then press try again."
>
> **Feedback:** Exactly — that is the bug the fresh-eyes test found (SO-1130 and SO-1131), and the fix: look for that very order first, then let the person decide.

---

## Lesson 6: Screens for one company only, testing, and decision cards

### Keeping screens to one company

**The picture:** a **shop window display** that changes for each customer who walks up — but it can only show **that customer's** own receipts, because it fetches them with **their** card.

A screen gets its data only from the company's **own** tool calls, and every button press is another tool call made with the user's own pass — so Steps 4–7 check it again. `tests/tenancy/screens.test.ts` tries to break it, for example:

| Test | Proves |
| --- | --- |
| *"the order form: each company's own customers and products, and nobody else's"* (line 39) | The form's lists are the company's own |
| *"the enterprise company's screens are fed from its own database only"* (line 101) | Step 7's router works for screens |
| *"an order for the other company's customer or product is not recorded"* (line 126) | The form can't order across companies |
| *"a screen cannot name a company, a person or a price in anything it sends"* (line 193) | Nothing a screen sends can choose the company or the price |

### Testing screens

- **`npm test`** checks what each screen **draws** and the screens' **logic** (including what each kind of answer to "Record" means): **645 tests**, 119 of them on tenancy (`step-09-generative-ui-mcp-apps/NOTES.md:222`).
- **A real browser check:** tests can't open a page in a frame, so a real Chrome ran the screens end to end, inside a **strict stand-in chat app** that allowed scripts and nothing else (`NOTES.md:128`). On the live server: **80 of 80 checks passed for each company** (`NOTES.md:189`).
- **Planted bugs:** 53 were planted first, and **52 of 53** made a test fail (`NOTES.md:159`). The one that slipped was a guard that today's bundle doesn't need yet; it stays, and got a test of its own. Later rounds of planted bugs, after each set of fixes, were all caught (`NOTES.md:177`).

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **25** | **Fixed screens built ahead of time, with the standard MCP Apps API** (no ChatGPT-only `window.openai`) | 📘 Bootcamp (`AGENTS.md`: use only standard MCP Apps APIs; Step 9 is the "fixed" kind of screen) | One server works in Claude **and** ChatGPT | The model can only choose among the screens we built |
| **26** | **One self-contained page for all three screens** | 🤖 Built in this step (`scripts/widget-build.ts`) | The frame blocks outside loading; one bundle stores React once, not three times | A ~900 kB page, rebuilt before every test and deploy |
| **27** | **One shared contract** for each tool and its screen | 🤖 Built in this step (`src/widget-contract.ts`) | Tool and screen can't drift apart; a mismatch shows words, not a broken table | Every shape lives in one file both sides import |
| **28** | **Screens never save by themselves, and never read a lost answer as "nothing happened"** | 📘 Bootcamp (the Step 9 README's form calls `create_order`); 🤖 the honest-retry design after the fresh-eyes test | Every write goes through the same checked tool; no double orders | More states for the form to handle |

**My defence point for Step 9:** *the page is an empty shell — the same for every company; its data arrives only as the result of the company's own tool call, made with its own pass, so every Step 4–7 check applies; and the form never records by itself — it asks for `create_order`, and after a lost answer it looks for that exact order before recording again.*

---

## My reflection (in my own words)

**Learned:** The page is an empty shell with the ui:// plus resourceUri link that is the same for every company. The data inside the widget comes from the company's own tool call, with its own security. The screens' code (React and the three screens) is packed into one page, like a one-pack bundle, because the frame blocks outside loading, so everything must be packed. The order form is only a screen running in the user's browser; when you click the save button it asks the tool, such as create_order, with the user's token, and the create_order tool does the real work; and while submitting, if no answer comes back, before trying again check if it's already saved in the DB or not, to avoid recording the same order twice.

**Hard:** At this step, what provoked me to think is that the page itself holds no data; there is one screen for every company but still the data is private. Then I recalled that the page is an empty slate which is filled with data by the tool later, and my old steps' concepts of how they locked every company's data previously.

**Next on my own:** I will check book lessons 20.1, 20.2, 20.3, 20.6 and 20.9, and the MCP Apps docs (modelcontextprotocol.io/extensions/apps).
