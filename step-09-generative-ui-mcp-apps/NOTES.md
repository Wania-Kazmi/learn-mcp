**Live MCP URL:** https://learn-mcp-step-09.translator.workers.dev/mcp

# Step 09: Generative UI with MCP Apps, my notes

**Done when** asking for orders shows a table, asking about sales shows a chart, and asking to enter an order shows a form that records it, each as a real screen inside Claude and inside ChatGPT, each showing only the signed-in company's data, and each still answered in words in an app that shows no screens.

How the companies are kept apart, with every place that touches a company's data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server. Two accounts, two companies: one in Claude and one in ChatGPT. Each holds the sample data.

**Claude: the orders table** (`claude.png`)

![Claude asked for the ten latest orders. The screen of list_orders opens inside the chat: a table of ten orders from SO-1123 (Sialkot Superstore, Rs 60,450) down to SO-1114, "Showing 10 of 123", and a Show more button](claude.png)

**Claude: the sales chart** (`claude-2.png`)

![Claude asked how sales went this year, month by month. The screen of get_sales_summary opens: revenue Rs 5,776,770 from 112 orders, a bar for each month from January to November 2026, and buttons to split by month, product or customer](claude-2.png)

**ChatGPT: the orders table** (`chatgpt.png`)

![ChatGPT asked for the ten latest orders. It opens the same orders table inside the chat, from SO-1123 down to SO-1114, with the Show more button, and repeats the figures in words below it](chatgpt.png)

**ChatGPT: the sales chart** (`chatgpt-2.png`)

![ChatGPT asked how sales went this year, month by month. It opens the same sales chart: revenue Rs 5,776,770 from 112 orders, a bar for each month](chatgpt-2.png)

**Claude: the order form, filled in** (`claude-3.png`)

![Claude asked to enter a new order. The screen of open_order_form opens: customer Karachi Foods, product Black Tea 950g at Rs 1,750, quantity 2, total Rs 3,500, and the button Record the order](claude-3.png)

**Claude: the same form after its button was pressed** (`claude-4.png`)

![The form now reads "Order SO-1124 is recorded": Karachi Foods, 4 Dec 2026, 2 Black Tea 950g, total Rs 3,500, with a button to enter another order](claude-4.png)

**ChatGPT, second company: the order form, filled in** (`chatgpt-3.png`)

![ChatGPT asked to enter a new order. The same form opens: customer Karachi Foods, product Biryani Masala x12 at Rs 1,080, quantity 3, total Rs 3,240](chatgpt-3.png)

**ChatGPT, second company: recorded** (`chatgpt-4.png`)

![The form in ChatGPT now reads "Order SO-1124 is recorded": Karachi Foods, 4 Dec 2026, 3 Biryani Masala x12, total Rs 3,240](chatgpt-4.png)

Both orders are in the database, each in its own company: the two companies each have an order numbered SO-1124, dated 4 December 2026, and they are different orders.

## What I built

The Step 08 server, with three screens built in React:

- **An orders table,** the screen of `list_orders`. It has a "Show more" button that fetches the next page.
- **A sales chart,** the screen of `get_sales_summary`. It has the totals, a bar for each month, product or customer, and buttons to split the same days another way.
- **An order form,** the screen of a new tool, `open_order_form`. The user picks a customer, products and quantities, sees the total, and records the order with a button. The button calls `create_order`.
- **A build,** `npm run build:widgets`, that turns the React code into one self-contained page. It runs before every deploy, test run and type check.
- **A contract** between tools and screens (`src/widget-contract.ts`): each result shape is written once, and used by the tool and by its screen.

The server now has 16 tools and 3 resources (the pages of the three screens).

## How a tool gets a screen, in plain words

MCP Apps is the standard MCP extension for screens. It has three parts:

1. **The page.** The server registers a page as a resource whose address starts with `ui://`. Its type, `text/html;profile=mcp-app`, tells the chat app "show this in a frame".
2. **The link.** A tool says which page goes with it, in `_meta.ui.resourceUri`. The tool still returns its normal result.
3. **The frame.** The chat app calls the tool, fetches the page, shows it in a locked-down frame, and hands the tool's result to the page as a message.

