// Runs before every test file.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { readerDatabase } from "./sales-db";

// The sign-in tables, in the test copy of D1, from the same migration files
// that create them on Cloudflare.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// The sales database. On Cloudflare the server talks to Neon. In the tests,
// connect() hands it the test database instead, which has the same tables and
// data (see database-server.ts). Everything else in db.ts stays as it is.
vi.mock("../src/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/db")>()),
  connect: () => readerDatabase,
}));
