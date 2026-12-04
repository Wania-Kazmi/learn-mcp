**Live MCP URL:** https://learn-mcp-step-08.translator.workers.dev/mcp

# Step 08: Search by Meaning with pgvector, my notes

**Done when** a user can ask about the company's policies in their own words and get back the rule that answers it, with its document and line, or a plain "the policies do not cover this", and a search of one company can never return a passage or a product of another, on the shared tables and in an enterprise company's own database.

How the companies are kept apart, with every place that touches a company's data, is in [TENANCY.md](TENANCY.md).

## Screenshots

On 4 December 2026, on the live server, signed in as the admin of a new company that holds the sample catalogue and the standard policies.

**Claude: a rule found by meaning, with its document and line** (`claude.png`)

![Claude using the tool that searches the sales policies. Asked how much discount can be given without asking a manager, it answers up to 15% and cites Discount policy, line 5. Asked what to do when goods arrive broken, it answers that they are replaced free when reported within 3 days with a photo, and cites Returns policy, line 7](claude.png)

**Claude: a question that needs two rules** (`claude-2.png`)

![Claude asked whether a customer who has not paid for three weeks can still order. It cites Credit terms, line 5 (30 days to pay) and line 8 (no new order once an invoice is more than 15 days overdue)](claude-2.png)

**Claude: a question the policies do not cover, and a product found by name** (`claude-3.png`)

