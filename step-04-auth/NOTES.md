**Live MCP URL:** https://learn-mcp-step-04.translator.workers.dev/mcp

# Step 04: Authorization with Better Auth and D1, my notes

**Done when** Claude and ChatGPT must sign in before they can use the server, each user sees only their own notes, a member is refused the admin tool, and the tests prove one user cannot read another's note.

## What I built

The Step 03 notes server, now behind sign-in:

- **Sign-in.** A request to `/mcp` without a valid token gets a `401` that tells the client where to sign in. People sign in with an email and a password, on pages this Worker serves.
- **Companies and roles.** Signing up creates a personal company, with the new user as its `admin`. A user who belongs to more than one company chooses one while connecting.
- **Private notes.** Every note is stored under its company and its user. A user can only reach their own notes.
- **An admin-only tool.** `list_company_members` lists the people in the caller's company. A `member` gets a clear 403-style error.

## Screenshots

**Claude, signed in, using my own notes and the admin tool** (`claude.png`)

![Claude saving a note for Karachi Foods, listing one note, and listing the one member of the company as admin](claude.png)

**ChatGPT, signed in as a second account, using its own notes** (`chatgpt.png`)

![ChatGPT finding no notes at first, saving a note for Lahore Traders, then listing that one note](chatgpt.png)

**Claude detecting that the server needs sign-in** (`screenshots/claude-detected-sign-in.png`)

