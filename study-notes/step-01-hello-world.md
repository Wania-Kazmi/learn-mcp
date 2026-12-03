# Step 01: Hello World — Study Notes

> **What this step builds:** the smallest useful remote MCP server: two tools (`greet` and `get_time`) running on Cloudflare Workers, reachable at `https://learn-mcp-step-01.translator.workers.dev/mcp`.
>
> **Code:** [`step-01-hello-world/`](../step-01-hello-world/), mainly `src/index.ts` (12 lines), `src/server.ts`, `wrangler.jsonc` and `test/stateless.test.ts`.

---

## How I studied this step

*1–2 December 2026.* I studied my own Step 1 code one idea at a time. Each lesson ended with a question that I answered, and whenever something did not make sense I asked until it did — about how many Workers I have, what happens when 1,000 users call at once, why one shared server fails, and for diagrams of the two designs. Every lesson below is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

*Studied 1–2 December 2026, one idea at a time, from my own Step 1 code.*

**I can now explain:**

- **Who picks a tool.** Claude does, by reading the tool's **description**. My server never chooses; it only answers.
- **The two gates.** The schema checks the **shape** of the input (Gate 1); my own code checks its **meaning** (Gate 2). `"Pakistan"` passes Gate 1 (it is text of a valid length) and fails Gate 2 (it is not a real time zone), so the tool returns a helpful `isError` and Claude retries with a real name.
- **Rules run in order.** For `"   "`, `.trim()` makes it empty and then `.min(1)` refuses it.
- **Schema vs value.** A schema is a blank form; a value is the filled-in form. `{ greeting: "Hello, Ali! Welcome to Stockroom." }` is a value.
- **Annotations.** A tool that saves something is `readOnlyHint: false`, and if it removes nothing it is `destructiveHint: false`.
- **Why the server is stateless.** One shared `McpServer` can handle only one request at a time: the first request takes it and the others fail at once (there is no queue). A new server per request lets all of them run. So nothing is kept in memory — a module-level `count` would reset unpredictably — and anything to remember goes to storage.
- **Temporary vs stored.** Running copies of my Worker are temporary and closed when idle, like many people playing one Spotify song; my code is stored once, and my data lives in storage.
- **Saving is not deploying.** A change reaches Claude only after `npm run deploy`. Each step is its own Worker, so all my steps stay live side by side.
- **Reading the wire.** I can write the request Claude sends: `"params": { "name": "get_time", "arguments": { "timezone": "Europe/London" } }`.
- **When a Worker is the wrong tool.** Heavy computing such as training an ML model needs a bigger machine; the Worker can still start the job and report on it.

**Questions I asked that deepened my understanding:**

- *Do I have many Workers?* — Yes, one per deployed step, each with its own URL; idle ones cost nothing.
- *Do 1,000 users mean 1,000 copies, and do they fill up storage?* — No: a few running copies serve many requests, they live in memory only while working, and Cloudflare closes them afterwards.
- *If one Worker can handle many requests, why make a new server for each one?* — Because the problem is the shared `McpServer` object, not the Worker.
- *Is this an architectural decision?* — Yes: one line of code, but it decides whether the server works for 1 user or 10,000.

**For my defence:** explain in my own words why `index.ts:6` passes `createServer` (the recipe) rather than one ready-made server.

---

## Lesson 1: What is MCP?

**The idea.** Claude and ChatGPT are smart, but on their own they can't reach anything outside the chat: your orders, your database, the time on a server. **MCP (Model Context Protocol)** is a standard plug that lets an AI app call functions that live on *your* server.

There are three players:

| Player | In your project | Role |
| --- | --- | --- |
| **Client** | Claude or ChatGPT | Asks for things |
| **Server** | Your Worker at `learn-mcp-step-01…workers.dev/mcp` | Does the work |
| **Tool** | `greet`, `get_time` | One function the client can call |

Think of a restaurant. Claude is the customer, the **tool list** is the menu, and your server is the kitchen.

**Your real code:** `step-01-hello-world/src/server.ts:24`. A tool has four parts:

```ts
server.registerTool(
  "greet",                                   // 1. name
  {
    description: "Return a friendly greeting for one person, by name. Use it when the user asks to greet...",  // 2. description
    inputSchema: z.object({ name: z.string()... }),   // 3. what the client must send
  },
  async ({ name }) => {                      // 4. the code that runs
    const greeting = `Hello, ${name}! Welcome to Stockroom.`;
    return { content: [{ type: "text", text: greeting }] };
  },
);
```

**What happened when you tested it.** You typed something like "greet Wania" in Claude:

1. Claude asked your server, "What tools do you have?" Your server replied with `greet` and `get_time`, plus their descriptions.
2. Claude **read the descriptions** and picked `greet`. It filled in `name: "Wania"`.
3. Your server ran part 4 and sent back the greeting.
4. Claude showed you the answer in its own words.

Step 2 is the key part. The description is written **for the AI, not for people**. It's how Claude knows when to use the tool.

### My discussion

> **Question:** In step 2 above, who decided to call `greet`: you, Claude, or your server? And which of the four parts helped them decide?
>
> **My answer:** "Claude" — and then: "Claude and description help them to decide which tool to call."
>
> **Feedback:** Right on both counts. **Claude decides, and the description is what it reads to decide.** Your server never chooses a tool. It only answers when it's called. Remember this, because every later step depends on it.

---

## Lesson 2: The input schema, a contract for what Claude may send

**The idea.** Claude has picked `greet`. Now it has to send a name. But what if it sends nothing, or 10,000 letters, or a number? The **input schema** is a rule sheet that says exactly what's allowed. Your code checks every call against it **before** your function runs.

We write the rules with a library called **Zod** (`z`). Your real code is at `step-01-hello-world/src/server.ts:30`:

```ts
inputSchema: z.object({
  name: z
    .string()                                   // must be text
    .trim()                                     // remove spaces at the start and end
    .min(1, "name must not be empty")           // at least 1 letter
    .max(100, "name must be 100 characters or fewer")  // at most 100
    .describe('The name of the person to greet, for example "Wania".'),
}),
```

