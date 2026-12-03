// Runs before every test file.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { DatabaseName, TenantContext } from "../src/tenant";
import { openTestConnection } from "./sales-db";
import { eventMessages, eventQueueTrouble } from "./event-queue";
import { queueTrouble, queued, sendCalls } from "./import-queue";
import { callLimit } from "./call-limit";
import { writeLimit } from "./write-limit";
import { planCheck } from "./plan-check";

// The sign-in tables, in the test copy of D1, from the same migration files
// that create them on Cloudflare.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// The sales database. On Cloudflare the server borrows a connection from
// Hyperdrive. In the tests it borrows one from the test database instead,
// which has the same tables, roles, policies and data (see database-server.ts).
// Only the connection is swapped. forTenant, which sets the company, is the
// real code.
vi.mock("../src/connection", () => ({
  openConnection: (_env: unknown, database: DatabaseName, purpose?: "work" | "audit") => openTestConnection(database, purpose),
}));

// The queue of bulk imports (step 12). Nothing is put on a real queue in the
// tests: each message is kept, and a test hands it to the real queue()
// handler when it wants (see test/import-queue.ts).
vi.mock("../src/import-queue", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/import-queue")>();
  return {
    ...real,
    sendImportMessages: async (messages: import("../src/import-queue").ImportMessage[]) => {
      if (queueTrouble.failNext) {
        queueTrouble.failNext = false;
        throw new Error("The test made the queue unreachable on purpose.");
      }
      queued.push(...structuredClone(messages));
      sendCalls.push(structuredClone(messages));
    },
  };
});

// The queue of event deliveries (step 15), the same way: each message is kept,
// and a test hands it to the real queue() handler (see test/event-queue.ts).
vi.mock("../src/event-sending", () => ({
  sendEventMessages: async (messages: import("../src/event-queue").EventMessage[]) => {
    if (eventQueueTrouble.failNext) {
      eventQueueTrouble.failNext = false;
      throw new Error("The test made the event queue unreachable on purpose.");
    }
    eventMessages.push(...structuredClone(messages));
  },
}));

// The limit on calls that write (step 11). It is the real code for the test
// files that turn it on, and out of the way for all the others (see
// test/write-limit.ts for why). Everything else about the person's Durable
// Object is real in every file.
// The limit on all of a person's calls (step 16): the same way, for the same reason (see test/call-limit.ts).
vi.mock("../src/call-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/call-limit")>();
  return { ...real, callLimitReached: (tenant: TenantContext, toolName: string | undefined) => (callLimit.on ? real.callLimitReached(tenant, toolName) : Promise.resolve(false)) };
});

vi.mock("../src/write-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/write-limit")>();
  return { ...real, checkWriteLimit: (tenant: TenantContext) => (writeLimit.on ? real.checkWriteLimit(tenant) : Promise.resolve(null)) };
});

// The plan check (step 20): the same way, for the same reason (see test/plan-check.ts). When it is off, every call goes
// ahead and spends nothing, a piece of work of a size asks nothing about its cost, and queued work goes on.
vi.mock("../src/plan-check", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/plan-check")>();
  return {
    ...real,
    checkPlan: (...args: Parameters<typeof real.checkPlan>) => (planCheck.on ? real.checkPlan(...args) : Promise.resolve({ go: true as const, spent: null })),
    costOf: (...args: Parameters<typeof real.costOf>) => (planCheck.on ? real.costOf(...args) : Promise.resolve({ fits: true as const, units: args[1], large: false, words: "" })),
    spendSized: (...args: Parameters<typeof real.spendSized>) => (planCheck.on ? real.spendSized(...args) : Promise.resolve({ go: true as const, spent: null })),
    confirmCost: (...args: Parameters<typeof real.confirmCost>) => (planCheck.on ? real.confirmCost(...args) : Promise.resolve({ go: true as const, spent: null, confirmedWith: null })),
    giveBack: (...args: Parameters<typeof real.giveBack>) => (planCheck.on ? real.giveBack(...args) : Promise.resolve()),
    planAllowsBackgroundWork: (...args: Parameters<typeof real.planAllowsBackgroundWork>) => (planCheck.on ? real.planAllowsBackgroundWork(...args) : Promise.resolve(true)),
  };
});
