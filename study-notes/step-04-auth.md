# Step 04: Sign-in, Companies and Roles — Study Notes

> **What this step builds:** the Step 3 notes server behind sign-in. Claude and ChatGPT must sign in before they can use it; each user sees only their own notes; every user belongs to a company with a role (`admin` or `member`); an admin-only tool, `list_company_members`, refuses members. Live at `https://learn-mcp-step-04.translator.workers.dev/mcp`. First milestone of the bootcamp.
>
> **Code:** [`step-04-auth/`](../step-04-auth/) — `src/index.ts` (front door), `src/auth.ts` (sign-in server), `src/token.ts` (token check), `src/caller.ts` (who is calling), `src/companies.ts`, `src/members.ts`, `src/pages.ts`, `src/password.ts`, `src/notes.ts`; D1 tables in `migrations/`.
>
> **Builds on:** [Step 01](step-01-hello-world.md), [Step 02](step-02-tool-design.md), [Step 03](step-03-resources-and-prompts.md).

---

## How I studied this step

*2–3 December 2026.* Step 4 is the largest step so far, and the first milestone. I studied it one idea at a time; when the sign-in flow and Better Auth were hard to follow, I asked for simpler explanations with pictures, and I asked for the last lessons to be covered together so I could finish the step. I then asked for my defence chain to be explained link by link. Every lesson below is saved as it was taught, followed by my discussion: the question, my answer in my own words (spelling tidied, words unchanged), my own questions with the replies, and the feedback.

---

## 🎓 What I learned

*Studied 2 December 2026 from my own Step 4 code.*

**I can now explain:**

- **Authentication vs authorization.** Authentication answers *"who are you?"* (signing in with email and password). Authorization answers *"what may you do?"* — and a **role** is one kind of authorization rule, just like owning a note is another.
- **What happens without a token.** My server answers `401` with a `WWW-Authenticate` header whose `resource_metadata` tells the client where to sign in. That is how Claude detected that my server needs sign-in.
- **The sign-in flow in four moves:** call without a token → sign in on my server's page in the browser → the browser hands Claude a one-time code → Claude trades the code for a token.
- **Why a stolen code is useless (PKCE).** The code only works together with a secret word that only Claude holds. I also learned that the browser carries only the **code**, never the token.
- **Where sign-in lives.** Better Auth is a ready-made sign-in library running inside my own Worker at `/api/auth`; the front door (`index.ts`) sends each visitor to the right place, and sign-in data lives in D1.
- **KV vs D1.** KV is a key-value store: it fetches by an exact key or lists keys by prefix, but cannot search inside values, and can be up to a minute old. D1 is a SQL database: it searches and links data, and is always current. So company settings fit KV, and members and roles belong in D1.
- **How every call is checked.** The token's signature, issuer, audience (`/mcp`), expiry and type are checked on every request; an expired token gets `401`, and Claude uses its refresh token to get a new one.
- **Who is calling.** The user and company come from the verified token; the role is read from D1 on every call, so a removed or demoted person loses access on the very next call.
- **How notes stay private.** Every key starts `org:<company>:user:<user>:`, built in one place; another user's note answers exactly like a missing one.

**My defence chain for Step 4** (tenant isolation): company chosen when connecting → written into the token as `org_id` → read in `caller.ts` → placed at the start of every note's key → proven by `test/isolation.test.ts`.

---

## Lesson 1: Why sign-in? Who you are vs what you may do

**Remember the problem I spotted in Step 2:** anyone with the URL could see **every** note. A real client like Stockroom would never accept that.

**The simple picture: a hotel.** 🏨

| At the hotel | In the server | Name |
| --- | --- | --- |
| You show your **ID at reception** | You **sign in** with email and password | **Authentication**: *who are you?* |
| You get a **key card** | Claude gets an **access token** | |
| Your card opens **room 204, not 205** | Your token reaches **your notes, not others'** | **Authorization**: *what may you do?* |
| The **manager's card** opens the staff office | An **admin** may use `list_company_members`; a member may not | **Roles** |
| The card **stops working** after checkout | The token **expires** after 10 minutes | |

People mix up the two words, but they're different questions:

- 🪪 **Authentication** asks *"Are you really Wania?"*
- 🔑 **Authorization** asks *"OK, you're Wania. Which doors may you open?"*

**What Step 4 promises.** This is the "Done when" line at the top of `step-04-auth/NOTES.md:3`:

> *Claude and ChatGPT must sign in before they can use the server, each user sees only their own notes, a member is refused the admin tool, and the tests prove one user cannot read another's note.*

That one sentence covers every idea in this step:

