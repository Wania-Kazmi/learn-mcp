**Live MCP URL:** https://learn-mcp-step-02.translator.workers.dev/mcp

# Step 02: Designing Good Tools, my notes

## What I built

Stockroom's first feature: account notes for sales reps. It is a remote MCP server with four tools, and the notes are stored in Workers KV.

| Tool | What it does |
| --- | --- |
| `create_note` | Saves a note for an account and returns it with its new id |
| `list_notes` | Returns short summaries, newest first, a page at a time |
| `get_note` | Returns one note in full |
| `delete_note` | Deletes one note for good |

It works in Claude and in ChatGPT.

## Screenshots

**Claude saving a note with `create_note`, with the request and response open** (`claude.png`)

![Claude calling create_note for Lahore Traders, showing the request and the saved note](claude.png)

**Claude listing the notes with `list_notes`** (`screenshots/claude-list-notes.png`)

![Claude calling list_notes and showing two notes, newest first](screenshots/claude-list-notes.png)

**Claude fetching one note with `get_note`** (`screenshots/claude-get-note.png`)

![Claude calling get_note with a note id and showing the full Karachi Foods note](screenshots/claude-get-note.png)

**Claude deleting a note with `delete_note`** (`screenshots/claude-delete-note.png`)

![Claude calling delete_note for the Lahore Traders note](screenshots/claude-delete-note.png)

**ChatGPT saving two notes** (`chatgpt.png`)

![ChatGPT saving a visit note for Multan Mart and an email note for Quetta Stores](chatgpt.png)

**ChatGPT fetching a note, then asking before it deletes one** (`screenshots/chatgpt-get-and-delete.png`)

![ChatGPT showing the Multan Mart note, then asking for confirmation before deleting the Quetta Stores note](screenshots/chatgpt-get-and-delete.png)

## How it works

- `src/index.ts` creates the MCP handler once. `src/server.ts` is the factory that builds a new server for every request.
- `src/tools.ts` holds the four tool definitions: name, description, input rules, output shape, safety marks and handler.
- `src/notes.ts` is the notes store. Every read and write to KV goes through it. Nothing is kept in the Worker's memory.
- `src/bad-tool.ts` is a deliberately bad tool, and `TOOL-DESIGN.md` compares it with `create_note`. It is not deployed.

## Choices

- **KV, not memory.** Cloudflare runs many copies of a Worker and replaces them at will. A note kept in memory would be visible to one copy and lost on the next deploy.
- **Ids that sort newest first.** KV lists keys in alphabetical order, so each id starts with a number that gets smaller as time passes.
- **Summaries in KV metadata.** Listing a page of notes is one read, not one read per note.
- **Tight inputs.** Required fields, length limits and a fixed list of kinds. Every rule has its own message that says what a correct value looks like.
- **Text and structured output together.** The text still carries the ids, so a client that shows only text can make the next call.
- **Errors that say what to do next.** The model gets a plain message, and the real cause goes to the server's log.
- **Safety marks.** The two read tools are marked read-only, and `delete_note` is marked destructive.

## What I saw in testing

- **Claude** picked the right tool for all five test prompts: two saves, a list, a fetch and a delete.
- **ChatGPT**, on a paid plan, saved two notes, fetched one and deleted one. It asked me to confirm before deleting.
- **KV's delay is real.** After a delete, the note stayed in the list for about 30 seconds. The `list_notes` description now says the list can lag by up to a minute.
- **A bare date was misleading.** A note saved early in the morning in Pakistan showed the previous day's date, because the server stores time in UTC. The text now gives the time and says UTC.

## How to run, test and deploy

```bash
cd step-02-tool-design
npm install
npm run dev         # local server at http://localhost:8787/mcp, with a local copy of KV
npm test            # 19 tests, inside the Workers runtime
npm run typecheck   # wrangler types, then tsc
npm run deploy      # deploys the Worker learn-mcp-step-02
```

On a new Cloudflare account, create the KV namespace first and put its id in `wrangler.jsonc`:

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes
```

## What I did myself

I built this step with Claude Code as my coding partner, following the step's prompts. I did these parts myself:

- Created the KV namespace with Wrangler.
- Connected the server to Claude and to ChatGPT.
- Ran the test prompts in both and took the screenshots.
