**Live MCP URL:** https://learn-mcp-step-03.translator.workers.dev/mcp

# Step 03: Resources and Prompts, my notes

**Done when** each note can be attached to a chat as a `note://` resource, the `summarize_notes` prompt runs, and both work in Claude and ChatGPT or the MCP Inspector.

## What I built

The Step 02 notes server, with the other two kinds of things an MCP server can offer:

- **Resources.** Every note has an address, `note://<id>`. A client can list the notes and read one, and a person can attach one to a chat.
- **A prompt.** `summarize_notes` is a ready-made request with one optional argument, `tag`, for one account or one kind of note.
- **A change notice.** When a note is saved or deleted, the server tells listening clients that the list changed.

The four tools from Step 02 stay, so the same notes can be reached three ways.

## Screenshots

**Claude answering from a note I attached as a resource** (`claude.png`)

![Claude answering a question from a note attached to the message as a resource](claude.png)

**Where Claude lists the prompt and the notes** (`screenshots/claude-add-from-menu.png`)

![The "Add from Stockroom Step 03" menu in Claude, listing the Summarize notes prompt and three notes](screenshots/claude-add-from-menu.png)

**Claude running `summarize_notes` and calling the notes tools** (`screenshots/claude-prompt-run.png`)

![Claude reading the summarize_notes prompt, then listing and fetching the notes](screenshots/claude-prompt-run.png)

**The summary Claude wrote, by account** (`screenshots/claude-prompt-summary.png`)