The page cannot reach the internet, or this server, by itself. It can only send messages to the chat app: "call this tool for me", "tell the model this". The chat app then makes the call the way it makes every call, with the signed-in user's own token.

Only the standard API is used, `@modelcontextprotocol/ext-apps`. Nothing in the code is for Claude only or for ChatGPT only.

## The three screens

| The user asks | Tool | Screen | What the screen can ask the chat app to do |
| --- | --- | --- | --- |
| "Show me our latest orders" | `list_orders` | Orders table | Call `list_orders` again with the cursor it was given, for the next page |
| "How did sales go this year?" | `get_sales_summary` | Sales chart | Call `get_sales_summary` again for the same days, split by month, product or customer |
| "I want to enter a new order" | `open_order_form` | Order form | Call `create_order` with the customer, the products and the quantities. Then tell the model which order was recorded. When no answer comes back: call `list_orders` and `get_order` to look for that very order |

**Why a new tool for the form.** `create_order` records an order the moment it is called, so it cannot be the tool that opens a form. `open_order_form` only reads: it returns the company's customers and products for the form to offer.

**One press, one order.** Recording is the one thing a screen does that cannot be done twice without harm. So the form never reads "I got no answer" as "nothing happened":

| How the call ended | What the form does |
| --- | --- |
| The tool recorded the order | Shows the order as the server recorded it |
| The tool refused, and said that nothing was recorded | Shows the reason, and the button is live again |
| No answer came back: the chat app gave up waiting, or the connection dropped | Says the order **may or may not** have been recorded, keeps the button off and locks the fields. It then looks for that very order (see below) |
| The server itself says it cannot tell whether the order was saved | The same. The tool's words for this are part of the contract, so the form knows them |
| An error that does not say whether anything was recorded | The same. Such an error can come after the order was saved: from the MCP SDK, when it checks the tool's answer, or from a chat app that gave up waiting |
| The tool answered without an error, but the screen cannot read the answer | Counts the order as recorded, and shows the tool's own words |

**Looking for an order that is in doubt.** The form asks `list_orders` for that customer's orders of that one day, and reads each order that could be the one with `get_order`, to compare the lines. Then it says one of three things:

| What it found | What the person can do |
| --- | --- |
| No order of that customer and day has these products and quantities | "Record it now" |
| An order that has exactly these lines, or several, named by number | "That is it", which shows that order as recorded, or "It is an earlier order: record this one too" |
| It could not look, or there were more orders than it reads through | Look in the chat, then "It is not there: record it" |

The middle row is there because the form cannot tell a second order from a first one when both have the same lines. A person can, so the form says what it found and does not pretend to know more.

The form also waits five minutes for this one call, not the usual one minute, because a chat app may spend longer than a minute asking the person to allow it.

**A customer is chosen by email.** Two shops may share a name: the database keeps customers apart by email. So the form's choices carry each customer's email, and that is what it sends to `create_order`. With the name alone, the tool could not tell which shop was meant, and neither could ever be chosen. Where two customers would read the same in the list, their email is shown beside them.

**Why the form is a screen and not a simple question.** An order has a list of lines that grows, two pickers and a running total. A plain yes-or-no or a flat form (elicitation) cannot show that.

## Letting the model choose

Each tool's description says what appears on screen and when another tool is the better choice. `list_orders` says it shows a table and points to `get_sales_summary` for totals. `get_sales_summary` says it shows a chart and points to `list_orders` for the orders themselves. `open_order_form` and `create_order` point at each other: the form when the user has not said what to order, `create_order` when they have given everything.

Three prompts that should each bring up a different screen:

```text
Show me our ten latest orders.
```

```text
How did our sales go this year, month by month?
```

```text
I want to enter a new order.
```

## One bundle, three screens

A screen must be one self-contained page: the frame lets it load nothing from outside, so the script and the styles are written into the page. This is what goes into it, measured from the build:

| Part | Size in the page |
| --- | --- |
| zod, which the MCP library uses to check messages | 444 kB |
| react-dom | 205 kB |
| The MCP client library | 159 kB |
| The MCP Apps library | 30 kB |
| The three screens themselves, with their styles | about 35 kB |
| **The whole page** | **899 kB** when the parts were measured, **902 kB** now, with the fixes described further down |