Read it like a sentence: *"name is text, spaces trimmed, 1 to 100 characters long, and here's an example for Claude."*

**The schema does two jobs:**

1. **It tells Claude what to send.** Claude reads the schema, including `.describe(...)`, just like it reads the description. That's how it knows to send `{ "name": "Wania" }`.
2. **It protects your server.** Claude can make mistakes, and anyone on the internet can call your `/mcp` URL. A bad call is refused before your code runs, and the client gets your error message ("name must not be empty") so it can fix the call and try again.

**Why the limits matter.** Without `.max(100)`, someone could send a million-letter name. From Step 5 on, this same habit is what protects your database.

`get_time` uses one more rule: `.optional()` on `timezone` (`server.ts:58`). It means "Claude may leave this out", and then the code uses UTC.

### My discussion

> **Question:** Suppose Claude calls `greet` with `{ "name": "   " }` (only spaces). What happens, and which line of the schema causes it?
>
> **My answer:** "trim removes spaces, then min(1) refuses it as empty"
>
> **Feedback:** Exactly right. Rules run **in order**: `trim` turns `"   "` into `""`, then `min(1)` refuses it. Your function never runs.

---

## Lesson 3: The reply, one answer in two forms

**The idea.** Your function has done its work. Now it sends back an answer, and the answer has **two parts**: one for reading and one for programs. Your real code is at `step-01-hello-world/src/server.ts:100`, in `get_time`:

```ts
return {
  content: [
    { type: "text", text: `Time in ${result.timezone}: ${result.localTime}.` },  // for reading
  ],
  structuredContent: result,   // for programs: { timezone, localTime, utc }
};
```

| Part | What it is | Who uses it |
| --- | --- | --- |
| `content` | A short sentence: "Time in Asia/Karachi: Tuesday 1 December 2026…" | Claude reads it and tells you |
| `structuredContent` | The same answer as data with fixed fields: `{ "timezone": "...", "localTime": "...", "utc": "2026-12-01T..." }` | Programs that need exact values |

**Why both?** A sentence is easy for Claude to read, but a program would have to guess where the time is inside it. With `structuredContent`, a program just reads `result.utc` and gets exactly that value. You'll need this in **Step 9**: the React widgets (tables, charts) read `structuredContent`, not the sentence.

**The `outputSchema`** (`server.ts:69`) is the input schema's partner. It **promises** the shape of `structuredContent`:

```ts
outputSchema: z.object({
  timezone: z.string(),
  localTime: z.string(),
  utc: z.string(),
}),
```

The input schema is a rule for what comes **in**. The output schema is a promise about what goes **out**. The client can check your answer against that promise.

### My discussion

> **Question:** Look at the `greet` code from Lesson 1. Its `outputSchema` is `{ greeting: string }`. What should its `structuredContent` look like when it greets "Ali"? Write the object.
>
> **My answer:**
>
> ```ts
> outputSchema: z.object({
>   greeting: z.string()
> }),
> ```
>
> **Feedback:** Close, but that's the **rule** again, not the **answer**. This is an important difference.

**A schema is like a blank form, and `structuredContent` is the filled-in form.**

| | Blank form (schema) | Filled-in form (value) |
| --- | --- | --- |
| Looks like | `z.object({ greeting: z.string() })` | `{ greeting: "Hello, Ali! Welcome to Stockroom." }` |
| Says | "There will be a field called `greeting`, and it holds text" | "Here is the actual text" |
| Written | Once, when you build the tool | New on every call |

So for "Ali" the answer is:

```ts
structuredContent: { greeting: "Hello, Ali! Welcome to Stockroom." }
```

You can see this in the real code at `step-01-hello-world/src/server.ts:44`:

```ts
const greeting = `Hello, ${name}! Welcome to Stockroom.`;   // fill in the form
return {
  content: [{ type: "text", text: greeting }],               // the sentence
  structuredContent: { greeting },                           // the filled form
};
```

`{ greeting }` is shorthand for `{ greeting: greeting }`.

> **Quick check:** Someone calls `get_time` with `timezone: "Asia/Karachi"`. Is this the schema or the value?
>
> ```ts
> { timezone: "Asia/Karachi", localTime: "Tuesday 1 December 2026 at 19:05:00 GMT+5", utc: "2026-12-01T14:05:00.000Z" }
> ```
>
> **My answer:** "value, because it has the actual filled-in data"
>
> **Feedback:** Correct. It holds real data, so it's a value. You now understand a tool's whole round trip: **name, then description, then the input schema check, then your code, then the reply**.

---

## Lesson 4: When something goes wrong, say what to do next

**The idea.** The schema only checks the **shape** of the input. Some mistakes have the right shape but are still wrong. `"Asia/Karchi"` (a typo) is valid text of the right length, so the schema lets it through. But no such time zone exists.

Your real code handles this at `step-01-hello-world/src/server.ts:80`:

```ts
const formatter = makeFormatter(timezone ?? "UTC");
if (!formatter) {
  // A recoverable error: it tells the model what to send instead.
  return {
    isError: true,
    content: [{
      type: "text",
      text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi" or "UTC", or leave timezone out for UTC.`,
    }],
  };
}
```

**Compare two ways to fail:**

| Bad way: crash (`throw`) | Good way: `isError: true` with a helpful message |
| --- | --- |
| Claude gets something vague like "internal error" | Claude gets "Unknown time zone. Use a name like Asia/Karachi" |
| Claude doesn't know what went wrong | Claude knows exactly what to fix |
| Claude gives up, or guesses | Claude **tries again by itself** with `"Asia/Karachi"` |

This is called a **recoverable error**: the message tells the model what to do next. You write it **for Claude to act on**, just like a description.

You'll see the same pattern in every later step. For example, in Step 6, `create_order` with an unknown product says which products exist instead of crashing.

### My discussion

> **Question:** Claude calls `get_time` with `{ "timezone": "Pakistan" }`. Walk through it: (1) Does the **schema** refuse it? (2) What does the **server** send back? (3) What will **Claude** probably do next?
>
> **My answer:**
> 1. "yes, schema send to error area that is !formatter block"
> 2. `Unknown time zone "Pakistan". Use an IANA name such as "Asia/Karachi" or "UTC", or leave timezone out for UTC.`
> 3. "send correct timezone"
>
> **Feedback:** Parts 2 and 3 are exactly right. Part 1 mixes up two different checks, so let's separate them.

**"Pakistan" passes the schema.** The schema only asks: is it text, and is it 1 to 64 characters long? "Pakistan" is text and has 8 characters, so it gets through. The schema doesn't know which time zones exist.

So there are **two gates**, one after the other:

```
Claude's call
     │
     ▼
