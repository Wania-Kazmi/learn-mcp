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