Nearly all of it is the same for every screen. Three separate bundles would put the same 860 kB into the Worker three times. So the build makes **one page**, and a mark in it says which screen to draw. The Worker serves it under three addresses.

Each address holds a short name of the build, such as `ui://stockroom/81e7be77de/orders-table.html`. A chat app that remembers a page by its address therefore fetches the new page after every change.

**An address from an earlier build still works.** A chat app keeps the list of tools for a while, and a message higher up in a chat keeps the address it was made with. After a deploy both still ask for the address of the build before. If the server refused it, every screen would be blank until the chat app looked the tools up again. So the same address with another build's short name is answered with today's page. The page reads a tool's result against the contract before it draws anything, so an old address never shows a wrong picture.

The build uses esbuild, the same bundler Wrangler uses for the Worker. The page is build output and is not in git: `dist/` is ignored.

## A text answer behind every screen

A screen is added on top of a text answer, never put in its place.

- **An app that shows no screens** ignores the link and shows the tool's text, which holds the same figures. The text of `open_order_form` lists the customers and products and tells the model to ask for the order in words.
- **An app that shows screens but lets them call no tools** gets no "Show more" button: the table says "ask for the next page in the chat". The form offers to send the order to the chat as a message, for the model to record.
- **A tool that fails** shows its own words on the screen, as an alert.
- **A result the screen cannot read** is not drawn. The screen says so and shows the tool's text.
- **The form's button is a plain button,** not a form that is submitted. A frame may forbid submitting forms, and then a submit button would do nothing, with no error to see.

## Tenant isolation

- **The page holds no data.** It is the same text for every company: a script, styles and the name of the screen. A test reads each page as two companies, compares them character for character, and checks that no customer, product, email address, company id or user id of either company is in it.
- **Data reaches a screen only as the result of the caller's own tool call.** Those tools were already scoped to the signed-in company in Steps 06 and 07.
- **Everything a screen sends back is an ordinary tool call.** The chat app makes it with the user's own token. It comes in at the same front door, where the token and the membership are checked again, and it gets a tenant context of its own.
- **The server trusts nothing a screen sends.** The form sends names and quantities. `create_order` looks each name up in the caller's own company and takes the prices from the database. It takes no price, no total and no company as input.
- **A screen cannot page into another company's orders.** The cursor is sealed for one company, one person and one tool.
- **A removed member's open screen goes dead.** Its next call gets a 401, and so does a request for a page.

## Checked in a real browser

The tests cannot open a page in a frame, so that was done with a real Chrome, end to end: the real Worker on this computer handed out the page and answered the tool calls against the trial Neon branch, and a small stand-in for the chat app showed the page the way a strict host does. The frame allowed scripts and nothing else, with a rule that blocks every request. The first run had 38 checks. After the second model's review and the fresh-eyes test (both below) it has 80, and the stand-in can now refuse a call, lose an answer, hold a call back or answer with an error of its own. **80 of 80 checks passed:**