┌─────────────────────┐
│ Gate 1: the SCHEMA  │  checks SHAPE: text? length 1 to 64?
│ (Zod, automatic)    │  "Pakistan" passes ✅
└─────────────────────┘
     │
     ▼
┌─────────────────────┐
│ Gate 2: YOUR CODE   │  checks MEANING: is it a real time zone?
│ (the !formatter     │  "Pakistan" fails ❌ → isError: true
│  block)             │
└─────────────────────┘
     │
     ▼
  the real answer
```

- **Gate 1** is the schema. Zod checks it automatically before your function even starts.
- **Gate 2** is inside your function. You write it yourself, for rules that need real knowledge (Is this a real time zone? Does this order exist? Is this user an admin?).

Both gates send Claude a message it can fix the call from.

> **Quick check:** Which gate stops each of these? (a) `{ "timezone": "" }` (b) `{ "timezone": "Mars/Base" }` (c) `{ "timezone": "Europe/London" }`
>
> **My answer:** "a stop gate 1, b passes 1, failed 2, c passes both"
>
> **Feedback:** All three are right, so the two gates are clear.

---

## Lesson 5: Annotations, labels that warn Claude before it acts

**The idea.** Some tools only **look** at things (what time is it?). Others **change** things (delete a note). Claude should run the first kind freely but think twice about the second. **Annotations** are labels on a tool that tell the client which kind it is.

Your real code is at `step-01-hello-world/src/server.ts:18`:

```ts
const readOnly = {
  readOnlyHint: true,      // it only reads, it changes nothing
  destructiveHint: false,  // it never deletes or overwrites anything
  openWorldHint: false,    // it doesn't talk to outside services
};
```

Both `greet` and `get_time` use these labels, because neither changes anything.

Compare `delete_note` from **Step 2** (`step-02-tool-design/src/tools.ts:258`):

```ts
annotations: {
  readOnlyHint: false,     // it changes something
  destructiveHint: true,   // ⚠️ it deletes, and that can't be undone
  idempotentHint: true,    // deleting the same note twice is no worse than once
  openWorldHint: false,
},
```

**You've already seen these labels at work** in your tests:

- In Claude, a write tool showed **"Allow once"** before it ran. That came from `readOnlyHint: false`.
- ChatGPT grouped your Step 3 tools into **Read** and **Write** using the same labels.

**One warning to remember:** annotations are **hints, not locks**. They help an honest client ask the user first, but they don't stop anyone. Real protection is the schema (Gate 1), your code (Gate 2), and from Step 4 on, sign-in and roles.

### My discussion

> **Question:** You're adding a new tool, `create_note`, which saves a new note. Should `readOnlyHint` be `true` or `false`? And `destructiveHint`? Give one short reason for each.
>
> **My answer:** "as it changes something so readonly should be false, destructivehint should be false because we just want to create it"
>
> **Feedback:** Both right. Bonus: `create_note` in the Step 2 code also has `idempotentHint: false` (`step-02-tool-design/src/tools.ts:151`). Calling it twice makes **two** notes, so repeating it isn't safe. `delete_note` is the opposite: deleting twice leaves the same result as deleting once.

---

## Lesson 6: The front door, and why your server forgets everything

**The idea.** Your server is a **Cloudflare Worker**: a small program that runs on Cloudflare's computers around the world. It doesn't sit running all day. It **wakes up for each request**, answers it, and is done.

Here's the whole front door, `step-01-hello-world/src/index.ts` (only 12 lines):

```ts
const handler = createMcpHandler(createServer, { route: "/mcp" });   // line 6

export default {
  fetch(request, env, ctx) {           // Cloudflare calls this for EVERY request
    return handler(request, env, ctx); // pass it to the MCP handler
  },
};
```

| Piece | What it does |
| --- | --- |
| `fetch(request…)` | The door. Every visitor to your URL arrives here. |
| `route: "/mcp"` | Only requests to `…workers.dev/mcp` are treated as MCP. That's why your connector URL ends in `/mcp`. |
| `createMcpHandler` | Cloudflare's helper that speaks the MCP language (list tools, call a tool, and so on). |
| `createServer` | Your function from `server.ts`. The handler calls it **once per request**, so each request gets a **brand-new** server with your tools. |

**Why build a new server every time?** Cloudflare may run **many copies** of your Worker at once, in Karachi, Singapore and Frankfurt. Claude's first call might reach one copy and its next call another. So:

> **Rule: never keep anything in the Worker's memory between requests.** Anything that must be remembered goes into storage (Workers KV in Step 2, D1 in Step 4, Neon in Step 5).

Think of a bank with many counters. The teller who serves you today may not be there tomorrow, so nothing important lives in a teller's head. It's written in the bank's records. This is called **stateless**, and it's why your server can handle 10 users or 10,000.

### My discussion

> **Question:** Suppose you add `let count = 0;` at the top of `index.ts` and do `count = count + 1` inside `greet`, so `greet` can say "You are visitor number 5". Give **one reason** this number would be wrong.
>
> **My answer:** "because cloudflare worker is stateless and nothing remains in his head, for another request count might again be 0"
>
> **Feedback:** Yes, that's the core of it. One detail makes it even more dangerous: **sometimes it would seem to work**. A copy of the Worker can stay awake for a while, so the count might go 1, 2, 3… and then suddenly jump back to 0, or two copies might each say "visitor 3" at the same time. A bug that works *sometimes* is the hardest kind to find. That's why the rule is **never**, not "be careful".

---

## Lesson 7: From your laptop to a live URL

**The idea.** Your code is on your laptop. Claude lives on the internet and can't reach your laptop. **Deploying** uploads your code to Cloudflare so it gets a public URL.

Three files make this work.

**1. `wrangler.jsonc`, the Worker's ID card** (`step-01-hello-world/wrangler.jsonc`):

```jsonc
{
  "name": "learn-mcp-step-01",          // the Worker's name, which becomes part of the URL
  "main": "src/index.ts",               // where the front door is (Lesson 6)
  "compatibility_date": "2026-11-27"    // "behave like Cloudflare did on this date"
}
```

**2. `package.json`, your shortcut commands** (`scripts`):

| You type | It runs | What happens |
| --- | --- | --- |
| `npm run dev` | `wrangler dev` | Runs the server **on your laptop** at `localhost:8787/mcp`, for trying things privately |
| `npm test` | `vitest run` | Runs the automated tests (Lesson 9) |
| `npm run deploy` | `wrangler deploy` | Uploads to Cloudflare, so it's **live for the world** |

**3. The URL is built from the pieces:**

```
https://learn-mcp-step-01 . translator .workers.dev /mcp
        └── "name" ──────┘  └ your ┘                 └ route ┘
         (wrangler.jsonc)  subdomain              (index.ts, Lesson 6)
