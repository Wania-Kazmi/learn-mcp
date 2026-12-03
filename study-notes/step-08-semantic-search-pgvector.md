# Step 08: Search by Meaning with pgvector — Study Notes

> **Status:** complete — 8 lessons and my reflection.
>
> **What this step builds:** a user can ask about the company's **policies** in their own words and get back the rule that answers it — with its **document and line** — or a plain "the policies do not cover this". A search of one company never returns another company's passage or product. Three new tools: `search_sales_policy`, `find_products`, `add_policy_document`. Live at `https://learn-mcp-step-08.translator.workers.dev/mcp`. **Milestone step** (defence video).
>
> **Code:** [`step-08-semantic-search-pgvector/`](../step-08-semantic-search-pgvector/) — `src/embed.ts`, `src/search-sql.ts`, `src/search-policy-tool.ts`, `src/find-products-tool.ts`, `src/add-policy-tool.ts`, `src/policies.ts`; sample policies in `policies/`; the question set `evals/retrieval.json`.
>
> **Builds on:** [Step 06](step-06-neon-production.md) and [Step 07](step-07-multi-tenancy.md).

---

## How I studied this step

*4 December 2026.* One idea at a time, in simple words with one picture each. Every lesson is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

**I can now explain:**

- **Why search by meaning:** "money back" and "full refund" share no words but mean the same, so a word search misses the rule and search by meaning finds it.
- **Embeddings and the same-model rule:** an embedding turns text into 1,024 numbers on a "map of meaning"; numbers from two different models can't be compared, and the database would still return a confident wrong "nearest" rule.
- **Keeping search inside one company:** the search query's `org_id = $1` and row-level security — Step 6's two locks.
- **Why every answer cites document and line:** the user can check the source, and the search becomes measurable.
- **Abstaining:** a closest rule at 0.41 is below the 0.55 threshold, so the tool abstains and Claude tells the user to ask their manager.
- **Hybrid product search:** a pack size like "x10" has no meaning, so it must match exactly.
- **The question set:** lowering the threshold to 0.30 would break the abstain score, because off-topic rules reach up to 0.47.

---

## Lesson 1: Why search by meaning?

**The problem:** a sales rep asks Claude, *"Can a shop send back a broken carton?"* The company's returns policy says (`policies/standard/returns.md`):

```
3. Damaged or faulty goods must be reported within 3 days of delivery,
   with a photo, and are replaced free of charge.
```

The question says **"send back"** and **"broken"**. The rule says **"damaged"** and **"replaced"**. They share **almost no words** — but they **mean** the same thing.

**The picture:** a **search box** that only matches exact words would find nothing. A good **shop assistant** understands what you *mean* and walks you to the right shelf.

| | Search by words | Search by meaning |
| --- | --- | --- |
| "send back a broken carton" | ❌ no shared words with rule 3 | ✅ finds rule 3 |
| How | Matches letters | Compares **meaning** |

Step 8 adds **search by meaning** to the server, for each company's own **policies** (discounts, returns, credit terms). The new tool is **`search_sales_policy`**: it returns the matching rule **with its document and line number**, so the answer can be checked — or says plainly that the policies don't cover the question.

### My discussion

> **Question:** a user asks "Can a customer get money back for an unopened box?" The returns rule 1 says "A customer may return unopened goods within 14 days of delivery for a full refund." Which search finds it more reliably — by words or by meaning — and why?
>
> **I asked:** how long the remaining steps are compared with Step 7 — Step 8 is the same size (8 lessons) and is the last big one; every later step is shorter, about 62 lessons for Steps 8–19 in all. I then asked to see Lesson 1 again before answering.
>
> **My answer:** "Search by meaning, because 'money back' and 'full refund' mean the same."
>
> **Feedback:** Correct — the two phrases share no words, so a word search would miss the rule, while search by meaning finds it.

---

## Lesson 2: Embeddings — turning meaning into numbers