- **The table** drew the five orders the tool sent. "Show more" asked for `list_orders` with the cursor alone, and the ten rows then shown were the company's ten newest orders.
- **The chart** drew one bar for each month, the longest for the month that sold most. "By product" asked for the same days by product, and the bars became the products, best seller first.
- **The form** kept its button off until the order was complete, and caught the same product chosen twice. One press made one call to `create_order`, with the customer's email, product names and quantities, and no price. The order was then in the database, as the screen showed it, and the model was told its number. The form started on my own day, by my browser's clock.
- **When the answer is lost.** The stand-in let `create_order` run and then lost its answer. The form said the order may or may not have been recorded, kept "Record the order" off, locked its fields so that the order in doubt stayed on screen, and told the model the same and where to look. The order really was in the database. "Look for this order" asked for that customer's orders of that day, read the one that could be it, and named it. "That is it" showed it as recorded: one order, not two.
- **An order dated ten months back.** The same, with the day set ten months back. The order was not among the customer's five newest, and the form found it all the same, by its own day. This is the case in which an independent tester got an earlier version to record an order twice.
- **When the call is never made.** The stand-in refused the call. The form still did not claim to know. It looked, said the order was not there, and only then offered "Record it now", with the form as it was left. One order was recorded.
- **The same order again, on purpose.** The same lines for the same customer and day, and the call refused. The form found the first order, said so by its number, and did not take it for the second. "It is an earlier order: record this one too" recorded a second order with a number of its own.
- **An error that says nothing.** The stand-in answered `create_order` with "Error: upstream MCP server timed out". The form said that this does not say whether the order was recorded, and kept the button off.
- **A name that fits nobody.** Opened for a customer called "Lahore Tradrs", the form said that no customer's name contains that, and not that the company has no customers.
- **A new answer from the tool.** Sent to a form that was only being filled in, it replaced the form. Sent while an order was in doubt, it waited until the doubt was over.
- **Two presses.** A second press while the first call was on its way did nothing, for "Record the order" and for "Send to the chat to record": one call, one message.
- **Two shops of one name.** Each was its own choice, the third stayed chosen when chosen, and the form sent that shop's email.
- **An answer that arrives too late.** A "Show more" page that came back after a new search had arrived was dropped, not added under the new search.
- **For a screen reader.** The browser's own accessibility tree gives the table its name. Before, the name was hidden from it.
- **Theme.** The chat app's own colours and font reached the page, and switching to dark switched the page at once.
- **Size.** The frame was told how tall the page was and grew with it.
- **When things go wrong.** A tool's failure and an unreadable result were each shown in words. With tool calls not allowed, the buttons were gone and the page said what to do.
- **The frame's rules.** The browser complained about nothing during the whole run. To know a complaint would have been heard, Claude broke the rule on purpose at the end: a request from inside the page was blocked, and the check saw the browser say so. The page could not read storage or cookies either.

One thing this found before any chat app did: the first form used a submit button. In a frame that forbids submitting forms it would have done nothing.

Two runs of the longer check did not pass, and both times the fault was in the check, not in a screen. Once the browser never answered a request for a picture, so the script now gives every request to the browser a time limit. Once a check looked for "no order of 8 units" among a customer's newest orders, and an order of 8 units was left over from the run before. It now compares order numbers.

A third run failed three checks, and that time the form was at fault. See "A fresh-eyes test" below: an order just like the one in doubt, left from an earlier run, was taken for it.

## Planted bugs

A test that cannot fail proves nothing. So 53 bugs were planted in a copy of this step, one at a time, each a mistake a tired person could make. After each one the whole suite ran. **52 of the 53 made at least one test fail.**

| Kind of bug | Planted | Caught |
| --- | --- | --- |
| Reading what a tool sent: a refusal drawn as data, a wrong shape drawn anyway | 3 | 3 |
| Numbers, money and days: the wrong month, paisa dropped | 3 | 3 |
| The chart's numbers: a bar at half length, another split asking for the wrong days | 5 | 5 |
| The rules of the form: a quantity of 0, the same product twice, any day, no customer, a price sent | 10 | 10 |
| What the screens draw: a button offered where it cannot work, a name written as markup, a form that is submitted | 11 | 11 |
| The pages, the server and the build: the wrong type, a page that keeps its old address, a script from outside | 7 | 6 |
| The tools and their screens: a tool pointing at the wrong page, only "see the screen" as text | 6 | 6 |
| The order form's data: a query that forgets the company, a list cut short without saying so | 8 | 8 |
| **Total** | **53** | **52** |

**The one that slipped.** The build writes the script into the page, and guards against the text `</script` inside it, which would end the script early. Removing that guard changed nothing: React already writes that text safely itself, so in today's bundle the guard has nothing to do. It stays, because any later line of the step's own code could hold that text. It is now a small function of its own, `scripts/inline-script.ts`, with a test. Writing the test found a small fault in it: it turned `</SCRIPT` into small letters.

**Two locks, two suites, a third time.** The three "forgets the company" bugs in the form's queries were caught by one test only, the data matrix, which reads every statement the server sends. Row-level security hid the other company's rows from the behaviour tests. So a test was added that opens the form with row-level security out of the way.

After that fix, ten more bugs were planted in a copy of the final code: three in the build's guard, the three "forgets the company" bugs again, and four in the reading of a tool's answer. **All ten were caught**, and the three "forgets the company" bugs now fail a behaviour test as well as the data matrix.

