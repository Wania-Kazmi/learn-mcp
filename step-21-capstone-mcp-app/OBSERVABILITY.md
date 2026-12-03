# Observability: where to look when something breaks (step 17)

A customer writes "the report never came" or "it said something went wrong". This page says what the server records about every call, where to find it, and what to check first for each kind of trouble. It describes this step's server, `learn-mcp-step-18`.

## What the server records

### Logs: one JSON line for every call

Every tool call writes exactly one line, as JSON, when it ends (`src/tool-call.ts`). Workers Logs reads the fields out of JSON lines by itself, so each field can be filtered and grouped on.

| Field | What it holds |
|---|---|
| `event` | `tool_call` |
| `tenant` | the company, written as every key is: `org:<company id>` |
| `user` | the person's user id (never their name or email) |
| `app` | the id of the chat app the person connected |
| `tool` | the tool's name |
| `outcome` | `ok`, `refused`, `limited`, `failed`, `asked_to_confirm` or `declined` |
| `ms` | how long the call took |
| `request` | the request id: the same in the call's trace and in its audit-log row |
| `kind`, `code` | for a failure only: its kind (such as a timeout) and the database's error code (SQLSTATE) |
| `rule`, `table`, `limit` | for some refusals only: which rule refused, on which table, or which limit was reached |

The MCP SDK answers some calls by itself, so the door in `src/index.ts` reads its answer and writes those lines (`src/unrun-calls.ts`), for chat apps of either protocol (the older one gets its answers as a stream):

- **Arguments the tool's input schema refuses** never reach the tool: a `tool_call` line with `outcome` `refused` and `kind` `InvalidArguments`. A model that keeps sending arguments a tool refuses is a sign that the tool's description or schema needs work, the same thing the evals look for.
- **A tool the server does not have**: a `tool_call` line with `tool` `unknown` (never the name that was sent) and `kind` `UnknownTool`.
- **An answer that breaks the tool's own output schema**: the tool wrote its line as `ok`, then the SDK replaced its answer with an error. The door adds a `tool_answer_refused` line, as an error, with `kind` `InvalidOutput`: that one is the server's own fault.

Other parts of the server write lines of their own, in the same way: `event_call`, `task_call` and the skill lines for the other MCP methods; `call_limited` at the door; the import consumer's and the event queue's lines; `report_done` from the Workflow; `draft_expired` from a person's Durable Object; and a line ending in `_failed` or `_not_...` whenever something had to be left undone (`request_failed`, `report_not_started`, `audit_not_written`...). One of them is not always the server's fault: `mcp_handler_failed` is also written when the MCP SDK refuses a request that breaks the protocol, such as a 2026-07-28 tool call without its `Mcp-Name` header, and that request is answered `400`.

Cloudflare also keeps its own record of every request, the invocation log, with the request's headers (it hides `Authorization`). One header, `Mcp-Name`, holds what the client says it is calling, as the client sent it: a tool's name, or a resource's address. So for a tool the server does not have, the server's line says `unknown` while the invocation log has the name.

**Never in a line:** what a call was sent or what it answered, a customer's or a person's name, an email address, a note, a token, a secret, or the text of an error (it can quote a row). A failure is written by its kind and its code only. `test/observability.test.ts` calls every tool and fails if any line written meanwhile holds the person's name, address or tokens, or the text the calls sent (a customer's name, an email address, a question, a document, a file's rows), or if a `tool_call` line has a field outside the table above. `test/secrets.test.ts` checks the same for secrets.

### Traces: where the time of one request went

Tracing is on for every request (`observability.traces` in `wrangler.jsonc`, `head_sampling_rate` 1). Cloudflare traces each request, and by itself every `fetch`, D1 query, Workers KV read and write, Durable Object call, queue send and rate-limit check. It cannot see three things this server uses, so the server opens a span of its own around each (`src/spans.ts`), and one around every tool call:

| Span | Opened in | What it says |
|---|---|---|
| `mcp tool <name>` | `src/tool-call.ts` | the tool, company, user, request id, whether it writes, how it ended; an error status when it failed |
| `postgres connect` | `src/for-tenant.ts` | which database (shared or a company's own) and what for; connecting through Hyperdrive is a TCP socket Cloudflare does not trace |
| `postgres transaction` | `src/for-tenant.ts` | the company, read or write, how many statements, and how it ended (`committed`, `rolled back`, `failed to start`...) |
| `workflow create`, `workflow status`, `workflow terminate`, `workflow send event` | `src/report-jobs.ts`, `src/report-tools.ts`, `src/report-tasks.ts` | the sales report's Workflow, which Cloudflare does not trace either: the company, and what Cloudflare said of the run (`stockroom.job`). A run that is gone is an answer, not an error |
| `workers ai embed` | `src/embed.ts` | the embedding model and how many texts |
| `queue send imports`, `queue send events` | `src/import-queue.ts`, `src/event-sending.ts` | how many messages were sent in one batch |

The request's own span (the one Cloudflare opens) gets the MCP method, the tool, the company, the user and the request id from the door in `src/index.ts`, `stockroom.turned_away` when the door refuses the request (`batch`, `too large`, `call limit`, `missing scope`), and `error.type` when the MCP SDK answered a tool call by itself (`InvalidArguments`, `UnknownTool`, `InvalidOutput`). Spans hold the same kinds of values as log lines and nothing more; a span's failure holds its kind and code, never its message, which is why the server never calls `recordException`.

### Metrics, the audit log, and the background work

- **Metrics:** the Worker's own page in the dashboard counts requests, errors, CPU time and how long requests took. Nothing to set up.
- **The audit log:** who did what in a company, kept in Neon with the company's other rows (step 16). A company's admin reads it with `list_audit_log`. Its `request` column matches the logs and the traces.
- **Queues, the Workflow, Hyperdrive and Neon** have dashboards of their own: a queue's backlog and its dead-letter queue, each Workflow run and its steps, Hyperdrive's connections, and Neon's monitoring of the branch.

## Where to look

In the Cloudflare dashboard, open **Workers & Pages**, then **Observability**: the logs and traces of every Worker in the account, with the Query Builder. The Worker's own page has its metrics. To watch calls as they happen, run `npx wrangler tail learn-mcp-step-18 --format json` in the step folder while the problem is reproduced.

| What you hear | Look first | Then |
|---|---|---|
| "It said something went wrong" | Logs: `event = tool_call`, `outcome = failed`, `tenant = org:<their company>` | `kind` and `code` say what failed. Open the trace of that `request`: the span marked as an error says where |
| "It is slow" | Traces: the `mcp tool <name>` span of a slow call | Which span under it took the time: `postgres connect` (a cold connection), `postgres transaction` (how many statements), `workers ai embed`, or an automatic one |
| "It refused me" | Logs: `outcome = refused` or `limited`, and `call_limited` lines; the request span's `stockroom.turned_away` | `missing scope` means the app was given less access when the person connected it; those refusals also have a row in the audit log. The call limit, a batch and a body too large are only logged and traced. `kind = InvalidArguments` means the model sent arguments the tool's schema does not take, and `UnknownTool` a tool the server does not have |
| "The report never came" | `get_report_status`, then the Workflow's dashboard for the run | `report_done` and `report_not_started` lines; a run waiting for approval is not stuck |
| "My import is stuck" | `get_import_status`, then the queue's backlog and its dead-letter queue | The import consumer's lines for that import |
| "We stopped getting events" | The events queue and its dead-letter queue | The event queue's lines; whether the subscription ran out |
| A database error code | The `code` in the line | `57014`: a query took longer than the time limit. `08006` and other `08...`: the connection failed (Hyperdrive or Neon). `42501`: a permission refused, which here usually means row-level security did its job |
| Error 1102, or a 503 and no `tool_call` line | The request's invocation log, whose outcome says `exceededCpu` (or `exceededMemory`), and the Worker's CPU time metric | See "CPU time on the Free plan" below |

Useful queries in the Query Builder: `event = tool_call` grouped by `tool`, with the 95th percentile of `ms` (which tool is slow); `outcome = failed` grouped by `kind` (what fails most); `tenant = org:<id>` (everything one company did, when they report a problem).

## What it costs

From 1 December 2026, logs and traces share one allowance under Cloudflare Observability pricing. On the Free plan that is 0.5 GB a day, kept for seven days; when a day's allowance is used up, Cloudflare stops taking in new logs and traces until 00:00 UTC, and charges nothing ([Cloudflare Observability pricing](https://developers.cloudflare.com/observability/pricing/)). A bootcamp server stays far below it. A busy client's server would lower `head_sampling_rate` to trace a share of requests and keep logging every call.

## CPU time on the Free plan

The Free plan gives a request 10 ms of CPU time. Error 1102 (`exceededCpu`) means a request used more, and Cloudflare stopped it. Step 16's live checks saw this now and then: some calls answered 503.

What was measured, on a laptop in Node with the server's own handler, not on Cloudflare: listing the tools takes about 23 ms the first time and 3 ms after that, and most of the first time is the code being loaded and compiled for the first time. So the calls that go over are mostly the first ones a fresh copy of the Worker answers. Turning the tools' schemas into JSON Schema once per copy rather than once per request would save a few of those milliseconds; it has not been done. The Workers Paid plan raises the limit to 30 seconds of CPU time per request, and moving to it is the client's decision, never something to do on their behalf.