**The picture: map coordinates for meaning.** Every place on a map has coordinates, and places that are **near each other** have **similar** coordinates. An **embedding** gives every piece of text a position on a "map of meaning": texts that **mean** similar things get positions that are **close together**.

```
"send it back"        → [0.12, -0.40, 0.88, …]   ┐
"return the goods"    → [0.11, -0.38, 0.85, …]   ┘ close together: similar meaning
"credit terms 30 days"→ [-0.70, 0.22, 0.05, …]     far away: different meaning
```

*(Numbers illustrative.)*

- An embedding is a list of **1,024 numbers** (`src/embedding-check.ts:7`: `DIMENSIONS = 1024`).
- It is made by a model called **bge-m3**, running on **Cloudflare Workers AI** (`REAL_MODEL = "@cf/baai/bge-m3"`, `embedding-check.ts:10`).
- The Worker reaches it through an **`AI` binding**, just like KV or D1 (`wrangler.jsonc:115`):

```jsonc
"ai": { "binding": "AI", "remote": true }
```

```ts
env.AI.run(REAL_MODEL, { text: texts })      // src/embed.ts:67 — text in, numbers out
```

**How close is close?** The search measures the angle between two lists of numbers — **cosine similarity**: **1** means pointing the same way (same meaning), lower means less alike.

**One strict rule** (`src/embed.ts:7`):

```ts
// THE QUESTION AND THE PASSAGES MUST COME FROM THE SAME MODEL. Each model has
// its own way of placing meaning in numbers. Numbers from one model, compared
// with numbers from another, compare nothing.
```

Two different maps can't be compared — like mixing coordinates from two different map systems. So every stored embedding records **which model made it**, and a search only reads rows from the **same** model.

**In tests** there's no network, so a **stand-in embedder** is used instead (`src/test-embedder.ts`).

### My discussion

> **I asked** to see Lesson 2 in full again before answering (it was given in full, with the added picture: comparing coordinates from two maps is like comparing a Karachi street address with a Lahore one by house number alone).
>
> **Question:** a user's question is turned into numbers with model A, but the policies were stored with model B. Why would the search be wrong, even though the database still returns a "nearest" rule?
>
> **My answer:** "Because different models make different maps, so the numbers don't match."
>
> **Feedback:** Correct. And the danger is that the database would still return *something* as "nearest" — a confident, wrong rule. That is why each stored embedding records its model, and a search only compares rows of the same model.

---

## Lesson 3: pgvector — storing the numbers in Neon

**The picture:** a **filing cabinet** where each card holds a rule **and**, clipped to it, its **map coordinates**. To find the rule closest to a question, you compare the question's coordinates with every card's — and the cabinet can do that comparison for you.

**pgvector** is an add-on for Postgres that adds a column type for embeddings, `vector(1024)`, and a way to measure the distance between them. No separate "vector database" is needed — it is **the same Neon database** (`db/migrations/0013_policies_and_search_by_meaning.sql:24`):

```sql
create extension if not exists vector;
```

**Each rule of a policy is one row** in `policy_passages` (`0013…sql:43`):

```sql
create table policy_passages (
  org_id          text         not null,     -- the company (same idea as every table)
  document_id     ...,                       -- which policy document
  line            integer      not null,     -- which line the rule starts on → for citing
  content         text         not null,     -- the rule's text
  embedding       vector(1024) not null,     -- its 1,024 numbers
  embedding_model text         not null,     -- which model made them (Lesson 2's rule)
  primary key (org_id, document_id, line),
  ...
);
```

**The same protection as every other table:**

- `org_id` is in the **primary key** — the composite key idea from Step 5;
- **row-level security is forced**, with the same sticky-note policy from Step 6 (`0013…sql:82`);
- the company and its embedding sit **on the same row** — there is no second place where the numbers are stored, so there is no second place to guard.

Migration `0014_vector_index.sql` adds an **index** so the database can find the nearest rows quickly without comparing every single row.

### My discussion