**After the second model's review,** 24 more bugs were planted in a copy of the final code, at least one for each fix that the tests can see: a customer chosen by name again, the list of customers without emails, two shops that read the same, each of the three ways to misread the answer to "Record the order", the tool's words for "cannot tell" drifting away from the contract's, recording again offered before the person has looked, a line's number, a product in other capitals, the day the form opens on, the chart's number of groups, the words for the model, an earlier build's address, and the names for a screen reader. **23 of the 24 were caught.**

The one that slipped took away one of two guards that keep customers' email addresses out of the words for the model. The other guard still held: the table writer prints only the columns it is given. So nothing a caller can see had changed, and no test could tell. The property itself has a test: the words hold no email address.

What these lists cannot reach is the wiring inside a screen: that a button is off at the right moment, or that a late answer is dropped. The browser check covers that, and it is not part of `npm test`.

## On the live server

Checked on 30 November 2026 with the same real-browser check, against the live server and the `step-09` Neon branch, as two test companies: one on the shared tables, one in its own database. The first deploy passed its 38 checks for each company and the second its 68. The numbers below are from the third deploy, which has the fixes that came out of the fresh-eyes test.

- **80 of 80 checks passed for each company.**
- Without a token `/mcp` answers 401.
- The page the live server hands out is the build that was tested, `8a2f67c7d6`: one page of 902 kB. Asked for under the address of an earlier build, the server answers with the same page.
- **One press, one order, on the live server too.** Each run means to record six orders:
  1. one recorded plainly;
  2. one whose answer is lost, which the form then finds and does not record again;
  3. one dated ten months back, lost the same way and found by its own day;
  4. one after a call the chat app refused, recorded only after the form had looked and found nothing;
  5. one that the person knowingly records beside an identical earlier order;
  6. one where the button is pressed twice in a row.

  The first company had 131 orders before and 137 after. The second had 128 and 134. Six each, not seven or more.
- Each company's new orders were in its own database only: the first company's in the shared database, the second company's in its own.
- The deployed Worker is 953 kB compressed, with the page inside it. The limit on the free plan is 3 MB.

## The files

| File | What it holds |
| --- | --- |
| `TENANCY.md` | How companies are kept apart, brought up to date for the screens |
| `src/widget-contract.ts` | The result shapes that tools and screens share |
| `src/widgets.ts` | Registers the three pages as `ui://` resources |
| `src/order-form.ts`, `src/order-form-tool.ts` | `open_order_form` and its two queries |
| `src/list-orders-tool.ts`, `src/sales-summary-tool.ts` | Now linked to their screens |
| `widgets/screens/` | The three screens, in React |
| `widgets/host.tsx`, `widgets/ui.tsx`, `widgets/styles.css` | The line to the chat app, the frame of a screen, and the look |
| `widgets/answers.ts`, `widgets/chart.ts`, `widgets/draft.ts`, `widgets/format.ts` | The screens' logic, with no page in it, so the tests can check it |
| `scripts/widget-build.ts`, `scripts/build-widgets.ts` | The build |
| `test/widgets.test.ts`, `test/widget-logic.test.ts`, `widgets/screens.test.tsx` | The server's side of the screens, their logic, and what they draw |
| `tests/tenancy/screens.test.ts` | One company's screen never shows or changes another company's data |

## Tests

645 tests in 32 files, all passing. 125 of them are in the four new files of this step, and 119 are in `tests/tenancy/`. They need no Neon account, no network and no browser.

Three kinds of test cover the screens:

- **The logic** (`test/widget-logic.test.ts`): formatting, reading a tool's answer, the chart's numbers, the form's rules, and what each kind of answer to "Record the order" means for the form.
- **The markup** (`widgets/screens.test.tsx`): each screen is drawn to HTML with React's own server renderer, from data in the tool's shape.
- **The server's side** (`test/widgets.test.ts`): the pages, the links, and that what each tool really returns passes the check its screen makes.

The same commands were also run in a clean copy that held only the files git will commit, after a fresh `npm ci`: the type check (which builds the screens first), the tests and the question set. All 645 tests passed, the question set found 10 of 10 and abstained on 2 of 2, and the build made from those files has the same short name as the one on the live server, `8a2f67c7d6`.

## How to run, test and deploy

```bash
cd step-09-generative-ui-mcp-apps
npm install
npm run build:widgets   # one page for the three screens, in dist/widgets/
npm test                # builds the screens first, then every test
npm run typecheck       # the Worker with its types, the screens with the browser's
npm run dev             # builds the screens, and again whenever widgets/ changes
```

