# Step 04: Sign-in, Companies and Roles — Study Notes

> **What this step builds:** the Step 3 notes server behind sign-in. Claude and ChatGPT must sign in before they can use it; each user sees only their own notes; every user belongs to a company with a role (`admin` or `member`); an admin-only tool, `list_company_members`, refuses members. Live at `https://learn-mcp-step-04.translator.workers.dev/mcp`. First milestone of the bootcamp.
>
> **Code:** [`step-04-auth/`](../step-04-auth/) — `src/index.ts` (front door), `src/auth.ts` (sign-in server), `src/token.ts` (token check), `src/caller.ts` (who is calling), `src/companies.ts`, `src/members.ts`, `src/pages.ts`, `src/password.ts`, `src/notes.ts`; D1 tables in `migrations/`.
>
> **Builds on:** [Step 01](step-01-hello-world.md), [Step 02](step-02-tool-design.md), [Step 03](step-03-resources-and-prompts.md).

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

## Contents

1. [Authentication vs authorization](#1-authentication-vs-authorization)
2. [The access token](#2-the-access-token)
3. [The sign-in flow (OAuth with PKCE)](#3-the-sign-in-flow-oauth-with-pkce)
4. [Better Auth and D1](#4-better-auth-and-d1)
5. [KV vs D1](#5-kv-vs-d1)
6. [Checking the token on every request](#6-checking-the-token-on-every-request)
7. [Who is calling, companies and private notes](#7-who-is-calling-companies-and-private-notes)
8. [The admin-only tool and the other doors](#8-the-admin-only-tool-and-the-other-doors)
9. [Tests](#9-tests)
10. [Decision cards](#10-decision-cards)
11. [Self-check questions](#11-self-check-questions)

---

## 1. Authentication vs authorization

| Question | Name | In this server |
| --- | --- | --- |
| *Who are you?* | **Authentication** | Signing in with email and password |
| *What may you do?* | **Authorization** | Reaching only my own notes; the admin tool only for admins |

| Situation | Answer |
| --- | --- |
| Claude opens a page where I type email and password | Authentication |
| A signed-in **member** calls the admin-only tool and is refused | Authorization (decided by the **role**) |
| I ask for another user's note and am refused | Authorization (decided by **ownership**) |

**What Step 4 promises** — the "Done when" line of `step-04-auth/NOTES.md:3`:

> *Claude and ChatGPT must sign in before they can use the server, each user sees only their own notes, a member is refused the admin tool, and the tests prove one user cannot read another's note.*

| Part | Idea |
| --- | --- |
| "must sign in" | Authentication |
| "sees only their own notes" | Authorization |
| "a member is refused the admin tool" | Roles |
| "the tests prove…" | Proof, not only a promise |

---

## 2. The access token

An **access token** is what Claude shows on every call instead of signing in again. It is a **JWT** (JSON Web Token): signed data saying, for example:

```json
{
  "sub": "user_abc",                        // the user
  "org_id": "org_xyz",                      // the company this connection is for
  "aud": "https://learn-mcp-step-04…/mcp",  // made only for /mcp
  "iss": "https://learn-mcp-step-04…",      // made by my sign-in server
  "azp": "https://claude.ai/…",             // the app it was given to
  "exp": 1764680000                         // expires 10 minutes after it is made
}
```

The **signature** can only be made by my server; changing a single letter breaks it.

Every request to `/mcp` carries it in a header:

```
Authorization: Bearer <token>
```

"Bearer" means *whoever holds it* — so a token must never leak.

**No token → 401.** `src/index.ts:182`:

```ts
const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
if (!token) return unauthorized(resource);
```

`unauthorized` (`index.ts:217`) answers `401` with:

```
WWW-Authenticate: Bearer resource_metadata="https://…/.well-known/oauth-protected-resource/mcp"
```

The client follows `resource_metadata` to find where to sign in. This is how Claude marked "Sign in now" as **Detected** (`screenshots/claude-detected-sign-in.png`).

---

## 3. The sign-in flow (OAuth with PKCE)

**Four moves:**

1. **Claude calls `/mcp` without a token.** The server answers `401`: sign in first, here is where.
2. **Claude opens my server's sign-in page** in the browser. I type email and password, pick a company, and click **Allow**.
3. **The browser gives Claude a one-time code.**
4. **Claude trades the code for a token.** From then on every call carries the token.

That is OAuth: **sign in once, get a token, use the token.**

**Useful facts:**

- The access token lasts **10 minutes**. Claude also gets a **refresh token** that gets a new access token quietly, so the user does not sign in again. A refresh token works **once**.
- **Claude and ChatGPT do not register.** Each identifies itself with a web address — `https://claude.ai/oauth/mcp-oauth-client-metadata` and `https://chatgpt.com/oauth/client.json` — and my server reads it to learn the app's name and allowed return address (**CIMD**, Client ID Metadata Document). Registration is only the fallback.

### PKCE: why a stolen code is useless

> **code + Claude's secret word → token**

The thief has the code but **not the secret word**, which only Claude knows. So the server refuses them. That's PKCE.

(Also, the browser never gives out a **token**. It only carries the **code**. Claude gets the token itself in move 4.)

In detail: at the start Claude makes a random secret (`code_verifier`) and sends only its hash (`code_challenge`); when it trades the code it must send the original secret, and the server checks that it matches the hash. This matters because Claude is a **public client** — it holds no password of its own.

---

## 4. Better Auth and D1

**Picture:** the Worker is an office building. Until Step 3 it had one counter, `/mcp`. Step 4 adds a **security office** that creates accounts, checks passwords and issues passes (tokens).

**Better Auth is that security office, bought ready-made.** A **library** is code someone else wrote that you install instead of writing it (`"better-auth": "1.7.29"` in `package.json`); you only give it your rules. It runs **inside the same Worker**, in the room `/api/auth` — no separate service to host.

The front door (`src/index.ts`) sends each visitor to the right room:

| Path | Room |
| --- | --- |
| `/mcp` | The notes counter — only with a valid pass (`index.ts:70`) |
| `/api/auth/...` and `/.well-known/...` | The security office, Better Auth (`index.ts:99`: `createAuth(env).handler(request)`) |
| `/sign-in`, `/select-company`, `/consent` | The pages a person fills in while connecting |
| anything else (e.g. `/admin`) | "Not found" |

Typing a password happens on the `/sign-in` **page**; clicking **Sign in** sends it to the security office at `/api/auth/sign-in/email`.

Plugins (`src/auth.ts:100`):

| Plugin | Gives |
| --- | --- |
| `emailAndPassword` | Sign-up and sign-in with email and password |
| `jwt()` | Signs the tokens |
| `organization({ creatorRole: "admin" })` | Companies and roles; whoever creates a company is its admin |
| `mcp({ resource })` | An OAuth server whose tokens work only for `/mcp` |

**D1** is Cloudflare's SQL database, used **only for sign-in data**, connected by a binding:

```jsonc
"d1_databases": [{ "binding": "DB", "database_name": "learn-mcp-step-04-auth", ... }]
```

Better Auth creates 16 tables (`migrations/0001_auth_tables.sql`). The important ones:

| Table | Holds |
| --- | --- |
| `user` | People |
| `organization` | Companies |
| `member` | Who is in which company, and their role |
| `oauthClient` | Apps that connected (Claude, ChatGPT) |
| `oauthAccessToken`, `oauthRefreshToken` | Issued tokens |
| `jwks` | The keys that sign tokens |

`migrations/0002_one_membership_per_company.sql` was written by hand: a person can be in a company **only once**, with one role — the role is read on every request, and two rows would make it random.

**The secret** `BETTER_AUTH_SECRET` is set with `wrangler secret put`, never in code; `wrangler.jsonc` lists it as `required`, so a deploy without it fails.

**Why D1 and not KV:** KV can be up to a minute old, so a removed member could still get in for up to a minute; with D1 they are locked out on the **next call**. And "who is in which company" is linked data (user ↔ member ↔ company), which SQL handles well.

---

## 5. KV vs D1

| | 🗄️ KV | 📊 D1 |
| --- | --- | --- |
| Technical name | **Key-value store** (a simple NoSQL database) | **SQL database** (relational, based on SQLite) |
| Picture | A wall of labelled lockers | A filing cabinet of spreadsheets |
| Get one item by its exact key | ✅ `env.NOTES.get("note:note_8234…")` | ✅ |
| List items whose **key** starts with… | ✅ `env.NOTES.list({ prefix: "note:" })` | ✅ |
| Find items by **what is inside** them | ❌ (you would have to open every value yourself) | ✅ `SELECT * FROM notes WHERE account = 'Karachi Foods'` |
| Freshness | Copied to many cities; up to a minute old after a change | One main copy; always current |

**Fetching by name is not searching:** fetching means you already know the exact key; searching means finding items by their contents without knowing their keys. That is why Step 3's prompt makes the model list every note and keep the Karachi ones itself.

**When to use which:**

| Ask | If yes |
| --- | --- |
| Do I only save and fetch by a name, and is a minute's delay fine? | KV |
| Do I need to search or link data, or must it be exactly right now? | SQL |

| Data | Store |
| --- | --- |
| Notes (Steps 2–4) | KV |
| A company's settings, read on every call, changed rarely | KV (as a fast copy — Step 7 keeps them at `org:<orgId>:settings`) |
| Users, companies, members, roles | D1 |
| Business records: orders, customers, products (Step 5 on) | Neon (Postgres) |

---

## 6. Checking the token on every request

A guard at `/mcp` checks the pass on **every** call (`src/token.ts:28`):

| # | Check | Code | Stops |
| --- | --- | --- | --- |
| 1 | The stamp is real | the signature, `algorithms: ["EdDSA"]` | A fake or edited token |
| 2 | Our sign-in server made it | `issuer` | A token from another website |
| 3 | It was made for this door | `audience: rules.resource` (`/mcp`) | A token made for another service |
| 4 | It is still valid | `exp` (10 minutes) | An old or stolen token |
| 5 | It is an access token | `typ: "at+jwt"` | Another kind of signed paper |

```ts
const { payload } = await jwtVerify(token, keys, {
  issuer: rules.issuer,
  audience: rules.resource,
  algorithms: ["EdDSA"],
  typ: "at+jwt",
  requiredClaims: ["exp", "sub", "azp"],
});
```

**Private and public keys:** the sign-in server stamps tokens with a **private key** (secret); `token.ts` checks them with the matching **public key**, which can check a stamp but cannot make one. So the check never needs the secret (`token.ts:3`).

**A failed check** returns `401` with *"The access token is not valid for this server, or it has expired."* (`index.ts:191`). An **expired** token: Claude uses the refresh token it already holds to get a new one, without the user signing in again.

---

## 7. Who is calling, companies and private notes

**Who is calling** (`src/caller.ts:43`): the user and company come from the verified token; the **role** is read from D1 on **every** call:

```sql
SELECT role FROM member WHERE userId = ? AND organizationId = ?
```

The role is never stored in the token, so a demotion or removal applies on the **very next call**. No membership row → `401` *"You no longer belong to the company this connection was made for."*

**Companies:** signing up creates the person's own company, with them as admin (`organization({ creatorRole: "admin" })`). Someone in several companies chooses one while connecting, and it is written into the token as `org_id`. **No tool takes a company or a user as input** — a test checks every tool's schema for this.

**Private notes:** every key starts with the company and the user (`caller.ts:73`):

```
org:<company>:user:<user>:note:<id>
```

The prefix is built in one place, so each user can only reach their own keys. Ids are checked to be letters, digits, `_` and `-` only (`caller.ts:20`), because an id containing `:` could otherwise point into another user's keys. Another user's note answers exactly like a note that does not exist, so nobody can learn which ids are real.

### My defence chain, link by link

*Example: Ayesha belongs to "Ayesha's company" and "Karachi Foods"; Bilal is in his own company.*

```mermaid
flowchart LR
    A["1. Ayesha picks<br/>Karachi Foods"] --> B["2. Stamped on her pass<br/>org_id = Karachi Foods"]
    B --> C["3. caller.ts reads the pass<br/>+ checks D1 on every call"]
    C --> D["4. Every note key starts<br/>org:KarachiFoods:user:Ayesha:"]
    D --> E["5. Tests prove Bilal<br/>cannot reach it"]
```

| Link | What happens | Code |
| --- | --- | --- |
| 1. Chosen when connecting | One company → used automatically; several → the picker page. She can only pick from **her own** list | `companyForConnection`, `src/companies.ts:39`; `postLogin`, `src/auth.ts:140` |
| 2. Written on the pass | `org_id` is written into the signed token, after checking she still belongs — on every new token, refreshes included, so a removed person gets none | `customAccessTokenClaims`, `src/auth.ts:167` |
| 3. Read in `caller.ts` | Who (`sub`) and which company (`org_id`) come from the verified token; D1 confirms membership and gives the role on every call | `resolveCaller`, `src/caller.ts:43` |
| 4. Start of every key | `org:<orgId>:user:<userId>:note:<id>`; save, read, list and delete all use `noteKey` | `userKeyPrefix`, `src/caller.ts:72`; `noteKey`, `src/notes.ts:53` |
| 5. Proven by tests | Another user's note id → "not found", word for word like a missing note (line 41); one person's notes kept apart company by company (line 146); a company the person is not in cannot be chosen (line 165) | `test/isolation.test.ts` |

**Why a known id does not help.** Bilal learns that Ayesha's note id is `note_123` and calls `get_note({ id: "note_123" })`. The server takes **Bilal's** user and company from **his** stamped pass, and builds this key:

```
org:BilalsCompany:user:Bilal:note:note_123
└─ from his pass ─┘└ from pass┘    └ the id he typed ┘
```

Ayesha's note is stored under **her** key:

```
org:KarachiFoods:user:Ayesha:note:note_123
```

The two keys are different, so his lookup finds nothing and he gets "not found". **Knowing the id doesn't help, because the front of the key always comes from your own pass.**

> **In one sentence:** the company is never typed by the model — the server stamps it on the pass, re-checks it in D1 on every call, and builds it into every key, so a user can only open their own drawer, and the tests prove it.

---

## 8. The admin-only tool and the other doors

`list_company_members` (`src/members.ts:91`):

```ts
if (caller.role !== "admin") {
  // "Not allowed (403 Forbidden): only an admin of your company can list its members,
  //  and your role is member. Calling this tool again will give the same answer…"
}
```

The message tells the model that retrying will not help — a recoverable error, as in Step 1.

**The other doors:**

- Only the Better Auth routes this step uses are open (`OPEN_AUTH_ROUTES`, `index.ts:46`); everything else answers "Not found" — so Better Auth's own "list members" or "change role" routes cannot be reached.
- Passwords are stored **hashed** (scrambled, one way), never as plain text (`src/password.ts`).
- Sign-in attempts are **rate-limited**, counted in D1 so every running copy shares the count.

---

## 9. Tests

107 tests run inside the Workers runtime, using tokens from the real sign-in flow.

| File | Proves |
| --- | --- |
| `test/auth.test.ts`, `test/token.test.ts` | Missing, made-up, changed, wrong-address and expired tokens are refused; a refresh token works once; a removed user is locked out |
| `test/isolation.test.ts` | One user cannot list, read or delete another's note, as a tool or a resource; colleagues in one company are kept apart; no tool takes a company or user as input |
| `test/roles.test.ts` | An admin lists members; a member gets the 403-style error; a role change applies on the very next call, with the same token |
| `test/password.test.ts` | The password itself is never stored |

The code was broken on purpose **22 ways** (no company in the key, no role check, each token check removed…), and a test failed every time (`step-04-auth/NOTES.md:178`).

---

## 10. Decision cards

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

## 11. Self-check questions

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
