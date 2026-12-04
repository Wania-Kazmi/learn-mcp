// Runs before every test file.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { Email } from "../src/alert-sending";
import type { TenantContext } from "../src/tenant";
import { emails, keepEmail } from "./emails";
import { openTestConnection } from "./sales-db";
import { callLimit } from "./call-limit";
import { writeLimit } from "./write-limit";
import { planCheck } from "./plan-check";

// The sign-in tables, in the test copy of D1, from the same migration files
// that create them on Cloudflare.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// The database. On Cloudflare the server borrows a connection from
// Hyperdrive. In the tests it borrows one from the test database instead,
// which has the same tables, roles, policies and data (see database-server.ts).
// Only the connection is swapped. forTenant, which sets the company, is the
// real code.
vi.mock("../src/connection", () => ({
  openConnection: (_env: unknown, purpose?: "work" | "audit") => openTestConnection(purpose),
}));

// The email service. In the tests nothing is sent: each message is kept, and
// a test reads what would have gone out (see test/emails.ts). Only the
// sending is swapped. What an email says and who gets it is the real code.
vi.mock("../src/alert-sending", () => ({ sendEmail: (message: Email) => keepEmail(message) }));

// The server's sender address. It is the real code, reading the address the tests' server is given (see
// vitest.config.ts), except in a test that says the server has none (emails.noSender), as a server has until a
// sending domain is onboarded.
vi.mock("../src/alert-sender", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/alert-sender")>();
  return { ...real, senderAddress: () => (emails.noSender ? null : real.senderAddress()) };
});

// The limit on calls that write. It is the real code for the test
// files that turn it on, and out of the way for all the others (see
// test/write-limit.ts for why). Everything else about the person's Durable
// Object is real in every file.
// The limit on all of a person's calls: the same way, for the same reason (see test/call-limit.ts).
vi.mock("../src/call-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/call-limit")>();
  return { ...real, callLimitReached: (tenant: TenantContext, toolName: string | undefined) => (callLimit.on ? real.callLimitReached(tenant, toolName) : Promise.resolve(false)) };
});

vi.mock("../src/write-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/write-limit")>();
  return { ...real, checkWriteLimit: (tenant: TenantContext) => (writeLimit.on ? real.checkWriteLimit(tenant) : Promise.resolve(null)) };
});

// The plan check: the same way, for the same reason (see test/plan-check.ts). When it is off, every call goes
// ahead and spends nothing.
vi.mock("../src/plan-check", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/plan-check")>();
  return {
    ...real,
    checkPlan: (...args: Parameters<typeof real.checkPlan>) => (planCheck.on ? real.checkPlan(...args) : Promise.resolve({ go: true as const, spent: null })),
    giveBack: (...args: Parameters<typeof real.giveBack>) => (planCheck.on ? real.giveBack(...args) : Promise.resolve()),
  };
});