To look at a page without a chat app, open `dist/widgets/orders-table.html` in a browser. It says "This screen could not connect to the chat app", because no chat app is there to answer. That is the page working as it should: it holds no data to show by itself.

## What is not covered

- **`npm test` does not press a button.** It checks what each screen draws, the screens' logic (including what each kind of answer to "Record" means) and everything on the server. That the right button is off at the right moment was checked in a real browser, by a script on this computer with a stand-in for the chat app. That script is not in the repo, so nobody else can run it yet.
- **Recording twice is prevented by the form, not by the server.** Three gaps are left, and the form says so where it can:
  - If the first call is still being worked on when the form looks, the order is not there yet and can still arrive. The form asks the person to wait a little before looking.
  - The same order recorded twice on purpose looks exactly like one that is in doubt. The form names what it found, and the person decides.
  - A chat app that sends the same call twice by itself gets two orders.

  The full answer is a key that the form makes once for each press and the server remembers, so that a second call with the same key returns the first order. That belongs with the idempotent writes of a later step.
- **The stand-in is not Claude or ChatGPT.** It uses the same library a chat app builds on, and a stricter frame than most. What the two real apps do is in the screenshots and in the client test results in this file.
- **Old screens stay in the chat.** Each call opens a new screen, and an earlier one stays where it was. A form left open can still record an order if its button is pressed. That is the user's own press, with their own token.
- **A large company's form.** The form offers the first 200 customers and 200 products by name. A company with more must name the customer in the chat. The form has no search box.
- **Screen size.** The screens were checked at one width, 760 pixels. Tables scroll sideways inside themselves on a narrow screen, but a phone was not checked.

## The second model's review

On 30 November 2026 a second model reviewed this step: Claude Opus 5.5 at its highest effort, in a session of its own. (The step was built with Claude Fable 5.2.) It was given the code, this step's README and the bootcamp's rules, and not the first model's grades or opinion. It read the code, ran the tests, and drove the built page in a headless Chrome with a stand-in host of its own. It changed nothing.

**Its grades, before any fix:** correctness 7 out of 10, security and tenant isolation 9, clarity 8. It found no path from one company to another's data, no way to put markup into a screen, and nothing that works only in Claude or only in ChatGPT.

**What it found, and what was done.** Each finding was checked against the code before anything was changed. All of them held up.

| What the review found | What was done |
| --- | --- |
| A failed or slow call to `create_order` from the form said "nothing is known to have changed" and turned the button back on. A second press could record a second order | The form now reads "no answer" as "nobody knows" (see "One press, one order"), and waits five minutes for this call |
| The form could not record an order for a customer whose name another customer shares | A customer is chosen by email. Tested with two shops of one name, down to which shop the order belongs to in the database |
| "Send to the chat to record" could send the order twice on a double press | The button is off from the press until the answer |
| A "Show more" page that came back after a new search had arrived was added under the new search | The late page is dropped. The same for the chart's buttons |
| The form's to-do list numbered a line without counting the empty lines above it | A line has the number the form shows beside it |
| The form let the same product through twice in different capitals, which `create_order` refuses | The form's rule is now the tool's rule |
| The table names that were hidden from sight were hidden from screen readers as well | They are out of sight and still on the page. Chrome's accessibility tree now gives each table its name |
| The chart's buttons forgot how many groups the model had asked for | The summary says how many, and the chart sends that number back |
| The form started on the server's day, which in Pakistan is still yesterday until 5 in the morning | The form starts on the person's own day, when the server allows that day |
| `open_order_form` put up to 400 names into its words for the model | The words list the first 25 of each and say how many there are. The form still gets every choice |
| A change to the contract did not rebuild the page while `npm run dev` ran | `src/` is watched as well as `widgets/` |
| No test pressed a button, and three of the findings were in exactly that gap | The form's decisions are now plain functions with tests, and the browser check grew from 38 to 68 checks. Pressing the buttons is still not part of `npm test`: see "What is not covered" |
| Three sentences in these notes, a test title and two comments said more than the code did | Each now says what is true |

It also asked what happens to an old screen after a deploy, which it could not check. That question led to "An address from an earlier build still works", above.