| Part of the sentence | Idea |
| --- | --- |
| "must sign in" | Authentication |
| "sees only their own notes" | Authorization |
| "a member is refused the admin tool" | Roles |
| "the tests prove…" | Proof, not just a promise |

**Why it's also a milestone:** from here on, every step serves **many companies** at once. Sign-in is the foundation for keeping them apart.

### My discussion

> **Question:** Authentication or authorization? (a) Claude opens a page where you type your email and password. (b) A signed-in **member** calls `list_company_members` and is refused, because only admins may. (c) You ask for a note that belongs to another user, and get "not found".
>
> **I said:** "I don't get your question."

**The question, more simply:** each situation answers **one of two questions**:

- 🪪 **"Who are you?"** This is **authentication** (proving your identity, like showing your ID at reception).
- 🔑 **"What are you allowed to do?"** This is **authorization** (which doors your key card opens).

An example answer:

> A hotel guard checks your ID card at the entrance. → 🪪 **"Who are you?"** → authentication.

> **My answer:** "a authentication, b role, c authorization"
>
> **Feedback:** Very close. (a) 🪪 and (c) 🔑 are right. For **(b)**, the **role** is the *reason* for the refusal, but the *question* being answered is still 🔑 **"What are you allowed to do?"**, so (b) is **authorization** too. A role is one kind of authorization rule.

| | Question | Answer |
| --- | --- | --- |
| (a) typing email and password | Who are you? | 🪪 Authentication |
| (b) member refused the admin tool | What may you do? (decided by your **role**) | 🔑 Authorization |
| (c) someone else's note refused | What may you do? (decided by **ownership**) | 🔑 Authorization |

---

## Lesson 2: The access token, a hotel key card

**The simple picture:** after reception checks your ID, you get a **key card**. You don't show your ID at every door. You just tap the card. An **access token** is Claude's key card for the server.

### What's written on the card

A token is a long piece of text in a format called **JWT** (JSON Web Token). Inside, it says things like this (example values):

```json
{
  "sub": "user_abc",                        // WHO: the user
  "org_id": "org_xyz",                      // WHICH COMPANY this connection is for
  "aud": "https://learn-mcp-step-04…/mcp",  // WHICH DOOR it's made for: only /mcp
  "iss": "https://learn-mcp-step-04…",      // WHO MADE IT: the sign-in server
  "azp": "https://claude.ai/…",             // WHICH APP it was given to: Claude
  "exp": 1764680000                         // WHEN IT EXPIRES: 10 minutes after it's made
}
```

Plus a **signature**, like the hotel's **stamp**. Only the server can make it. If anyone changes even one letter, the stamp no longer matches.

### How Claude shows the card

Every request to `/mcp` carries a header:

```
Authorization: Bearer eyJhbGciOi…   (the token)
```

**"Bearer"** means *"whoever holds this card"*. That's also why a token must never leak: anyone holding it gets in.

### No card? The server says where reception is

`src/index.ts:182`:

```ts
const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
if (!token) return unauthorized(resource);     // no card → 401
```

`unauthorized` (`index.ts:217`) answers **401** with a header that points the way:

```
WWW-Authenticate: Bearer resource_metadata="https://…/.well-known/oauth-protected-resource/mcp"
```

That's like a sign on the door saying **"No card? Reception is this way →"**. Claude follows it to find the sign-in page. That's exactly how Claude **detected** that the server needs sign-in (the screenshot `claude-detected-sign-in.png`).

### My discussion

> **Question:** Claude calls `/mcp` **without** a token. What number does the server answer with, and how does Claude find out **where to sign in**?
>
> **My answer:** "Don't give reception example, just tell me straight so that we finish lessons straight. Ans: Claude reply with unauthorized 401 `WWW-Authenticate: Bearer resource_metadata="https://…/.well-known/oauth-protected-resource/mcp"` and it will know that I have to route it to sign-in."
>
> **Feedback:** Correct, with one fix: it's **the server** that replies **401**, not Claude. Claude **reads** the `WWW-Authenticate` header and follows `resource_metadata` to find where to sign in.

---

## Lesson 3: The sign-in flow (OAuth with PKCE)

This is the standard **OAuth authorization code flow with PKCE** (`NOTES.md:52`):

```mermaid
sequenceDiagram
    participant C as Claude
    participant B as Your browser
    participant S as Your Worker
    C->>S: POST /mcp (no token)
    S-->>C: 401 + WWW-Authenticate (resource_metadata)
    C->>S: GET /.well-known/oauth-protected-resource/mcp
    S-->>C: "my sign-in server is /api/auth"
    C->>B: open the sign-in page (+ code_challenge)
    B->>S: email + password, choose company, Allow
    S-->>B: redirect to Claude with a one-time code
    B->>C: the code
    C->>S: swap code + code_verifier for tokens
    S-->>C: access token (10 min) + refresh token
    C->>S: POST /mcp with Authorization: Bearer <token>
```