![Claude's summary of the notes, grouped by account, ending with follow-ups by deadline](screenshots/claude-prompt-summary.png)

**ChatGPT summarizing the notes by account, using the tools** (`chatgpt.png`)

![ChatGPT's table of the four notes by account, with what is due next](chatgpt.png)

**What ChatGPT found on the server: four tools, and no resources or prompt** (`screenshots/chatgpt-tools-only.png`)

![ChatGPT's page for the plugin, listing two write tools and two read tools](screenshots/chatgpt-tools-only.png)

## How it works

- `src/resources.ts` answers two questions: "what notes do you have?" and "give me the note at this address".
- `src/prompts.ts` builds the one message that `summarize_notes` puts into a chat. It reads nothing and changes nothing.
- `src/format.ts` writes a note out as text. The tools and the resources both use it, so a note reads the same either way.
- `src/index.ts` owns the notifier, and `src/tools.ts` calls it after a save or a delete.

## Tool, resource or prompt?

Three questions decide it:

1. Does it change something, or does the model need to choose it and fill in the details? Then it is a **tool**.
2. Is it data with an address that a person wants to attach to a chat? Then it is a **resource**.
3. Is it a request a person repeats? Then it is a **prompt**, or today more often a skill.

| Feature | It is a | Why |
| --- | --- | --- |
| `create_note` | Tool | It writes data. The model works out the account, the kind and the text from what the rep says |
| `delete_note` | Tool | It removes data, so it must be an action the client can ask the user to confirm |
| `list_notes` | Tool | The model needs it to find a note's id, and it chooses the page size and the cursor |
| `get_note` | Tool | The model fetches one note when a summary is not enough. It works in every client |
| `note://{id}` | Resource | A note is read-only data with an address. The rep decides to attach it, not the model |
| `summarize_notes` | Prompt | A manager picks the same request every week and should not have to type the instructions |

### The overlap is on purpose

`get_note` and the `note://{id}` resource return the same note. They are two doors to one room. The tool is the model's door, and it works in clients that do not show resources. The resource is the person's door. Both use the same code to write a note out as text (`src/format.ts`), so they cannot drift apart.

### What should move

- **Nothing has to move now.** Each feature sits with the party that should control it.
- **`summarize_notes` should become a skill in step 10.** "Prepare the weekly summary" is a procedure. As a skill, the model can load it when a manager asks in their own words, instead of the manager having to find a menu.
- **A search feature, if it is added, should be a tool.** The model would choose the search words. It is not built here, because KV cannot search. Step 8 adds search by meaning.

## Prompts and skills

### Why MCP prompts are rarely used today

- **A person has to pick the prompt.** It only helps if the client shows prompts somewhere and the user knows to look. The model cannot reach for it when it would be useful.
- **Clients differ.** Some show prompts in a menu and some do not show them at all, so a server cannot count on its prompt being seen.
- **It is one fixed message.** It goes into the chat in full when it is picked.

Prompts are still in the MCP spec and are not deprecated. But this step's README says few servers use them, and that MCP's maintainers say they have mostly fallen out of use. That is why this server has only one.

### How a skill served over MCP differs (step 10)

| | Prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The user, from a menu | The model, when the task calls for it |
| When it loads | All at once, when the user picks it | A short description up front, and the full instructions only when they are needed |
| Across clients | Needs each client to offer a prompt menu | Served as a `skill://` resource and read with `resources/read`, so it needs no prompt menu, and every connected client gets the same text |

A skill also lives on the server, so it is updated together with the tools and users install nothing. One caution: Skills over MCP is still a beta extension, so client support for it is rolling out too.

## How Claude shows resources and prompts today

Tested on claude.ai on 28 November 2026.

- **Where they are.** Click **+**, then **Plugins**, then the arrow beside the connector. A menu called **Add from Stockroom Step 03** lists the prompt by its title, "Summarize notes", and each note by its name.
- **A note** is attached to the message as a card, and Claude reads it like a file. No tool is called.
- **The prompt** is attached as a text card named `summarize_notes_text`. Sending it made Claude list the notes, fetch each one and write the summary by account.
- **Claude keeps its own copy of the list.** I saved a new note in the chat, and it did not appear in the menu after I reopened the menu, started a new chat, reloaded the page, or switched the connector off and on. The server listed the new note the whole time, and its log showed that Claude had not asked again. The note was still reachable through the tools.

## How ChatGPT shows them today

Tested on ChatGPT on the web, on a paid plan, on 28 November 2026.

- **Only tools.** The plugin's page in ChatGPT lists what it found on the server: the four tools, and no resources and no prompt (`screenshots/chatgpt-tools-only.png`). Its settings offer "Refresh tools" and nothing for resources or prompts. OpenAI's documentation for custom MCP servers also describes tools, and mentions resources only as templates for app screens.
- **The read-only marks are used.** ChatGPT groups the tools as Write (`create_note`, `delete_note`) and Read (`get_note`, `list_notes`), which matches the marks set in Step 02.
- **The tools work.** I picked the plugin with `@`, and ChatGPT summarized all four notes by account, with what is due next (`chatgpt.png`).
- **It saw the note Claude's menu did not.** The tools read live from the server, so the newly saved Quetta Stores note was in ChatGPT's summary.

## The change notice

- **It works over real connections.** On a local server, one connection listened and another saved a note. The listener received `notifications/resources/list_changed` at once.
- **It only reaches clients that are listening.** A client has to open a stream first, and that stream is held by one copy of the Worker. A client on another copy, or one that never opened a stream, hears nothing. Claude did not open one.
- **That is fine here.** The notice is only a hint to refresh. The notes are in KV, so a client that lists again always gets the truth.
- **The automated test checks the part it can:** that a change is reported after a save or a delete, and not after a read, a refused save or a repeat delete. The test runner cannot hold a stream open across two requests.

## End-of-step check

All 30 tests pass and the type-check passes. One round of review found four things, and all are fixed: a misleading "try again" message for a damaged note, no test that resource errors hide internal details, no test that results are marked private, and one unused export.

| Area | Grade | Evidence |
| --- | --- | --- |
| Correctness | 9.5 | 30 tests pass. On the live server, the tools, resources and prompt answer in both protocol styles |
| Security | 9.0 | Inputs are checked, including resource addresses. Errors leak no internal detail. Results are marked private and not cacheable. No secrets are in the folder |
| Clarity | 9.5 | One job per file, and comments that say why |

**The gap in security, accepted for now:** the server has no sign-in, so anyone with the URL can read, add and delete notes. Step 4 adds sign-in. A note's text could also contain instructions aimed at the model. The prompt tells the model to treat notes as data, and step 16 hardens this further.

**Not verified:** the change notice on the deployed server (only locally), Claude Desktop, and when Claude refreshes its copy of the list.

## What this step taught me

- A client can be behind the server. Keep a tool for anything the model must always be able to reach.
- When the test runner cannot test something, check it over a real connection and say so.
- A 403 can come from Cloudflare itself, before the request reaches my code.

## How to run, test and deploy

```bash
cd step-03-resources-and-prompts
npm install
npm run dev         # local server at http://localhost:8787/mcp, with a local copy of KV
npm test            # 30 tests, inside the Workers runtime
npm run typecheck   # wrangler types, then tsc
npm run deploy      # deploys the Worker learn-mcp-step-03
```

On a new Cloudflare account, create the KV namespace first and put its id in `wrangler.jsonc`:

```bash
npx wrangler kv namespace create learn-mcp-step-03-notes
```

## What I did myself

I built this step with Claude Code as my coding partner, following the step's prompts. I did these parts myself:

- Synced my fork with the bootcamp repo and created the KV namespace.
- Connected the server to Claude, attached a note as a resource and ran the prompt.
- Tested whether a newly saved note appears in Claude's menu, in a new chat, after a reload and after switching the connector off and on.
- Connected the server to ChatGPT, ran a summary there and checked what ChatGPT found on the server.
- Took the screenshots.

## Tags

- `step-03-done` (2026-11-28): the step as built.
- `step-03-done-v2` (2026-12-04): the reflection below.

The code has not changed since `step-03-done`. Between the two tags, only these notes and the bootcamp's own `README.md` (synced from upstream) changed.

## Reflection

**Learned:** There are 3 things that a server can offer: tools, resources and prompts, and each one has a different chooser; right now Claude chooses tools.

- Tool: we discussed it in detail in the step above.
- Resource: a note at its address, and the person chooses it, "note://…".
- Prompt: a set of instructions that are used repeatedly, "summarize_notes", and the person chooses it too.

```ts
registerNoteTools(server, notesChanged);  // chosen by the model
registerNoteResources(server);            // chosen by the app or the user
registerNotePrompts(server);              // chosen by the user
```

Resource: it is data with an address, `note://note_8234567890123a1b2c3`, with note:// being the type of address like https://, and the note id. The resource code does 2 things:

1. Show the list of resources → `resources/list`, and you can pick one.
2. Open one → `resources/read`: the function in `resources.ts` fetches the note and returns its text.

So the same notes can now be reached in 2 ways:

1. through a tool call
2. by attaching a resource

When a new note is added, changed or deleted, the server sends "the list of notes changed" to the client, so the client refreshes its list of resources. Clients that are not in the listening group couldn't hear, and Claude didn't join it, which is fine because the update is established in KV, so listing again will give the right answer (it was a limitation that I identified during testing).

Prompt: if you need the same thing over and over again, like every week, typing it every week is tiring and it could be different every time, so the server offers it as a prompt. Someone just picks, e.g., the `summarize_notes` prompt; the server sends the already-set instructions, they go into the chat, and Claude operates accordingly.

One thing I noticed during testing: ChatGPT fetches everything via tools; ChatGPT shows the tools but not resources and the prompts when I attach the MCP to it, whereas in Claude it does show, but still an issue appeared: Claude kept its own copy of the notes list. A new note didn't appear, even after a reload. ChatGPT saw the new note, because the tools read live from KV.

**Hard:** I thought `get_note` filters by tag, but the tag belongs to the `summarize_notes` prompt, and Claude filters after `list_notes` using the tag. They are like filling in the blank in a letter template. The letter template example and the table helped me.

**Next on my own:** The spec page on resources and prompts (modelcontextprotocol.io); read OpenAI's custom MCP server guide (developers.openai.com).

The full version, and every lesson I studied for this step: [study-notes/step-03-resources-and-prompts.md](../study-notes/step-03-resources-and-prompts.md)
