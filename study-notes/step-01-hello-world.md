# Step 01: Hello World — Study Notes

> **What this step builds:** the smallest useful remote MCP server: two tools (`greet` and `get_time`) running on Cloudflare Workers, reachable at `https://learn-mcp-step-01.translator.workers.dev/mcp`.
>
> **Code:** [`step-01-hello-world/`](../step-01-hello-world/), mainly `src/index.ts` (12 lines), `src/server.ts`, `wrangler.jsonc` and `test/stateless.test.ts`.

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

## Contents

1. [What MCP is](#1-what-mcp-is)
2. [The input schema: Gate 1](#2-the-input-schema-gate-1)
3. [The reply: two forms of one answer](#3-the-reply-two-forms-of-one-answer)
4. [Recoverable errors: Gate 2](#4-recoverable-errors-gate-2)
5. [Annotations](#5-annotations)
6. [The front door and statelessness](#6-the-front-door-and-statelessness)
7. [Deploying](#7-deploying)
8. [What travels over the wire](#8-what-travels-over-the-wire)
9. [The test](#9-the-test)
10. [Decision cards](#10-decision-cards)
11. [Recap: any MCP server in five parts](#11-recap-any-mcp-server-in-five-parts)
12. [Self-check questions](#12-self-check-questions)

---

## 1. What MCP is

AI apps such as Claude and ChatGPT cannot reach anything outside the chat by themselves. The **Model Context Protocol (MCP)** is a standard way for an AI app to call functions that live on *your* server.

| Player | In this project | Role |
| --- | --- | --- |
| **Client** | Claude, ChatGPT | Asks for things |
| **Server** | The Worker at `…/mcp` | Does the work |
| **Tool** | `greet`, `get_time` | One function the client may call |

**A tool has four parts** (`step-01-hello-world/src/server.ts:24`):

```ts
server.registerTool(
  "greet",                                        // 1. name
  {
    description: "Return a friendly greeting…",   // 2. description, written FOR THE MODEL
    inputSchema: z.object({ name: z.string()… }), // 3. what the client must send
  },
  async ({ name }) => { … },                      // 4. the code that runs
);
```

**One call, end to end:**

```mermaid
sequenceDiagram
    participant U as You
    participant C as Claude (client)
    participant S as Your Worker at /mcp
    U->>C: Greet Wania
    C->>S: tools/list
    S-->>C: greet and get_time, with descriptions and schemas
    Note over C: Reads the descriptions and picks greet
    C->>S: tools/call greet with name = Wania
    Note over S: Gate 1 (schema), then Gate 2 (your code)
    S-->>C: content + structuredContent
    C-->>U: Hello, Wania! Welcome to Stockroom.
```

> **Key point:** the **client** decides which tool to call, by reading the **description**. The server never chooses; it only answers.

---

## 2. The input schema: Gate 1

The input schema is a contract for what the client may send. It is written with **Zod** and checked automatically **before** the tool's code runs (`src/server.ts:30`):

```ts
inputSchema: z.object({
  name: z
    .string()                                         // must be text
    .trim()                                           // strip leading/trailing spaces
    .min(1, "name must not be empty")                 // at least 1 character
    .max(100, "name must be 100 characters or fewer") // at most 100
    .describe('The name of the person to greet, for example "Wania".'),
}),
```

It does two jobs:

1. **Tells the model what to send.** The model reads the schema, including `.describe(...)`.
2. **Protects the server.** Anyone on the internet can call `/mcp`. A bad call is refused with a readable message, so the model can correct itself.

Rules run **in order**: for `{ "name": "   " }`, `.trim()` makes it `""`, then `.min(1)` refuses it.

`.optional()` (used on `get_time`'s `timezone`, `src/server.ts:58`) means the client may leave the field out.

---

## 3. The reply: two forms of one answer

A tool returns the same answer in two forms (`src/server.ts:100`):

```ts
return {
  content: [{ type: "text", text: `Time in ${result.timezone}: ${result.localTime}.` }], // for reading
  structuredContent: result,                                                            // for programs
};
```

| Part | What it is | Used by |
| --- | --- | --- |
| `content` | A short sentence | The model, to read and relay |
| `structuredContent` | The same answer as data with fixed fields | Programs that need exact values, e.g. the React widgets in Step 9 |

The **`outputSchema`** (`src/server.ts:69`) is a promise about the shape of `structuredContent`.

**Schema vs value** — a schema is a blank form; a value is a filled-in form:

| | Schema (blank form) | Value (filled-in form) |
| --- | --- | --- |
| Example | `z.object({ greeting: z.string() })` | `{ greeting: "Hello, Ali! Welcome to Stockroom." }` |
| Says | "There will be a text field called `greeting`" | "Here is the actual text" |
| Written | Once, when the tool is built | Fresh on every call |

---

## 4. Recoverable errors: Gate 2

The schema checks **shape**, not **meaning**. `"Pakistan"` is valid text of a valid length, so it passes the schema, but it is not a real time zone. The tool's own code catches that (`src/server.ts:80`):

```ts
if (!formatter) {
  return {
    isError: true,
    content: [{ type: "text",
      text: `Unknown time zone "${timezone}". Use an IANA name such as "Asia/Karachi" or "UTC", or leave timezone out for UTC.` }],
  };
}
```

```mermaid
flowchart TD
    A["Claude's call"] --> G1{"Gate 1: the schema<br/>Is the SHAPE right?"}
    G1 -- no --> E1["Refused with the schema's message<br/>e.g. name must not be empty"]
    G1 -- yes --> G2{"Gate 2: your code<br/>Is the MEANING right?"}
    G2 -- no --> E2["isError: true<br/>plus what to send instead"]
    G2 -- yes --> R["The real answer"]
```

| Input to `get_time` | Gate 1 (shape) | Gate 2 (meaning) |
| --- | --- | --- |
| `""` | ❌ stopped | — |
| `"Mars/Base"` | ✅ passes | ❌ stopped |
| `"Europe/London"` | ✅ passes | ✅ passes |

**Throwing vs `isError`:** a thrown exception gives the model a vague "internal error" and it gives up or guesses. A **recoverable error** says what to do next, so the model fixes its own call and retries.

---

## 5. Annotations

Annotations label a tool so the client knows whether it is safe to run without asking (`src/server.ts:18`):

| Annotation | Meaning | `greet` / `get_time` | `create_note` (Step 2) | `delete_note` (Step 2) |
| --- | --- | --- | --- | --- |
| `readOnlyHint` | Changes nothing | `true` | `false` | `false` |
| `destructiveHint` | Deletes or overwrites | `false` | `false` | `true` |
| `idempotentHint` | Calling twice = calling once | — | `false` (two notes) | `true` |
| `openWorldHint` | Talks to outside services | `false` | `false` | `false` |

Seen in practice: Claude shows **"Allow once"** before a tool that is not read-only, and ChatGPT groups tools into **Read** and **Write**.

> ⚠️ Annotations are **hints, not locks**. Real protection comes from the schema, the tool's own checks, and (from Step 4) sign-in and roles.

---

## 6. The front door and statelessness

The whole entry point (`src/index.ts`):

```ts
const handler = createMcpHandler(createServer, { route: "/mcp" });  // line 6

export default {
  fetch(request, env, ctx) {             // Cloudflare calls this for every request
    return handler(request, env, ctx);
  },
};
```

| Piece | Role |
| --- | --- |
| `fetch(...)` | The door: every request to the Worker arrives here |
| `route: "/mcp"` | Only `…/mcp` is treated as MCP, which is why connector URLs end in `/mcp` |
| `createMcpHandler` | Cloudflare's helper that speaks MCP |
| `createServer` | Passed **as a recipe** (no `()`), so a fresh `McpServer` is made **for every request** |

### What is temporary and what is stored

Think of **one song on Spotify**: stored once, played by 1,000 people at the same time, and nothing is left behind when they stop listening.

| | Stored permanently | Temporary |
| --- | --- | --- |
| What | The Worker's code (stored once by Cloudflare); data in KV, D1 or Neon | Each running copy of the Worker; each `McpServer` object |
| Lives in | Cloudflare's storage / the database | Memory, only while working |
| Afterwards | Stays | Cloudflare closes it; nothing is saved |

- **One running Worker can handle many requests at the same time.** Cloudflare starts more when traffic grows and closes idle ones. Running copies use memory briefly, not disk, so more users do not fill up storage.
- **An `McpServer` object can serve only one request at a time.** It remembers which request it is busy with, so it knows where to send the reply.

### Why one server per request

Twenty requests arrive in the same millisecond:

**❌ One shared `McpServer`**

```
time   request   uses        result
0.0ms  A         SERVER-1    SERVER-1 is now busy with A
0.1ms  B         SERVER-1    already busy → ❌ error (no queue, it fails at once)
 ...   ...       ...         ...
1.9ms  T         SERVER-1    already busy → ❌ error
2.0ms  A done                ✅
```

**✅ A new `McpServer` per request (this repo)**

```
time   request   uses        result
0.0ms  A         SERVER-A    made for A
0.1ms  B         SERVER-B    made for B
 ...   ...       ...
2.0ms  all done              ✅ 20 answers; the 20 objects are thrown away
```

This was measured while building the step: a shared server gave **1 correct answer and 19 errors**; the factory gave **20 correct** (`step-01-hello-world/NOTES.md:32`).

> **Rule:** never keep anything in the Worker's memory between requests. A module-level `let count = 0` would reset unpredictably and differ between running copies — and might even seem to work in testing, which makes the bug hard to find. Anything that must be remembered goes to storage.

---

## 7. Deploying

Saving a file changes only the laptop. Claude cannot reach the laptop, so the code must be **deployed** to Cloudflare.

**`wrangler.jsonc`** — the Worker's ID card:

```jsonc
{
  "name": "learn-mcp-step-01",       // becomes part of the URL
  "main": "src/index.ts",            // the front door
  "compatibility_date": "2026-11-27" // behave as Cloudflare did on this date
}
```

**`package.json` scripts:**

| Command | Runs | Effect |
| --- | --- | --- |
| `npm run dev` | `wrangler dev` | Local server at `localhost:8787/mcp` — private, Claude cannot reach it |
| `npm test` | `vitest run` | Runs the automated tests |
| `npm run typecheck` | `wrangler types && tsc` | Checks types without running anything |
| `npm run deploy` | `wrangler deploy` | Uploads to Cloudflare — live for everyone |

**How the URL is built:**

```
https://learn-mcp-step-01 . translator .workers.dev /mcp
        └─ "name" ───────┘  └ account ┘              └ route ┘
          (wrangler.jsonc)   subdomain              (index.ts)
```

Each step has its own Worker name, so deploying one step never replaces another. All steps stay live side by side for grading:

| Cloudflare account | Subdomain | Workers |
| --- | --- | --- |
| First login | `translator` | `learn-mcp-step-01` … `learn-mcp-step-10` |
| Second login | `translator2` | `learn-mcp-step-11`, `learn-mcp-step-12` |

An idle Worker costs nothing: it only runs when a request arrives.

> **Habit:** after every deploy, test the live URL again.

---

## 8. What travels over the wire

Underneath, MCP is a **filled-in JSON form** sent with HTTP POST to `/mcp` (format: JSON-RPC). The test builds one by hand (`test/stateless.test.ts:28`).

**Request:**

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

**Reply:**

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

| Field | Meaning |
| --- | --- |
| `id` | Ticket number; the reply carries the same one |
| `method` | `tools/call` to use a tool, `tools/list` to list them |
| `params.name` | Which tool |
| `params.arguments` | The input — what Gate 1 checks |

Asking `get_time` for London: `"params": { "name": "get_time", "arguments": { "timezone": "Europe/London" } }`.

Since the MCP spec of **2026-07-28** there is no handshake or session: every request introduces itself in `_meta` (protocol version, client info). Claude, ChatGPT, the MCP Inspector and the test all send the same kind of message, which is why one server works with all of them.

---

## 9. The test

A test is a **fire drill**: it uses the server the way a client would and checks the answers automatically. `test/stateless.test.ts:51`:

```ts
const names = ["Customer 1", … "Customer 20"];
const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name))); // all 20 at once

replies.forEach((reply, i) => {
  expect(reply.id).toBe(i + 1);                                                    // its own ticket
  expect(reply.result.structuredContent.greeting).toBe(`Hello, ${names[i]}! …`);   // its own name
});
```

It proves Decision card 1. If anyone changes `index.ts` back to one shared server, answers would fail or get mixed up (Customer 7 receiving Customer 3's greeting), and this test turns red before users see it.

---

## 10. Decision cards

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

## 11. Recap: any MCP server in five parts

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

## 12. Self-check questions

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