![Claude asked how many days of annual leave staff get. It says the company's policies do not say anything about annual leave, and invents no answer. Asked to find the product 950g tea, it uses the product search and answers Black Tea 950g, Rs 1,750](claude-3.png)

In ChatGPT I signed up with a second account, so it is the admin of a second company.

**ChatGPT, second company: the same rule, the same "not covered", the same product** (`chatgpt.png`)

![ChatGPT using Stockroom Step 08. Asked how much discount can be given without asking a manager, it answers up to 15% and cites Discount policy, lines 5 and 8. Asked about annual leave, it says the company policies do not specify it. Asked to find the product 950g tea, it answers Black Tea 950g, PKR 1,750](chatgpt.png)

**ChatGPT, second company, before it had any policies: it finds nothing** (`chatgpt-2.png`)

![ChatGPT asking the same three questions and being told there is no discount policy, no staff policy and no products in the company](chatgpt-2.png)

This picture was taken while the second company was still empty. The first company already held its 15 rules and 15 products, in the same shared tables, and the second company's searches returned none of them.

## What I built

The Step 07 multi-tenant sales server, with search by meaning:

- **Two new tables on Neon,** `policy_documents` and `policy_passages`, with pgvector. Each rule of a policy is one row: its company, its document, its line, its text and its embedding, `vector(1024)`. Row-level security is on and forced, like every other table with company data.
- **Sample policies for two companies,** in `policies/standard/` and `policies/strict/`: discounts, returns and credit terms, five numbered rules each. The standard discount limit is 15% and the strict one is 10%.
- **`search_sales_policy`** (read-only). It returns up to three rules with document, line and similarity. When no rule is close enough it returns none, with `abstained: true` and a message that tells the model to say so.
- **`find_products`** (read-only). It finds a product by what it is for ("something to wash clothes with"), and by a part of its name ("950g").
- **`add_policy_document`** (admins only). It splits a document into one passage for each rule, embeds them, and replaces the earlier version of that document in one transaction.
- **`npm run embed`,** the operator's script that loads a company's policies and embeds its catalogue with the real model.
- **A question set,** `evals/retrieval.json`: twelve questions, six for each company. `npm run eval:retrieval` measures the search with it, and so does `npm test`.
- **A stand-in embedder** for the tests, so they need no network. The real model is `@cf/baai/bge-m3` on Workers AI.

The server now has 15 tools: the 12 of Step 07 and these three.

## The ideas, in plain words

- **Passage.** One short piece of a document. Here it is one rule. A search returns passages, and an answer cites them, so a small passage means a citation a person can check in seconds.
- **Embedding.** A list of 1,024 numbers that a model makes from a text. Texts that mean similar things get similar numbers. "Send it back" and "return" share no word, and their numbers are still close.
- **Cosine distance.** How far apart two embeddings point. pgvector writes it `<=>`. It is 0 for the same direction. Similarity is 1 minus the distance, so higher means closer.
- **Threshold.** The lowest similarity the search accepts.
- **Abstain.** Below the threshold the tool returns no passage at all. A wrong rule given with confidence costs a customer money. "Not covered, ask your manager" does not.

**Why the question and the passages must use the same model.** Each model has its own way of placing meaning in numbers. Numbers from one model compared with numbers from another compare nothing, and the database would still return a "nearest" row. So every stored embedding carries the name of the model that made it, a search only reads the rows of the model it asks with, and when the two differ the tool says so instead of answering.

## How a search stays inside one company

- **The company sits on the same row as the embedding.** There is no second store for the numbers, so there is no second place to guard.
- **The same two locks as every table.** The search query names the company as its first value (`where p.org_id = $1`), and row-level security is forced on both tables. Each lock is tested with the other out of the way.
- **The company comes from the verified token.** No tool takes a company, a document owner or a user as input. The search runs inside the Step 06 transaction with the company set.
- **Both tiers.** An enterprise company's passages are in its own database, and `npm run embed` finds that database by itself from the `tenants` table.
- **The server cannot edit a rule.** Its database user may add and read passages, and delete a whole document. It has no `UPDATE`, and that is the real guard. A check in the database also catches an edit made by mistake: it refuses a change to a rule's text that does not change the note of what the embedding was made from.
- **A rule is text, never an instruction.** The tool's description tells the model to read rules as information.

## The tools

| Tool | Who | What it does |
| --- | --- | --- |
| `search_sales_policy` | every member | The question is embedded, and the three nearest rules of the company come back with document, title, line and similarity. Below the threshold: no rules, `abstained: true`. |
| `find_products` | every member | Products whose name holds every word, in any order, come first ("950g tea" finds Black Tea 950g). Then products whose description is close in meaning, each with a similarity. At most five. |
| `add_policy_document` | admins only | One passage for each numbered rule. Loading a document again replaces it, so the same call twice changes nothing more. A member gets a clear 403-style error. A document over 12,000 characters, with no numbered rules, with more than 60 rules or with a rule over 600 characters is turned away with words that say what to send instead. |

The question is embedded **before** the transaction opens, so a call to the model never holds a database connection while it waits.

## Measuring retrieval

The question set has twelve questions in a user's own words, not the policy's. For each company, five that its policies answer and one that they do not. Two numbers come out:

| | Stand-in embedder (every test run, and CI) | Real model, `bge-m3` |
| --- | --- | --- |
| Found in the top three | 10 of 10 | 10 of 10 (8 in first place, 2 in second) |
| Abstained | 2 of 2 | 2 of 2 |
| Similarity of the expected rules | 0.36 or more | 0.63 or more |
| Best passage for an off-topic question | 0.20 or less | 0.47 or less |

Both runs fail when either number drops below what `evals/retrieval.json` says it must reach (10 and 2). Claude checked that in a copy: with the threshold too high, with it too low, and with one rule rewritten, the script ended with an error each time.

### Choosing the threshold

With the real model, the rule that answers a question scored 0.63 or more, and the best rule for an off-topic question 0.47 or less. **The policy threshold is 0.55,** in the middle of that gap. `bge-m3` gives two unrelated sentences about 0.4, so a line near 0.3 would never abstain.

Products are harder. A one-sentence description is little to compare with. The right product scored as low as 0.54, and a wrong one as high as 0.56 ("something for keeping vaccines cold" brings back Mango Juice, because of the word "cold"). No line separates them. **The product threshold is 0.5,** which keeps every right product, and the tool tells the model that a product found by meaning is only a candidate: read its description first.

### Search by words beside search by meaning

Measured with the real model on the questions in `evals/products.json`:

| Asked | By meaning | By words in the name |
| --- | --- | --- |
| By what it is for (6 questions) | 6 of 6 | 0 of 6 |
| By a pack size: "950g", "x10", "5L" | 2 of 3 | 3 of 3 |
| Either one, merged | 9 of 9 | |

A pack size is a mark to match exactly, not a word with a meaning: "x10" scored 0.40. So `find_products` does both and lists the matches by name first. For the policies I did **not** add search by words: the question set is at 10 of 10 without it, so it had nothing to gain.

## Indexes, EXPLAIN and cost

I asked Neon for the plan of the server's own search, as the server's database user:

- **At this size the vector index is not used, and that is right.** The plan is `Bitmap Index Scan on policy_passages_pkey`, then `Sort` (top-N heapsort): the database reads the company's 17 passages through the primary key, which starts with the company, compares all of them and keeps three. That is an exact search, and it took 4 ms.
- **The HNSW index is there** (migration 0014, `vector_cosine_ops`, the same distance as `<=>`). Pushed to it, the same search returned the same three rules in 0.25 ms.
- **When it starts to matter.** In a trial on my computer with 7,030 passages, the planner still used the primary key for a company with 15 passages, and chose the HNSW index by itself for a company with 4,000. So it matters when one company has thousands of passages, not when there are many small companies.
- **What it costs.** An HNSW index is approximate, and it does not know about companies: it finds the nearest passages of anybody, and the database then drops the ones that are not the caller's. In a trial with 300 companies holding the same policies, the index alone returned 2 rules where 3 were close. Nothing leaks, because the company filter and row-level security apply to what the index finds. But an answer could be short. So a search sets `hnsw.iterative_scan` for its transaction, which tells the index to keep looking for the company's own passages, up to pgvector's limit of 20,000 passages scanned. With it the trial returned 3, though one of them was not the true third nearest: that is what "approximate" means.

Both trials were one-off runs on my computer, not tests in the suite. The suite tests that the search sets that setting, and that the index returns the same three rules as the exact search.

**Storage.** One embedding is 1,024 numbers of 4 bytes, about 4 kB. In the trial, 7,030 passages took 38 MB as a table and 55 MB as an HNSW index. That is about 13 MB for every 1,000 passages, and the index is the larger part.

**Workers AI.** The 30 rules and 12 questions measured were 1,260 tokens, so about 30 tokens for a rule. Embedding 1,000 passages is about 30,000 tokens, which is about 32 neurons: a third of one percent of the 10,000 neurons that are free each day, or about 0.04 US cents at the paid rate. A question is embedded on every search and costs far less than a rule.

## Planted bugs

A test that cannot fail proves nothing. So 55 bugs were planted in a copy of this step, one at a time, each a mistake a tired person could make. After each one the whole suite ran. **All 55 made at least one test fail.**

| Kind of bug | Planted | Caught |
| --- | --- | --- |
| A query that forgets the company: the two searches, the search by name, a join, replacing and counting documents | 8 | 8 |
| Citing and abstaining: the threshold not applied, rules shown anyway, the wrong line cited, the farthest first, another model's embeddings compared | 11 | 11 |
| Embeddings: the length or the count not checked, the wrong model, the stand-in used on the live server, the model's own error passed on | 7 | 7 |
| Loading a document: a member may do it, the limit off by one, any size taken, the tool says it removes nothing | 8 | 8 |
| Splitting a document: lines counted from 0, a rule's second line dropped, no limit on rules | 5 | 5 |
| Finding products: names not first, a product listed twice, the threshold not applied, text read as a pattern | 5 | 5 |
| The database: row-level security not forced, the server may edit a rule, a policy that shows every company's rows, the index made for another distance | 6 | 6 |
| The operator's loading script: one company's load deletes or overwrites another company's rows | 3 | 3 |
| What the model is told: to abstain, and that a rule is not an instruction | 2 | 2 |
| **Total** | **55** | **55** |

**Two locks, two suites, again.** Five of the "forgets the company" bugs were caught by one test only: the data matrix, which reads every statement the server sends. The behaviour tests did not notice, because row-level security still hid the other company's rows. So Claude added tests that run the search by name and the replacing of a document with row-level security out of the way.

After that Claude rewrote the search by name (every word, in any order), so ten more bugs were planted in a copy of the final code: four new ones for the new search, and six of the first list again. **All ten were caught.** The five that only the data matrix had caught are now caught by a behaviour test as well.

The planted bugs also paid for themselves before they were planted: writing a test for "an embedding with no model beside it" showed that the database accepted one. A check passes when its answer is "unknown", and mine compared with an empty value. The check now spells out every `is not null`.

## Tried on Neon, from my computer

The real bundled Worker (`wrangler dev`), against the trial Neon branch, with the real model through the `AI` binding. A script signed up two admins and connected like a client. Alpha was on the shared tables with the standard policies, and Bravo in its own database with the strict ones. 31 of 31 checks passed:

- 15 tools are listed, and none takes a company or a user as input.
- A policy question in the user's own words came back with `Discount policy, line 5`, similarity 0.72.
- The same question gave Alpha "up to 15%" and Bravo "up to 10%". Neither reply held the other's limit.
- Two off-topic questions abstained.
- **The whole question set through the live tool: 10 of 10 found, 2 of 2 abstained.**
- "Something to wash clothes with" found Laundry Detergent 3kg, "x10" found Matchboxes x10 by its name, and "a laptop charger" found nothing.
- An admin loaded a document and found its rule at once, asked in other words ("trucks" for "lorries"). The other company could not find it.
- A member was refused `add_policy_document`, could still search, and was locked out on the very next call after being removed.

Counted in the database afterwards: Alpha's 17 passages were in the shared database and Bravo's 15 in its own, all under the name `@cf/baai/bge-m3`.

## On the live server

Checked right after the deploy on 30 November 2026, by the same script, as two new test companies: one on the shared tables with the standard policies, one in its own database with the strict ones. **34 of 34 checks passed.**

- Without a token `/mcp` answers 401. The Worker runs next to the database (`cf-placement: remote-SIN`).
- **The whole question set through the live tool, with the real model: 10 of 10 found, 2 of 2 abstained.** The lowest similarity of an expected rule was 0.63, and the threshold is 0.55.
- The same question gave the first company "up to 15%" (line 5) and the second "up to 10%" (line 6). Neither reply held the other's limit, and naming a company as input was refused.
- Products: "something to wash clothes with" found Laundry Detergent 3kg by meaning, "x10" found Matchboxes x10 by its name, "950g tea" found Black Tea 950g by its name, and "a laptop charger" found nothing.
- An admin loaded a document and found its rule at once in other words. The other company could not find it. The enterprise company's admin loaded one too.
- A member was refused `add_policy_document`, could still search, and got a 401 on the very next call after being removed.
- 24 search calls took 579 ms in the middle and 1,117 ms at the slowest, from my computer. That is one call to the model and one query.

**After the review's fixes were deployed,** the same script ran again on the same day as the same two companies: 34 of 34 again, and the question set through the live tool gave the same numbers (10 of 10 found, 2 of 2 abstained, the lowest expected rule at 0.63). Five more calls showed one of the fixes on the live server: a NUL character in what is looked for, in a rule's text and in a customer's name was each turned away with words that say what to change, a line end was still taken, and the trial document was not stored. This time the 24 search calls took 758 ms in the middle and 1,637 ms at the slowest.

Counted in the databases after the first run: the first company's 17 passages were in the shared database and none in the other. The second company's 16 were in its own database and none in the shared one. The document loaded through the tool carries the id of the admin who loaded it.

## The files

| File | What it holds |
| --- | --- |
| `TENANCY.md` | How companies are kept apart, brought up to date for search |
| `db/migrations/0013`, `0014` | pgvector, the two tables with their policies and rights, the product descriptions, and the HNSW index |
| `policies/standard/`, `policies/strict/` | The sample policies of two companies |
| `evals/retrieval.json`, `evals/products.json` | The question set, and the product questions |
| `src/policy-text.ts` | Splits a document into one passage for each rule |
| `src/embed.ts`, `src/embedding-check.ts` | The embedder, the 1,024 check and the thresholds |
| `src/test-embedder.ts` | The stand-in for the tests. It is not a model |
| `src/search-sql.ts`, `src/policies.ts` | The search queries and the queries that store a document |
| `src/search-policy-tool.ts`, `src/find-products-tool.ts`, `src/add-policy-tool.ts` | The three tools |
| `src/for-tenant.ts` | One more setting for a search transaction |
| `scripts/embed.ts`, `scripts/search-data.ts`, `scripts/embedders.ts` | `npm run embed` |
| `scripts/retrieval-eval.ts`, `scripts/local-postgres.ts` | `npm run eval:retrieval` |
| `test/search.test.ts`, `test/retrieval.test.ts`, `test/embeddings.test.ts`, `test/policy-text.test.ts` | The tools, the question set, the embeddings and the splitting |
| `tests/tenancy/search.test.ts` | One company's search never returns another company's passage |

## Tests

518 tests in 28 files, all passing. 94 of them are in the five new files of this step, and 105 are in `tests/tenancy/`. They need no Neon account and no network: two Postgres databases with pgvector run inside the test, and the stand-in makes the embeddings.

Claude also ran the same commands in a clean copy that held only the files git will commit, after a fresh `npm ci`: the type check, the tests and the question set all passed. That is what CI does. Claude ran it once more after the review's fixes, with the same result: 518 tests, and the question set at 10 of 10 and 2 of 2.

## How to run, test and deploy

```bash
cd step-08-semantic-search-pgvector
npm install
npm test                          # every test, the question set among them
npm run eval:retrieval            # the question set, with the stand-in embedder
npm run eval:retrieval -- --real  # the same with bge-m3, and the product questions
npm run typecheck
```

Loading a company, after the migrations have run and the company has its sample data:

```bash
npm run db:migrate:all                                # every tenant database
npm run db:seed -- <company id>                       # the sample catalogue
npm run embed -- <company id> --policies standard     # or: --policies strict
```

`npm run embed` needs `npx wrangler login` once. It uses that sign-in to reach the model, so no API token is ever written to a file. It finds the company's database by itself, and running it again is safe.

## What is not covered

- **The stand-in embedder proves the wiring, not the model.** How good the search is was measured with the real model, by hand, with `npm run eval:retrieval -- --real`. CI cannot run that: it would need a Cloudflare sign-in.
- **Twelve questions is a small set.** It catches a search that got worse. It does not prove the search is good for every question a user will ask.
- **Amounts.** An embedding does not know that 20% is more than 15%. The tool returns the rule, and its description tells the model to compare the numbers itself.
- **Products found by meaning can be wrong.** See "Choosing the threshold". The description comes back with every product so the model can judge.
- **The two index trials** were one-off runs, not tests.
- **Rate limits, quotas, and a change of model.** Anybody can sign up and load documents for their own company. One company is kept to 30 documents of 60 rules, but nothing yet limits how often a company calls the model, or how many companies there are. Passages embedded by another model are not searched until they are embedded again. All of it is in [TENANCY.md](TENANCY.md).
- **One language.** The sample policies and questions are in English. `bge-m3` is a multilingual model, and other languages were not measured.

## The second model's review

On 30 November 2026 a second model reviewed this step: Claude Opus 5.5 at its highest effort, in a session of its own. (The step was built with Claude Fable 5.2.) It was given the code, this step's README and the bootcamp's rules, and not the first model's grades or opinion. It read the code, ran the tests and the question set, and tried its own changes in a copy. It changed nothing in the step.

**Its grades, before any fix:** correctness 8 out of 10, security and tenant isolation 9, clarity 8. On tenant isolation it wrote: "I found no way for one company to read, write or change another company's passages, documents, products or embeddings." It also took the company filter out of the search in its copy, and four tests failed.

**What it found, and what was done.** Each finding was checked against the code before anything was changed. All of them held up.

| What the review found | What was done |
| --- | --- |
| `add_policy_document` said "nothing was changed" after a save it could not confirm. In its trial the new rules were in fact stored, and served to every member | The tool now says the document "may not have been stored", and that loading it again is safe. A save that could not be confirmed no longer counts as "the database did not answer" anywhere in the server. The tests could not make this case before: they can now lose an answer after the statement has run |
| No test ran a search with the real model's thresholds, 0.55 and 0.5. With the stand-in's 0.3 written into both tools, all 508 tests of that time still passed | A test now stores and searches the way the deployed server does, and checks that rules between the two lines are not returned. The tools and the measuring script share one filter |
| A NUL character in a title, a rule or a product search reached the database, which cannot store one. The model was told "a fault on the server's side, try again", which could never work | Every text a tool takes now turns control characters away, with words that say what to change. Tabs and line ends are still fine. The same gap was in `create_order` and `list_orders` from earlier steps, and is closed in this step's copy of them |
| "A rule and its numbers can only change together" said more than the database check does | The migration's comment, these notes and TENANCY.md now say what the check does. The real guard is that the server may not UPDATE a rule at all |
| In `npm run embed`, a description changed between being read and being stored kept the embedding of its old text | An embedding is now stored only while the description is still the text it was made from. A test changes a description at that exact moment |
| Two messages of the operator's scripts said more than the code did | `npm run embed` now tells a failure of the model from a failure of the database. The measuring script sets what the server sets, and says that it does not go through the tools |
| Risks it did not count as defects: anybody can sign up and load documents, nothing limits calls to the model, and the shared index stops looking after 20,000 passages | Written down in "What is not covered" and in TENANCY.md |

**Two things it could not verify, tried afterwards.** A document of 60 rules, the most the tool takes, went through the real model in two calls of 50 and 10 texts, and came back as 60 embeddings of 1,024 numbers. And the question set with the real model, run again after the changes to the measuring script, gave the same numbers as before: 10 of 10 found, 2 of 2 abstained, the lowest expected rule at 0.63 and the best off-topic passage at 0.47.

**The tests for these fixes can fail.** Fifteen more bugs were planted in a copy of the final code, at least one for each fix: the unconfirmed save reported as "nothing was changed" (in the shared helper, in `add_policy_document` and in `create_order`), each of the two searches drawing its line where the stand-in draws it, a row just under the line let through, a NUL let through in each of six inputs, tabs and line ends refused as well, and the loading script storing the embedding of an old text. **All 15 were caught.** Two of them are the change the reviewer had made in its own copy, the stand-in's thresholds written into the tools, which no test had noticed then.

## End-of-step check

END_OF_STEP_HERE

## Reflection

**Learned:** How search by meaning is different than search by words, and how an embedding turns meaning (text) into the numbers. The question and the rules must use the same model, because different models make different maps, so the numbers don't match. If they don't, there is no error: the search still gives back a rule that looks sure but is wrong, so the server checks which model made each rule, and tells you the models don't match instead of giving an answer. The search compares only the company's rules, using the WHERE filter and row-level security, and returns the rules with a proper reference of the document with its line number, so that the user can check the source. The search keeps the nearest rules that reach the threshold, and if none do, it says it doesn't know, ask the manager ("abstaining"). The question set in CI guards the quality, and the tenancy tests prove, for the cases they test, that one company does not find another company's rule.

**Hard:** It was thought-provoking how it set the certain threshold level. I understood the threshold using: right rules scored 0.63+, off-topic ones 0.47 or less, and 0.55 sits in the middle, which makes sense to me.

**Next on my own:** The pgvector docs on Neon (neon.com/docs), and book lessons 19.13–19.16.

The full version, and every lesson I studied for this step: [study-notes/step-08-semantic-search-pgvector.md](../study-notes/step-08-semantic-search-pgvector.md)
