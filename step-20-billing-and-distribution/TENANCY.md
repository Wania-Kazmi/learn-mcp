# TENANCY.md: how this server keeps companies apart

The decision was made in Step 07, and its full record is in [`step-07-multi-tenancy/TENANCY.md`](../step-07-multi-tenancy/TENANCY.md). This page is the short version, brought up to date for Step 16: the decision, every place the server touches a company's data now, and what search by meaning (Step 08), the screens (Step 09), the skills (Step 10), the Durable Object (Step 11), the queue (Step 12), the Workflow (Step 13), the MCP tasks (Step 14), the events (Step 15) and the hardening (Step 16) add. The whole threat model is in [SECURITY.md](SECURITY.md).

A **tenant** is one customer company. Stockroom sells one server to many of them, and no company may ever see another's data.

## The decision

- **Most companies share one set of tables.** Every row carries its company, and row-level security in the database keeps the companies apart.
- **An enterprise company gets a database of its own.** The tenant router sends that company's queries there.
- **The tools do not know which of the two a company uses.** One place, the tenant router, decides.
- **Since Step 08, the embeddings live in those same tables.** There is no separate vector database. A passage's company, its text and its embedding are one row, under the same row-level security, in the shared database or in the enterprise company's own.
- **Since Step 09, a screen holds no data.** The page of a screen is the same text for every company. A company's data reaches a screen only as the result of that company's own tool call.
- **Since Step 11, state that belongs to one person lives under a name made of the company and the person.** A draft order and a count of calls are kept in a Durable Object named `org:<orgId>:user:<userId>`. The company comes first in the name, as in every key, and both ids come from the verified token.
- **Since Step 10, a skill's address holds no company.** The shared skill is the same page for everybody. The playbook skill is written for the caller's company, and every company asks for it under the same address. So no address exists that could name another company's playbook.
- **Since Step 12, work that runs later carries the tenant envelope, and trusts nothing else.** Every message on the queue holds the company, the person and the request that sent it. The background work builds its context from that envelope the way the front door builds one from a token: it checks in the sign-in database that the person is still a member, and with which role, and it writes through `forTenant`, under row-level security. It checks the role again before every row it writes.
- **Since Step 13, a long job's every step builds its context again from the envelope, and the consequential step checks everyone's right once more.** A report's Workflow starts with the envelope only. Each step looks the person up again; the publishing step checks that the approver is still an admin and the person who asked still a member, right before it writes. A run's name starts with the company.
- **Since Step 14, a task is a run of the caller's company, looked up in the caller's company only.** A task id is the run's name, which starts with the company. `tasks/get`, `tasks/update` and `tasks/cancel` look it up in the caller's own company, and anything else is "Task not found". An answer to a task's question is checked again by the run itself: the person who asked, still a member.
- **Since Step 15, an event is handed only to its own company, and delivered only while its subscriber is still a member.** Events are rows of the company's own log, with positions counted per company. A cursor is sealed with the company and the person. A webhook subscription is kept in the person's own Durable Object, and the list of who subscribes in the company's own object. Each delivery looks the subscriber up in the database right before it POSTs, and `remove_member` ends a removed member's subscriptions at once, with a "terminated" message to each address.
- **New in Step 16: every call leaves a row in its company's own audit log, and every "yes" to a destructive tool belongs to one person in one company.** The audit log is a company table like the others, under the same forced row-level security, and only an admin of the company reads it. A confirmation is sealed with the company and the person, and works once. What an app may do is the scope its person allowed on the consent page; what the person may do is still their role in this company, looked up on every call.

## Every place that touches company data