```

That's exactly what's at the top of your `NOTES.md`: `https://learn-mcp-step-01.translator.workers.dev/mcp`.

**Why each step has its own name** (`learn-mcp-step-01`, `learn-mcp-step-02`…): if every step used the same name, deploying Step 2 would **replace** Step 1. With different names, all your steps stay live side by side for the grader.

### My discussion

> **I asked:** "It's mean I have multiple Cloudflare Worker here then?"
>
> **Reply:** Yes, you have **many Workers**, one for each step you've deployed. Each one is a separate little server with its own code, its own URL and (from Step 2 on) its own storage. They don't share anything.

| Cloudflare account | Subdomain | Workers |
| --- | --- | --- |
| First login | `translator` | `learn-mcp-step-01` … `learn-mcp-step-10` |
| Second login | `translator2` | `learn-mcp-step-11`, `learn-mcp-step-12` |
| — | — | Step 13 wasn't deployed yet at the time |

The move to a second account at Step 11 happened because the free plan ran out of some resources (Hyperdrive and D1 databases), not Workers themselves.

**Does having 12 Workers cost money?** No. A Worker only wakes up when a request arrives. While nobody calls it, it uses nothing. The free plan's limits are per day (requests) and per resource (databases), not per Worker sitting idle.

**See them yourself:** open https://dash.cloudflare.com, go to **Compute (Workers)** → **Workers & Pages**, and the list shows `learn-mcp-step-01` and the rest. Click one to see its URL and when it was last deployed. After grading, old ones can be deleted there (the bootcamp's `docs/costs-and-cleanup.md` says to keep the latest step and the capstone live).

> **Question:** You change "Hello" to "Salaam" in `server.ts` and save. Then Claude calls `greet` through your connector. Does Claude see "Salaam"? Why or why not?
>
> **My answer:** "no I need to upload the code again with updated code then it will say Salaam"
>
> **Feedback:** Correct. Saving only changes the file **on your laptop**. The live Worker keeps the old code until you run `npm run deploy`. (`npm run dev` would show "Salaam" right away, but only at `localhost`, which Claude can't reach.) **A habit to keep:** after every deploy, test the live URL again. Don't assume it worked.

---

## Lesson 8: What Claude actually sends to your server

**The idea.** So far I've said "Claude calls `greet`". But what really travels over the internet? It's plain **JSON text**, sent with an HTTP **POST** to your `/mcp` URL. Your test file builds exactly that message by hand, so we can read it at `step-01-hello-world/test/stateless.test.ts:28`:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "greet",
    "arguments": { "name": "Customer 1" }
  }
}
```

| Field | Meaning |
| --- | --- |
| `"method": "tools/call"` | "I want to **call** a tool." (Listing the tools first is `"tools/list"`.) |
| `"name": "greet"` | Which tool |
| `"arguments"` | The input. This is what **Gate 1** (the schema) checks |
| `"id": 1` | A ticket number. The reply carries the same `id`, so the client knows which question it answers |

Your server answers with JSON too:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "Hello, Customer 1! Welcome to Stockroom." }],
    "structuredContent": { "greeting": "Hello, Customer 1! Welcome to Stockroom." }
  }
}
```

**That's all MCP is underneath: JSON questions and JSON answers.** Claude, ChatGPT, the MCP Inspector and your test all send the same kind of message. That's why one server works in all of them.

