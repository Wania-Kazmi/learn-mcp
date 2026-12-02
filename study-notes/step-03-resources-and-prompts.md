# Step 03: Resources and Prompts — Study Notes

> **Status:** in progress — lessons 1–3 of 6 done; next is Lesson 4 (prompts).
>
> **What this step builds:** the other two things an MCP server can offer besides tools. Every note gets an address (`note://{id}`) that a person can attach to a chat, the server announces when the notes change, and a ready-made request, `summarize_notes`, saves a manager from typing the same instructions every week. Live at `https://learn-mcp-step-03.translator.workers.dev/mcp`.
>
> **Code:** [`step-03-resources-and-prompts/`](../step-03-resources-and-prompts/) — new files `src/resources.ts`, `src/prompts.ts` and `src/format.ts`; `src/index.ts` and `src/server.ts` changed.
>
> **Builds on:** [Step 01](step-01-hello-world.md) and [Step 02](step-02-tool-design.md).

---

## 🎓 What I learned

*Studied 2 December 2026, one idea at a time, from my own Step 3 code.*

**I can now explain:**

- **The three things a server can offer, and who chooses each.** Tools are chosen by the model; resources and prompts are chosen by the person. *Tools are Claude's; resources and prompts are mine.*
- **What a resource is.** Data with an address. One template, `note://{id}`, covers every note, and the resource code has two jobs: show the list (`resources/list`) and open one address (`resources/read`).
- **Two doors to one room.** `get_note` (Claude's door) and `note://…` (my door) return the same note, and both use the one `describeNote` function in `format.ts`, so they always read the same — the same "one rule, one place" idea as Step 2's storekeeper.
- **What the change notice is for.** After a save or a delete, the server tells listening **client apps** that the list of notes changed, so they can refresh. A read changes nothing, so it sends nothing. It is only a hint: the truth is always in KV.

---

## Contents

1. [Three things a server can offer](#1-three-things-a-server-can-offer)
2. [Resources: a note with an address](#2-resources-a-note-with-an-address)
3. [The change notice](#3-the-change-notice)
4. *Prompts — next*
5. *Tool, resource or prompt? — to come*
6. *How Claude and ChatGPT show them, tests, decision card — to come*

---

## 1. Three things a server can offer

| | Restaurant picture | In this server | Chosen by |
| --- | --- | --- | --- |
| 🔧 **Tool** | Kitchen staff do a job when asked | `create_note`, `list_notes`, `get_note`, `delete_note` | **The model** (from the description) |
| 📄 **Resource** | A menu card you pick up and read yourself | `note://{id}` | **The person** (attaches it to the chat) |
| 📝 **Prompt** | A "set meal" button: one tap orders a ready-made combo | `summarize_notes` | **The person** (picks it from a menu) |

All three are registered in `src/server.ts:22`:

```ts
registerNoteTools(server, notesChanged);  // chosen by the model
registerNoteResources(server);            // chosen by the app or the user
registerNotePrompts(server);              // chosen by the user
```

**Why it matters:** when the person already knows exactly what the model should look at ("this note"), they attach it themselves instead of hoping the model picks the right tool.

---

## 2. Resources: a note with an address

Every note has an address, like a house:

```
note://note_8234567890123a1b2c3
└scheme┘└──── the note's id ─────┘
```

One template covers them all (`src/resources.ts:24`): `"note://{id}"` — an address with a blank to fill in.

| Job | MCP method | Code |
| --- | --- | --- |
| Show the list to pick from | `resources/list` | `list:` at `resources.ts:56` — the newest 50 notes, each labelled like *"Karachi Foods, call, 2026-11-28 10:15 UTC"* |
| Open one address | `resources/read` | the function at `resources.ts:76` — fetches the note and returns its text |
| No note at that address | — | `throw new ResourceNotFoundError(uri.href)` (`resources.ts:95`), the error the spec requires |

An id of the wrong shape is never looked up at all (`resources.ts:82`), and a store failure gives a plain message while the real cause goes to the logs — the same habits as Step 2.

### Two doors to one room

| Door | Opened by |
| --- | --- |
| 🔧 `get_note` | The model — and it works in every client, even ones that do not show resources |
| 📄 `note://…` | The person |

Both doors write the note out with the same `describeNote` (`src/format.ts:17`):

```
Note note_8234…
Account: Karachi Foods
Kind: call
Saved: 2026-11-28 10:15 UTC
Text: Met the owner…
```

| File | The one place for… |
| --- | --- |
| `notes.ts` | Storing notes (labels, KV) |
| `format.ts` | Writing a note out as text |

**Rule: one rule, one place** — so the two doors can never drift apart.

---

## 3. The change notice

**Picture:** a shop's WhatsApp group. *"New stock arrived — check the shelf!"* The message is not the stock; it is a hint to go and look, and only members of the group receive it.

After a save or a delete, the tools call `notesChanged()` (`src/tools.ts:144`, `src/tools.ts:256`); `src/index.ts:11` connects it to the handler's announcer:

```ts
createServer(() => handler.notify.resourcesChanged())
```

Listening clients receive `notifications/resources/list_changed`.

| Action | Notice? |
| --- | --- |
| Note saved / note deleted | Yes |
| A read (`list_notes`, `get_note`) | No — nothing changed |
| A refused save, or deleting a note that was not there | No — nothing changed |

**Who receives it:** the **client apps** (Claude, ChatGPT, the MCP Inspector) — not the Worker's running copies (they hold no list) and not KV's stored copies (they refresh themselves).

**An honest limit** (`step-03-resources-and-prompts/NOTES.md:115`): only clients that opened a listening connection hear it, and that connection is held by one running copy of the Worker. Claude did not open one. That is fine, because the notice is only a hint — listing again always gives the truth from KV. The automated test checks that a notice is sent after a save or delete and not after a read; delivery over a real connection was checked by hand.

---

*Lessons 4–6, the decision card and self-check questions will be added as I study them.*