> **Question:** company A searches its policies. Could the search ever return a rule from company B's policies? Which two protections from earlier steps stop it?
>
> **My answer:** "Row-level security will stop company A from reaching company B's policies, and every database query has a WHERE clause to filter its query."
>
> **Feedback:** Correct — Step 6's **two locks**. The search query itself starts `where p.org_id = $1`, and row-level security is forced on both policy tables. The tests check each lock with the other one removed.

---

## Lesson 4: `search_sales_policy` — finding the rule and citing it

**The picture:** a good assistant doesn't just say "returns are fine" — they say **"see the Returns policy, rule 3"**, so you can check it yourself.

**The search query** (`src/search-sql.ts`, `POLICY_SEARCH_SQL`):

```sql
select p.document_id                              as document,
       d.title                                    as title,
       p.line                                     as line,
       p.content                                  as content,
       (1 - (p.embedding <=> $2::vector))::float8 as similarity
from policy_passages p
join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
where p.org_id = $1 and p.embedding_model = $3     -- my company, and the same model
order by p.embedding <=> $2::vector                -- nearest first
limit $4                                           -- at most 3
```

| Piece | Means |
| --- | --- |
| `$1` | The company — from the pass, as always |
| `$2` | The **question's** embedding (its 1,024 numbers) |
| `$3` | The model's name — only rows of the **same** model (Lesson 2) |
| `<=>` | pgvector's **distance**: 0 = same direction. So **similarity = 1 − distance**, higher is closer |
| `limit` | At most **3** passages (`MOST_PASSAGES = 3`) |

**What comes back:** up to 3 rules, each with its **document, line, text and similarity** — so Claude can answer *"Returns policy, line 3: damaged goods must be reported within 3 days…"* and the user can check it.

**Why small passages:** each passage is **one rule**, so a citation points at something a person can check in seconds.

### My discussion

> **Question:** why does each answer include the document and line number, instead of just the rule's text?
>
> **My answer:** "So that the user can check it themselves, and search quality is now measurable."
>
> **Feedback:** Both right — and the second point is a sharp one. Because every rule has a document and a line, a test can say *"for this question, the right answer is Returns, line 3"* and check whether the search found it. That is exactly what the question set in Lesson 7 does.

---

## Lesson 5: Abstaining — saying "the policies don't cover this"

**The picture:** a good new employee who doesn't know the answer says **"I'm not sure — please ask the manager"**, instead of **making something up** that sounds right.

The search **always** finds a "nearest" rule — even for an off-topic question like *"What is the capital of France?"* So the tool needs a **minimum closeness**: the **threshold**. Below it, it returns **no rule at all** and says so. This is called **abstaining**.

The tool's reply when nothing is close enough (`src/search-policy-tool.ts:32`):

```
No rule in your company's policies is close enough to this question. Tell the user
that the policies do not cover it, and that they should ask their manager. Do not
answer it from general knowledge.
```

…with `abstained: true` and an empty list of passages.

**How the line was chosen — measured, not guessed** (`step-08-semantic-search-pgvector/NOTES.md:66`). With the real model:

| | Similarity |
| --- | --- |
| The **right** rule for a real question | **0.63 or more** |
| The best rule for an **off-topic** question | **0.47 or less** |
| **The threshold chosen** | **0.55** — in the middle of the gap |

