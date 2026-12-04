# Observability: where to look when something breaks

A customer writes "it said something went wrong" or "it refused my order". This page says what Stockroom Inventory records about every call, where to find it, and what to check first for each kind of trouble. It is the same for staging (`learn-mcp-step-21-staging`) and production (`learn-mcp-step-21`): each Worker has its own logs and traces.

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

The MCP SDK answers some calls by itself, so the door in `src/index.ts` reads its answer and writes those lines (`src/unrun-calls.ts`):

- **Arguments the tool's input schema refuses** never reach the tool: a `tool_call` line with `outcome` `refused` and `kind` `InvalidArguments`. A model that keeps sending arguments a tool refuses is a sign that the tool's description or schema needs work, the same thing the evals look for.
- **A tool the server does not have**: a `tool_call` line with `tool` `unknown` (never the name that was sent) and `kind` `UnknownTool`.
- **An answer that breaks the tool's own output schema**: the tool wrote its line as `ok`, then the SDK replaced its answer with an error. The door adds a `tool_answer_refused` line, as an error: that one is the server's own fault.

Other lines, written the same way:

| Line | When |
|---|---|
| `skill_call` | a chat app listed the skills or read a skill's page |
| `event_call` | a chat app used the Events extension: the method (`events/list`, `events/poll` and the three this server answers "Unsupported"), the event's name when it is the server's own, and how it ended |
| `alert_email` | the server tried to mail a company's managers about a stock change that made a product low: the movement's number, how many alerts, `outcome` (`sent` or `failed`), to how many managers it went (`to`), how many the email service refused (`refused`), why it failed in the server's own words (`why`), and whether that was written on the alerts (`noted`). A line that is not `sent` and `noted` is a warning |
| `call_limited` | the door refused a call: the person's 120 units a minute were used |
| `stripe_event` | Stripe's webhook was called: the event's type and id, and how it ended (`bad-signature` among them) |
| `checkout_started`, `portal_opened` | a manager's browser was sent on to Stripe |
| `draft_expired` | a person's draft was dropped after its time |
| anything ending in `_failed` or `_not_...` | something had to be left undone: `request_failed`, `page_failed`, `mcp_handler_failed`, `audit_not_written`, `units_not_given_back`, `checkout_not_made`, `portal_not_opened` |

**Never in a line:** what a call was sent or what it answered, a product's, supplier's or person's name, an email address, a note, a figure, a token, a secret, or the text of an error (it can quote a row). A failure is written by its kind and its code only. `test/observability.test.ts` calls every tool and fails if any line written meanwhile holds the person's name, address or tokens, or the text the calls sent, or if a `tool_call` line has a field outside the table above. `test/secrets.test.ts` checks the same for secrets.

### Traces: where the time of one request went

Tracing is on for every request (`observability.traces` in `wrangler.jsonc`, `head_sampling_rate` 1). Cloudflare traces each request and, by itself, every `fetch`, D1 query, Durable Object call and rate-limit check. It cannot see the connection to Postgres, so the server opens spans of its own (`src/spans.ts`):

| Span | Opened in | What it says |
|---|---|---|
| `mcp tool <name>` | `src/tool-call.ts` | the tool, company, request id, whether it writes, how it ended; an error status when it failed |
| `postgres connect` | `src/for-tenant.ts` | what the connection is for; connecting through Hyperdrive is a TCP socket Cloudflare does not trace |
| `postgres transaction` | `src/for-tenant.ts` | the company, read or write, how many statements, and how it ended (`committed`, `rolled back`, `failed to start`) |

The request's own span gets the MCP method, the tool, the company and the request id from the door, `stockroom.turned_away` when the door refuses the request (`batch`, `too large`, `call limit`, `missing scope`), and `error.type` when the MCP SDK answered a tool call by itself. Spans hold the same kinds of values as log lines and nothing more. A span's failure holds its kind and code, never its message, which is why the server never calls `recordException`.

### Metrics and the audit log

- **Metrics:** the Worker's own page in the dashboard counts requests, errors, CPU time and how long requests took. Nothing to set up.
- **The audit log:** who did what in a company, kept in Neon with the company's other rows. A manager of the company reads it with `list_audit_log`. Its request id matches the logs and the traces.
- **Hyperdrive and Neon** have dashboards of their own: Hyperdrive's connections, and Neon's monitoring of the branch.

## Where to look

In the Cloudflare dashboard, open **Workers & Pages**, then **Observability**: the logs and traces of every Worker in the account, with the Query Builder. To watch calls as they happen, run `npx wrangler tail learn-mcp-step-21 --format json` (or `learn-mcp-step-21-staging`) while the problem is reproduced.