**In order:**
1. Claude calls `/mcp` with no token, and the server answers `401` plus `resource_metadata`.
2. Claude reads that document and learns the sign-in server is **the same Worker**, at `/api/auth`.
3. Claude opens the sign-in page in the browser. You sign in or create an account.
4. If you belong to more than one company, you **choose one**. Then you **allow** Claude on the consent page.
5. The browser goes back to Claude with a **one-time code**.
6. Claude swaps the code for an **access token** (10 minutes) and a **refresh token** (used once, for a new access token later).
7. Every request to `/mcp` from then on carries `Authorization: Bearer <token>`.

### PKCE: why a stolen code is useless

- At the **start** (step 3), Claude makes a random secret (`code_verifier`) and sends only its **hash** (`code_challenge`).
- At the **end** (step 6), Claude must send the **original secret** with the code.
- The server hashes it and compares the result with the hash from the start. If someone stole the code in between, they don't have the secret, so they get no token.

This matters because Claude holds no password of its own (a **public client**).

### How the app identifies itself

Claude and ChatGPT never registered with the server. Each one introduced itself with a **metadata document at a web address** (`NOTES.md:44`):
- Claude: `https://claude.ai/oauth/mcp-oauth-client-metadata`
- ChatGPT: `https://chatgpt.com/oauth/client.json`

The server fetches that document to learn the app's name and its **allowed return address** (for example `https://claude.ai/api/mcp/auth_callback`). This is called **CIMD** (Client ID Metadata Document), and it's what the bootcamp prefers. Dynamic registration is only the fallback.

### My discussion

> **Question:** An attacker steals the one-time **code** from step 5. Why can't they swap it for a token?
>
> **I said:** "I didn't understand it."

**The short version — signing in, in 4 moves:**

1. **Claude calls `/mcp` without a token.** The server answers **401**: "sign in first, here's where."
2. **Claude opens the server's sign-in page** in the browser. You type email and password, pick a company, and click **Allow**.
3. **The browser gives Claude a one-time code.**
4. **Claude trades that code for a token.** From now on, every call carries the token.

That's all OAuth is: **sign in once, get a token, use the token.**

**Three useful facts:**

- **The token lasts 10 minutes.** Claude also gets a **refresh token** to get a new one quietly, so you don't sign in again.
- **PKCE** means Claude keeps a **secret word** while you sign in. The code from move 3 only works **together with that secret word**, so a stolen code alone is useless.
- **Claude and ChatGPT don't register.** They identify themselves with a web address (for example `https://claude.ai/oauth/mcp-oauth-client-metadata`), and the server reads it to check who they are.

> **Question again:** Someone steals the one-time code from move 3. Why can't they get a token with it?
>
> **My answer:** "because browser give that token and without that token code is useless so nothing will work"
>
> **Feedback:** Not quite. A thief who steals the **code** still can't get a token, because:

> **code + Claude's secret word → token**

The thief has the code but **not the secret word**, which only Claude knows. So the server refuses them. That's PKCE.

(Also, the browser never gives out a **token**. It only carries the **code**. Claude gets the token itself in move 4.)

---

## Lesson 4: Better Auth and D1

**Better Auth** is a TypeScript library that turns the Worker into a **sign-in server**. It runs **inside the same Worker** at `/api/auth`, so there's no separate service to host.

It's switched on with **plugins** (`src/auth.ts:100`):

| Plugin | What it gives |
| --- | --- |
| `emailAndPassword` | Sign-up and sign-in with email and password |
| `jwt()` | Signs the tokens |
| `organization({ creatorRole: "admin" })` | Companies and roles. Whoever creates a company is its **admin** |
| `mcp({ resource })` | Makes it an OAuth server whose tokens work **only for `/mcp`** |

**D1** is Cloudflare's **SQL database**. Here it holds **only sign-in data**. It's connected like KV, with a binding in `wrangler.jsonc`:

```jsonc
"d1_databases": [{ "binding": "DB", "database_name": "learn-mcp-step-04-auth", ... }]
```

Better Auth creates **16 tables** in it (`migrations/0001_auth_tables.sql`). The important ones:

| Table | Holds |
| --- | --- |
| `user` | People (name, email) |
| `organization` | Companies |
| `member` | **Who is in which company, and their role** |
| `oauthClient` | Apps that connected (Claude, ChatGPT) |
| `oauthAccessToken`, `oauthRefreshToken` | Issued tokens |
| `jwks` | The keys that sign tokens |

