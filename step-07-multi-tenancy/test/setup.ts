// Runs before every test file.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { DatabaseName } from "../src/tenant";
import { openTestConnection } from "./sales-db";

// The sign-in tables, in the test copy of D1, from the same migration files
// that create them on Cloudflare.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// The sales database. On Cloudflare the server borrows a connection from
// Hyperdrive. In the tests it borrows one from the test database instead,
// which has the same tables, roles, policies and data (see database-server.ts).
// Only the connection is swapped. forTenant, which sets the company, is the
// real code.
vi.mock("../src/connection", () => ({
  openConnection: (_env: unknown, database: DatabaseName) => openTestConnection(database),
}));