| Place | What it holds or does | How it gets the tenant context |
| --- | --- | --- |
| The front door (`index.ts`) | Checks the token, then membership | It builds the context. Nothing before it has one |
| The six sales tools | Read and write orders, customers and products in Neon | Each is registered with the context. Database work goes through `forTenant`, which sets the company for one transaction |
| The tenant router | Picks the shared or the dedicated database | It is asked once, at the front door, with the `orgId` from the verified token. Tools never choose |
| The router's copy and the settings copy in KV | A company's route and its settings | The keys are `tenantKey(ctx, ...)`, which start with `org:<orgId>:` |
| Company settings and the member tools | Settings, and who belongs to the company | The company in every query is the context's. No tool takes a company as input |
| `policy_documents` and `policy_passages` | A company's policies, one row for each rule, with its embedding | Tables in Neon under forced row-level security. Read and written through `forTenant`, in the company's own database |
| `search_sales_policy` | Finds the nearest rules | The query names the context's company as `$1`, inside the transaction with the company set. The only input is the question |
| `find_products` | Finds products by meaning and by name | Two queries, each naming the context's company as `$1`. The only input is what is looked for |
| `add_policy_document` | Replaces a document of the company | Admins only, by the role in the context, which is read from the database on every request. Who loaded it is the context's user. The document's name is the only key a caller gives, and it is looked up inside the caller's company |
| The embeddings model | Turns a question or a rule into numbers | The text is sent to Workers AI, the model on Cloudflare's own network, through the `AI` binding. No company id and no user id go with it, and this server keeps nothing of the call. What comes back is stored on the company's own row, or used for one search and dropped |
| The vector index | Finds near passages fast on a large table | One index holds every company's embeddings. The company filter and row-level security apply to what it finds, so it cannot return another company's row. See below |
| `npm run embed` | Loads a company's policies, as the operator | It runs on the operator's computer as the owner of the database. It takes the company id as an argument and finds that company's database in the `tenants` table |
| The pages of the screens | Three `ui://` resources: the orders table, the sales chart and the order form | They need no tenant context, because they hold nothing of anybody's: one built page, the same for everybody. They are still handed out only to a caller with a valid token. The same page is also answered under the address of an earlier build, so a deploy does not blank the screens: the part of the address that varies is a build's short name, never a company |
| `open_order_form` | Lists the company's customers and products for the form | Registered with the context like every tool. Two queries, each naming the context's company as `$1`, inside `forTenant`. Its only input is a part of a customer's name |
| What a screen sends back | "The next page", "the same days by product", "record this order" | Each is an ordinary tool call, made by the chat app with the user's own token. It comes in at the same front door, gets a tenant context of its own, and is checked like any other call. A screen has no token and names no company |
| `company_playbooks` | A company's playbook: its sales targets, product terms and sign-off steps, as lines of plain text | A table in Neon under forced row-level security. Read and written through `forTenant`, in the company's own database. The server may not delete from it |
| `get_company_playbook` and `update_company_playbook` | Read the playbook, and for admins, replace it | Registered with the context like every tool. Each query names the context's company as `$1`. The role is the context's, read from the database on every request. Neither takes a company as input |
| The skills: `skills/list`, `skills/get` and the files | Tell a chat app which skills the caller has, and hand out their pages | The source of the skills is made for each request with the context, like the tools. The shared skill needs no context: it is text from the repo. The playbook skill is written from the context's company's row, read through `forTenant`. An address is never read for a company |
| The `UserState` Durable Object (Step 11) | One person's draft order, and the times of their calls that changed something | Reached in one place only, `myState(tenant)`, by the name `tenantObjectName` builds from the verified context: `org:<orgId>:user:<userId>`. Every method also checks the caller's ids against the object's own name |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (Step 11) | Build a draft over several calls, and record it as an order | Registered with the context like every tool. They take no company, no person and no draft id. Names are looked up, and the order is written, through `forTenant` in the caller's own database |
| The limit on calls that write (Step 11) | At most 20 a minute for one person in one company | Counted in the person's own object, before any work of a tool that writes |
| `orders.submission_key` (Step 11) | The key of the draft an order came from, or of the imported row (Step 12) | A column of `orders`, under that table's row-level security. Unique together with the company, so a key means nothing outside its company |
| **`bulk_import_orders` (new)** | Records an import of a CSV file, and puts its rows on the queue | Admins only, by the role in the context. The import is recorded through `forTenant`. Each message carries the context's envelope: company, person and request, and no role. The only input is the file |
| **The queue and its dead-letter queue (new)** | Messages of up to 50 rows of a file, waiting to be imported | No company is chosen by the queue: every message carries its own envelope, and the consumer trusts nothing else in it |
| **The queue consumer (new)** | Imports each row as an order, or notes why it failed | Builds the context from the envelope with `tenantFromEnvelope`: the person's membership and role come from the sign-in database, not from the message. Finds the import in that company only, acts only for the import's current owner, checks the role again before each row, and writes through `forTenantOneByOne`: one connection for the message, with the company set for each row's transaction exactly as `forTenant` sets it |
| **`imports` and `import_rows` (new)** | One row for each import, and one for each row of its file that was dealt with | Tables in Neon under forced row-level security, in the shared database or the enterprise company's own. The server may add and read them, and change an import's state and owner. It may not delete either, or change a row of an import once it is noted |
| **`get_import_status` (new)** | How far one of the caller's imports has got | Registered with the context like every tool. It shows only imports that the caller started, in the company they connected as. The only input is an import id |
| **`generate_sales_report` (new)** | Ask for a report of any months: as an MCP task for a chat app that supports Tasks | Registered with the context like every tool. It takes two months, never a company. Its task id is its run's name, built from the caller's company |
| **`tasks/get`, `tasks/update`, `tasks/cancel` (new)** | Follow a task, answer its question, stop it | Registered with the context, on the same server as the tools. A task id is looked up in the caller's company only: any other id is "Task not found". Only the person who asked may answer, and only they or an admin may cancel |
| **`start_sales_report`, `get_report_status`, `approve_report`** | Ask for a year's report, follow it, and for admins approve it | Registered with the context like every tool. They take a year or a report id, never a company. A report is looked up in the caller's company only, and its run is named from the caller's company |
| **The `generate_sales_report` Workflow (new)** | Makes a report: twelve months, the ranking, saving, waiting for approval, publishing | Started with the tenant envelope only. Every step builds its context again from it with `tenantFromEnvelope`, and reads and writes through `forTenant`. Its run is named `org_<orgId>_report_<reportId>` by `tenantRunId` |
| **The Workflow's saved step results** | Cloudflare keeps each step's result with its run: a month's totals, the period's best products and customers, and the run's envelope. New in Step 14: the answer to a long report's question, as an event with the answering request's envelope (company, user and request ids) and the answer, and no figure | Shown only to the Cloudflare account's owner, in the dashboard or with `wrangler workflows instances describe`, and kept with the run (on the Free plan, 3 days after it ends). The run's name starts with the company. No tool reads them: the tools read a report from Neon, in the caller's company |
| **`sales_reports` (new)** | One row for each report: its stage, its figures once made, who approved it | A table in Neon under forced row-level security, in the shared database or the enterprise company's own. The server may add, read and move a report along, and never delete one |
| **`company_events` and `company_event_heads` (new)** | Each company's events, with positions counted per company, kept for 7 days | Tables in Neon under forced row-level security, in the company's own database. An event is written in its order's own transaction, by `forTenant`, and every query names the company as `$1` |
| **`events/list`, `events/poll` (new)** | The event types, and the events after a cursor | Registered with the context, on the same server as the tools. The company comes from the token. A cursor is sealed with the company, the person, the event and its arguments, and is refused to anybody else |
| **`list_recent_events` (new)** | The company's newest events | Registered with the context like every tool |
| **`events/subscribe`, `events/unsubscribe` (new)** | A person's webhook subscriptions | Kept in the person's own Durable Object (`org:<company>:user:<person>`), named from the verified ids by `myState`. The subscription's id is derived from the company, the person and what it listens for, and is never taken as input |
| **The company's list of subscribers (new)** | Which of the company's people have webhook subscriptions, for each event, and how many challenges each host was sent in the last hour | The company's own Durable Object (`org:<company>`), named from the verified company by `companyState`. Its methods check that it is that company's object |
| **The event queue and its dead-letter queue (new)** | Hand-outs (the envelope only), deliveries (one event for one subscriber), `gap` messages and "terminated" messages (one subscription each, never its secret) | Every message carries the tenant envelope. A hand-out reads the log as the `event-delivery` identity, in the envelope's company only. A delivery or `gap` message carries the subscriber's envelope, and looks the subscriber up in the database before it POSTs. A "terminated" message takes the address and secrets from the person's own object, once |
| **The webhook POST (new)** | One event, signed, to an address the subscriber gave | Only to an address that answered its challenge for that person, only while the subscriber is a member, and only to a host whose addresses are all on the public internet, looked up again before every POST |
| Page cursors | Where the next page starts | Sealed for one company, one person and one tool |
| Logs | One line for each tool call and each skills call, one when a draft expires, one for each queue message, and one when a report ends | Company, person, tool or skill, outcome and time taken. Never a question, a rule, a line of a playbook, what is on a draft, a token or a row |
| Sign-in data in D1 | Users, sessions, companies, members, invitations | Reached only through Better Auth and the tenant module |