`migrations/0002` was written **by hand**: one person can be in a company **only once** (one role). That's because the role is read on every request, and two rows would make the role random.

**The secret:** `BETTER_AUTH_SECRET` is set with `wrangler secret put`, never in code. `wrangler.jsonc` lists it as `required`, so deploying without it fails.

**Why D1 and not KV?** KV can be **up to a minute old**. A removed member must be locked out **on the next call**, and "who is in which company" is **linked data** (user ↔ member ↔ company), which SQL handles well.

### My discussion

> **Question:** An admin removes Ali from the company. Why would it be a problem if the `member` table were in **KV** instead of D1?
>
> **I asked:** "How it do that and also teach in simple words and use analogies like before because I am unable to understand anything now: 'Better Auth is a TypeScript library that turns your Worker into a sign-in server. It runs inside the same Worker at /api/auth, so there's no separate service to host.'"

#### What Better Auth is, simply

**Think of the Worker as an office building.** Until Step 3 it had **one counter**, `/mcp`, where Claude asks for notes. Anyone could walk up to it.

In Step 4 the building gets a **security office**. It:
- creates accounts (sign up)
- checks passwords (sign in)
- gives out **passes** (tokens) that the `/mcp` counter checks

**Better Auth is that security office, bought ready-made.** A **library** is code someone else already wrote, which you install instead of writing it yourself. It's like buying a tested lock for your door instead of making one. It's installed with npm (`step-04-auth/package.json`):

```json
"better-auth": "1.7.29"
```

You don't build the security office. You **tell it your rules** (the plugins and settings in `src/auth.ts`).

#### "Inside the same Worker at `/api/auth`"

It means the security office is **inside your own building**, not in another building you'd have to rent. `/api/auth` is just **its room number**.

The **front door** (`src/index.ts`) reads where each visitor wants to go and sends them to the right room:

| Visitor goes to | Room | What happens |
| --- | --- | --- |
| `/mcp` | 🧾 The notes counter | Only with a valid pass (`index.ts:70`) |
| `/api/auth/...` | 🛡️ The security office (Better Auth) | Sign up, sign in, issue passes (`index.ts:99`) |
| `/sign-in`, `/consent` | 📝 The forms people fill in | The pages seen while connecting |
| anything else | 🚫 | "Not found" |

The line that hands a visitor to the security office (`src/index.ts:99`):

```ts
if (url.pathname.startsWith("/.well-known/") || OPEN_AUTH_ROUTES.has(url.pathname)) {
  return await createAuth(env).handler(request);   // "security office, please handle this visitor"
}
```

#### Where the security office keeps its files

Every security office has a **filing cabinet**: who works here, which company they belong to, and their role. The filing cabinet is **D1**, Cloudflare's database, connected as `DB` in `wrangler.jsonc`.

```
The Worker (the building)
├── 🧾 /mcp          notes counter → checks your pass first
├── 🛡️ /api/auth     security office (Better Auth) → its files are in D1
└── 📝 /sign-in      the sign-in form
```

> **Question:** Which room does each visitor go to? (a) Claude calls `create_note` with its pass. (b) You type your password and click **Sign in**. (c) Someone visits `/admin`.
>
> **My answer:** "a /mcp, b /sign-in, c /api/auth" — and I asked: "D1 and KV are 2 different DB in Cloudflare, tell about them how they are different, when to use which one, tell in short simple words."
>
> **Feedback:**

| | My answer | Right room | Why |
| --- | --- | --- | --- |
| (a) | `/mcp` | ✅ `/mcp` | |
| (b) | `/sign-in` | ✅ half right | You **type** on the `/sign-in` **page**. When you click **Sign in**, the page sends your password to the security office, `/api/auth/sign-in/email` |
| (c) | `/api/auth` | ❌ **"Not found"** | `/admin` isn't a room in the building, so the front door turns the visitor away |

#### KV vs D1, in short

**🗄️ KV is a wall of labelled lockers.**
- You save something under a **label** and get it back by the **same label**. That's all.
- It's **copied to many cities**, so reading is very fast everywhere.
- But a change can take **up to a minute** to reach every city.
- It **can't search**. You can't ask "which lockers hold Karachi notes?"

**📊 D1 is a filing cabinet of spreadsheets (tables).**
- Data sits in **rows and columns**, like Excel.
- You can **search and connect** data: *"all admins of company X"*.
- It's **always up to date**, because there's one main copy.

**When to use which:**

