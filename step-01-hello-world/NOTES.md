**Live MCP URL:** https://learn-mcp-step-01.translator.workers.dev/mcp

# Step 01: Hello World, my notes

## What I built

A minimal remote MCP server for Stockroom, running on Cloudflare Workers. It has two read-only tools:

- `greet` takes a name and returns a friendly greeting.
- `get_time` returns the current time in UTC, or in an IANA time zone such as `Asia/Karachi`.

It works in Claude and in ChatGPT.

## Screenshots

**Claude calling `greet`** (`claude.png`)

![Claude calling the greet tool with the name Wania, and the greeting it returned](claude.png)

**ChatGPT calling `greet`** (`chatgpt.png`)

![ChatGPT using the Stockroom Step 01 plugin and returning the server's greeting](chatgpt.png)

## How it works

- `src/index.ts` creates the MCP handler once, when the Worker starts, and passes every request to it. The handler answers at `/mcp`.
- `src/server.ts` is the factory. The handler calls it for every request, so each request gets a new `McpServer` with the two tools registered.
- Nothing about a request is kept at module level. The server is stateless, so any copy of the Worker can answer any request.

## Choices

- **A new server for every request.** An experiment with one shared server gave 1 correct answer and 19 errors for 20 older-style calls at once. With the factory, all 20 were correct. `test/stateless.test.ts` keeps checking this.
- **UTC by default.** `get_time` uses UTC when no time zone is given, because the server cannot know where the user is.
- **Helpful errors.** A wrong time zone returns a message that says what to send instead, so the model can fix its own call.
- **No sign-in yet.** The URL is public. Both tools are harmless, and step 4 adds sign-in.
- **Test plugin.** The Workers test pool is now called `@cloudflare/vitest-plugin`. The older package name is deprecated, so this step uses the new one.

## How to run, test and deploy

```bash
cd step-01-hello-world
npm install
npm run dev         # local server at http://localhost:8787/mcp
npm test            # 20 concurrent greet calls, inside the Workers runtime
npm run typecheck   # wrangler types, then tsc
npm run deploy      # deploys the Worker learn-mcp-step-01
```

To inspect it locally, run `npx @modelcontextprotocol/inspector@latest`, add a server with the Streamable HTTP transport and the URL `http://localhost:8787/mcp`, then list and call the tools.

## What I did myself

I built this step with Claude Code as my coding partner, following the step's prompts, and I approved the plan before any code was written. I did these parts myself:

- Tested both tools in the MCP Inspector.
- Logged in to Wrangler and deployed the Worker.
- Called the live server with `curl` to check it answers.
- Connected the server to Claude and to ChatGPT, tested `greet` in both and took the screenshots.

## Tags

- `step-01-done` (2026-11-28): the step as built.
- `step-01-done-v2` (2026-11-28): the screenshots shown in these notes.
- `step-01-done-v3` (2026-12-04): the reflection below.

The code has not changed since `step-01-done`. Between the tags, only these notes and the bootcamp's own `README.md` (synced from upstream) changed.

## Reflection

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

The full version, and every lesson I studied for this step: [study-notes/step-01-hello-world.md](../study-notes/step-01-hello-world.md)