(The real message also carries some extra info in `_meta`, such as the protocol version `2026-07-28` and who the client is. Since the 2026 version of MCP there's no "hello" handshake first: every request introduces itself.)

### My discussion

Before answering this lesson's question, I went back to Lesson 6 with questions about copies of the Worker. This is that discussion, in order.

#### "Will 1,000 users make 1,000 copies, and won't they take a lot of storage?"

> **I asked:** "Before lesson 8, we have 1 worker that gets up when request arrive, it is ok when 1 user is sending a request. What would happen if we have multiple request, will it make copies for every request? Which means 1000 users means 1000 new copies, and later will it destroy those copies too, and where these copies stored, aren't they will take a lot of storage?"

**Reply:** there are **two different kinds of "copy"**, and they behave very differently.

**Copy 1: copies of the Worker (Cloudflare manages these).** When you deploy, Cloudflare stores your code **once**, a file of a few MB at most, and sends it to its data centers around the world. That's the only storage. It doesn't grow with users.

When requests arrive, Cloudflare runs your code in an **isolate**: a lightweight sandbox in memory, like a browser tab rather than a whole computer. Starting one takes milliseconds.

**1,000 users does not mean 1,000 isolates:**

- **One isolate serves many requests**, one after another *and at the same time*. While one request waits (say, for the database), the isolate works on another.
- **When traffic grows**, Cloudflare starts more isolates, in the same city or in others near the users.
- **When it's quiet**, Cloudflare removes idle isolates and frees their memory. You never clean anything up.

So 1,000 users might be served by a handful of isolates. Cloudflare decides how many, not you.

**Copy 2: the new `McpServer` per request (your code makes these).** `createServer()` (Lesson 6) creates a **small JavaScript object** in memory: your tool list. It's a few KB, lives only while its request is answered (milliseconds), and is then thrown away automatically.

| Restaurant | Cloudflare |
| --- | --- |
| The recipe book, printed once per branch | Your code, stored once per data center |
| Cooks: a few serve many customers, more come in at rush hour and go home when it's quiet | Isolates |
| A fresh order slip for each order, thrown away after the meal | The `McpServer` made by `createServer()` |
| The restaurant's ledger, kept in the office | Your data in storage (KV, D1, Neon), never in the cooks' heads |

**Why this matters for your code:** one isolate handles many requests at the same time. If all those requests shared **one** order slip, they would get in each other's way. That's exactly what `step-01-hello-world/NOTES.md:32` recorded:

> An experiment with one shared server gave **1 correct answer and 19 errors** for 20 calls at once. With the factory, all 20 were correct.

#### "You said one Worker can handle multiple requests — then?"

> **I asked:** "I don't get it, you said one worker can handle multiple request then?"

**Reply:** Yes, **one Worker can handle many requests at the same time.** That part is fine. The problem was never the Worker. It's the **object inside it** that the requests use.

Think of a receptionist at a call centre:

- **The receptionist is the Worker.** One receptionist can look after 20 callers at once.
- **Each phone line is an `McpServer` object.** A line can carry **one call at a time**.

**With only one line for everyone** (one shared `McpServer`), 20 calls arrive together, 1 gets through and 19 fail. That's the "1 correct, 19 errors" in the notes.

**With a new line for each call** (`createServer()` per request), all 20 get through. It's the **same receptionist**, just with a line for each caller.

In code, the difference is one line:

```ts
// ❌ Wrong (just to illustrate): ONE server made once, shared by every request
const server = createServer();
const handler = createMcpHandler(() => server, { route: "/mcp" });

// ✅ Yours (index.ts:6): hand over the FUNCTION, so each request gets its own server
const handler = createMcpHandler(createServer, { route: "/mcp" });
```

The second line passes `createServer` without `()`. That means "here's the recipe, make a fresh one each time", not "here's one I already made".

| Thing | How many | Shared by requests? |
| --- | --- | --- |
| Worker (isolate) | A few, managed by Cloudflare | ✅ Yes, that's fine |
| `McpServer` object | **One per request** | ❌ Never |

#### "What's the difference in both?"

> **I asked:** about "one line for everyone" and "a new line for each call" — "what's the difference in both?"

**Reply:** the only difference is **how many `McpServer` objects exist**: one for everyone, or one for each request. While an `McpServer` is answering a request, it remembers **which request it's busy with**, so it knows where to send the reply. It can only remember **one at a time**.

Twenty requests arriving within the same millisecond:

**❌ One shared server** (made once, at the start):

```
time   request   uses        result
0.0ms  A         SERVER-1    SERVER-1 is now busy with A
0.1ms  B         SERVER-1    already busy with A → ❌ error
0.2ms  C         SERVER-1    already busy with A → ❌ error
 ...   ...       ...         ...
1.9ms  T         SERVER-1    already busy with A → ❌ error
2.0ms  A done                ✅ A gets its answer
```

That's **1 correct and 19 errors**.

**✅ A new server per request** (`index.ts:6`):

```
time   request   uses        result
0.0ms  A         SERVER-A    (just made for A)
0.1ms  B         SERVER-B    (just made for B)
0.2ms  C         SERVER-C    (just made for C)
 ...   ...       ...
2.0ms  all done              ✅ 20 answers, then the 20 objects are thrown away
```

That's **20 correct**. In both cases it's the **same Worker** doing the work. The only change is whether each request gets its **own** `McpServer` or has to share one.

> **Check:** in the ❌ version, why did request **A** succeed when B to T failed?
>
> **My answer:** "because A arrive first and other are waiting for server to get free"
>
> **Feedback:** Almost. A got through because it **arrived first** and took the server. One correction: B to T **didn't wait**. They got an error **straight away**, because the shared server doesn't keep a queue. It just answers "busy". That's why the notes recorded **errors**, not slow answers.

#### "So here is an architectural change, right?"

> **I asked:** "So here is architectural change right?"

**Reply:** Yes. It's an **architectural decision**: a choice about how the server is *built*, not about what any one tool does. It's **tiny in code** (one line in `index.ts:6`) and **big in effect** (it decides whether the server works for 1 user or 10,000 at once). It wasn't a change made later: Step 01 was built this way from the start, and the "1 correct, 19 errors" experiment was there to **prove** the choice was right. The name for this design is a **stateless server**. It also matches the newest MCP version (2026-07-28), which removed "sessions" from the protocol so that servers like this can work this way.

**The first of several architectural decisions in the repo:**

| Step | Decision | In one line |
| --- | --- | --- |
| 1 | **Stateless server** | A new server per request, nothing kept in memory |
| 2 | Storage outside the Worker | Notes live in Workers KV, not in memory |
| 4 | Sign-in, companies and roles | Every request knows *who* is calling, and from which company |
| 5 | A real database (Neon) | Business data in proper tables |
| 6 | Row-level security | The **database itself** refuses another company's rows |
| 7 | Multi-tenancy | Shared tables for most companies, a private database for big ones |

#### Decision card 1: a stateless server (as taught)

> **I asked:** "Yes, along with the code also teach me the architectural decision, that why you took these decisions, for my better understanding."

**Reply:** every decision gets a **decision card** with the same six parts. Decisions in this repo come from three places:

- 📘 **The bootcamp's rules** (`AGENTS.md` and each step's README). Many choices were fixed before any code was written.
- 🤖 **Claude while building**: choices made inside those rules, such as how to test something.
- 👤 **Me**: for example, moving to a second Cloudflare account at Step 11.

**1. The problem.** Many people call the server at once. Cloudflare runs the code in many places, and a user's next call may reach a different copy.

**2. The options.**

