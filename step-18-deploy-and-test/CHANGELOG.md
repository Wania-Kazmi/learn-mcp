# Changelog

What changed in each release of the Stockroom sales server, newest first. The number is the one the server tells chat apps when they connect (`src/release.ts`). How a release goes out is in [RELEASES.md](RELEASES.md).

## 18.0.0

**Production:** version `ca7e7c4a-2112-43b0-be11-207d9fbfa9d0`, deployed 2026-12-03 (03:47 PKT), the same code that passed staging. **Staging:** version `b5142cad-9dff-406d-8a52-3e27223f2ff8`, deployed 2026-12-03 (02:22 PKT).

The first release with environments (step 18):

- Staging and production run as two Workers that share nothing: each has its own sign-in database, Neon branch, cache, queues, Workflow, Durable Object, call counter and secrets (see [PRODUCTION.md](PRODUCTION.md)).
- The queues are routed by what they are for, so each environment's own queues reach the same code.
- The Durable Object class is declared under `migrations`, so a release can go out gradually.
- The server says which release it is when a chat app connects (`18.0.0`).
- Tools, their names, descriptions and screens: unchanged from step 17.
- Database migrations: none new (the last is `0022`).
