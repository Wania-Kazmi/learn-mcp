# Step 02: Designing Good Tools — Study Notes

> **What this step builds:** Stockroom's first feature, account notes for sales reps. Four tools — `create_note`, `list_notes`, `get_note`, `delete_note` — with the notes stored in **Workers KV**. Live at `https://learn-mcp-step-02.translator.workers.dev/mcp`.
>
> **Code:** [`step-02-tool-design/`](../step-02-tool-design/) — `src/notes.ts` (the store), `src/tools.ts` (the tools), `src/bad-tool.ts` (a deliberately bad tool, never deployed), `TOOL-DESIGN.md`, and three test files.
>
> **Builds on:** [Step 01 notes](step-01-hello-world.md). Everything from Step 1 (stateless server, the two gates, `content` + `structuredContent`, annotations) still applies.

---

## How I studied this step

*2 December 2026.* I studied my own Step 2 code one idea at a time, answering a question at the end of each lesson. When the word "copy" was used for two different things, I asked about it and worked through the difference. Every lesson below is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

*Studied 2 December 2026, one idea at a time, from my own Step 2 code.*

**I can now explain:**

- **Where notes live.** In Workers KV, a cupboard of labelled boxes, connected to my code by the `NOTES` binding. A missing note comes back as `null`, and the tool turns that into a helpful "not found".
- **How notes come back newest first.** The id starts with `MAX_TIME − now`, so a newer note gets a smaller number and sorts first (A at 3000 → 6999, B at 5000 → 4999, so B is listed first).
- **Why only `notes.ts` touches KV.** Tools ask the storekeeper; they never open the cupboard themselves. That kept the key format in one place when Step 4 added the company and user to it.
- **How to write a good description.** It answers what the tool does, when to use it (in the user's words), and what it does not do — I drafted one for a new `count_notes` tool.
- **Why fixed choices are dropdowns.** `z.enum` stops typos and invented values, so later searches find every note.
- **How paging works.** `list_notes` returns 20 by default, and Claude sends the `nextCursor` value back as `cursor` for the next page.
- **What makes a tool bad.** In the deliberately bad `process` tool I spotted four mistakes on my own: no description, no input limits, no error handling and no output schema. The others were a vague name, no annotations, two things in one field, silently changed input, and no id in the reply.
- **Why a failed save says "check first".** The note may already be saved even though the answer was lost, so a blind retry could save it twice.
- **Why tests fake failures.** To check the behaviour after a failure on every run, instead of waiting for a rare real one.
- **Annotations are hints, not permissions.** The code decides what a tool can do. That is also why one big `manage_notes` tool cannot be labelled honestly, and four small tools can.

**Questions I asked that deepened my understanding:**

- *If running copies are destroyed, why is KV "copied around the world"?* — There are two kinds of copy: running copies of the Worker (temporary) and stored copies of the KV data (kept, refreshed within about a minute).

**Something I noticed myself:** Step 2 has no sign-in, so every user can see every note. Step 4 fixes this by putting the company and user in every key.

---

## Lesson 1: Workers KV, somewhere to keep things

**The simple picture:** a big **cupboard of labelled boxes**, kept by Cloudflare.
- The **label** on a box is the **key**: `note:note_8234…`
- **What's inside** is the **value**: the note itself, as text
- To **save**, you put something in a box with a label. To **read**, you ask for the box by its label.

**Why we need it:** remember Decision card 1. The running copies are **temporary** and forget everything. KV is the **permanent** part: the note is still there after the copy that saved it has closed.

**Step 1: connect the cupboard to your Worker.** In `step-02-tool-design/wrangler.jsonc`:

```jsonc
"kv_namespaces": [
  {
    "binding": "NOTES",                          // the name your code uses
    "id": "bdc9394fa4384c9483af7dd9ce7f3ab4"     // which real resource on Cloudflare
  }
]
```

This is called a **binding**: it connects a name in your code (`NOTES`) to a real resource on Cloudflare (that `id`).

**Step 2: use it in code.** Everything about KV is in one file, `src/notes.ts`:

```ts
// save (src/notes.ts:85)
await env.NOTES.put(noteKey(note.id), JSON.stringify(note), { metadata });
//                  └ the label ┘     └ what goes inside ┘

// read (src/notes.ts:107)
const stored = await env.NOTES.get(noteKey(id));
if (stored === null) return null;      // no box with that label
```

| Code | Means |
| --- | --- |
| `env.NOTES` | "The cupboard called NOTES" (from the binding) |
| `.put(key, value)` | Put this value in a box with this label |
| `.get(key)` | Give me what's in the box with this label, or `null` if there's none |
| ``JSON.stringify(note)`` | Turn the note object into text, because KV stores text |
| `await` | Wait for Cloudflare to answer (it's a trip across the network) |

### My discussion

> **Question:** Claude calls `get_note` with an id that **doesn't exist**. What does `env.NOTES.get(...)` give back, and which line in `notes.ts` handles that?
>
> **My answer:** "it returns null, line `if (stored === null) return null;` returns null"
>
> **Feedback:** Correct. `get` returns `null`, and `notes.ts:108` passes that on. Here's the full path, to see where it ends up in `tools.ts:240`:

```ts
const note = await getNote(id);
return note ? result(describeNote(note), note) : notFound(id);
//            └ found: send the note ┘          └ null: send a helpful error ┘
```

`notFound` (`tools.ts:61`) says: *"Note … was not found. Use list_notes to see the ids that exist."* That's **Gate 2** from Step 1 again: a helpful error that tells Claude what to do next.

---

## Lesson 2: Labels, and how notes come back newest first

**The simple picture:** every box in the cupboard needs a **unique label**, and boxes are **lined up in alphabetical order** by label (A→Z, 0→9). KV always lists them in that order.

### Part 1: the label

```ts
const KEY_PREFIX = "note:";                     // notes.ts:39
function noteKey(id) { return `note:${id}`; }   // notes.ts:44
```

A label looks like `note:note_8234567890123a1b2c3`. The `note:` at the front works like a **drawer name**: to list all notes, `list_notes` opens just that drawer (`prefix: "note:"`, `notes.ts:127`).

### Part 2: newest first, the clever trick

A sales rep wants the **newest** notes first. But KV sorts alphabetically, so normally the **oldest** time would come first. The fix is to put a number at the start of the id that gets **smaller** as time passes (`notes.ts:56`):

```ts
const newestFirst = MAX_TIME - now;    // a big number minus the current time
```

Here's an example with small numbers (MAX = 9999):

| Note | Saved at time | 9999 − time | Order in the list |
| --- | --- | --- | --- |
| Older note | 1000 | **8999** | 2nd |
| Newer note | 2000 | **7999** | **1st** ✅ |

7999 sorts before 8999, so the newer note comes first, with no sorting code at all.

The id also ends with **6 random characters** (`a1b2c3`), so two notes saved in the same millisecond still get different labels.

### Part 3: a sticky note on the outside of each box

```ts
await env.NOTES.put(key, JSON.stringify(note), { metadata });   // notes.ts:85
```

`metadata` is a small **sticky note on the outside of the box**: account, kind, date and the first 80 characters. `list_notes` reads only the sticky notes, so it gets 20 summaries in **one** trip instead of opening 20 boxes one by one.

### My discussion

> **Question:** Using MAX = 9999, Note A is saved at time **3000** and Note B at time **5000**. Work out each one's number. Which one does `list_notes` show first, and why?
>
> **My answer:** "9999-3000 gives bigger number if I minus 9999-5000 so bigger number means 2nd in order and lower number means 1st in order list"
>
> **Feedback:** Exactly right: A is 9999 − 3000 = **6999**, B is 9999 − 5000 = **4999**. 4999 is smaller, so **B comes first**. B was saved later, so it's the **newer** one, which is exactly what we wanted.

---

## Lesson 3: Two files, two jobs

**The simple picture:** a restaurant has a **waiter** and a **storekeeper**.
- The **waiter** talks to customers, checks their orders and explains problems politely.
- The **storekeeper** is the **only** one allowed in the storeroom, and knows where every box is.

The waiter never goes into the storeroom.

The Step 2 code is split the same way:

| File | Role | Its job |
| --- | --- | --- |
| `src/tools.ts` | 🧑‍🍳 Waiter | Talks to Claude: descriptions, schemas (Gate 1), friendly messages, annotations |
| `src/notes.ts` | 📦 Storekeeper | The **only** file that touches KV: labels, saving, reading, listing, deleting |

The rule is written at the top of `notes.ts:1`:

> *"Every read and write of a note goes through this file, so the tools never touch KV directly and the key format lives in one place."*

You can see it in the code. `tools.ts` never says `env.NOTES`. It just asks the storekeeper:

```ts
const note = await getNote(id);       // tools.ts:239, the waiter asks
// ...and inside notes.ts:107 the storekeeper actually opens the cupboard:
const stored = await env.NOTES.get(noteKey(id));
```

### Why bother? Here's proof from my own repo

In **Step 4** sign-in was added, so each user's notes had to be kept apart. The label had to change from:

```
note:note_8234…                                  (Step 2)
org:<company>:user:<user>:note:note_8234…        (Step 4)
```

Because only the storekeeper knew the label format, that change was made **in one place**, `noteKey` in `step-04-auth/src/notes.ts:53`. In Step 4, `env.NOTES` still appears **only** in `notes.ts`. If the label format had been copied into all 4 tools, it would have had to be found and fixed 4 times, and missing one would have leaked one user's notes to another.

### My discussion

> **Question:** A new teammate wants to add a tool `count_notes`. They write `env.NOTES.list(...)` directly inside `tools.ts`. What would you tell them, and why?
>
> **My answer:** "you cannot access it in tools, you have to ask it from storekeeper that is notes"
>
> **Feedback:** Right, and here's the **why** that makes it a strong answer: in Step 4, the storekeeper's label includes the **company and user**. A teammate who wrote `env.NOTES.list(...)` in `tools.ts` with the old `note:` label would count the wrong notes. If they guessed the prefix wrong, they could even count **other companies' notes**. Going through the storekeeper keeps that rule in one safe place.

---

## Lesson 4, part A: a good description answers 3 questions

**The simple picture:** a description is like a **label on a medicine bottle**. It doesn't just say what's inside. It says **when to take it** and **when not to**.

Remember from Step 1: Claude picks a tool **only** by reading its description. A vague description means Claude picks the wrong tool, or no tool at all.

Here's the `list_notes` description (`step-02-tool-design/src/tools.ts:170`), split up:

| Question | The description's words |
| --- | --- |
| **1. What does it do?** | "List saved account notes as short summaries, newest first: id, account, kind, date and the first words of each note." |
| **2. When should Claude use it?** | "Use it to see recent notes or to find the id of a note." |
| **3. What doesn't it do, and what should be used instead?** | "It does not return a note's full text (**get_note does**), and it cannot search or filter." |
| *Bonus: a known catch* | "The list can lag by up to a minute after a note is saved or deleted." |

Two details are easy to miss:

- **Tools point to each other.** `get_note` says *"The id comes from list_notes or create_note."* That gives Claude a **map**: get the id from one tool, then use it in another.
- **Honest limits stop wrong guesses.** Because it says "cannot search or filter", Claude won't call `list_notes` expecting it to find "notes about Karachi Foods".

### My discussion

> **Question (practice for building my own MCP):** Write a description for a new tool, **`count_notes`**, that returns how many notes are saved. Answer all 3 questions.
>
> **My answer:**
> 1. "it tell how many notes does it saves"
> 2. "when it have to count the notes"
> 3. "it does not get_note instead it should call get_note tool instead"
>
> **Feedback:** Good thinking: the right **ideas** for all 3. Now the wording made sharper, because Claude reads it literally.

| | Mine | Sharper | Why |
| --- | --- | --- | --- |
| 1 | "it tells how many notes it saves" | "Count the saved account notes and return the total." | Says exactly what comes back |
| 2 | "when it has to count the notes" | "Use it when the user asks how many notes there are, for example 'How many notes have we saved?'" | Mine repeats the name. Better to describe **what the user says**, because that's what Claude sees |
| 3 | "it does not get_note…" | "It returns only the number, not the notes: use list_notes to see them, and get_note to read one in full." | Says what it **doesn't** return, and which tool to use for each need |

The full description:

> *"Count the saved account notes and return the total. Use it when the user asks how many notes there are, for example 'How many notes have we saved?'. It returns only the number, not the notes: use list_notes to see them, and get_note to read one in full."*

**Tip for my own MCP:** for question 2, always write it from the **user's words**: "Use it when the user asks…".

---

## Lesson 4, part B: input rules, a form with dropdowns

**The simple picture:** a paper form can have a **free-text box** ("write anything") or a **dropdown menu** ("pick one of these"). Dropdowns stop typos and made-up answers.

Here's `create_note`'s input (`step-02-tool-design/src/tools.ts:127`):

```ts
account: z.string().trim().min(1).max(80),              // free text, but with limits
kind: z.enum(["call", "meeting", "email", "visit", "other"])   // 🔽 a dropdown
       .default("other"),                                // if Claude leaves it out
body: z.string().trim().min(1).max(2000),               // free text, up to 2000 characters
```

The rules that make it good:

| Rule | In the code | Why |
| --- | --- | --- |
| **Dropdown for fixed choices** | `z.enum([...])` for `kind` | Claude can't invent "phone chat" or "Called". Every note uses the same 5 words |
| **A sensible default** | `.default("other")` | Claude doesn't have to guess when nothing fits |
| **Limits on free text** | `max(80)`, `max(2000)` | No giant inputs (Step 1's protection) |
| **A shape for ids** | `noteId` with `.regex(NOTE_ID_PATTERN)` (`tools.ts:31`) | A made-up id like `"abc"` is refused **before** anyone opens the cupboard |
| **Every rule explains itself** | `"kind must be one of: call, meeting, email, visit, other."` | When Claude gets it wrong, the message tells it the right answer |

### My discussion

> **Question:** Why is `kind` a dropdown (`z.enum`) and not free text? What could go wrong later if Claude could type anything there?
>
> **My answer:** "it could have typos or anything that is not required and it can cause problem later"
>
> **Feedback:** Yes. A concrete example of "a problem later": a manager asks, *"Show me all phone calls this week."* If `kind` were free text, the notes might say `"call"`, `"Call"`, `"phone"`, `"called them"`… and a search for `"call"` would **miss most of them**. With the dropdown, every phone call is exactly `"call"`.

---

## Lesson 4, part C: summaries and pages

**The simple picture:**
- A **book's table of contents** lists chapter titles. You open the one chapter you want, and you don't read the whole book to find it.
- **Google results come in pages.** You see 10, then click "Next" for more.

### Why: Claude's memory is limited

Everything a tool returns goes into Claude's **memory for the chat** (called the *context window*), and that space is limited. If `list_notes` returned 50 full notes of 2,000 characters each, that's **100,000 characters** dumped into the chat, and most of it isn't needed.

### Idea 1: a summary first, the full text on request

| Tool | Returns | Like |
| --- | --- | --- |
| `list_notes` | id, account, kind, date and a **preview** (the first 80 characters) | The table of contents |
| `get_note` | The **full** text of **one** note | Opening one chapter |

### Idea 2: pages, with a bookmark

`list_notes` has two inputs for this (`step-02-tool-design/src/tools.ts:172`):

```ts
limit:  z.number().int().min(1).max(50).default(20),   // how many per page
cursor: z.string().optional(),                          // the bookmark: "continue from here"
```

When more notes remain, the reply includes a **bookmark** called `nextCursor`, and the text tells Claude exactly what to do (`tools.ts:217`):

> *"More notes remain. Next page: call list_notes with cursor "…"."*

The flow:

```
call 1: list_notes()                     → notes 1–20,  nextCursor: "abc"
call 2: list_notes(cursor: "abc")        → notes 21–40, nextCursor: "def"
call 3: list_notes(cursor: "def")        → notes 41–45, no nextCursor (the end)
```

### My discussion

> **Question:** There are **45 notes**. Claude calls `list_notes` with **no** `limit`. How many notes come back? And what must Claude send to get the next ones?
>
> **My answer:** "if default value has 20 then 20 notes will come and Claude will send nextCursor value to get more notes"
>
> **Feedback:** Correct: **20** come back, and Claude sends the `nextCursor` value back in the **`cursor`** input to get notes 21–40.

---

## Lesson 5: Spot the bad tool

**First, an important fact** from `TOOL-DESIGN.md`:

> *"The model never reads the code. It chooses and calls a tool from the listing alone."*

Claude only sees what `tools/list` sends: the **name, description, schema and annotations** (Step 1, Lesson 8). The Zod rules are turned into that listing automatically. So everything Claude knows about a tool is in those few lines.

**Now, a game.** This tool, `process`, does the same job as `create_note`, but it's **badly designed on purpose**. It's in `src/bad-tool.ts` and is never deployed. Its comments were removed for the hunt:

```ts
server.registerTool(
  "process",
  {
    inputSchema: z.object({
      data: z.string(),
      type: z.string().optional(),
    }),
  },
  async ({ data, type }) => {
    const [account = "", ...rest] = data.split(":");
    const kind = type === "call" || type === "meeting" ? type : "other";
    await createNote({ account, kind, body: rest.join(":") });
    return { content: [{ type: "text", text: "ok" }] };
  },
);
```

### My discussion

> **Task:** find **at least 3 mistakes**, using what I'd learned: the name, the description, input rules, dropdowns, errors, annotations and the reply.
>
> **My answer:** "it has no description that what this tool does, no input rules min how many character and max how many characters, no error handling, no output schema structure"
>
> **Feedback:** Very good: **4 real mistakes** found. Here are all 9 that the file marks, with mine ticked:

| # | Mistake | Found? | What `create_note` does instead |
| --- | --- | --- | --- |
| 1 | **Vague name** `process`. Process what? | ➖ | `create_note` says exactly what it does |
| 2 | **No description** | ✅ | Says what, when, and which tools use the new id |
| 3 | **Loose input**: any length, no explanations, `type` isn't a dropdown | ✅ | Limits, `.describe(...)`, and `z.enum` for `kind` |
| 4 | **No output schema** | ✅ | `outputSchema: noteSchema` |
| 5 | **No annotations**, so the client can't tell it **writes** data | ➖ | `readOnlyHint: false`, so Claude asks "Allow once" |
| 6 | **One field carries two things**: `"Karachi Foods:met the owner"` is split on `:`. What if the account name has a `:` in it? | ➖ | Separate `account` and `body` fields |
| 7 | **A wrong `type` is quietly changed** to `"other"` instead of being refused, so Claude never learns it sent something wrong | ➖ | The enum refuses it with *"kind must be one of: …"* |
| 8 | **No error handling**: if KV fails, Claude gets a raw JavaScript error | ✅ | `safely(...)` with a helpful message (next lesson) |
| 9 | **A useless reply**: just `"ok"`, with no id | ➖ | Returns the saved note **with its id** |

**The rule behind all 9:** a good tool is designed for **the one who reads the listing**, which is Claude. Clear name, clear description, strict inputs, a useful reply, honest errors.

> **Question (about mistake 9):** Claude saves a note with the bad `process` tool. The user then says, *"Oops, delete that note I just saved."* What goes wrong, and why?
>
> **My answer:** "process don't has capability to delete"
>
> **Feedback:** Partly right, but it's a different problem. The real server **does** have `delete_note`. The trouble is that **`delete_note` needs the note's id**, and `process` replied only `"ok"`, so Claude **never got the id**. Claude would have to call `list_notes` and **guess** which note was "the one I just saved". If two notes were saved around the same time, it could **delete the wrong one**. `create_note` avoids this by returning the new note **with its id**, so the next step is easy. 💡 **Rule:** a tool that creates something should return its id.

---

## Lesson 6: When things go wrong

One kind of error was already known: **"not found"** (Lesson 1 of this step). Step 2 handles two more.

### Trouble 1: the cupboard doesn't answer

**The simple picture:** you send money in your bank app and the app **freezes**. Did the money go or not? You **don't** just press "Send" again, or you might pay twice. You **check your balance first**.

`safely(...)` (`step-02-tool-design/src/tools.ts:75`) wraps every tool's work:

```ts
async function safely(ifStoreFails, work) {
  try {
    return await work();                       // try the real work
  } catch (error) {
    console.error("A notes tool failed:", error);  // the real cause goes to YOUR logs
    return errorResult(ifStoreFails);              // Claude gets a plain message
  }
}
```

It does two things:
- **For me:** the real technical error goes to the logs, so I can debug it.
- **For Claude:** a plain message saying what to do next, never a raw error like *"Cannot read properties of undefined"*.

And look at `create_note`'s message (`tools.ts:157`). It's the bank-app lesson:

> *"The note could not be saved because the notes store did not respond. **Call list_notes to check whether it was saved before trying again, so it is not saved twice.**"*

### Trouble 2: the box holds rubbish

What if someone edited a note by hand in the Cloudflare dashboard and broke it? `getNote` **checks what comes back from storage** before using it (`notes.ts:116`):

```ts
const parsed = noteSchema.safeParse(value);     // does it still look like a note?
if (!parsed.success) throw new DamagedNoteError(id);
```

Claude then gets: *"Note … exists, but its stored data is damaged and cannot be read. delete_note can remove it."*

💡 **Rule:** check data on the way **in** (schemas), **and** on the way **out** of storage.

### My discussion

> **Question:** Why does `create_note`'s error say *"check list_notes before trying again"* instead of just *"try again"*?
>
> **My answer:** "because we should tell the Claude what to do next instead of plain message and it is for safety purpose as well so that what if we accidentally add it there once"
>
> **Feedback:** Yes, and the most important part is the second one. When the cupboard doesn't answer, **the note may already be saved**. Only the *answer* got lost. A blind "try again" could save it **twice**. So Claude checks first, just like checking your balance before resending money.

---

## Lesson 7: Tests, including pretend disasters

Step 1 had **1** test (the 20-calls fire drill). Step 2 has **19 tests in 3 files**:

| File | What it proves | Example test name |
| --- | --- | --- |
| `test/notes.test.ts` | The tools **do their job** | *"pages through the notes with a cursor"* |
| `test/errors.test.ts` | Errors are **helpful and safe** | *"says when a note does not exist, and what to do next"* |
| `test/bad-tool.test.ts` | The bad tool really **is** bad | *"the bad tool hides what it did, and the good one returns the id for the next call"* |

Two new ideas.

### Idea 1: a pretend Claude for tests

`test/mcp.ts` is a small **pretend client**. It sends the same JSON forms that Claude sends (Step 1, Lesson 8), so each test can simply say "call `create_note` with this" and check the reply.

### Idea 2: faking a disaster

**The simple picture:** car makers don't wait for a real accident to test seatbelts. They **crash the car on purpose**, with a dummy inside.

How do you test Trouble 1 ("the cupboard doesn't answer") when Cloudflare almost never fails? You **pretend** it failed (`test/errors.test.ts:81`):

```ts
const outage = new Error("KV failed: 500 Internal Server Error at edge node 42");

vi.spyOn(env.NOTES, "put").mockRejectedValueOnce(outage);   // 💥 next save will "fail"
const saveMessage = await errorFrom("create_note", { account: "A", body: "B" });

expect(saveMessage).toContain("could not be saved");   // Claude is told it failed
expect(saveMessage).toContain("list_notes");           // ...and what to do next

expect(saveMessage).not.toContain("500");              // 🔒 technical details stay hidden
expect(saveMessage).not.toContain("edge node");
```

| Line | Means |
| --- | --- |
| `vi.spyOn(...).mockRejectedValueOnce(...)` | "The **next** time anyone calls `put`, pretend it broke with this error" |
| `toContain("list_notes")` | The message must tell Claude to check first (the bank-app rule) |
| `not.toContain("500")` | The internal error text must **not** reach Claude |

### My discussion

> **Question:** Why does the test **pretend** KV failed, instead of just waiting for a real failure to test with?
>
> **My answer:** "to check its behavior after fail"
>
> **Feedback:** Yes, and the key reason is **control**. Real failures are **rare and unpredictable**: you might wait months for one, and you can't make one happen on demand. A pretend failure happens **every time the test runs**, in seconds, with the same result. So you **know** the error handling still works after every change.

---

## Lesson 8: Decision cards for Step 2 (as taught)

### 🗂️ Decision card 3: Workers KV for the notes

**1. The problem.** Notes must survive after the temporary copies close (Decision card 1's trade-off).

**2. The options.**

| Option | Simple picture |
| --- | --- |
| **Workers KV** | A cupboard of labelled boxes |
| D1 or Neon | A full database with tables and searches (Steps 4 and 5) |

**3. The choice:** KV.

**4. Who decided:** 📘 the bootcamp. `AGENTS.md` says KV is for *"small, read-mostly data that can be up to a minute stale"*, and assigns it to the notes in Steps 2 to 4.

**5. Why.** It's the **simplest** storage: no tables to design, just put and get. Notes are small and read more often than written. It's free to start.

**6. The trade-off.**
- **Up to a minute stale.** KV is copied to Cloudflare's locations around the world, and a change takes **up to a minute** to reach them all. That's why the descriptions honestly say *"The list can lag by up to a minute"*.
- **No searching**: only "get by label" or "list a drawer".
- So for **real business data** (orders, customers), **Step 5 moves to Neon**, a proper database.

### 🗂️ Decision card 4: four small tools, not one big tool

**2. The options.** One tool, `manage_notes(action: "create" | "list" | "get" | "delete", …)`, or **four separate tools**.

**3. The choice:** four. **4. Who decided:** 📘 the Step 2 README named the four tools, and 🤖 Claude designed each one's details.

**5. Why.** Each tool gets its **own description** (when to use it), its **own strict inputs** (only the fields it needs) and its **own annotations**. That last point matters: only `delete_note` is marked ⚠️ destructive, so Claude asks **only before deleting**.

**6. The trade-off.** More tools in Claude's list, and each one uses a little of its memory. So keep tools **few and clearly different**.

### My discussion

> **Question:** Imagine the one big tool, `manage_notes`, with `action: "list"` or `action: "delete"`. Which annotation would you have to give it, `destructiveHint: true` or `false`? What problem does that cause either way?

#### "If copies are temporary, why is KV copied around the world?"

> **I asked:** "As you said earlier copies are temporary and get destroyed, then why it said 'KV is copied to Cloudflare's locations around the world, and a change takes up to a minute to reach them all'?"

**Reply:** the same word, "copy", was used for **two different things**.

**The simple picture: a newspaper.**
- The **newspaper office** keeps the **original**.
- **Printed copies** are sent to shops in every city, so people can read one **nearby, quickly**.
- When the news changes, the **new edition takes a while** to reach every shop. For a short time, some shops still have yesterday's paper.

KV works like that:
- The **main store** keeps the note **permanently** (the office).
- Cloudflare's locations around the world keep **stored copies of the data** for fast reading (the shops).
- After a change, the copies are refreshed within **about a minute**. Until then, some places may still show the old version.

| | 🏃 Running copies of the **Worker** | 📰 Stored copies of the **KV data** |
| --- | --- | --- |
| What | The **code running** | The **data**, kept for fast reading |
| Picture | Someone playing the Spotify song | Newspapers in shops |
| Lives | In memory, only while working | Kept in storage near users |
| Afterwards | Destroyed ✅ | **Kept**, and refreshed when the data changes |
| Problem it causes | Forgets everything | Can be **up to a minute old** |

So "temporary and destroyed" is only true for the **running** copies. KV's data copies are **kept**, and they just take up to a minute to catch up after a change. That's why the `list_notes` description honestly warns Claude about the delay.

#### My answer, and the difference again

> **My answer:** "destructiveHint true means it can delete too, you gave it this authority, now manage_notes can delete them as well and list them too." And I asked: "Also tell me the difference in both?" (the running copies and KV's copies).

**`destructiveHint` doesn't give permission.** Remember Step 1, Lesson 5: **annotations are hints, not locks.** `destructiveHint: true` doesn't *give* the tool the power to delete. The **code** decides what a tool can do. The hint is only a **warning label** for Claude: *"careful, this might delete, ask the user first."*

So for the one big tool, `manage_notes`, which can list **and** delete:

| If you set | What Claude does | Problem |
| --- | --- | --- |
| `destructiveHint: true` | Asks *"Allow?"* before **every** call, even a harmless list | 😩 Annoying: permission needed just to look |
| `destructiveHint: false` | Never asks, even before deleting | ⚠️ Dangerous: a delete with no warning |

**Neither label is honest**, because one tool does two very different things. With **four separate tools**, each gets the right label. That's why Decision card 4 chose four.

**The two kinds of copy, more simply:**

- 🏃 **Running copy = a worker.** It comes in, does one job, and goes home. Nothing of it is kept.
- 📄 **KV data copy = a photocopy of a document** kept in a branch office's file cabinet. It **stays** in the cabinet. When the original changes, the branch gets the new photocopy within about a minute.

One save, step by step:

```
10:00:00.00  Ali asks Claude to save a note
10:00:00.01  🏃 a running copy in Karachi wakes up and runs create_note
10:00:00.05  📦 the note is saved in KV's main store      → KEPT permanently
10:00:00.06  🏃 the running copy finishes and is closed   → GONE (nothing lost, it held nothing)
   ...
10:00:45     📄 Singapore's copy of the data gets the note → KEPT (refreshed when it changes)
```

| | 🏃 Running copy | 📄 KV data copy |
| --- | --- | --- |
| Is it | **Code doing work** | **Data being kept** |
| Afterwards | Closed | Kept |
| Why it doesn't matter | It never held anything important | — |
| Its catch | Forgets everything | May be **up to a minute old** |

> **Quick check:** at **10:00:20** in this timeline, Sara (who is in Singapore) asks to list the notes. Might she **not** see Ali's new note yet? Why?
>
> **My answer:** "right now we don't have auth so they might see each other note if have ID"
>
> **Feedback:** Good thinking, and a real point. **Step 2 has no sign-in.** In fact it's worse than "if they have the ID": `list_notes` shows **every** note to **anyone** who connects to the URL, no ID needed. All users share one cupboard. That's acceptable for a practice step, but never for a real client. **Step 4 fixes it** with sign-in, and the labels become `org:<company>:user:<user>:note:…`, so each person only reaches their own drawer.

The timing answer:

```
10:00:00.05  📦 Ali's note saved in the main store
10:00:20     🙋 Sara in Singapore lists the notes → Singapore's copy is still OLD → no new note ❌
10:00:45     📄 Singapore's copy is refreshed
10:01:00     🙋 Sara lists again → she sees it ✅
```

So **yes, Sara might not see it yet**. The note isn't lost. It just **hasn't reached Singapore's copy** yet. That's the "up to a minute" catch of KV.

---

## Decision cards (summary)

### Decision card 3: Workers KV for the notes

| | |
| --- | --- |
| **Problem** | Notes must survive after the temporary running copies close |
| **Options** | Workers KV (labelled boxes) vs a full database — D1 or Neon (tables, searches) |
| **Choice** | KV |
| **Who decided** | 📘 Bootcamp: `AGENTS.md` assigns KV to the notes in Steps 2–4 and describes it as *"small, read-mostly data that can be up to a minute stale"* |
| **Why** | The simplest storage: no tables to design, just put and get; notes are small and read more than written; free to start |
| **Trade-off** | Up to a minute stale; no searching (only get by label or list a drawer). So **Step 5 moves business data to Neon** |

### Decision card 4: four small tools, not one big one

| | |
| --- | --- |
| **Problem** | How to expose create, list, get and delete |
| **Options** | One `manage_notes(action: …)` tool vs four tools |
| **Choice** | Four tools |
| **Who decided** | 📘 The Step 2 README named the four tools; 🤖 Claude designed their details |
| **Why** | Each tool gets its own description, its own strict inputs, and its own honest annotations |
| **Trade-off** | More tools in the model's list (each costs a little context) — keep tools few and clearly different |

**Why one big tool cannot be labelled honestly.** Annotations are hints, not permissions — the code decides what a tool can do; `destructiveHint` only tells the client whether to warn the user.

| `manage_notes` labelled | Client behaviour | Problem |
| --- | --- | --- |
| `destructiveHint: true` | Asks before every call, even a list | Annoying |
| `destructiveHint: false` | Never asks, even before deleting | Dangerous |

---

## Looking ahead

**Step 2 has no sign-in.** Every caller shares one cupboard: `list_notes` shows **every** note to anyone who connects to the URL. Acceptable for practice, never for a client. **Step 4** adds sign-in and changes the label to `org:<company>:user:<user>:note:…`, so each person reaches only their own drawer.

---

## Self-check questions

<details>
<summary>1. What does <code>env.NOTES.get(...)</code> return for a missing id, and what does the model see?</summary>

`null`. `getNote` returns `null` (`notes.ts:108`), and the tool returns `notFound` — *"Note … was not found. Use list_notes to see the ids that exist."*
</details>

<details>
<summary>2. Note A is saved at 3000 and Note B at 5000 (MAX 9999). Which is listed first?</summary>

A → 6999, B → 4999. B sorts first, and B is the newer note.
</details>

<details>
<summary>3. A teammate writes <code>env.NOTES.list(...)</code> inside <code>tools.ts</code>. What do you say?</summary>

Go through the storekeeper (`notes.ts`). The key format lives in one place; in Step 4 it includes the company and user, so a direct call with the wrong prefix would count or show the wrong notes — possibly another company's.
</details>

<details>
<summary>4. Why is <code>kind</code> an enum and not free text?</summary>

Free text gives "call", "Call", "phone", "called them"… and a later search for `"call"` misses most of them. The enum keeps one exact word per kind.
</details>

<details>
<summary>5. There are 45 notes and Claude calls <code>list_notes</code> with no limit. What comes back?</summary>

20 notes (the default) and a `nextCursor`. Claude sends that value back as `cursor` to get notes 21–40, then again for 41–45.
</details>

<details>
<summary>6. Why does <code>create_note</code>'s failure message say "check list_notes before trying again"?</summary>

When the store does not answer, the note may already be saved — only the answer was lost. A blind retry could save it twice.
</details>

<details>
<summary>7. Why do tests fake a KV failure?</summary>

Real failures are rare and unpredictable. A faked one happens on every run, so the error handling is proven after every change.
</details>

<details>
<summary>8. Does <code>destructiveHint: true</code> give a tool permission to delete?</summary>

No. Annotations are hints for the client; the code decides what a tool can do. The hint only tells the client to warn the user first.
</details>

<details>
<summary>9. Sara in Singapore lists notes 20 seconds after Ali saves one. Might she miss it?</summary>

Yes. The note is saved, but Singapore's stored copy of the data may not be refreshed yet (up to about a minute).
</details>

---

## My reflection (in my own words)

**Learned:** In this I learned about Cloudflare Workers KV (key, value). As copies are temporary and the Worker is stateless, here KV is the permanent part to save your notes. Check the `wrangler.jsonc`: there we have "binding", which connects the name used in your code, "NOTES", with the resource on Cloudflare, that is "id".

```jsonc
"kv_namespaces": [
  {
    "binding": "NOTES",                          // the name your code uses
    "id": "bdc9394fa4384c9483af7dd9ce7f3ab4"     // which real resource on Cloudflare
  }
]
```

There are labels/keys for every resource; to get any value we use the `get(key)` function, and `JSON.stringify(note)` to convert it into text. KV lists all in alphabetical order.

In Step 2 we have 2 files, `tools.ts` and `notes.ts`:

- `tools.ts`: it talks to Claude using the description, the schemas from Gate 1, annotations etc. Claude picks the tool only by reading its description. An unclear description means Claude will pick the wrong tool to perform the operation, or no tool.
- `notes.ts`: it is the only file that touches KV; every read and write of a note goes through this file, so that a tool never touches KV directly.

Tool input and output: input could be free text or a dropdown; choose a dropdown for fixed choices or to avoid typos. There should be a limit on free text as well. Claude has a limited context window, so we should allow a limited text as input, and so for output. So for input we add a limit using Zod, and for output we can do that if we ask for a summary first and then the full text on request, and `list_notes` shows pages with some min, max and default value, and a bookmark (cursor) which tells when more notes remain; the next page call of `list_notes` would be with the cursor.

Bad tool: the model never reads the code, but chooses the tool after reading the name, description, schema and annotations. A tool will be considered bad if it has:

- a vague name and description
- loose input
- no output schema
- no annotations
- no error handling
- a useless reply
- a wrong type of enum, and so on

So we have Workers KV for notes, and small 4 tools instead of 1 big tool.

**Hard:** The kinds of copies and how each different kind works: running copies of the Worker (temporary) and stored copies of the KV data (kept across different locations, and it takes 1 minute to refresh and sync to the latest data). I referred to the docs, which helped, and also the example of the photocopy.

**Next on my own:** The KV docs to resolve the confusion (developers.cloudflare.com/kv), and the Step 2 file of the bad tool design.