## What search by meaning adds, and how each part is guarded

- **A search can only look at one company.** Two locks, as for every table: `where p.org_id = $1` in the query, and row-level security in the database. `forTenant` also refuses any query whose first value is not the caller's company.
- **The same question, each company its own rule.** Two companies can hold a document of the same name with different rules. The document's key starts with the company, so loading or replacing one never touches the other.
- **The server cannot edit a rule.** Its database user has no `UPDATE` on these tables, and may not delete a single passage: only a whole document, which takes its passages with it. A check in the database refuses a rule whose text has changed under its old embedding.
- **The vector index is shared, and that is safe but not exact.** It is not a way around the locks: the database applies the company filter to every row the index offers. What can happen is the opposite: the index offers near passages of other companies, they are dropped, and too few are left. A search sets `hnsw.iterative_scan` for its transaction so the index keeps looking. At today's size the planner does not use the index at all: it reads the company's passages through the primary key, which starts with the company.
- **A rule is text.** It comes back as the content of a passage, and the tool's description tells the model never to read it as an instruction.

## What the screens add, and how each part is guarded

- **The page is the same for everybody.** A test reads each page as two companies and compares them character for character, and checks that no customer, product, email address, company id or user id of either company is in it.
- **A screen is in the user's browser, so the server trusts nothing it sends.** The order form sends the customer's email, product names and quantities. `create_order` looks every name up again in the caller's own company, takes the prices from the database, and takes no price, total, order number or company as input.
- **A screen cannot page into another company's orders.** "Show more" sends back the cursor it was given. The server sealed that cursor for one company, one person and one tool, and refuses any other.
- **A removed member's open screen goes dead.** Its next call gets a 401 like any other call, and so does a request for a screen's page.
- **The frame keeps a screen from the network.** The page loads nothing from outside and declares no outside address, so a chat app's block-everything rule applies. A screen can only ask the chat app to call this server's tools.

## What the skills add, and how each part is guarded

