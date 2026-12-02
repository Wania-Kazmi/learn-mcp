# Step 02: Designing Good Tools — Study Notes

> **What this step builds:** Stockroom's first feature, account notes for sales reps. Four tools — `create_note`, `list_notes`, `get_note`, `delete_note` — with the notes stored in **Workers KV**. Live at `https://learn-mcp-step-02.translator.workers.dev/mcp`.
>
> **Code:** [`step-02-tool-design/`](../step-02-tool-design/) — `src/notes.ts` (the store), `src/tools.ts` (the tools), `src/bad-tool.ts` (a deliberately bad tool, never deployed), `TOOL-DESIGN.md`, and three test files.
>
> **Builds on:** [Step 01 notes](step-01-hello-world.md). Everything from Step 1 (stateless server, the two gates, `content` + `structuredContent`, annotations) still applies.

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

## Contents

1. [Workers KV and bindings](#1-workers-kv-and-bindings)
2. [Keys, ids and newest-first order](#2-keys-ids-and-newest-first-order)
3. [Two files, two jobs](#3-two-files-two-jobs)
4. [What makes a tool good](#4-what-makes-a-tool-good)
5. [A bad tool beside a good one](#5-a-bad-tool-beside-a-good-one)
6. [When things go wrong](#6-when-things-go-wrong)
7. [Tests, including pretend disasters](#7-tests-including-pretend-disasters)
8. [Two kinds of "copy"](#8-two-kinds-of-copy)
9. [Decision cards](#9-decision-cards)
10. [Looking ahead](#10-looking-ahead)
11. [Self-check questions](#11-self-check-questions)

---

## 1. Workers KV and bindings

**Picture:** a big cupboard of labelled boxes, kept by Cloudflare. The **label** is the **key**; what is **inside** is the **value**.

**Why it is needed:** the Worker's running copies are temporary and forget everything (Step 1, Decision card 1). KV is the permanent part: a note is still there after the copy that saved it has closed.

**The binding** connects a name in the code to a real resource on Cloudflare (`wrangler.jsonc`):

```jsonc
"kv_namespaces": [
  { "binding": "NOTES", "id": "bdc9394fa4384c9483af7dd9ce7f3ab4" }
]
```

**Using it** (`src/notes.ts`):

```ts
await env.NOTES.put(noteKey(note.id), JSON.stringify(note), { metadata }); // save   (line 85)
const stored = await env.NOTES.get(noteKey(id));                           // read   (line 107)
if (stored === null) return null;                                          // no such box (line 108)
```

| Code | Meaning |
| --- | --- |
| `env.NOTES` | The cupboard called `NOTES` (from the binding) |
| `.put(key, value)` | Put this value in the box with this label |
| `.get(key)` | Return what is in that box, or `null` if there is none |
| `.list({ prefix })` | List the labels in one drawer |
| `.delete(key)` | Remove the box |
| `JSON.stringify(note)` | Turn the object into text — KV stores text |
| `await` | Wait for Cloudflare's answer (a network trip) |

A missing note travels like this: `get` → `null` → `getNote` returns `null` (`notes.ts:108`) → the tool returns `notFound(id)` (`tools.ts:240`) → Claude reads *"Note … was not found. Use list_notes to see the ids that exist."* (Gate 2 from Step 1.)

---

## 2. Keys, ids and newest-first order

**The label:** `note:` + id, e.g. `note:note_8234567890123a1b2c3` (`notes.ts:39`, `notes.ts:44`). The `note:` prefix works like a **drawer name**; `list_notes` opens only that drawer (`prefix: "note:"`, `notes.ts:127`).

**Newest first without sorting code.** KV always lists labels in alphabetical order (0→9, A→Z), which would put the oldest note first. So the id starts with a number that gets **smaller** as time passes (`notes.ts:56`):

```ts
const newestFirst = MAX_TIME - now;
```

| Note | Saved at | 9999 − time | Listed |
| --- | --- | --- | --- |
| A (older) | 3000 | 6999 | 2nd |
| B (newer) | 5000 | **4999** | **1st** |

Six random characters at the end keep two notes saved in the same millisecond apart.

**Metadata — a sticky note on the outside of the box.** `put(..., { metadata })` stores account, kind, date and an 80-character preview beside each note. `list_notes` reads only these sticky notes, so 20 summaries cost **one** trip instead of 20.

---

## 3. Two files, two jobs

**Picture:** a restaurant's **waiter** talks to customers; the **storekeeper** is the only one allowed into the storeroom.

| File | Role | Job |
| --- | --- | --- |
| `src/tools.ts` | Waiter | Talks to Claude: descriptions, schemas, messages, annotations |
| `src/notes.ts` | Storekeeper | The **only** file that touches KV: labels, put, get, list, delete |

> *"Every read and write of a note goes through this file, so the tools never touch KV directly and the key format lives in one place."* — `notes.ts:1`

**Why it paid off:** in Step 4 the label had to include the company and user:

```
note:note_8234…                              (Step 2)
org:<company>:user:<user>:note:note_8234…    (Step 4)
```

Only the storekeeper knew the format, so it changed in one function (`step-04-auth/src/notes.ts:53`). A tool that used `env.NOTES` directly with the old prefix would count or show the wrong notes — possibly another company's.

---

## 4. What makes a tool good

### A. Descriptions answer three questions

A description is the **label on a medicine bottle**: what it is, when to take it, when not to. `list_notes` (`tools.ts:170`):

| Question | The description's words |
| --- | --- |
| What does it do? | "List saved account notes as short summaries, newest first…" |
| When to use it? | "Use it to see recent notes or to find the id of a note." |
| What does it not do, and what instead? | "It does not return a note's full text (get_note does), and it cannot search or filter." |
| A known catch | "The list can lag by up to a minute after a note is saved or deleted." |

- **Tools point to each other** ("The id comes from list_notes or create_note"), giving the model a map.
- **Honest limits** stop wrong guesses.
- Write "when to use it" from the **user's words**: *"Use it when the user asks…"*.

Practice example — a description for a `count_notes` tool:

> *Count the saved account notes and return the total. Use it when the user asks how many notes there are, for example "How many notes have we saved?". It returns only the number, not the notes: use list_notes to see them, and get_note to read one in full.*

### B. Input rules: a form with dropdowns

`create_note` (`tools.ts:127`):

| Rule | Code | Why |
| --- | --- | --- |
| Dropdown for fixed choices | `kind: z.enum(["call","meeting","email","visit","other"])` | No invented values like "Called" or "phone" — a later search for `"call"` finds them all |
| Sensible default | `.default("other")` | The model need not guess |
| Limits on free text | `account` ≤ 80, `body` ≤ 2000 | No giant inputs |
| A shape for ids | `noteId` with `.regex(NOTE_ID_PATTERN)` (`tools.ts:31`) | A made-up id is refused before the store is touched |
| Every rule explains itself | `"kind must be one of: call, meeting, email, visit, other."` | The error tells the model the right answer |

### C. Summaries and pages

Everything a tool returns lands in the model's limited memory for the chat (the **context window**). Fifty full notes of 2,000 characters would be 100,000 characters.

| Tool | Returns | Like |
| --- | --- | --- |
| `list_notes` | id, account, kind, date, 80-character preview | A table of contents |
| `get_note` | One note in full | Opening one chapter |

**Pages:** `limit` (1–50, default 20) and `cursor` (a bookmark). When more remain, the reply carries `nextCursor` and says *"Next page: call list_notes with cursor …"* (`tools.ts:217`).

```
list_notes()                → notes 1–20,  nextCursor "abc"
list_notes(cursor: "abc")   → notes 21–40, nextCursor "def"
list_notes(cursor: "def")   → notes 41–45, no nextCursor (the end)
```

---

## 5. A bad tool beside a good one

> *"The model never reads the code. It chooses and calls a tool from the listing alone."* — `TOOL-DESIGN.md`

`process` (`src/bad-tool.ts`) does `create_note`'s job badly, on purpose:

| # | Mistake in `process` | What `create_note` does |
| --- | --- | --- |
| 1 | Vague name — process what? | Name says exactly what it does |
| 2 | No description | What, when, and which tools use the new id |
| 3 | Loose input: any length, unexplained, `type` not a dropdown | Limits, `.describe()`, `z.enum` |
| 4 | No output schema | `outputSchema: noteSchema` |
| 5 | No annotations — the client cannot tell it writes | `readOnlyHint: false` → "Allow once" |
| 6 | One field carries two things (`"account:body"`, split on `:`) | Separate `account` and `body` |
| 7 | A wrong `type` is silently changed to `"other"` | The enum refuses it with a helpful message |
| 8 | No error handling — raw JavaScript errors reach the model | `safely(...)` |
| 9 | Reply is just `"ok"`, no id | Returns the saved note **with its id** |

**Why mistake 9 matters:** after `process` saves a note, "delete that note" fails — `delete_note` needs an id the model never received, so it must guess from `list_notes` and may delete the wrong one. **Rule: a tool that creates something returns its id.**

---

## 6. When things go wrong

Three kinds of trouble, each with a message the model can act on:

| Trouble | Where | Model is told |
| --- | --- | --- |
| Not found | `notFound` (`tools.ts:61`) | "…was not found. Use list_notes to see the ids that exist." |
| The store does not answer | `safely` (`tools.ts:75`) | What failed and what to do next |
| Stored data is damaged | `DamagedNoteError` (`notes.ts:93`) | "…exists, but its stored data is damaged… delete_note can remove it." |

**`safely(...)`** wraps every tool: the real error goes to **your logs** (`console.error`); the model gets a plain message, never *"Cannot read properties of undefined"*.

**A lost answer is not "nothing happened".** Like a banking app that freezes after "Send": the money may have gone, so check the balance before pressing Send again. `create_note`'s message (`tools.ts:157`):

> *"The note could not be saved because the notes store did not respond. Call list_notes to check whether it was saved before trying again, so it is not saved twice."*

**Check data on the way in and on the way out.** `getNote` validates what it reads back (`notes.ts:116`): `noteSchema.safeParse(value)`. A damaged list entry is skipped instead of breaking the whole page (`notes.ts:139`).

---

## 7. Tests, including pretend disasters

19 tests in three files:

| File | Proves | Example |
| --- | --- | --- |
| `test/notes.test.ts` | The tools do their job | "pages through the notes with a cursor" |
| `test/errors.test.ts` | Errors are helpful and safe | "says when a note does not exist, and what to do next" |
| `test/bad-tool.test.ts` | The bad tool really is bad | "the bad tool hides what it did, and the good one returns the id for the next call" |

`test/mcp.ts` is a small **pretend client** that sends the same JSON forms Claude does.

**Faking a disaster** — like crash-testing a car with a dummy (`test/errors.test.ts:81`):

```ts
vi.spyOn(env.NOTES, "put").mockRejectedValueOnce(outage);   // next save "fails"
const saveMessage = await errorFrom("create_note", { account: "A", body: "B" });
expect(saveMessage).toContain("could not be saved");
expect(saveMessage).toContain("list_notes");                // check before retrying
expect(saveMessage).not.toContain("500");                   // internal details stay hidden
```

Why pretend? Real failures are rare and unpredictable. A pretend one happens **every run**, in seconds, with the same result — so every change is checked.

---

## 8. Two kinds of "copy"

The word "copy" means two different things on Cloudflare:

| | Running copy of the **Worker** | Stored copy of the **KV data** |
| --- | --- | --- |
| Is | Code doing work | Data being kept |
| Picture | A worker who does one job and goes home | A photocopy of a document in a branch office's cabinet |
| Afterwards | Closed | **Kept**, refreshed when the data changes |
| Its catch | Forgets everything | May be **up to a minute old** |

**One save, step by step:**

```
10:00:00.05  note saved in KV's main store               → KEPT
10:00:00.06  the running copy that saved it closes        → GONE (it held nothing)
10:00:20     Sara in Singapore lists notes                → Singapore's copy is old → no new note
10:00:45     Singapore's copy is refreshed                → KEPT
10:01:00     Sara lists again                             → she sees it
```

This is why the descriptions warn that the list can lag by up to a minute, and why `notFound` adds *"A note saved less than a minute ago can take a moment to appear."*

---

## 9. Decision cards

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

## 10. Looking ahead

**Step 2 has no sign-in.** Every caller shares one cupboard: `list_notes` shows **every** note to anyone who connects to the URL. Acceptable for practice, never for a client. **Step 4** adds sign-in and changes the label to `org:<company>:user:<user>:note:…`, so each person reaches only their own drawer.

---

## 11. Self-check questions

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