**Why abstaining matters:** a wrong rule given with confidence can **cost a customer money** (a discount the company doesn't allow). *"Not covered — ask your manager"* costs nothing.

**The tool's description also tells Claude** (`search-policy-tool.ts:44`): *"Answer ONLY from the rules returned, and cite the document title and the line… When abstained is true … do not answer from general knowledge."*

**One honest limit, also in the description:** search by meaning compares **meaning, not amounts** — it doesn't know that 20% is more than 15%, so Claude must compare the numbers in a rule with the user's numbers itself.

### My discussion

> **Question:** a user asks "What's our policy on staff holidays?" The closest rule scores 0.41. What does the tool return, and what should Claude tell the user?
>
> **My answer:** "It abstains; Claude says ask your manager."
>
> **Feedback:** Correct. 0.41 is below 0.55, so the tool returns `abstained: true` with no rules, and Claude says the policies don't cover it and to ask the manager — without inventing an answer from general knowledge.

---

## Lesson 6: Two more tools — adding policies, and finding products

### `add_policy_document` — admins only

**The picture:** only the **office manager** may pin a new rule sheet on the notice board, and pinning a newer version **replaces** the old one.

From `step-08-semantic-search-pgvector/NOTES.md:43`:

- It splits a document into **one passage per numbered rule**, embeds each one, and saves them.
- Loading a document again **replaces** the earlier version **in one transaction** (Step 6's all-or-nothing), so calling it twice changes nothing more.
- A **member** gets a clear 403-style error (the admin check from Step 4).
- Limits keep it small (Step 2's input rules): at most 12,000 characters, at most 60 rules, each rule at most 600 characters — anything else is turned away with words saying what to send instead.
- The question or rule is embedded **before** the database transaction opens, so a slow call to the model never holds a database connection.

### `find_products` — by name **and** by meaning

**The picture:** asking a shop assistant for *"something to wash clothes with"* (meaning) or for *"the 950g one"* (exact words).

- **Words first:** a product whose name holds every word comes first — *"950g tea"* finds *Black Tea 950g*. Sizes and codes like "950g" or "x10" have no **meaning** to compare; they must match **exactly**.
- **Then meaning:** products whose description is close in meaning — *"something to wash clothes with"* finds the detergent.
- At most **5** products.
- **An honest limit:** a one-sentence product description is little to compare. *"Something for keeping vaccines cold"* brought back **Mango Juice**, because of the word "cold". So the product threshold is lower (0.5), and the tool tells Claude that a product found by meaning is **only a candidate** — read its description first (`NOTES.md:70`).

Using **words and meaning together** like this is called **hybrid search**.

### My discussion

> **Question:** a user asks `find_products` for "x10 matchboxes". Why does the tool try exact words first, instead of only meaning?
>
> **My answer:** "Because x10 has no meaning; it must match exactly."
>
> **Feedback:** Correct. A pack size or a code is a mark, not a meaning, so it has to be matched letter for letter.

---

## Lesson 7: The question set — a practice exam for the search

**The picture:** a **practice exam with an answer key**. Every time the code changes, the search sits the exam again, and if its score drops, the change is stopped.

**The exam** is `evals/retrieval.json`: **12 questions**, 6 for each of two companies — **5** their policies answer, and **1** they don't. Each question is in **a user's own words**, not the policy's, and comes with the right answer:

```json
{ "policies": "standard",
  "question": "How much can I take off the price without asking my boss?",
  "expect": { "document": "discounts", "line": 5 } }
```

…and line 5 of `policies/standard/discounts.md` is the rule *"1. A salesperson may give a discount of up to 15% on an order without asking anyone."* (Line 5 of the **file** — the title and owner come first.)

A question the policies do **not** answer expects the search to **abstain**:

```json
{ "policies": "standard",
  "question": "How many days of annual leave do staff get?",
  "expect": "abstain" }
```

**Two scores come out** (`step-08-semantic-search-pgvector/NOTES.md:53`):

| Score | Must reach | Stand-in embedder | Real model (`bge-m3`) |
| --- | --- | --- | --- |
| **Found in the top three** | 10 of 10 | 10 of 10 | 10 of 10 (8 first, 2 second) |
| **Abstained** when it should | 2 of 2 | 2 of 2 | 2 of 2 |

**When it runs:**

- `npm run eval:retrieval` — on my computer, with the real model;
- `npm test` — every test run;
- **CI** — `.github/workflows/step-08-retrieval.yml` runs it on GitHub on every push, and **fails** if either score drops below what `mustReach` says (10 and 2).

This answers my Lesson 4 point: because every rule has a **document and a line**, search quality is **measurable** — the exam checks the exact document and line.

### My discussion

> **Question:** someone changes the threshold from 0.55 to 0.30. Which of the two scores would probably drop, and why?
>
> **My answer:** "The threshold is lower, which means the abstain score is lower now, and instead of directly saying that it doesn't know, it can give a near-random answer, which can lower the quality."
>
> **Feedback:** Exactly right. The best off-topic rules scored up to 0.47 — above 0.30 — so the search would return a rule instead of abstaining. The abstain score would fall from 2 of 2, and CI would **fail** and stop the change.

---

## Lesson 8: Keeping search inside one company, and decision cards

### Isolation — proven by tests

**The picture:** two companies keep their rule books in the same library, and the librarian **only ever hands you your own company's book** — even if you quote the other company's rule word for word.

`tests/tenancy/search.test.ts` tries to break it, for example:

| Test (`tests/tenancy/search.test.ts`) | Proves |
| --- | --- |
| *"never returns another company's passage, whatever is asked"* (line 108) | No leaks for any question |
| *"does not find another company's rule, even when asked in that rule's exact words"* (line 133) | Knowing the text doesn't help |
| *"answers the enterprise company from its own database only"* (line 154) | Step 7's tenant router works for search too |
| *"keeps the companies apart by the query alone, with row-level security out of the way"* (line 166) and *"…by row-level security alone…"* (line 219) | **Each of the two locks** works by itself |
| *"tells a company with no policies that it has none, although its neighbours in the same tables have plenty"* (line 191) | Never borrows another company's rules |

**Other protections** (`step-08-semantic-search-pgvector/NOTES.md:34`):

- The company comes from the **pass**; no tool takes a company as input.
- The server's database user **cannot edit a rule** — it has no `UPDATE` right; a document can only be replaced whole.

**Proof in numbers** (`NOTES.md:99`, `NOTES.md:172`): **518 tests** pass (105 on tenancy), and **55 of 55** planted bugs were caught.

### Decision cards

| # | Decision | Who decided | Why | Trade-off |
| --- | --- | --- | --- | --- |
| **21** | **pgvector in the same Neon tables**, under the same row-level security — no separate vector database | 📘 Bootcamp (`AGENTS.md:44`) | One place to guard: the company sits on the same row as its numbers | Postgres does the vector search, not a specialised service |
| **22** | **One passage per rule, cited by document and line** | 📘 Bootcamp (`AGENTS.md:174`: "Search tools cite document and line") | A person can check the answer in seconds, and the question set can check it exactly | Policies must be written as numbered rules |
| **23** | **Abstain below a measured threshold** (0.55 for policies) | 📘 Bootcamp asked to abstain; 🤖 the value was measured with the real model | A confident wrong rule can cost money; "not covered" costs nothing | A real question phrased very oddly could be refused |
| **24** | **A retrieval question set in CI** | 📘 Bootcamp (`AGENTS.md:174`: "measured by a retrieval question set in CI") | Search quality can't quietly get worse — a drop stops the change | The questions must be kept up to date with the policies |

**My defence point for Step 8 (milestone):** *a question is turned into numbers with the same model as the stored rules; the search compares only my company's rules (the query's `org_id = $1` and row-level security); it returns the rule with its document and line, or abstains below a measured threshold — and the question set in CI proves the quality, while `tests/tenancy/search.test.ts` proves one company never finds another's rule.*

---

## My reflection (in my own words)

**Learned:** How search by meaning is different than search by words, and how an embedding turns meaning (text) into the numbers; a question is turned into numbers with the same model as the stored rules, otherwise they would fail. The search compares only the company's rules, using the WHERE filter and row-level security, and returns the rules with a proper reference of the document with its line number, so that the user can check the source. The search keeps the nearest rules that reach the threshold, and if none do, it says it doesn't know, ask the manager ("abstaining"). The question set in CI guards the quality, and the tenancy tests prove, for the cases they test, that one company does not find another company's rule.

**Hard:** It was thought-provoking how it set the certain threshold level. I understood the threshold using: right rules scored 0.63+, off-topic ones 0.47 or less, and 0.55 sits in the middle, which makes sense to me.

**Next on my own:** The pgvector docs on Neon (neon.com/docs), and book lessons 19.13–19.16.