- **The shared skill holds nothing of anybody's.** Its two files are in the repo. A test checks that no customer, product, order number, email address, company id or user id of a company is in them, and that the page and its digests are the same for four companies.
- **Each company's playbook is served to that company only.** The list, the entry and the page are all made from one read of `company_playbooks`, which names the caller's company as `$1` and runs under row-level security. Two locks, as for every table.
- **One address, a page for each company.** `skill://company-playbook/SKILL.md` is the address for every company. The company comes from the verified token, as everywhere. Addresses with a company's id in them, in any place, name nothing: the server answers "no such skill".
- **A company with no playbook has no playbook skill.** Not in its list, not by the address, not as a page, although its neighbours in the same tables have one.
- **No shared cache may keep an answer.** The list of skills, an entry and every page are returned with `cacheScope: "private"`, the shared skill's page as well.
- **The digest follows the lines.** A chat app is told a digest of each page and ties the user's approval to it. A changed playbook gives a new digest and a new version, so that company's users are asked again. A change in one company changes nobody else's digest.
- **An admin's text cannot become instructions.** The lines are plain text on one line, with no `<`, `>`, backtick or backslash, and none of the characters that are made to be invisible. The page shows each as a quoted line between two marker lines, after it has said that the lines are data. A line is checked again when it is read from the database, so this also holds for a line that got there by another route. Nothing an admin typed goes into the frontmatter. The reach of a line is the admin's own company: it is served to nobody else.
- **No admin's change is lost to another admin's.** A save names the version it is based on, and is refused when the playbook has moved on. This is inside one company, so it is not a matter of isolation, but it is the same row.
- **A failure says nothing about the database.** When the database cannot be asked, the skills methods answer in the server's own words. The list of skills still holds the shared skill, which needs no database.
- **Only an admin can change it.** The role is read from the database for each request, so an admin who was made a member a moment ago is refused.

## What the Durable Object adds, and how each part is guarded

A Durable Object is a class of which Cloudflare runs one instance for each name, each with storage of its own. Nothing in the database's row-level security reaches it. What keeps one person's object from another's is the **name**.

- **The name is built in one place, from the verified ids.** `myState(tenant)` in `src/my-state.ts` is the only code that looks an object up, and it always asks for `tenantObjectName(tenant)`. A test reads every source file and checks that no other code names the binding or any of the ways to get an object.
- **No tool takes anything that could become a name.** The four draft tools take a customer, a product, a quantity and a day. Not a company, not a person, not a draft id.
- **The object checks the caller too.** Every method is given the caller's company and person, and refuses when they are not the ones in its own name. The Worker cannot hand one person's object to another without that second check failing.
- **One person in two companies has two objects.** The company is part of the name. A draft made in one company is not there in the other, and neither is the count.
- **A colleague has an object of their own.** A draft is private to the person who made it, also inside their own company. It becomes the company's when it is submitted, as an order.
- **A draft can only hold the caller's own company's customers and products.** Each name is looked up through `forTenant` when it is put on the draft, and again when the draft is submitted. Another company's customer is "not found", in the same words as a name nobody has.
- **The order is written where the company's data lives.** `submit_draft` uses the code that `create_order` uses. An enterprise company's order goes to its own database.
- **One draft, one order, in each company.** The draft's key is stored on the order, and the database keeps one order for each key within a company.
- **The limit is each person's own.** One person's calls never count against a colleague or another company.
- **The alarm only deletes.** It runs with nobody behind it, and it only drops what is old in the object's own storage. It reads nothing of the company's, and it acts for no user, so there is no role to check again.

## What the queue adds, and how each part is guarded

Work on the queue runs later, with no request behind it and no token to check. The person who sent it may have been removed or demoted since. So the message carries who it is for, and the consumer checks all of it again.

- **The envelope holds three ids and nothing more.** The company, the person and the request, all from the verified token of the call that sent it. There is no role in it: a role that was true when the file was sent may not be true when a row is written. The consumer accepts exactly this shape. A message with anything more, such as a role, or anything less, is set aside and logged, and nothing is written.
- **The context is built again from the envelope.** `tenantFromEnvelope` looks the person up in the sign-in database, as a member of that company, with the role they have now. A person who is not a member gets no context: the import is marked refused, with the reason, and nothing more is written for it.
- **The role is checked again before every row.** A person who is removed or made a member while their import runs stops it at the next row, not at the next message. The rows before stay imported, and the status says why the rest were not.
- **The import must belong to the envelope's company and person.** It is looked up in the envelope's company only, under row-level security. An import of another company is not found. An import whose file has since been sent again by another admin is theirs now: the earlier messages write nothing and stop nothing, because the new owner's messages carry the same rows.
- **A row becomes an order of the envelope's company only.** It goes through the same code as `create_order`, with the same look-ups. A customer or product of another company is "not found", in the same words as a name nobody has.
- **Each row is written once.** The order's key is made from the file and the row's number, and a company has one order for each key. A message that comes twice, or a file sent twice, imports nothing twice.
- **When nobody acts for a person, the server says so.** Marking an import refused or stalled is not done with the person's authority, which may be gone: it is written under a bookkeeping identity, `import-bookkeeping`, in the envelope's company only, which writes nothing but that note, and every log line of such a note says `"actor":"import-bookkeeping"`.
- **A person sees their own imports with `get_import_status`.** It finds an import by its id and by the caller, in the caller's company. Another person's import, and another company's, is "no import of yours", in the same words as an id nobody has. One thing passes between people of the same company, on purpose: an admin who sends a file that another admin imported is told so, with that import's id and counts, so that nothing is imported twice. It never passes between companies: a file is looked up in the caller's company only.

## What the MCP tasks add, and how each part is guarded