![Claude's connector dialog with "Sign in now" and "Use Claude's published identity" both marked Detected](screenshots/claude-detected-sign-in.png)

**The Stockroom sign-in page** (`screenshots/sign-in-page.png`)

![The Stockroom page for creating an account, with name, email and password](screenshots/sign-in-page.png)

**The page that asks before an app may use the notes** (`screenshots/chatgpt-allow-page.png`)

![The Stockroom page asking to allow ChatGPT, showing the company and that the browser will go back to chatgpt.com](screenshots/chatgpt-allow-page.png)

**Claude asking before it saves a note** (`screenshots/claude-asks-before-saving.png`)

![Claude asking for approval to use Create a note, showing the account, the text and the kind](screenshots/claude-asks-before-saving.png)

## What I saw when the clients connected

- **Both introduced themselves with a metadata document, and neither registered.** Claude's document is `https://claude.ai/oauth/mcp-oauth-client-metadata`, and ChatGPT's is `https://chatgpt.com/oauth/client.json`. The server fetched each one and stored what it said.
- **Claude is a public client.** It holds no secret and proves itself with PKCE. Its dialog marked "Sign in now" and "Use Claude's published identity" as Detected.
- **ChatGPT signs every token request with its own key** (`private_key_jwt`). The server checks that signature against the public keys ChatGPT publishes.
- **Registration stayed unused by both.** It is the fallback, and only the test script used it.
- **Each client sent the person back to its own fixed address:** `https://claude.ai/api/mcp/auth_callback` and `https://chatgpt.com/connector_platform_oauth_redirect`.
- **Two accounts, two clients, no shared notes.** Claude was signed in as one account and ChatGPT as another. The note saved in Claude did not appear in ChatGPT, and ChatGPT's first answer was "You have no saved notes".
- **Claude asked before saving,** because `create_note` is marked as a tool that writes.

## How signing in works

1. Claude calls `/mcp` with no token. The server answers `401`, with a header that points to a document describing the server.
2. Claude reads that document, and from it finds the sign-in server. Here that is the same Worker, at `/api/auth`.
3. Claude opens the sign-in page in the user's browser. The user signs in, or creates an account.
4. A user who belongs to more than one company chooses one. Then they allow Claude on the consent page.
5. The browser goes back to Claude with a one-time code. Claude swaps the code for an access token and a refresh token.
6. Claude sends the access token with every request. The server checks it, looks up the user's role, and answers for that user only.

This is the OAuth authorization code flow with PKCE. PKCE lets an app that holds no secret prove that the app asking for the token is the app that started the sign-in.

## The files

| File | Its one job |
| --- | --- |
| `src/index.ts` | The front door: sends each request to the MCP server, to Better Auth or to a page, and lets only the used Better Auth routes through |
| `src/auth.ts` | The sign-in server's settings |
| `src/token.ts` | Checks the access token on every request to `/mcp` |
| `src/caller.ts` | Works out who is calling: user, company and role |
| `src/companies.ts` | Reads a person's companies, and holds the one rule for which company a connection is for |
| `src/password.ts` | How passwords are stored and checked |
| `src/pages.ts` | The sign-in, company and consent pages |
| `src/notes.ts` | The notes store, with every key under a company and a user |
| `src/tools.ts`, `src/resources.ts`, `src/prompts.ts` | The notes tools, resources and prompt from Steps 02 and 03 |
| `src/members.ts` | The admin-only `list_company_members` tool |
| `src/auth.cli.ts` | Used only to generate the database tables |
| `migrations/0001_auth_tables.sql` | The 16 sign-in tables for D1 |
| `migrations/0002_one_membership_per_company.sql` | A person is in a company once, with one role |

`0001_auth_tables.sql` is written by Better Auth's own tool (`npm run auth:schema`), so it is not made for reading. `0002` is written by hand.

### Follow one note read

1. `src/index.ts`, `protectedMcp`: takes the token from the request.
2. `src/token.ts`, `verifyAccessToken`: checks that the token is real and was made for `/mcp`.
3. `src/caller.ts`, `resolveCaller`: takes the user and the company from the token, and reads the role from D1.
4. `src/server.ts`, `createServer`: builds the MCP server for this one caller.
5. `src/tools.ts`, `get_note`: checks the note id and passes the caller to the store.
6. `src/notes.ts`, `getNote`: reads the one key `org:<orgId>:user:<userId>:note:<noteId>`.

### Follow one sign-in

1. The app opens `/api/auth/oauth2/authorize`. That is Better Auth, let through by `OPEN_AUTH_ROUTES` in `src/index.ts`.
2. `src/pages.ts`, `signInPage`: the page. Its script sends the email and password to Better Auth.
3. `src/auth.ts`, the `session` hook: gives a first-time user their personal company.
4. `src/auth.ts`, `postLogin`: a person with several companies is sent to `selectCompanyPage`. `src/companies.ts` holds the rule.
5. `src/index.ts`, `showConsent`, and `src/pages.ts`, `consentPage`: show the app, the company and where the person goes back to.
6. `src/auth.ts`, `customAccessTokenClaims`: writes the company into the token as `org_id`.

## Who can see what

| Rule | How the server keeps it |
| --- | --- |
| The company comes only from the verified token | The chosen company is written into the token as `org_id` when it is issued. `/mcp` reads it from there |
| The role is checked on every request | `caller.ts` reads the role from the `member` table for each request. It is never stored in the token |
| No tool takes a company or a user as input | A test reads every tool's input schema and fails if one appears |
| A user reaches only their own notes | Every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, built in one place, and lists use that prefix |
| A removed user is locked out at once | The next call gets a `401`, and a refresh gives no new token |
| There is no second door | Better Auth could also list a company's members or change a role. The front door lets through only the routes this step uses, so those answer "Not found" |

Another user's note gets the same "not found" answer as a note that never existed. So nobody can even learn which ids are real.

## The settings, and why

| Setting | Why |
| --- | --- |
| `emailAndPassword` | The simplest sign-in that needs no other service |
| `password: { hash, verify }` | Stores passwords with PBKDF2, which is light enough for the Free plan (see "The Free plan's processor limit" below) |
| `jwt()` with `keyPairConfig` | Signs the access tokens, and publishes the public keys that check them. The signing method is fixed to EdDSA, because `token.ts` accepts only that one |
| `disableSettingJwtHeader: true` | Better Auth would otherwise add a token to the answer of every session check. Nothing uses it, and it would be a token that was not made for `/mcp` |
| `disabledPaths: ["/token"]` | Better Auth's own token route gives a signed-in browser a token that was not made for `/mcp`. It is off, so the only tokens are the ones from the OAuth flow |
| `organization()` with `creatorRole: "admin"` | Companies, members and roles. The creator of a company is its admin |
| `mcp({ resource })` | Makes the Worker an OAuth sign-in server. Every token is made for the exact `/mcp` address, and is refused anywhere else |
| `grantTypes` without `client_credentials` | Every token belongs to a person. No app gets a token for itself |
| `accessTokenExpiresIn: 600` | Ten minutes. A signed token cannot be taken back, so it is short-lived |
| `refreshTokenReuseInterval: 0` | A refresh token works once. Using an old one again is treated as theft |
| `postLogin` and `customAccessTokenClaims` | A person with more than one company picks one, and that company goes into the token |
| `cimd()` with a list of sites | An app may introduce itself with a metadata document at a web address. The Worker fetches such a document only from Claude's and ChatGPT's sites |
| `allowDynamicClientRegistration` | The fallback the spec still allows: an app that has no metadata document registers instead |
| `rateLimit` with `storage: "database"` | Counts sign-in attempts in D1. A count in a Worker's memory would not be shared between its copies |
| `rateLimit.customRules` | Every counted request costs a database write. Reading the public documents is not counted, so fetching them costs none |
| `resourceSeedScope: "process"` | Better Auth is built for each request, so it should not re-check its stored resource every time |
| The `user` hook | A name must be 1 to 80 characters, because it is shown on pages and in tool results |
| The `session` hook | Every sign-in makes sure the person has a company. It is safe to run again, so a failure half-way does not leave an account stuck |
| `OPEN_AUTH_ROUTES` in `index.ts` | The only Better Auth routes that can be reached. Everything else Better Auth can do answers "Not found" |
| `corsOptions: false` in `index.ts` | Claude and ChatGPT call from their own servers, so no web page is given permission to read this server's answers |
| `secrets.required` in `wrangler.jsonc` | Wrangler refuses to deploy until the secret is set |
| `preview_urls: false` in `wrangler.jsonc` | The sign-in server answers at one public address only |

## The Free plan's processor limit

Cloudflare's Free plan allows 10 ms of processor time per request. It tolerates an occasional overrun, and stops requests when overruns keep coming. Time spent waiting for KV or D1 does not count.

Measured on the live server with `wrangler tail`:

| Request | First version | Now |
| --- | --- | --- |
| A tool call on `/mcp` | about 21 ms | 8 to 10 ms, the same as Step 03 |
| `/mcp` without a token | 6 to 9 ms | 0 to 1 ms |
| Signing in | 160 to 210 ms | 60 to 100 ms |
| Signing up | about 190 ms | 95 to 125 ms |
| The other sign-in requests | 15 to 75 ms | the same |

With the first version, three sign-ins close together made Cloudflare stop two of the requests that followed, and the server answered with errors for a few minutes. Two changes fixed that:

- **Passwords are stored with PBKDF2 instead of scrypt.** PBKDF2 is built into the Workers runtime and costs far less. The trade-off is written at the top of `src/password.ts`: 100,000 rounds is the most Cloudflare allows, and it is below the 600,000 that OWASP recommends today.
- **`/mcp` checks tokens without loading Better Auth.** `src/token.ts` reads the public keys from D1 and checks the token with the `jose` library. Building Better Auth cost about 11 ms on every call.

After the changes, the same three sign-ins and 90 tool calls all passed, with nothing stopped.

What remains: the requests of one connection (about ten, at 15 to 75 ms each) are still over the limit. They happen once per connection, and Cloudflare tolerated them in every test. A server with many people signing in at once needs the Workers Paid plan.

## Tests

107 tests pass, inside the Workers runtime. They get their tokens from the real sign-in flow, so nothing is faked.

| File | What it proves |
| --- | --- |
| `test/auth.test.ts` | No token, a made-up token, a changed token, a token for another address and an expired token are all refused. A refresh token works once. A removed user is locked out |
| `test/token.test.ts` | Every way a token can be wrong: somebody else's key, another issuer, another address, expired, not an access token, no signature, a key retired too long ago. The ID token that comes with sign-in is refused too |
| `test/password.test.ts` | The password itself is never stored, the same password is stored differently each time, and a wrong password or a changed stored text is refused |
| `test/isolation.test.ts` | One user cannot list, read or delete another user's note, as a tool or as a resource. Two colleagues in one company are kept apart too, and so are one user's notes in two companies |
| `test/roles.test.ts` | An admin lists members. A member gets the 403-style error and no data. A change of role applies on the very next call, with the same token |
| `test/hardening.test.ts` | Each fix from the two reviews: the closed routes, no CORS headers, the consent page, the repaired account, the name length and the rest |
| The four files from Step 03 | The notes tools, resources, prompt and error messages still work |

To check that these tests can fail, the code was broken on purpose 22 ways, one at a time. Among them: no user in the key, no company in the key, no role check, no membership check, each of the five token checks removed, and every Better Auth route opened again. Each time, at least one test failed.

## Security review

Found and fixed in the first review:

1. **A missing secret would not stop the server.** Better Auth would fall back to a default that anyone can look up. The Worker now refuses to run without a secret of 32 characters or more.
2. **Better Auth routes that this step does not use could be reached.** A signed-in user could manage OAuth apps, create extra companies and send invitations. Now only the routes this step uses are let through.
3. **Step 03's change notice went to every open connection.** With sign-in, it would tell every company when someone else saved a note. It is removed. Step 15 adds events that carry the company.
4. **A removed user could still refresh their token.** The refresh is now refused with `invalid_grant`.
5. **The error page showed text taken from its address.** It now shows fixed words and, at most, a short error code.
6. **The server ran over the Free plan's processor limit,** and Cloudflare stopped requests after a few sign-ins (see the section above).
7. **Preview addresses were on.** The sign-in server now answers at one address only.

### The second AI's review

A second AI reviewed the step on its own: Claude Fable 5.2, in a separate chat that was given only the code, the tests, the test results and the step's README. It did not see these notes.

It found no way to read another user's notes, to reach another company's data or to get past sign-in. It graded correctness 8.5, security and tenant isolation 8, and clarity 8, and listed ten problems. Each one was weighed:

| # | What it found | What was done |
| --- | --- | --- |
| 1 | A plain member could read every colleague's name and email from Better Auth's own routes, which the admin-only tool refuses | Fixed. Only the Better Auth routes this step uses are let through. A test tries 17 closed routes |
| 2 | The consent page could name one company while the token was made for another, if the choice changed in a second tab | Fixed. The page sends the company it showed once more when Allow is pressed |
| 3 | One visitor could use up D1's daily writes, because each counted request writes a row | Partly fixed. Reading the public documents is no longer counted. The other routes still write a row (see the gaps) |
| 4 | If saving the company failed after the user was saved, the account was stuck for good | Fixed. Every sign-in makes sure the person has a company, also after a failure half-way |
| 5 | "You will go back to" could be blank for an app that is not a website | Fixed. A website shows its name, and anything else shows its whole address |
| 6 | `wrangler.jsonc` holds one account's real values | Not changed. It is my own deployment, and none of the values is a secret. "How to run" now says to change the address too |
| 7 | Sign-up is loose | The name is now limited to 80 characters. The rest are in the gaps below |
| 8 | CORS was whatever the library did: good answers had a header and refusals had none | Fixed. No answer carries a CORS header, and a test checks three kinds of answer |
| 9 | Five smaller hardening points | All done: a key outside the caller's prefix is skipped, the signing method is fixed, a retired key is kept only while its last token can live, a person is in a company once, and the consent page no longer promises a "disconnect" that does not exist |
| 10 | Clarity: one rule written three times, two functions with one name, a missing comment, a test that only checked inside an `if` | Fixed. Not changed: the pages' scripts are still text inside strings (see the gaps) |

Each fix has a test, and each test was checked by breaking the fix on purpose.

### ChatGPT's review

ChatGPT reviewed the same zip, also without these notes. It found no way to read another user's notes or to reach private data without signing in. It graded correctness 8.5, security and tenant isolation 8.5, and clarity 8, and listed seven problems:

| # | What it found | What was done |
| --- | --- | --- |
| 1 | The company choice lives in the browser session, so two tabs could mix it up | Already fixed after the first review (its point 2). What is left is in the gaps below |
| 2 | The secret printed in `.dev.vars.example` was long enough to pass the startup check | Fixed. The example is empty now, so the Worker refuses to start until a real secret is put in. A test reads the example file and checks this |
| 3 | The token check wanted the app's name (`azp`) to be present, but accepted an empty one or a number | Fixed. It must be a text that is not empty, with tests for both cases |
| 4 | The comment on going back to scrypt said to delete the whole password setting, which would lock out everyone | Fixed. The comment now says to delete only `hash` and keep `verify` |
| 5 | A learner cannot add a colleague through the app, so cannot try the member's refusal by hand | Not built: inviting needs email. "Trying the role check by hand" below shows how to see the refusal with one command |
| 6 | The zip had no notes, screenshots or defence link | They are in the step folder. The zip left the notes out on purpose |
| 7 | The densest files need a short reading guide | Added: "Follow one note read" and "Follow one sign-in" above |

Checked and found right:

- **Token validation.** On every request, `src/token.ts` checks the signature, the issuer, the audience, the expiry and the token type, with the `jose` library and the public keys from D1. Only the EdDSA signing method is accepted. Then the database is asked whether the user still belongs to the company.
- **The visitor's address can not be faked.** Rate limits count by the `CF-Connecting-IP` header, and Cloudflare refuses a request that brings its own.
- **Redirect addresses.** A person is only sent back to an address the app registered, matched exactly. A wrong one goes to the Worker's own error page.
- **Secrets.** The secret lives only in `.dev.vars`, which git ignores, and in `wrangler secret put`. The signing keys are stored encrypted in D1.
- **CORS.** No answer carries a CORS header, so a page on another site cannot read anything. Claude and ChatGPT call from their own servers, where CORS does not apply. A request from a page on another site is refused outright.
- **The pages.** They can not be framed by another site. Only their own script runs, and names are escaped before they are shown. An answer sent from another site is refused.
- **The consent page.** It shows where the person will be sent back to, which cannot be faked, beside the name the app gave itself, which can.

Gaps, accepted for now:

- **Passwords are stored with fewer rounds than OWASP recommends,** to fit the Free plan. On the paid plan, one deleted setting brings scrypt back.
- **Email addresses are not verified,** and there is no password reset, because this step sends no email. Signing up also tells whether an address already has an account. Before real customers: verify addresses, or use company sign-in (SSO), and never attach a verified sign-in to an account that signed up unverified.
- **A flood of requests can use up the Free plan's daily database writes,** because each counted sign-in request writes one row. Step 11 moves counters like this to Durable Objects.
- **Anyone can register an app.** That is how the fallback works. The consent page and the exact redirect match are what protect the user.
- **The company choice is kept in the browser session.** The consent page confirms the company it showed when Allow is pressed. A person who pressed Allow in two tabs at the very same moment could still get the other one of their own companies.
- **There is no page to end a connection.** Removing the connector in Claude or ChatGPT is the way to end it today.
- **The pages' scripts are text inside strings,** so the compiler does not check them. They were checked by hand in a real browser.
- **The browser-based MCP Inspector cannot sign in,** because no CORS headers are sent. Claude, ChatGPT and command-line clients can.
- **The signing keys never rotate.**
- **A note's text could contain instructions aimed at the model.** The prompt tells the model to treat notes as data, and step 16 hardens this further.

## Found while testing in ChatGPT, after the tag

This was found on 30 November 2026, after `step-04-done` was tagged. The fix is in the commit that follows it and will carry the tag `step-04-done-v2`.

While I connected ChatGPT to the Step 05 server, the page that asks "Allow this app?" ended once in Cloudflare's raw error page ("Error 1101, Worker threw exception"). This step has the same pages, so it got the same three fixes.

- **What most likely happened.** To say which app is asking, the sign-in server reads the app's own description from the app's website on every request. That time ChatGPT's website did not answer within five seconds. No log was kept that day, so the cause was worked out from the timing.
- **Fix 1: keep trusting what was stored.** When an app's description cannot be fetched for a moment, the server keeps using what it stored when it last read it, for at most a day.
- **Fix 2: no raw error page, anywhere.** If a page still cannot be shown, the person gets the server's own page that says to connect again. If the door of `/mcp` cannot check who is calling, the app gets a proper error and is not told to sign in again.
- **Fix 3: a record for next time.** One log line records the kind of failure only. Workers Logs are on, and they keep the address of a request without the part after "?".

Eight new tests cover it (`test/sign-in-pages.test.ts`). Each fix was taken away once, 14 ways in all, and a test failed every time.

**Still true:** ChatGPT's public keys are fetched from its website on every token request. If that fails for a moment, that one request gets a proper error and the app tries again.

## End-of-step check

All 107 tests pass, the type-check passes, and the live server was checked again after the last deploy. The work went through three rounds of review: one by Claude Code, one by a second Claude in a separate chat, and one by ChatGPT.

| Area | Grade | Evidence |
| --- | --- | --- |
| Correctness | 9.5 | 107 tests pass. On the live server, Claude and ChatGPT each signed in, saved a note and listed it. Both outside reviewers found that it does what the README's prompts 1 to 8 ask |
| Security and tenant isolation | 9.0 | Neither outside reviewer found a way to read another user's notes or to get past sign-in. Two real accounts on the live server each saw only their own note. Every fix has a test that fails without it |
| Clarity | 9.0 | One job per file, comments that say why, and a guide that follows one note read and one sign-in through the files |

**The gaps in security, accepted for now:** passwords are stored with fewer rounds than OWASP recommends, to fit the Free plan, and email addresses are not verified. Both are listed with the other gaps above.

**The gap in clarity, accepted for now:** the pages' scripts are text inside strings, so the compiler does not check them.

**Not verified:** Claude Desktop (claude.ai was tested), what happens when a signing key is replaced, and many people signing in at the same moment on the Free plan.

**Not built:** the optional single sign-on part of this step.

**Still to do:** record the project defence for this milestone and add its link here.

## How to run, test and deploy

```bash
cd step-04-auth
npm install
cp .dev.vars.example .dev.vars   # then put a real random secret in it
npm run db:local    # creates the sign-in tables in the local database
npm run dev         # local server at http://localhost:8787/mcp
npm test            # 107 tests, inside the Workers runtime
npm run typecheck   # wrangler types, then tsc
```

On a new Cloudflare account, create the KV namespace and the D1 database first. Put their ids in `wrangler.jsonc`, and change `BETTER_AUTH_URL` there to your own Worker's address. Then set the secret, create the tables and deploy:

```bash
npx wrangler kv namespace create learn-mcp-step-04-notes
npx wrangler d1 create learn-mcp-step-04-auth
openssl rand -base64 32 | npx wrangler secret put BETTER_AUTH_SECRET
npm run db:remote
npm run deploy
```

## Trying the role check by hand

A new account is the admin of its own company, and this step has no way to invite a colleague. To see what a member sees, change your own role in the database, then call `list_company_members` again. The token stays the same, and the very next call is refused, because the role is read from the database on every request.

```bash
# Become a member. Use --remote instead of --local for the live server.
npx wrangler d1 execute DB --local --command "UPDATE member SET role = 'member' WHERE userId = (SELECT id FROM user WHERE email = 'you@example.com')"

# Become an admin again.
npx wrangler d1 execute DB --local --command "UPDATE member SET role = 'admin' WHERE userId = (SELECT id FROM user WHERE email = 'you@example.com')"
```

## What I did myself

I built this step with Claude Code as my coding partner, following the step's prompts. I did these parts myself:

- Created the D1 database with Wrangler.
- Set the secret, created the tables in the online database and deployed the Worker. I deployed again after the processor-time fix.
- Connected the server to Claude: added the connector, created my account, allowed Claude, and ran the test prompts.
- Connected the server to ChatGPT with a second account, allowed ChatGPT, and ran the test prompts.
- Took the screenshots.
- Gave the code to two other AIs for independent reviews, and brought both reviews back.

## Reflection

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

The full version, and every lesson I studied for this step: [study-notes/step-04-auth.md](../study-notes/step-04-auth.md)