| Ask yourself | If yes, use |
| --- | --- |
| Do I only **save and fetch by a name**, and is a **minute's delay OK**? | 🗄️ **KV** |
| Do I need to **search or link** data, or must it be **exactly right, right now**? | 📊 **D1** |

**In the server:**

| Data | Where | Why |
| --- | --- | --- |
| Notes (Steps 2–4) | KV | Fetched by label, and a small delay is fine |
| Users, companies, members, roles | D1 | Linked data, and it must be exactly right now |

This also answers the earlier question: if the **member list** were in KV, a **removed** person could still get in for **up to a minute**, until every city's copy caught up. With D1 they're locked out **on their very next call**. That's why sign-in data is in D1.

**One more for later:** from **Step 5** the **business data** (orders, customers, products) moves to a third store, **Neon**, a bigger "filing cabinet" (Postgres) built for a company's main records.

| Store | Picture | Used for |
| --- | --- | --- |
| 🗄️ KV | Labelled lockers | Small things fetched by name (notes, settings) |
| 📊 D1 | A small filing cabinet | Sign-in data only |
| 🏢 Neon (Step 5) | A big filing cabinet | The business's main records |

> **Question:** KV or D1? (1) A company's **settings** (currency, sales target), read on **every call** and changed **once a month**. (2) The list of **who belongs to which company**, and their **role**.
>
> **My answer:** "1. KV, 2. D1" — and I asked: "In technical terms D1 is database, what is KV? And if KV can't search ('It can't search. You can't ask which lockers hold Karachi notes?') then how it will do this? ('Do I only save and fetch by a name, and is a minute's delay OK?')"
>
> **Feedback:** Both right. (1) Settings go in **KV**, because they're read all the time and rarely change — Step 7 does exactly this, keeping a quick copy of the settings in KV under `org:<orgId>:settings`. (2) Members and roles go in **D1**.

#### In technical terms

| | Technical name | What it means |
| --- | --- | --- |
| **D1** | **SQL database** (relational, based on SQLite) | Tables with rows and columns, queried with SQL |
| **KV** | **Key-value store** (a simple NoSQL database) | Just pairs: **key → value**. Cloudflare calls it a *"global, low-latency key-value data store"* |

So **both are databases**. KV is the **simplest kind**: a giant dictionary.

#### "Fetch by name" vs "search": not the same thing

**Fetching by name** means you **already know the exact key**, so you open that one locker:

```ts
env.NOTES.get("note:note_8234567890123a1b2c3")   // ✅ "open locker 8234…"
```

KV can also **list keys that start with** something. That's how `list_notes` works:

```ts
env.NOTES.list({ prefix: "note:" })              // ✅ "show me lockers whose label starts with note:"
```

**Searching** means finding things by **what's inside them**, without knowing their keys: *"Which notes are about Karachi Foods?"* KV **can't look inside** the values. The only way is to **open every locker yourself** and check, which is slow. That's exactly why the Step 3 prompt told Claude to **list all notes and keep the Karachi ones itself**.

In **SQL** (D1 or Neon), the database does the searching in one line:

```sql
SELECT * FROM notes WHERE account = 'Karachi Foods';
```

| | 🗄️ KV | 📊 SQL (D1, Neon) |
| --- | --- | --- |
| Get one item by its exact key | ✅ | ✅ |
| List items whose **key** starts with… | ✅ | ✅ |
| Find items by **what's inside** them | ❌ | ✅ |

> **Quick check:** Which of these can KV do by itself? (1) Get the note with key `note:note_8234…` (2) Find every note whose text mentions **"discount"**
>
> **My answer:** "1. KV can do it, 2. KV can't do it"
>
> **Feedback:** Both correct. KV can fetch by exact key, but it can't search inside values.

---

## Lesson 5: Checking the pass on every request (`token.ts`)

**The picture:** a **guard** stands at the `/mcp` counter. Every time Claude walks up, the guard checks its pass, **every single time**, not just the first.

The guard checks **five things** (`step-04-auth/src/token.ts:28`):

| # | The guard asks | In code | Stops |
| --- | --- | --- | --- |
| 1 | Is the **stamp real**? | the signature | A fake or edited pass |
| 2 | Did **our** security office make it? | `issuer` | A pass from some other website |
| 3 | Is it a pass for **this counter**? | `audience: resource` (`/mcp`) | A pass made for a different service |
| 4 | Is it **still valid**? | `exp` (10 minutes) | An old or stolen pass |
| 5 | Is it the **right kind** of pass? | `typ: "at+jwt"` | Some other signed paper pretending to be a pass |

All five happen in one call (`token.ts:52`):