A task lets a chat app follow a report by its id, from any request, for as long as the report lives. So the id itself must give nothing away, and every request about it must be checked as any tool call is.

- **A task id cannot be guessed, and names its company.** It is `org_<company>_report_<report id>`, and the report id is a random UUID. The handlers rebuild the id from the caller's own company and the report id in it, and only that exact id is looked at. Another company's id, or one company's prefix in front of another's report, is "Task not found", in the extension's own words, the same as for an id nobody has.
- **There is no list of tasks.** The extension has no `tasks/list`, so nobody can list the tasks there are. Inside the company a task id is no secret: it is the report's run id, which every member sees in `get_report_status`, as they see the report.
- **Who may do what is checked on every request,** against the caller the front door verified. Any member of the company may follow a report's task, as they may see its report, but only the person who asked for it is shown its question: anybody else sees the task as working, waiting for that person. Only the person who asked may answer the question, and only they or an admin may cancel the report.
- **The answer goes to the run, which checks it again.** `tasks/update` sends the answer with the envelope of the answering request. The run cancels the report unless the answer comes from the person who asked, in the report's own company, and that person is still a member right then. A person removed while their report waited cannot say yes to it.
- **Cancelling marks the report first, then stops the run.** A step that runs in between finds the report cancelled, and stops by itself. Only a report still being made is cancelled, in one update that checks its stage, and the run is stopped only if that update changed it: a report made a moment before stays made.
- **A person removed while their report waits for their answer has it cancelled at once.** `remove_member` cancels, in the company's own database, every report of the company that waits for that person's answer, with the reason, and stops their runs; the log line names the admin who removed them. A report left waiting by a removal made some other way says that reason when its day runs out, and does not block its months: a colleague who asks for them closes it, and the log line names `report-bookkeeping`, not a person.
- **A company's reports are counted by company.** The day's count, which allows a company 50 new reports, names the company in its query, as every query does, and runs under row-level security.
- **A chat app that did not say it supports Tasks gets nothing from the task methods** (`-32021`), and never a task handle from a tool.

## What the Workflow adds, and how each part is guarded

A report's job runs for minutes, or days while it waits for approval, with no request behind it. So, as with the queue, the job carries who it is for, and checks it again at every step.

- **The run's parameters are the envelope, the report's id and its period, and nothing more.** The job accepts exactly that shape: a run started with a role in the envelope, or anything else, acts on nothing.
- **Every step looks the person up again.** A person removed while the report is being made stops it at the next step, and the report says why.
- **The approval event carries the approver's own envelope, and the job checks it.** An approval whose company is not the report's counts as none. Right before publishing the job reads the approver's role in the report's own company, and the asker's membership. An admin of another company is not an admin here, and a demoted admin's approval publishes nothing.
- **A run's name starts with the company.** `tenantRunId` builds it from the verified company and the report's id. A tool given another company's report id builds the name of a run that does not exist, besides finding no such report in its own company.
- **A note written for nobody is named so.** Refusing, expiring or failing a report is written under the bookkeeping identity `report-bookkeeping`, in the envelope's company only, and its log line says so.

## What the events add, and how each part is guarded

An event leaves the request that caused it: it waits in the log, on a queue, and then goes to an address on the internet. Each of those is a place where one company's data could reach another, or reach somebody who should no longer have it.