**What it could not check:** whether Claude and ChatGPT ask the user before a screen's call to `create_order`, and how long each waits for the answer. Only the client tests can say.

## A fresh-eyes test

After the review's fixes, the step was tested once more by a model that had not seen the code: Claude Opus 5.5, in a session of its own, asked to test and not to review. It ran the suite, drove the built page in a headless Chrome with a stand-in host of its own, and called the live server as two test accounts through a helper that never showed it their tokens.

**What held.** All 627 tests of that time, the question set and both type checks. One press made one call, also for a real double-click. Every page was the same for both companies, also under an earlier build's address. The second, empty company saw nothing of the first through any tool, page or cursor. Eighteen wrong inputs to `create_order` were each refused in clear words, and nothing was recorded for any of them.

**What it found, and what was done.** Each finding was checked against the code first.

| What the test found | What was done |
| --- | --- |
| **The form's own "look, then record again" path recorded an order twice on the live server.** After a lost answer the form showed the customer's five newest orders. An order dated in January was not among them, the form offered to record it again, and it was recorded twice (SO-1130 and SO-1131, in a test company) | The form now looks for that very order: the customer's orders of that one day, each compared line by line (see "Looking for an order that is in doubt"). Tested through the real server with an order dated ten months back, and in a real browser |
| Any error answer was read as "nothing was recorded" and turned the button back on. But an error can arrive after the order was saved | An error counts as "nothing was recorded" only when it says so, in words the contract lists. `create_order` itself can no longer say "nothing was saved" once the order is saved: a failure after that names the order and says not to record it again |
| The form said "Your company has no customers yet" when only the name it was opened with fitted nobody | The tool now tells the form which name it was asked for, and the form says that no customer's name contains it |
| The form kept its old choices when the tool sent a new answer to the same screen | A new answer replaces the form while it is only being filled in. While an order is on its way or in doubt, it waits |
| Two customers whose emails differ only in capitals could not be chosen: the tool compared emails without looking at capitals and found two | When an email fits two customers, the one written with exactly those capitals is meant |
| The notes said "one press, one order" and "only after looking" as if they always held | The notes now say what the form can and cannot know (see "What is not covered") |

**What the browser check then found.** With the first version of the fix, the form took any order with the same lines for the one in doubt, and showed it as recorded. The browser check failed on exactly that: an order with the same lines was left from an earlier run. The form now names what it found and leaves the choice to the person.

**What the tester could not test:** what Claude and ChatGPT really do with a screen's call, a company with its own database on the live server (its test company there was empty), and search by meaning for products there (that test company's catalogue was not embedded).

**The tests for these fixes can fail.** Eighteen bugs were planted in a copy of the final code, at least one for each fix: the form asking for the newest orders again, an order of another day, customer or quantity taken for the one in doubt, "it is not there" said although the form had not seen every order or could not read one, only the first of several matching orders reported, any error read as "nothing was recorded", a failure after the save reported as "not recorded", a refusal that no longer says nothing was recorded, the two emails that differ in capitals, the name the form was opened with, and recording offered before the form has looked. **All 18 were caught.**

## End-of-step check

END_OF_STEP_HERE

## Reflection

**Learned:** The page is an empty shell with the ui:// plus resourceUri link that is the same for every company. The data inside the widget comes from the company's own tool call, with its own security. The screens' code (React and the three screens) is packed into one page, like a one-pack bundle, because the frame blocks outside loading, so everything must be packed. The order form is only a screen running in the user's browser; when you click the save button it asks the tool, such as create_order, with the user's token, and the create_order tool does the real work; and while submitting, if no answer comes back, before trying again check if it's already saved in the DB or not, to avoid recording the same order twice.

**Hard:** At this step, what provoked me to think is that the page itself holds no data; there is one screen for every company but still the data is private. Then I recalled that the page is an empty slate which is filled with data by the tool later, and my old steps' concepts of how they locked every company's data previously.

**Next on my own:** I will check book lessons 20.1, 20.2, 20.3, 20.6 and 20.9, and the MCP Apps docs (modelcontextprotocol.io/extensions/apps).

The full version, and every lesson I studied for this step: [study-notes/step-09-generative-ui-mcp-apps.md](../study-notes/step-09-generative-ui-mcp-apps.md)