| | Option A: a server that remembers | Option B: a stateless server |
| --- | --- | --- |
| How | One long-lived server object per user "session", kept in memory | A new server for every request, nothing kept |
| Cloudflare tool | `McpAgent` (the older way) | `createMcpHandler` |

**3. The choice:** Option B (`step-01-hello-world/src/index.ts:6`).

**4. Who decided:** 📘 the bootcamp. `AGENTS.md` says: *"Cloudflare's stateless `createMcpHandler`… Never the deprecated `McpAgent` class"* and *"Never keep data in a Worker's memory between requests."* The MCP spec of 2026-07-28 also removed sessions from the protocol. 🤖 Claude then **proved** it with the 20-call experiment (1 correct, then 20 correct).

**5. Why.**
- **It scales:** any copy can answer any request, so Cloudflare can add copies freely.
- **Nothing gets lost:** there's no memory to lose when a copy is shut down.
- **It's cheap:** nothing runs while nobody is calling.

**6. The trade-off.** The server **can't remember anything by itself**. Anything that must be remembered (notes, orders, who is signed in) needs **storage outside the Worker**. That's exactly why Step 2 adds **Workers KV**.

#### The two options as diagrams, and "copies" in simple words

> **I asked:** "Can you show mermaid diagram for both decisions? I don't understand this copy concept and how multiple copies do not create so much storage usage? Tell me in simple short words."

**Option A: a server that remembers**

```mermaid
flowchart LR
    U[User] -->|call 1| S1
    U -->|call 2: must reach the SAME copy| S1
    S1["Copy 1<br/>keeps the user's session in memory"]
    S1 -.->|if Copy 1 is shut down| X["session lost ❌"]
```

**Option B: stateless (mine)**

```mermaid
flowchart LR
    U[User] -->|call 1| C1["Any copy<br/>new McpServer, forgets after"]
    U -->|call 2| C2["Any other copy<br/>new McpServer, forgets after"]
    C1 --> DB[("Storage<br/>KV / D1 / Neon")]
    C2 --> DB
```

In **A**, every call must go back to one particular copy. In **B**, any copy will do, because what needs remembering is in storage.

**"Copies", in simple words** — think of **one song on Spotify**:

- The song is stored **once**.
- 1,000 people can play it at the same time.
- Spotify doesn't save 1,000 songs. It plays the **same one** 1,000 times.
- When people stop listening, nothing is left behind.

| | Song | My Worker |
| --- | --- | --- |
| Stored | **Once** | My code, stored **once** |
| A "copy" | Someone playing it | The code **running** for a moment |
| Where a copy lives | On the screen while it plays | In **memory**, only while working |
| Afterwards | Gone | Cloudflare closes it, and nothing is saved |

So a "copy" is **not a saved file**. It's the one piece of code **running**. Running uses a little memory for a short time, not storage. That's why more users don't fill up any disk.

> **I said:** "Oh so those copies are temporary and then got destroyed? You should have said it earlier."
>
> **Reply:** Yes, exactly. Copies are **temporary**: they run for a while, then Cloudflare closes them — and it should have been said plainly at the start. The whole idea in three lines:
>
> - **Stored forever:** your code (once), and your data (in KV, D1 or Neon).
> - **Temporary:** each running copy, and each `McpServer` made for a request.
> - **The rule:** never put anything important in the temporary part.

#### Defence practice

> **Question:** In your own words, explain why your server makes a new `McpServer` for every request, instead of making one and reusing it. (Pretend a client asked: "Why not just make one and reuse it?")
>
> **My answer:** "because one shared server can only handle one request at a time"
>
> **Feedback:** That's correct, and it's the main reason. For a client or grader, add **what goes wrong** (when 20 requests arrive together, the other 19 fail) and **what you do instead** (each request gets its own server, so all 20 run at once; because the server keeps nothing between requests, anything to remember goes to storage). Practise saying it in your own words — a read-out script doesn't count in a defence.

#### Lesson 8, taught again

> **I asked:** "Now tell me lesson 8 again."

**The simple picture:** when Claude wants your server to do something, it sends a **filled-in form**. The form is plain text in a format called **JSON**. Your server reads the form, does the work, and sends a filled-in form back.

**Claude's form to call `greet`** (the same one the test sends at `step-01-hello-world/test/stateless.test.ts:28`):

```json
{
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "greet",
    "arguments": { "name": "Customer 1" }
  }
}
```

Read it as a sentence:

| Line | Meaning |
| --- | --- |
| `"id": 1` | "This is question number 1" |
| `"method": "tools/call"` | "I want to **use a tool**" |
| `"name": "greet"` | "the tool called **greet**" |
| `"arguments": { "name": "Customer 1" }` | "and here's the **input**: name = Customer 1" |

**The server's reply form:**

```json
{
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "Hello, Customer 1! Welcome to Stockroom." }],
    "structuredContent": { "greeting": "Hello, Customer 1! Welcome to Stockroom." }
  }
}
```

It says "answer to question **1**", then the reply in two forms (sentence plus data, from Lesson 3).

**Why this matters:** Claude, ChatGPT and the test all send this **same kind of form**. That's why one server works with all of them. MCP is just an agreed form.

> **Question:** Fill in the form so Claude asks `get_time` for the time in **London**.
>
> **My answer:** `"name": "get_time", "arguments": { "timezone": "Europe/London" }`
>
> **Feedback:** Perfect. That's exactly the form Claude sends. You can now read an MCP message, and that's enough for any server.

---

## Lesson 9: The test, a fire drill for your server

**The simple picture:** a school runs a **fire drill** to prove everyone can get out *before* a real fire. A **test** is a fire drill for your code. It's a small program that uses your server the way a client would, and checks the answers automatically. You run it with `npm test`.

**What the Step 1 test does** (`step-01-hello-world/test/stateless.test.ts:51`):

```ts
it("answers 20 simultaneous calls, each with its own name", async () => {
  const names = ["Customer 1", "Customer 2", ... "Customer 20"];

  // send all 20 forms AT THE SAME TIME
  const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

  // check each reply
  replies.forEach((reply, i) => {
    expect(reply.id).toBe(i + 1);                                                  // right ticket number
    expect(reply.result.structuredContent.greeting).toBe(`Hello, ${names[i]}! ...`); // right name
  });
});
```