| What you hear | Look first | Then |
|---|---|---|
| "It said something went wrong" | Logs: `event = tool_call`, `outcome = failed`, `tenant = org:<their company>` | `kind` and `code` say what failed. Open the trace of that `request`: the span marked as an error says where |
| "It is slow" | Traces: the `mcp tool <name>` span of a slow call | Which span under it took the time: `postgres connect` (a cold connection, or Neon waking up) or `postgres transaction` (how many statements) |
| "It refused me" | Logs: `outcome = refused` or `limited`, and `call_limited` lines; the request span's `stockroom.turned_away` | `missing scope`: the app was given less access when the person connected it. `limit`: the 20 changes a minute, or the plan's units of the month. `kind = InvalidArguments`: the model sent arguments the tool's schema does not take |
| "My order is still waiting" | Not a fault: `get_purchase_order` says it waits for a manager | The company's approval limit, in `get_company_settings` |
| "The stock is wrong" | The company's own record: `list_stock_movements` for the product, and `list_audit_log` | Stock is the sum of the movements, so the movement that is wrong is in that list, with who recorded it |
| "I got no email about low stock" | The company's own record first: `list_stock_alerts` says of each alert what became of its email, and `get_company_settings` whether the emails are on. Then Logs: `event = alert_email`, `tenant = org:<their company>` | No alert at all: the product was low already, and only a product that becomes low records one. `off`: no manager turned the emails on. `limit`: the company had its 20 for the day. `failed`: `why` says it, in words: email is not set up on the server (`ALERT_EMAIL_FROM` is empty), the sender's domain is not onboarded, or, on the Free plan, the managers' addresses are not verified under **Email Service**, **Destination addresses**. `sent`, and still nothing: the email service's own Activity log in the Cloudflare dashboard, and the person's spam folder |
| "I paid and nothing changed" | Logs: `stripe_event` lines; Stripe's dashboard, **Developers**, **Webhooks**, the endpoint's deliveries | `bad-signature` means the webhook's secret on Cloudflare is not the endpoint's. The plan changes only when Stripe's event arrives |
| A database error code | The `code` in the line | `57014`: a query took longer than the time limit. `08006` and other `08...`: the connection failed (Hyperdrive or Neon). `42501`: a permission refused, which here usually means row-level security or the server user's rights did their job |
| Error 1102, or a 503 and no `tool_call` line | The request's invocation log, whose outcome says `exceededCpu`, and the Worker's CPU time metric | See "CPU time on the Free plan" below |

Useful queries in the Query Builder: `event = tool_call` grouped by `tool`, with the 95th percentile of `ms` (which tool is slow); `outcome = failed` grouped by `kind` (what fails most); `tenant = org:<id>` (everything one company did, when they report a problem).

## What it costs

Since 1 December 2026, logs and traces share one allowance under Cloudflare Observability pricing. On the Free plan that is 0.5 GB a day, kept for seven days; when a day's allowance is used up, Cloudflare stops taking in new logs and traces until 00:00 UTC, and charges nothing ([Cloudflare Observability pricing](https://developers.cloudflare.com/observability/pricing/)). A busy client's server would lower `head_sampling_rate` to trace a share of requests and keep logging every call.

## CPU time on the Free plan

The Free plan gives a request 10 ms of CPU time. Error 1102 (`exceededCpu`) means a request used more, and Cloudflare stopped it. On the sales server this product grew from, the calls that went over were mostly the first ones a fresh copy of the Worker answered, when the code is loaded and compiled. Cloudflare allows a Worker that runs over now and then, and stops one that runs over steadily ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)).

**Measured on staging, 2026-12-04,** from the log stream (`npx wrangler tail --env staging --format json`) during the last 3.4 minutes of the eval: 136 requests to `/mcp` used 32 ms of CPU time at the median, 68 ms at the 90th percentile and 148 ms at most. 132 of them used more than 10 ms, and Cloudflare stopped none. So on the Free plan this server runs on Cloudflare's allowance, and a busier hour could meet error 1102: the live checks try a call again after a 503 for that reason. The calls to the Durable Objects used less than 1 ms each.

**An outcome of `canceled` on `POST /mcp` is not a failure.** A chat app that follows the 2026-07-28 protocol keeps one request open to hear when the tool list changes (`subscriptions/listen`). The server holds it open, and when the conversation is over, Cloudflare records that request as `canceled`: in that sample 45 or 60 seconds after it began, with a few milliseconds of CPU time and no tool call. There was one for each conversation of the eval, 16 in all.

The Workers Paid plan raises the limit to 30 seconds, and it is part of the price in `NOTES.md`.