```ts
const { payload } = await jwtVerify(token, keys, {
  issuer: rules.issuer,          // 2. made by our office
  audience: rules.resource,      // 3. made for /mcp
  algorithms: ["EdDSA"],         // 1. the one stamp style we use
  typ: "at+jwt",                 // 5. an access token
  requiredClaims: ["exp", "sub", "azp"],   // 4. has an expiry, a user and an app
});
```

**How can the guard check the stamp without the secret?** The office stamps passes with a **private key** (secret, kept by the office). The guard checks them with the matching **public key**, which can **check** a stamp but **can't make** one. So `token.ts` never needs the secret (`token.ts:3`).

**If any check fails**, Claude gets **401** with a reason (`index.ts:191`):

> *"The access token is not valid for this server, or it has expired."*

### My discussion

> **Question:** Claude's pass is **15 minutes old**. Which check fails, what does the server answer, and what does Claude do next?
>
> **My answer:** "it will get expire and ask for refresh token" — and I asked to wind up the rest of the step without unnecessary information.
>
> **Feedback:** Right. The pass **expires** (check 4), the server answers **401**, and Claude **uses the refresh token it already holds** to get a new pass quietly, without signing in again.

---

## Lessons 6–11, together (as I asked, to finish the step)

**6. Who is calling?** (`src/caller.ts:43`) The guard reads **who you are** and **your company** from the pass, then looks up your **role** in D1 **on every call**:

```ts
SELECT role FROM member WHERE userId = ? AND organizationId = ?
```

The role is **never** written on the pass. So if an admin is demoted or removed, their **very next call** already knows.

**7. Companies.** Signing up creates **your own company**, with you as **admin**. If you're in several companies, you **choose one** while connecting, and it's written on the pass as `org_id`. **A tool never takes a company as input.**

**8. Private notes.** Every note's label starts with the company and the user (`caller.ts:73`):

```
org:<company>:user:<user>:note:<id>
```

Someone else's note gives the **same "not found"** as a note that doesn't exist, so nobody can even learn which ids are real.

**9. The admin-only tool.** `list_company_members` (`src/members.ts:91`):

```ts
if (caller.role !== "admin") → "Not allowed (403 Forbidden): only an admin of your company…"
```

**10. Other doors locked.** Only the Better Auth rooms needed are open (`OPEN_AUTH_ROUTES`), and everything else is "Not found". Passwords are stored **scrambled** (hashed), never as plain text. Sign-in attempts are **limited** to stop guessing.

**11. Proof.** There are **107 tests**. For example: *"answers 'not found' when another user asks for a note by its id"* and *"applies a change of role on the very next call, with the same token"*. The code was broken on purpose **22 ways**, and a test caught every one.

**Decision cards (as taught):**

| # | Decision | Why |
| --- | --- | --- |
| 6 | **Better Auth inside the Worker**, not a separate sign-in service | One thing to deploy. It's open source, with company logins (SSO) available later |
| 7 | **Role read from D1 on every call**, not written on the pass | A removed or demoted person loses access on the **next call**, not when the pass expires |
| 8 | **Company only from the pass**, never from tool input | Claude can't be tricked into asking for "company B's notes" |

**🎥 For the Step 4 defence video.** The grader asks for **one tenant-isolation decision**. For Step 4, explain this chain in your own words:

> company chosen when connecting → written on the pass (`org_id`) → read in `caller.ts` → put at the start of every note's label → proven by `test/isolation.test.ts`

### My discussion

> **I asked:** "Explain it more: company chosen when connecting → written on the pass (org_id) → read in caller.ts → put at the start of every note's label → proven by test/isolation.test.ts"

**Reply:** here's the chain step by step, with one example person and the real code at each link.

**The example:** Ayesha belongs to **two companies**, "Ayesha's company" and "Karachi Foods". Bilal is another user in his own company. Ayesha connects Claude.

```mermaid
flowchart LR
    A["1. Ayesha picks<br/>Karachi Foods"] --> B["2. Stamped on her pass<br/>org_id = Karachi Foods"]
    B --> C["3. caller.ts reads the pass<br/>+ checks D1 on every call"]
    C --> D["4. Every note key starts<br/>org:KarachiFoods:user:Ayesha:"]
    D --> E["5. Tests prove Bilal<br/>can't reach it"]
```

**1. The company is chosen when connecting.** While signing in, the server asks **"which company is this connection for?"** (`src/companies.ts:39`):

```ts
if (companies.length === 1) return companies[0];            // one company → no question
return companies.find((company) => company.id === chosenId); // several → the one she picked
```

