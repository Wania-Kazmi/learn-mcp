# My MCP Study Notes

Claude helped me write much of this bootcamp's code. These notes record how I then studied every step from my own code, one idea at a time, so that I can explain each decision and build an MCP server on my own. In each lesson I answered a question about the code, and when something didn't make sense I asked until it did. The notes keep what I learned, the questions I asked, and the practice I did.

Each step's notes have the same parts:

- **🎓 What I learned:** what I can now explain, and the questions I asked along the way.
- **Lessons:** the concepts, with the exact lines in my code.
- **Decision cards:** each architectural choice, with its problem, options, choice, who decided, why, and trade-off.
- **Self-check questions:** answers hidden, for revision.

## Progress

| Step | Notes | What I can now do |
| --- | --- | --- |
| 1 | [Hello World](step-01-hello-world.md) | Explain what an MCP server is, build a tool (name, description, schema, reply, errors, annotations), explain why the server is stateless, and deploy it |
| 2 | [Designing Good Tools](step-02-tool-design.md) | Store data in Workers KV, keep storage in one file, write descriptions and input rules the model uses well, page results, and handle failures safely |
| 3 | [Resources and Prompts](step-03-resources-and-prompts.md) | Explain tools, resources and prompts and who chooses each, give data an address, announce changes to clients, and choose the right one for a new feature and a real client |
| 4 | [Sign-in, Companies and Roles](step-04-auth.md) | Explain authentication vs authorization, access tokens and how each call is checked, the OAuth sign-in flow with PKCE, KV vs D1, and how the company and role keep each user's notes private |
| 5 | [Relational Databases with Neon](step-05-relational-databases.md) | Explain tables and keys, the three spreadsheet problems, 1NF to 3NF, why the model never writes SQL, and why the Worker's database user only reads |
| 6 | [Neon in Production](step-06-neon-production.md) (in progress) | Explain row-level security, how the database decides from the company note, shared connections through Hyperdrive, and why the note is wiped after every call |
| 7 | Multi-Tenancy | |

## Study log

| Date | Step | Covered | Practice I did |
| --- | --- | --- | --- |
| 1–2 Dec 2026 | 1 | 9 lessons, decision cards 1–2 | Traced a tool call from description to reply; worked out which gate stops each input; wrote the JSON request Claude sends; explained the shared-server failure from a timeline; practised my defence answer on statelessness |
| 2 Dec 2026 | 2 | 8 lessons, decision cards 3–4 | Worked out newest-first ids by hand; drafted a description for a new `count_notes` tool; found four of the nine mistakes in the deliberately bad tool on my own; reasoned about safe retries and why tests fake failures |
| 2 Dec 2026 | 3 | 6 lessons, decision card 5 | Matched features to who chooses them; explained why two doors share one formatting function; traced how the model carries out a prompt and where its tag goes; classified three new features as tool, resource or prompt; chose a tool-first design for a ChatGPT-only client; checked a claim about ChatGPT against my own screenshot and OpenAI's documentation, and made it precise |
| 2–3 Dec 2026 | 4 | All of Step 4, decision cards 6–8 | Sorted sign-in situations into authentication and authorization; traced what my server answers to a call without a token; worked out why a stolen sign-in code is useless (PKCE); routed visitors through the front door; compared KV and D1 and chose the right store for settings and for members; traced what happens when a token expires; prepared my tenant-isolation chain for the Step 4 defence |
| 3 Dec 2026 | 5 | 8 lessons, decision cards 9–12 | Explained why KV cannot answer a business question; predicted the database's refusals (a missing customer, another company's customer, a `DELETE` from a read-only user); split a two-product cell for 1NF; used the "change one part of the key" test to place facts for 2NF; worked out that a customer's move changes one row after 3NF; calculated revenue from the price actually paid; showed which gate stops SQL from the model; argued the trade-off of fixed questions |

## Decision cards so far

| # | Decision | Step |
| --- | --- | --- |
| 1 | A stateless server: a new `McpServer` per request | 1 |
| 2 | Cloudflare Workers and TypeScript | 1 |
| 3 | Workers KV for the notes | 2 |
| 4 | Four small tools, not one big one | 2 |
| 5 | Tools as the main door; resources and one prompt as extras | 3 |
| 6 | Better Auth inside the Worker | 4 |
| 7 | The role is read from the database on every call | 4 |
| 8 | The company comes only from the token | 4 |
| 9 | Neon Postgres for business data | 5 |
| 10 | 3NF plus one deliberate copy (`unit_price`) | 5 |
| 11 | The model never sends SQL: ten fixed questions | 5 |
| 12 | A read-only database user for the Worker | 5 |
