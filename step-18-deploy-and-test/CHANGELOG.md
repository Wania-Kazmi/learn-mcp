# Changelog

What changed in each release of the Stockroom sales server, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

## 18.0.1

The compatibility date corrected, after the Examination Board's feedback of 2026-12-06. Nothing a client would notice: no tool, input, screen, table or setting changed.

- `compatibility_date` in `wrangler.jsonc` is now 2026-12-02, the day this step was created, in UTC. It was 2026-11-30, the newest date the pinned tool (wrangler 4.168.0) accepted.
- For that, wrangler goes from 4.168.0 to 4.170.0, the version steps 19 to 21 use. It builds, tests and deploys the Worker, and is not part of the code that runs.
- The comment beside the date no longer names the Node.js compatibility flag. This server never set that flag: the comment only said so.

## 18.0.0

**Production:** version `ca7e7c4a-2112-43b0-be11-207d9fbfa9d0`, deployed 2026-12-03 (03:47 PKT), the same code that passed staging. **Staging:** version `b5142cad-9dff-406d-8a52-3e27223f2ff8`, deployed 2026-12-03 (02:22 PKT).

The first release with environments (step 18):

- Staging and production run as two Workers that share nothing: each has its own sign-in database, Neon branch, cache, queues, Workflow, Durable Object, call counter and secrets (see [PRODUCTION.md](PRODUCTION.md)).
- The queues are routed by what they are for, so each environment's own queues reach the same code.
- The Durable Object class is declared under `migrations`, so a release can go out gradually.
- The server says which release it is when a chat app connects (`18.0.0`).
- Tools, their names, descriptions and screens: unchanged from step 17.
- Database migrations: none new (the last is `0022`).