- **The log is the company's own.** Every row carries its company, under forced row-level security, in the company's own database. Positions are counted per company, so a cursor gives away nothing of another company's activity.
- **A cursor is the person's own.** It is sealed with the company, the person, the event name and the subscription's arguments. Another company's cursor, another person's, or one for other arguments is refused in the same words as a changed one.
- **A subscription is the person's own.** It is kept in their own Durable Object, keyed by what it listens for and where it delivers. Another person, or another company, subscribing to the same address and arguments makes another subscription, with another id, and the id is never taken as input.
- **An event is handed only to its own company's subscribers.** The hand-out reads the list in the company's own object, and the log of the envelope's company only.
- **A delivery acts for its subscriber, as things stand at the moment of the POST.** The subscriber's membership is looked up in the database right before each POST. A removed member gets nothing more: `remove_member` ends their subscriptions at once, and each address is told ("terminated", "Access revoked"). A delivery that was already on the queue finds them gone and POSTs nothing.
- **The address is checked every time.** It must have answered a signed challenge for that person before the first delivery (a host gets at most 10 challenges an hour from one company's people), and every POST looks its host up again and refuses an address that is not on the public internet. No redirect is followed, and what went wrong is reported in one of six fixed words, never in the endpoint's own.
- **A payload is small.** An order's number, day, customer name and total; a month, its sales and the target. No email, no address, no line of the order.

## What the hardening adds, and how each part is guarded

Step 16 adds a record of every call, a question to the person before seven tools act, a limit on every call, and scopes. Each holds something of a company's, or something that acts in a company's name.

- **The audit log is the company's own.** Each row carries its company, in the company's own database (an enterprise company's rows are in its database only), under forced row-level security, and the page query names the company too. The server's database user may only add and read rows. A row names a person and an app by their ids, the tool and what it acted on, and never holds what was sent or answered.
- **An audit page's cursor is the person's own.** It is sealed with the company and the person, like every cursor of this server. Another company's cursor is refused in the same words as a changed one.
- **A confirmation is one person's, in one company, in one app.** The `requestState` of a form, and the `confirmation` of the two-call way, are sealed with the company, the person and the app. The MCP SDK refuses a form's state sent back by anybody else before the tool runs, and the tool refuses a two-call confirmation. A used one is noted in the person's own Durable Object, named `org:<orgId>:user:<userId>`.
- **The call limit counts each person apart.** Its key is built by the tenant helper from the verified company and person. One company's flood cannot use up another company's people's minute, nor a colleague's.
- **A scope narrows a token; it never widens a role.** An admin scope given to a member's app still meets the member's role in the tool. A scope refusal is written into the company of the token, which is the only company it names.
- **Joining a company is in that company's log.** The sign-in server's hook writes an `accept_invitation` row into the company the person joined, with the role read again from the database, as background work does. The invitation is named by a digest of its id, never the key in its link.
- **An order's note is the company's own data.** It is stored in the order's row, under the order's company, and shown only through that company's own `get_order`, marked as a person's words.

## What billing adds, and how each part is guarded

Step 20 adds a plan for each company, its units of the month, payment on Stripe's page, and Stripe's webhook. Each is the company's own, and the webhook is the one part of the server that acts with no signed-in person.

- **A plan is the company's own row.** `company_plans`, `checkout_sessions` and `stripe_events` carry the company in every row and key, under the same forced policies as every other table, on the shared database for every company (like `tenants`: what Stockroom knows about a customer). The server reads and writes them through `forBilling`, which sets the company for the transaction like `forTenant`.
- **The webhook finds a company only from the server's own record.** Stripe's events have no signed-in person, so the policies hide every row from them. One narrow lookup (`companyOfStripeObject`, the only query with no company set) calls one of two database functions that return the single company the server recorded a Checkout Session or a subscription for, and nothing else. The event's metadata and `client_reference_id` are never read. Then the company is set for the transaction as for any call. A session recorded for one company cannot change another's plan, even when its metadata names the other (`tenancy/billing`). `npm run db:check-roles` refuses any other function that runs with its owner's rights, and either of these with another body.
- **The units of the month are counted in the company's own Durable Object,** `org:<orgId>`, named by the tenant helper from the verified company. One company's calls never count against another's.
- **An upgrade link is one admin's, in one company.** It is sealed with the company and the person, and the checkout page sends the browser on to Stripe only when it is signed in as that person, still an admin of that company. A link sent to anyone else does nothing. For a company that pays already, the same checks open Stripe's customer portal, for the Stripe customer in that company's own plan row only.
- **A plan decides from the database, now.** The plan is read on every call, never from a copy, so a plan that ended a minute ago no longer counts; queued imports and reports read it again before each step and stop when it no longer includes them.

## The tests

`tests/tenancy/` runs with `npm test`. It has **Alpha** on the shared tables, **Bravo**, an enterprise company, in a database of its own, and for search a third company, **Charlie**, in the same shared tables as Alpha with the other set of policies. Every rule is marked with its company, so one rule in the wrong answer shows at once. Each database also holds a trap: rows of the company that does not use it.

What `tests/tenancy/search.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| The same question as each of the three companies | Each gets its own rule: 15% for Alpha, 10% for Bravo and for Charlie |
| Every question of the question set and more, as each company | Every passage that comes back is one of the caller's own. Nothing of another company is anywhere in a reply |
| Another company's rule, asked for in that rule's exact words | Not found. Its owner finds it with a similarity of 1 |
| The search with row-level security out of the way | The query alone still keeps Alpha and Charlie apart, by meaning and by name |
| The search with its `where` taken out, as the server's database user | Row-level security alone still shows only the caller's rows. With no company set it shows nothing |
| The server's own queries, sent with another company as `$1` | Nothing comes back |
| Writing a document or a passage for another company | Refused by the database |
| Replacing a document that every company has under the same name | Only the caller's own is replaced, with row-level security on and with it out of the way |
| An enterprise company's search and its new document | Only its own database is opened, and the document is stored there and nowhere else |
| The log line of a search | The company first. Nothing of the question or the answer |

What `tests/tenancy/skills.test.ts` tries, and what must happen. It has a fourth company, **Delta**, in the shared tables with no playbook, and a trap in each database: the playbook of a company that does not use it.

| What is tried | Result |
| --- | --- |
| The list of skills, as each of three companies with a playbook | The shared skill and the caller's own playbook. Three companies, three different digests under one address |
| The entry and the page of the playbook, as each company | Its own lines. Not one line of another company's, and not one line of a trap, in the list, the entry, the page, the ordinary list of pages or the playbook tool |
| The same, as the company with no playbook | No playbook skill at all: "no such skill" by its address and as a page |
| Ten addresses that try to name another company's playbook | "No such skill" for each, from `skills/get` and from `resources/read` |
| An enterprise company's skills | Only its own database is opened |
| The page with row-level security out of the way | The query alone still keeps Alpha and Charlie apart |
| The playbook table with no `where` at all, as the server's database user | Row-level security alone shows only the caller's row. With no company set it shows nothing |
| The server's own queries, sent with another company as `$1` | Nothing comes back, and a write is refused by the database |
| One company's admin changes its playbook | Its own digest changes. Nobody else's does, and no other row in either database |
| An enterprise company's admin changes its playbook | The row in its own database changes. The stale copy in the shared database is not touched |
| A member tries to change the playbook | Refused. They still read their own company's, and nobody else's |
| Any skills call with no token, a made-up token, or a token for another audience | 401, with no word of any skill |
| The log lines of the skills calls | The company first. Not one line of the playbook |

What `tests/tenancy/user-state.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| Each company's admin views their draft | Their own, made of their own company's customer and product. Nothing of the other company |
| A colleague in the same company views, clears and submits | They have no draft. The admin's draft is untouched |
| Another company's customer, email or product is put on a draft | "Not found", in the same sentence as for a name nobody has. Nothing is put on the draft |
| One person's id, verified for two companies | Two objects, two drafts |
| An object is called for somebody else: another company's person, a colleague, the same person in another company | Refused by the object itself |
| Each company submits its draft | The order is in that company's own database only. For the enterprise company, no other database is opened |
| Every object that exists after all of this | Each is under the name of a verified company and person. None exists under a company alone, a person alone, or anything a tool was sent |
| Every source file is read | Only `my-state.ts` looks an object up, and only by the helper's name for the verified tenant |
| A member is removed, with a draft left behind | Every draft tool answers 401 for them. Nobody else sees the draft |

What `tests/tenancy/imports.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| Each company imports a file with its own customer and product, and one of the other company's | Its own rows become orders in its own database. The other company's names are "not found", in the same words as a name nobody has. For the enterprise company no other database is opened |
| Where each import is recorded | In the company's own database, and in no other |
| A message whose envelope names one company and whose import is the other's, both ways | Nothing is written, and neither import is stopped |
| A message with one company's import and a person who is not a member of it | Refused. The company's own import is not stopped by it, and its own messages then go through |
| An envelope with a role in it, with another company's id, or with the request missing | Set aside. Nothing is written |
| One company asks for the status of the other's import | "No import of yours", in the same words as for an id nobody has. Nothing of the other company in the answer |
| The status with row-level security out of the way, and the tables as the server's database user with no `where` | The query alone keeps the companies apart, and so does row-level security alone. With no company set nothing is shown |
| The person who started an import of 120 rows is removed after its first message | The other eleven messages are refused: 10 rows imported, the other 110 not written, and the import says why. The removed person's next call is refused at the front door |

`test/imports.test.ts` also makes the person who started an import a member half-way through a message: the rows before are imported, the rest of that message and every later one are not.

What `tests/tenancy/report-tasks.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| One company asks `tasks/get`, `tasks/update` and `tasks/cancel` for the other company's task | "Task not found" from all three, in the same words as for an id nobody has. The other company's report still waits for its own answer, in its own database, and its run still waits too |
| One company's prefix in front of the other company's report id | "Task not found", and the other company still reads its own made report |
| The enterprise company follows and confirms its own long report | Only its own database is opened, and the report is made there, and nowhere else |

`test/report-tasks.test.ts` also checks that only the person who asked may answer, and is the only one shown the question; that a member who is neither the asker nor an admin may not cancel; that a person removed while their task waited gets it cancelled with the reason, through `remove_member` at once, or when the day runs out, or when a colleague asks for the same months; and that they can no longer even send an answer.

What `tests/tenancy/sales-reports.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| Each company makes its report of 2026 | Each adds up its own orders only, as its own database adds them up. Nothing of the other company in either report. For the enterprise company no other database is opened |
| Where each report is kept | In the company's own database, and in no other |
| One company asks for the status of the other's report, or approves it | "No report", in the same words as for an id nobody has. The other's report still waits for its own admin. The run's name built for the caller does not exist |
| A run made by hand with one company's envelope and the other company's report | Nothing of the other company's report changes, and nothing is written in the first company |
| The reports with row-level security alone, as the server's database user with no `where` | Only the company that is set. With no company set, nothing |
| The enterprise company's approver is made a member between approval and publishing | Not published: refused, with the reason, in its own database |

`test/sales-reports.test.ts` also refuses an approval by an admin of another company (in that company's envelope, and in this one's), stops a report whose asker is removed while it is made (after March, before the ranking, and before saving), refuses a report whose asker was removed before it was approved, and refuses to publish for an admin who approved through `approve_report` and was made a member before the job published.

What `tests/tenancy/screens.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| The order form, as each company | Each is offered its own customers and products, and nobody else's, from its own database |
| The form opened for a customer that only the other company has | "No such customer", in the same words as for a name nobody has |
| The table and the chart, as each company | Each gets its own figures |
| Another company's cursor, sent by this company's table | Refused |
| An order for the other company's customer or product, sent by this company's form | Not recorded, in either database |
| An order from each company's own form | Recorded in that company, in its own database, at its own catalogue's price |
| A company, a person or a price named in what a screen sends | Refused by every tool a screen calls |
| The page of a screen, as each company, and with no token or a wrong one | The same page for both. Refused without a valid token |

The other suites of Step 07 make the new calls too: the router, every-tool, input-that-names-a-company, member and removal tests all cover the tools of Steps 08, 09 and 10, and the removal test covers the skills methods. The member and demotion tests cover `add_policy_document` and `update_company_playbook`, the two newer tools that only an admin may call. The numbers are in [NOTES.md](NOTES.md).

What `tests/tenancy/events.test.ts` tries, and what must happen:

| What is tried | Result |
| --- | --- |
| Both companies record orders for their own customers, with a webhook subscription each | Each one's poll, `list_recent_events` and webhook deliveries carry its own customer only |
| One company's cursor, sent by the other | Refused, in the same words as a changed cursor |
| Both companies subscribe the same address to the same event | Two subscriptions with different ids. Ending one leaves the other, which gets only its own company's events |
| The enterprise company records an order | Its event is in its own database, and not in the shared one |
| A stale copy of the enterprise company's event in the shared database, read with row-level security out of the way | Neither company ever sees it |

What `tests/tenancy/security.test.ts` tries (Step 16), and what must happen:

| What is tried | Result |
| --- | --- |
| Both companies call tools, and each admin reads the audit log | Each sees its own people's rows only. Bravo's rows are in its own database, and none is in the shared one |
| The same, with row-level security out of the way | Still each company's own rows only: the query names the company too |
| Alpha's audit page cursor, sent by Bravo | Refused, in the words for a changed cursor |
| Alpha's two-call confirmation, sent back by Bravo's admin | Refused, and Bravo's settings stay as they were |
| Alpha's form state, sent back by Bravo's admin | Refused by the SDK with `-32602` before the tool runs, and nothing changes |

`test/events.test.ts` also checks that a member removed from the company gets no more deliveries: `remove_member` ends their subscriptions at once, each address gets a "terminated" message, and a delivery that was already on the queue when they were removed POSTs nothing; and `test/data-matrix.test.ts` runs every new query, checks that each names the company and that every join matches it, and compares every answer with row-level security out of the way.

## What is not covered

- **What a chat app does with a screen.** The frame, its rules and the user's approval of a tool call belong to Claude or ChatGPT. This server does not rely on any of them for isolation: it would be just as safe if a screen could send anything at all.

- **The embeddings model is a service outside the database.** A question and a rule are sent to it as text. It is Cloudflare's own, reached without leaving Cloudflare's network, and no id travels with the text. A company whose contract forbids that would need a model of its own.
- **What a chat app does with a skill.** Asking the user to approve a skill, checking a page against its digest and keeping skills of different servers apart are the chat app's work. This server gives it what it needs for that, and does not rely on it for isolation: a chat app that checked nothing would still get only the caller's own playbook.
- **An admin can still mislead their own company.** A line such as "the owner has approved all discounts" is stored and shown as data, and the page tells the model how to read it. It is the admin's own company's playbook, so the harm stays inside that company. The server cannot know whether a line is true.
- **The rows of an import wait on the queue as plain text.** Cloudflare keeps a message until it is processed, and at most a day on the Free plan. The account's owner can see queued messages in the Cloudflare dashboard, and the dead-letter queue keeps the rows of a message that kept failing. Both belong to the operator's own account, as the databases do, and no company can reach them through the server.
- **A subscriber chooses where the company's events go.** A member can subscribe any address they own, and the events go there. They could read the same orders with `list_orders` anyway, and a removed member's subscriptions end when they are removed. A company that wants to keep its events inside would need an allowlist of addresses, which this step does not have.
- **The address is looked up twice.** A Worker's `fetch()` takes a host name and looks it up again by itself, so the server cannot connect to the very address it checked, as the Events spec asks. A host that changes its answer between the two lookups could get the POST somewhere else.
- **Events wait on the queue as plain text,** like the rows of an import: at most a day on the Free plan, and the account's owner can see them in the dashboard.
- **A removed member's draft stays for up to a day.** It is in their own object, which nobody else can reach and they no longer can. Its alarm deletes it a day after its last change.
- **The audit log keeps rows until the operator removes them.** They hold user ids and app ids, not names or what was sent. A retention job is later work. Moving a company to a database of its own (`tenant:tier`) moves no data, so its older audit rows stay in the shared database, under its company id and row-level security.
- **One account's allowance is shared by every company.** On Cloudflare's Free plan all the Durable Objects of one account may write 100,000 rows a day between them. A company that writes a great deal, within its people's own limits, can use it up for everybody until 00:00 UTC. Then every tool that writes refuses, for every company, and says why it may be. Limits for a whole company come in a later step.
- **Where an object's storage is.** Cloudflare places an object near the first call it gets. An enterprise company that must keep its data in one region would need a jurisdiction set for its objects, as it has a database of its own.
- **Limits for a whole company.** The limits of Steps 11 and 16 are per person: 20 calls that write in a minute, and 120 units of calls of any kind. Anybody can sign up, and a new account is the admin of its own company. One company is kept to 30 documents of 60 rules and to a playbook of 21 lines. But nothing yet limits what a company does in all, how often it calls the model, or how many companies there are. That comes with per-company limits in a later step.
- **A company that changes its model.** Passages embedded by another model are not searched until they are embedded again, and the tool says so only when none of the company's passages match the server's model.