In plain words:

1. Make 20 names: Customer 1 to Customer 20.
2. `Promise.all` sends **all 20 forms at once**. That's the "rush hour" from the timeline.
3. `expect(...).toBe(...)` means "this **must** equal that, or the test fails". It checks every reply has its own ticket number (`id`) and its own name in the greeting (Customer 7 must get "Hello, Customer 7", not someone else's).

**Why this test exists:** it's the **proof** for Decision card 1. If someone ever changes `index.ts` back to one shared server, this test turns ❌ red at once, before the mistake reaches real users.

### My discussion

> **Question:** The test checks that Customer 7 gets "Hello, Customer 7". Which mistake would make Customer 7 get "Hello, Customer 3" instead?
>
> **My answer:** "when all customer get shared server then it could get mix or failed"
>
> **Feedback:** Yes. If two customers share one server, their answers can **get mixed up** (Customer 7 gets Customer 3's greeting) or **fail**. The test is there to catch both.

---

## Decision card 2: Cloudflare Workers and TypeScript (as taught)

**The simple picture first:**

- A **normal server** (a container) is like **renting a shop** that's open all day. You pay rent even when no customers come.
- A **Worker** is like a **food stall that appears the moment a customer arrives** and disappears afterwards. You pay only per customer, and on the free plan, small use costs nothing.

**1. The problem.** Where should the server run, and in which language should it be written?

**2. The options.**

| | Choice | Other option |
| --- | --- | --- |
| **Where** | Cloudflare Workers (the food stall) | A container on Google Cloud Run, AWS and so on (the shop) |
| **Language** | TypeScript | Python |

**3. The choice:** Workers and TypeScript.

**4. Who decided:** 📘 the bootcamp (`AGENTS.md`, and the guide `docs/why-typescript-and-workers.md`).

**5. Why.**
- **An MCP server mostly waits.** It waits for the database, then replies. Workers don't charge for waiting time, only for real work (`docs/why-typescript-and-workers.md:90`).
- **Free to start**, with no credit card and nothing to set up: just `npm run deploy`.
- **One language everywhere.** The screens in Step 9 are web pages, which must be JavaScript or TypeScript anyway. With TypeScript, the same Zod schema checks the input, the server code and the screen.
- **A free checker for Claude's code.** `npm run typecheck` catches mistakes (a wrong field name, a missing piece) *before* anything runs. Since Claude writes most of the code, that's a cheap safety net.

**6. The trade-off.**
- **Limits:** 128 MB of memory and little CPU per request, so it's not for heavy computing (that's where Python and containers win).
- **Lock-in:** some parts (KV, Durable Objects, Queues, Workflows) exist only on Cloudflare, so moving to another host later means rewriting those parts.

### My discussion

> **Question:** A client asks, "Our app will train a machine-learning model on millions of images every night. Should we use your Worker for that?" What would you answer, and why?
>
> **My answer:** "no, our worker is not capable enough for ML model training because of very basic computer capacity so heavy computing work will not work well"
>
> **Feedback:** Right. The Worker isn't built for heavy computing, and training a model on millions of images needs far more power. A good FDE answer also says **what to do instead**: *"Do the training in Python on a machine built for it (with a GPU). The Worker can still be the front door: a tool that **starts** the training job and another that **checks** how it's going."* That pattern — start a long job, then check on it — is built in Step 13.

---

## Decision cards (summary)

Decisions in this repo come from three sources: 📘 the bootcamp's rules (`AGENTS.md`, step READMEs), 🤖 Claude while building, 👤 the learner.

### Decision card 1: a stateless server

| | |
| --- | --- |
| **Problem** | Many users call at once; Cloudflare runs many temporary copies; a user's next call may land on a different copy |
| **Options** | A: one long-lived server that remembers each user's session (`McpAgent`, the older way). B: a new server per request, nothing kept (`createMcpHandler`) |
| **Choice** | B — `src/index.ts:6` |
| **Who decided** | 📘 Bootcamp: *"Cloudflare's stateless `createMcpHandler` … Never the deprecated `McpAgent` class"* and *"Never keep data in a Worker's memory between requests"* (`AGENTS.md`). The MCP spec 2026-07-28 removed sessions. 🤖 Claude proved it with the 20-call experiment |
| **Why** | Scales (any copy answers any request); nothing to lose when a copy closes; nothing runs while idle |
| **Trade-off** | The server cannot remember anything itself, so storage is needed → **Step 2 adds Workers KV** |

```mermaid
flowchart LR
    U[User] -->|call 1| S1
    U -->|call 2: must reach the SAME copy| S1
    S1["Option A: Copy 1<br/>keeps the session in memory"]
    S1 -.->|if Copy 1 is shut down| X["session lost ❌"]
```

```mermaid
flowchart LR
    U[User] -->|call 1| C1["Option B: any copy<br/>new McpServer, forgets after"]
    U -->|call 2| C2["any other copy<br/>new McpServer, forgets after"]
    C1 --> DB[("Storage<br/>KV / D1 / Neon")]
    C2 --> DB
```

### Decision card 2: Cloudflare Workers and TypeScript

*Picture:* a container is a **rented shop**, open (and paid for) all day. A Worker is a **food stall that appears when a customer arrives** and disappears after.

| | |
| --- | --- |
| **Problem** | Where should the server run, and in which language? |
| **Options** | Workers vs a container (Google Cloud Run, AWS…); TypeScript vs Python |
| **Choice** | Workers + TypeScript |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`, [`docs/why-typescript-and-workers.md`](../docs/why-typescript-and-workers.md)) |
| **Why** | An MCP server mostly **waits** on the database, and Workers do not charge CPU for waiting (`docs/why-typescript-and-workers.md:90`). Free to start, no card, no servers to manage. One language from the screen (Step 9 widgets) to the data, with one Zod schema shared. `npm run typecheck` catches Claude's mistakes before anything runs |
| **Trade-off** | 128 MB of memory and limited CPU per request: not for heavy computing. Lock-in: KV, Durable Objects, Queues and Workflows exist only on Cloudflare |

**When not to use a Worker:** heavy work such as training an ML model on millions of images. Do it in Python on a machine built for it (with a GPU), and let the Worker be the front door — one tool **starts** the job, another **checks** on it (the pattern built in Step 13).

---

## Recap: any MCP server in five parts

| # | Part | In this code | Remember |
| --- | --- | --- | --- |
| 1 | **Front door** | `createMcpHandler(createServer, { route: "/mcp" })` | Pass the recipe, not a ready-made server |
| 2 | **Server factory** | `createServer()` → `new McpServer(...)` | One per request, nothing kept |
| 3 | **Tools** | `registerTool(name, { description, inputSchema, outputSchema, annotations }, handler)` | Description is for the model; schema is Gate 1 |
| 4 | **Replies** | `content` + `structuredContent`, or `isError: true` with guidance | Gate 2 is your own checks |
| 5 | **Deploy** | `wrangler.jsonc`, `npm run deploy`, add `…/mcp` as a connector | Saving is not deploying |

Plus a **test** (the fire drill).

### The smallest possible MCP server

```ts
// src/index.ts
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

function createServer() {                                            // part 2
  const server = new McpServer({ name: "my-first-mcp", version: "0.1.0" });
  server.registerTool(                                               // part 3
    "roll_dice",
    {
      description: "Roll one dice with the given number of sides. Use it when the user asks to roll a dice.",
      inputSchema: z.object({ sides: z.number().int().min(2).max(100) }),
      outputSchema: z.object({ result: z.number() }),
      annotations: { readOnlyHint: true },
    },
    async ({ sides }) => {
      const result = Math.floor(Math.random() * sides) + 1;
      return {                                                       // part 4
        content: [{ type: "text", text: `You rolled ${result}.` }],
        structuredContent: { result },
      };
    },
  );
  return server;
}

const handler = createMcpHandler(createServer, { route: "/mcp" });  // part 1
export default { fetch: (req, env, ctx) => handler(req, env, ctx) };
```

---

## Self-check questions

<details>
<summary>1. Who decides which tool to call, and from what?</summary>

The client (Claude), by reading the tool's **description** (and schema).
</details>

<details>
<summary>2. <code>greet</code> receives <code>{ "name": "   " }</code>. What happens?</summary>

`.trim()` turns it into `""`, then `.min(1)` refuses it. The tool's code never runs.
</details>

<details>
<summary>3. Is <code>z.object({ greeting: z.string() })</code> the answer for "Ali"?</summary>

No — that is the schema (blank form). The value is `{ greeting: "Hello, Ali! Welcome to Stockroom." }`.
</details>

<details>
<summary>4. Does the schema refuse <code>{ "timezone": "Pakistan" }</code>?</summary>

No. It is text of a valid length, so it passes Gate 1. Gate 2 (the `!formatter` check) refuses it with `isError: true`, and the model retries with a real name such as `Asia/Karachi`.
</details>

<details>
<summary>5. <code>create_note</code>: <code>readOnlyHint</code> and <code>destructiveHint</code>?</summary>

`readOnlyHint: false` (it changes something); `destructiveHint: false` (it only adds, nothing is lost). Also `idempotentHint: false`, because two calls make two notes.
</details>

<details>
<summary>6. Why would <code>let count = 0</code> at the top of <code>index.ts</code> give wrong visitor numbers?</summary>

The Worker is stateless: running copies are temporary and separate, so the count resets unpredictably and differs between copies.
</details>

<details>
<summary>7. You change "Hello" to "Salaam" and save. Does Claude see it?</summary>

No — not until `npm run deploy` uploads the new code. (`npm run dev` shows it locally only.)
</details>

<details>
<summary>8. With one shared server, why did request A succeed and B–T fail?</summary>

A arrived first and took the server. B–T found it busy and failed **at once** — there is no queue.
</details>

<details>
<summary>9. Why does the server make a new <code>McpServer</code> for every request? (defence practice)</summary>

One `McpServer` can handle only one request at a time, so when many arrive together the rest fail. A new one per request lets them all run at once; and because nothing is kept between requests, anything to remember goes to storage. *(Explain it in your own words — a read-out script does not count as a defence.)*
</details>

---

## My reflection (in my own words)

**Learned:** Why Claude and ChatGPT need an MCP with 3 parts: client (Claude/ChatGPT), server (my Worker on Cloudflare), tool (a function the client can call). The importance of the input schema (the rule that tells what is allowed to send); for that rule we used the library Zod. Now Claude knows what to send, it protects the server too, and Claude corrects its mistake and tries again. The tool's reply could be in text form and in a structured form, i.e. the output schema, just like an input schema, returns the answer in a structured form. If something goes wrong, our code should handle the error gracefully, like:

```ts
return {
  isError: true,
  content: [{
    type: "text",
    text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi" or "UTC", or leave timezone out for UTC.`,
  }],
};
```

Now Claude knows what is wrong and how to fix it. The server has 2 gates → Gate 1, the schema (it checks the shape: length, text, via Zod); Gate 2, our code (it checks inside the function whether the formatting is correct, and if not, raises a meaningful error). Both gates tell Claude what to fix. Then we have annotations (labels) that warn Claude before it takes an action. Annotations are hints: the client, Claude or ChatGPT, decides whether to ask you first; the first time Claude asked you to approve ("Allow once") was for tools that write. Learned about the Cloudflare Worker and how it wakes up at every request, and its copies mechanism. It does not remember anything between requests, so it is stateless. Deploying our code to Cloudflare makes it accessible to the whole world by a live URL, which I used in this whole repo at every step; that URL has the Worker name, the subdomain and the route. Claude sends JSON text to the /mcp route and the server answers with JSON text too, and that's how MCP works in a few lines.

**Hard:** I asked about the copies concept of Cloudflare multiple times to understand it. The millisecond timeline and the Spotify example helped me understand copies.

**Next on my own:** Read lesson 17.1 of the book, and check the Cloudflare docs (developers.cloudflare.com) for reference to understand the concepts.