With several companies, she sees the picker page (`/select-company`, set up in `src/auth.ts:140`). She **can't pick a company she isn't in**: `find` only searches **her own** list.

**2. It's written on the pass (`org_id`).** When the server makes her token, it writes the company into it (`src/auth.ts:167`):

```ts
customAccessTokenClaims: async ({ user, referenceId }) => {
  if (!companies.some((company) => company.id === referenceId)) throw …;  // still a member?
  return { org_id: referenceId };                                       // stamp it on the pass
}
```

- The pass is **signed**, so nobody can change `org_id` afterwards (Lesson 5's stamp check).
- This runs **every time a new pass is made**, including refreshes. If she has been removed, she gets **no new pass**.

**3. It's read in `caller.ts` on every call.** On each call, `resolveCaller` (`src/caller.ts:43`) reads **who** (`sub`) and **which company** (`org_id`) **from the verified pass**, then asks D1, *"is she still in that company, and what's her role?"*:

```ts
SELECT role FROM member WHERE userId = ? AND organizationId = ?
```

Result: `caller = { userId: "Ayesha", orgId: "KarachiFoods", role: "member" }`. Every tool receives this. **No tool has a "company" input**, so Claude can't ask for another company.

**4. It's put at the start of every note's label.**

```ts
// src/caller.ts:72
return `org:${caller.orgId}:user:${caller.userId}:`;
// src/notes.ts:53
noteKey(owner, id) → "org:KarachiFoods:user:Ayesha:note:" + id
```

Save, read, list and delete **all** go through `noteKey`. Ayesha's notes live in **her drawer only**. If Bilal learns her note id and asks for it:

```
Bilal's key → org:BilalsCompany:user:Bilal:note:<Ayesha's id>  → no such locker → "not found"
```

His own company and user are always at the front of the key, so he **can't build a key that reaches her drawer**.

**5. It's proven by `test/isolation.test.ts`.**
- **Line 41:** Bilal asks for Ayesha's note by its id. He gets an error, the note's text never appears, and the answer is **word for word the same** as for a note that doesn't exist.
- **Line 146:** the **same person in two companies**. A note saved while connected as one company is **invisible** when connected as the other.
- **Line 165:** someone tries to switch to a company they **don't belong to**. It's refused.

**The whole chain in one sentence:**

> The company is **never typed by Claude**: the server **stamps** it on the pass, **re-checks** it in D1 on every call, and **builds it into every key**, so a user can only ever open their own drawer, and the tests prove it.

> **Check:** Bilal knows Ayesha's note id is `note_123` and calls `get_note({ id: "note_123" })`. Write the **exact key** the server looks up for him.
>
> **My answer:** "it will look up pass with stamp and his id and company id in it"
>
> **Feedback:** The right idea: the server takes **Bilal's** user and company **from his stamped pass**. Here's the actual key it builds from them:

```
org:BilalsCompany:user:Bilal:note:note_123
└─ from his pass ─┘└ from pass┘    └ the id he typed ┘
```

Ayesha's note is stored under **her** key:

```
org:KarachiFoods:user:Ayesha:note:note_123
```

The two keys are different, so his lookup finds **nothing** and he gets "not found". **Knowing the id doesn't help, because the front of the key always comes from your own pass.**

---

## Decision cards (summary)

### Decision card 6: Better Auth inside the Worker

| | |
| --- | --- |
| **Problem** | The server needs sign-in, companies and roles |
| **Options** | A separate sign-in service · Cloudflare's own OAuth library · **Better Auth inside the Worker** |
| **Choice** | Better Auth, at `/api/auth` in the same Worker, with its data in D1 |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: chosen because its open-source `@better-auth/sso` plugin offers the single sign-on enterprise clients expect) |
| **Why** | One thing to deploy; companies and roles built in; SSO available later |
| **Trade-off** | 16 sign-in tables to manage; a library to keep up to date |

### Decision card 7: the role is read from the database on every call

| | |
| --- | --- |
| **Problem** | Where should the user's role come from? |
| **Options** | Written into the token · **read from D1 on every call** |
| **Choice** | Read from D1 (`caller.ts:50`) |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: membership and role are re-checked on every request) |
| **Why** | A token cannot be taken back; a role in it would stay valid until it expires. From the database, a removal or demotion applies on the next call |
| **Trade-off** | One small database query per call |

### Decision card 8: the company comes only from the token

| | |
| --- | --- |
| **Problem** | How does the server know which company a call is for? |
| **Options** | A `company` input on tools · **only the verified token** |
| **Choice** | Only the token (`org_id`, chosen when connecting) |
| **Who decided** | 📘 Bootcamp (`AGENTS.md`: no tool, resource or prompt ever takes a company or user ID as input) |
| **Why** | The model — or text injected into the chat — cannot ask for another company's data |
| **Trade-off** | To switch company, the user connects again |

