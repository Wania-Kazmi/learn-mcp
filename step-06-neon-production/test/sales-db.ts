// How the tests reach the test database (see database-server.ts).
//
// The server under test borrows its connections here instead of from
// Hyperdrive (see setup.ts). Everything above the connection is the real
// code: forTenant opens the transaction and sets the company exactly as it
// does on Cloudflare, against a database with the same roles and policies.

import { env } from "cloudflare:workers";
import type { Connection } from "../src/connection";
import type { Cell } from "../src/results";
import type { TestDatabaseRequest } from "./database-server";

export type Row = Record<string, Cell>;

/** A database error, with the fields a Postgres driver puts on it. */
type DatabaseError = { message: string; code?: string; constraint?: string; table?: string };

async function ask<Answer>(request: TestDatabaseRequest): Promise<Answer> {
  const response = await fetch(env.TEST_DATABASE_URL, { method: "POST", body: JSON.stringify(request) });
  const answer = (await response.json()) as Answer & { error?: DatabaseError };
  if (!response.ok) {
    const { message, ...fields } = answer.error ?? { message: "The test database refused the request." };
    throw Object.assign(new Error(message), fields);
  }
  return answer;
}

// ---------------------------------------------------------------------------
// The connection the server borrows
// ---------------------------------------------------------------------------

/** Every statement the server has sent, so a test can check what was asked. */
export const sent: { sql: string; params: unknown[] }[] = [];

let connectAs: "server" | "owner" = "server";
let breakOn: { matching: RegExp; error: Error } | null = null;

/** Stands in for openConnection (src/connection.ts) in the tests. */
export async function openTestConnection(): Promise<Connection> {
  const { connection } = await ask<{ connection: number }>({ action: "open", as: connectAs });

  /** Sends one statement, unless a test asked for it to fail. */
  async function send(sql: string, params: unknown[]): Promise<{ rows: unknown[]; command: string }> {
    sent.push({ sql, params });
    if (breakOn?.matching.test(sql)) {
      const { error } = breakOn;
      breakOn = null;
      throw error;
    }
    return ask<{ rows: unknown[]; command: string }>({ action: "query", connection, sql, params });
  }

  return {
    query: async (sql, params = []) => (await send(sql, params)).rows,
    // As the real connection does: true only when the database answered COMMIT.
    commit: async () => (await send("commit", [])).command === "COMMIT",
    async close() {
      await ask({ action: "close", connection });
    },
  };
}

/**
 * Makes the server's next statement that matches fail, as if the database had
 * refused it. A test can pass the error the database would have given.
 */
export function breakNextStatement(
  matching: RegExp,
  error: Error = Object.assign(new Error("The test broke this statement on purpose."), { code: "XX000" }),
): void {
  breakOn = { matching, error };
}

/**
 * Runs some calls with row-level security out of the way: the server connects
 * as the owner, who may skip it. Whatever keeps the companies apart during
 * this must be the queries themselves.
 */
export async function withoutRowLevelSecurity<T>(work: () => Promise<T>): Promise<T> {
  connectAs = "owner";
  try {
    return await work();
  } finally {
    connectAs = "server";
  }
}

// ---------------------------------------------------------------------------
// Talking to the database directly, without the server
// ---------------------------------------------------------------------------

/** Runs one statement as the owner of the database, for setting a test up. */
export async function sql(text: string, params: unknown[] = []): Promise<Row[]> {
  return (await ask<{ rows: Row[] }>({ action: "query", sql: text, params })).rows;
}

/** A borrowed connection, for a test that sends its own statements one by one. */
export type Session = (text: string, params?: unknown[]) => Promise<Row[]>;

/**
 * Borrows the connection as the database user the server connects as, with
 * nothing prepared: no transaction and no company. The test decides.
 */
export async function asServer<T>(work: (run: Session) => Promise<T>): Promise<T> {
  const { connection } = await ask<{ connection: number }>({ action: "open", as: "server" });
  try {
    return await work(async (text, params = []) => (await ask<{ rows: Row[] }>({ action: "query", connection, sql: text, params })).rows);
  } finally {
    // Closing undoes a transaction that is still open, so a test here never leaves a change behind.
    await ask({ action: "close", connection });
  }
}

/**
 * Runs one statement as the server's database user, the way forTenant would:
 * in a transaction with the given company set. With null, no company is set.
 * The transaction is always undone.
 */
export async function sqlAsServer(orgId: string | null, text: string, params: unknown[] = []): Promise<Row[]> {
  return asServer(async (run) => {
    await run("begin");
    if (orgId !== null) await run("select set_config('app.tenant_id', $1, true)", [orgId]);
    return run(text, params);
  });
}

/** Copies the sample sales data into a company, as "npm run db:seed" does. */
export async function seedCompany(orgId: string): Promise<string> {
  return (await ask<{ outcome: string }>({ action: "seed", orgId })).outcome;
}

/** Runs the migrations again and returns the ones that were applied. */
export async function migrateAgain(): Promise<string[]> {
  return (await ask<{ applied: string[] }>({ action: "migrate" })).applied;
}

/** Runs the role check (scripts/role-check.ts) on the test database. */
export async function checkRoles(): Promise<{ problems: string[]; canSkipRowLevelSecurity: string[]; companyTables: string[] }> {
  return ask({ action: "check-roles" });
}
