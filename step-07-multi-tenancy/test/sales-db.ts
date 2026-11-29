// How the tests reach the test database (see database-server.ts).
//
// The server under test borrows its connections here instead of from
// Hyperdrive (see setup.ts). Everything above the connection is the real
// code: forTenant opens the transaction and sets the company exactly as it
// does on Cloudflare, against a database with the same roles and policies.

import { env } from "cloudflare:workers";
import type { Connection } from "../src/connection";
import type { Cell } from "../src/results";
import { type DatabaseName, SHARED_DATABASE, type TenantContext } from "../src/tenant";
import type { TestDatabaseRequest } from "./database-server";

export type Row = Record<string, Cell>;

/** A database error, with the fields a Postgres driver puts on it. */
type DatabaseError = { message: string; code?: string; constraint?: string; table?: string };

/** The database of the one enterprise company in the tests. */
export const DEDICATED: DatabaseName = "HYPERDRIVE_DEDICATED_1";

/** Where each test database listens. The names are the server's own names for its databases. */
const addressOf = (database: DatabaseName): string => (database === SHARED_DATABASE ? env.TEST_DATABASE_URL : env.TEST_DATABASE_URL_DEDICATED);

async function ask<Answer>(request: TestDatabaseRequest, database: DatabaseName = SHARED_DATABASE): Promise<Answer> {
  const response = await fetch(addressOf(database), { method: "POST", body: JSON.stringify(request) });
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
/** The database each of the server's connections was opened on, in order. */
export const opened: DatabaseName[] = [];

let connectAs: "server" | "owner" = "server";
let breakOn: { matching: RegExp; error: Error } | null = null;

/** Stands in for openConnection (src/connection.ts) in the tests. */
export async function openTestConnection(database: DatabaseName = SHARED_DATABASE): Promise<Connection> {
  opened.push(database);
  const { connection } = await ask<{ connection: number }>({ action: "open", as: connectAs }, database);

  /** Sends one statement, unless a test asked for it to fail. */
  async function send(sql: string, params: unknown[]): Promise<{ rows: unknown[]; command: string }> {
    sent.push({ sql, params });
    if (breakOn?.matching.test(sql)) {
      const { error } = breakOn;
      breakOn = null;
      throw error;
    }
    return ask<{ rows: unknown[]; command: string }>({ action: "query", connection, sql, params }, database);
  }

  return {
    query: async (sql, params = []) => (await send(sql, params)).rows,
    // As the real connection does: true only when the database answered COMMIT.
    commit: async () => (await send("commit", [])).command === "COMMIT",
    async close() {
      await ask({ action: "close", connection }, database);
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

/** Runs one statement as the owner of a database, for setting a test up. */
export async function sql(text: string, params: unknown[] = [], database: DatabaseName = SHARED_DATABASE): Promise<Row[]> {
  return (await ask<{ rows: Row[] }>({ action: "query", sql: text, params }, database)).rows;
}

/** A borrowed connection, for a test that sends its own statements one by one. */
export type Session = (text: string, params?: unknown[]) => Promise<Row[]>;

/**
 * Borrows the connection as the database user the server connects as, with
 * nothing prepared: no transaction and no company. The test decides.
 */
export async function asServer<T>(work: (run: Session) => Promise<T>, database: DatabaseName = SHARED_DATABASE): Promise<T> {
  const { connection } = await ask<{ connection: number }>({ action: "open", as: "server" }, database);
  try {
    return await work(async (text, params = []) => (await ask<{ rows: Row[] }>({ action: "query", connection, sql: text, params }, database)).rows);
  } finally {
    // Closing undoes a transaction that is still open, so a test here never leaves a change behind.
    await ask({ action: "close", connection }, database);
  }
}

/**
 * Runs one statement as the server's database user, the way forTenant would:
 * in a transaction with the given company set. With null, no company is set.
 * The transaction is always undone.
 */
export async function sqlAsServer(orgId: string | null, text: string, params: unknown[] = [], database: DatabaseName = SHARED_DATABASE): Promise<Row[]> {
  return asServer(async (run) => {
    await run("begin");
    if (orgId !== null) await run("select set_config('app.tenant_id', $1, true)", [orgId]);
    return run(text, params);
  }, database);
}

/** Copies the sample sales data into a company, as "npm run db:seed" does. */
export async function seedCompany(orgId: string, database: DatabaseName = SHARED_DATABASE): Promise<string> {
  return (await ask<{ outcome: string }>({ action: "seed", orgId }, database)).outcome;
}

/** Runs the migrations again and returns the ones that were applied. */
export async function migrateAgain(database: DatabaseName = SHARED_DATABASE): Promise<string[]> {
  return (await ask<{ applied: string[] }>({ action: "migrate" }, database)).applied;
}

/** Runs the role check (scripts/role-check.ts) on a test database. */
export async function checkRoles(database: DatabaseName = SHARED_DATABASE): Promise<{ problems: string[]; canSkipRowLevelSecurity: string[]; companyTables: string[] }> {
  return ask({ action: "check-roles" }, database);
}

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

/** A tenant context made by hand, for a test that calls forTenant itself. */
export function tenantFor(orgId: string, more: Partial<TenantContext> = {}): TenantContext {
  return { orgId, userId: "a-test-user", role: "member", tier: "shared", database: SHARED_DATABASE, app: "a-test", requestId: "test-request-0001", ...more };
}

/**
 * Makes a company an enterprise company, as the operator's script does: its
 * row in the tenants table of the shared database names the dedicated
 * database, and the copy of its route in KV is cleared.
 */
export async function moveToDedicated(orgId: string): Promise<void> {
  await sql(
    "insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2) on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding",
    [orgId, DEDICATED],
  );
  await env.TENANT_KV.delete(`org:${orgId}:route`);
}