---

## Self-check questions

<details>
<summary>1. Authentication or authorization: a member is refused the admin tool?</summary>

Authorization — the role decides what they may do.
</details>

<details>
<summary>2. What does the server answer to a call without a token, and how does the client find where to sign in?</summary>

`401` with `WWW-Authenticate: Bearer resource_metadata="…"`; the client follows `resource_metadata`.
</details>

<details>
<summary>3. Why is a stolen sign-in code useless?</summary>

PKCE: the code only works together with a secret word that only Claude holds. The browser carries only the code, never the token.
</details>

<details>
<summary>4. Which room does a visit to <code>/admin</code> reach?</summary>

None — the front door answers "Not found".
</details>

<details>
<summary>5. Can KV find every note whose text mentions "discount"?</summary>

No. KV fetches by exact key or lists by key prefix; it cannot search inside values. SQL can.
</details>

<details>
<summary>6. Company settings, or members and roles — KV or D1?</summary>

Settings (read often, changed rarely): KV. Members and roles (linked, must be exact now): D1.
</details>

<details>
<summary>7. Claude's token is 15 minutes old. What happens?</summary>

The expiry check fails, the server answers `401`, and Claude uses its refresh token to get a new access token.
</details>

<details>
<summary>8. Why is the role not written into the token?</summary>

A token cannot be taken back. Reading the role from D1 on every call means a removal or demotion applies on the next call.
</details>

<details>
<summary>9. Explain one tenant-isolation decision for the defence.</summary>

Company chosen when connecting → token `org_id` → `caller.ts` → start of every note key → proven by `test/isolation.test.ts`. *(In my own words — a read-out script does not count.)*
</details>

---

## My reflection (in my own words)

**Learned:** Everyone with the URL right now can see anyone's notes, which in the practical world is not acceptable, so users must sign in before they can use the server, so that each user can see only their notes, within the limits of their rights. So we have 2 different things:

- Authentication: who are you?
- Authorization: what may you do?

A token is Claude's key card for server access → a token (JWT) is a long piece of text in a particular format that has certain information inside it (it is signed, and the signature only stops anyone changing it; anyone can read what is inside, but nobody can change it without breaking the signature), e.g. information about the user, which company this connection is for, the route, the sign-in server, which app it was given to and the expiry time, and a signature along with that. Every request to /mcp has a header with a bearer token for authorization and entry. The sign-in flow is with PKCE.

Flow of sign-in:

- Claude calls /mcp with no token, and the server responds with 401 unauthorized.
- Claude reads the document and reads about the sign-in server, and opens the sign-in page in the browser. The user creates an account and signs in.
- If the user belongs to more than one company, the user chooses one company while signing in, and then allows on the Claude page.
- The user gets a one-time code.
- Claude swaps it for an access token.
- Every request to /mcp now carries the bearer token in its header.

The token lasts only 10 minutes, and if someone steals the code they still can't get the token, because they won't have Claude's secret: code + Claude's secret = token. The browser carries the code, and Claude gets the token when it swaps the one-time code for an access token. In this step we used the Better Auth library to sign in.

D1 is Cloudflare's SQL database, which holds the sign-in data, connected like KV with a binding in `wrangler.jsonc`:

```jsonc
"d1_databases": [{ "binding": "DB", "database_name": "learn-mcp-step-04-auth", ... }]
```

Why we chose D1 and not KV: because KV can be up to a minute old (the copy concept I described earlier), and a newly added or removed member should be reflected immediately on the next call, and for this scenario a SQL database is the best fit. Also in KV we can't search anything; we can only call using a key and get the value.

Every time we make a request to /mcp, it checks for a valid token and then gives access to the server; it checks who the user is, their company, and their role in D1 (the role is not written in the pass/token, so it is checked from D1: `SELECT role FROM member WHERE userId = abc AND organizationId = xyz`).

Every note starts with the company and the user, `org:<company>:user:<user>:note:<id>`, so someone else's notes are not accessible anymore.

If a user is not an admin, they cannot perform any admin operation.

Sign-in attempts are also limited to a certain number, to stop guessing.

**Hard:** The PKCE concept, to visualize it in my head. The thief lacks the secret Claude made at the start and never sent through the browser. Only its fingerprint went through the browser. The short 4 moves and the thief example helped me.

**Next on my own:** The Better Auth docs, especially the organization plugin; the MCP authorization spec (modelcontextprotocol.io).
