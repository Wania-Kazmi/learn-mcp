// One open line to the sales database, borrowed for one tool call.
//
// A Worker starts fresh for every request, so it cannot keep a pool of
// database connections itself. Cloudflare Hyperdrive does that for it:
// Hyperdrive keeps real connections to Neon open, close to the database, and
// lends one to each request. env.HYPERDRIVE.connectionString is the address
// of that service, not of Neon. The Worker never holds the database password.
//
// Hyperdrive was set up to connect as "stockroom_server", the database user
// that cannot skip row-level security (see db/migrations/0007_server_role.sql).
// So the deployed Worker has no way to connect as anybody else.
//
// THERE IS MORE THAN ONE DATABASE NOW. Most companies share one. An
// enterprise company has a database of its own, behind a Hyperdrive
// configuration of its own (see TENANCY.md). Which one to open is decided by
// the tenant router, never here and never by a tool.
//
// ONLY for-tenant.ts MAY IMPORT THIS FILE. A query sent on a connection that
// forTenant did not prepare runs with no company set, and a test fails if any
// other file opens one.

import { Client } from "pg";
import type { DatabaseName } from "./tenant";

/** A borrowed connection. It runs statements one after another, and is closed once. */
export type Connection = {
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
  /**
   * Ends the transaction and keeps its changes. Returns false when the
   * database undid them instead. Postgres does that without reporting an
   * error: when a statement failed earlier in the transaction, it answers
   * COMMIT with the word ROLLBACK.
   */
  commit(): Promise<boolean>;
  close(): Promise<void>;
};

/** How long to wait for the connection. This covers a database that is asleep and has to wake up. */
const CONNECT_TIME_LIMIT_MS = 5_000;
/**
 * How long this side waits for any one answer before it gives up. The
 * database has a shorter limit of its own for each query (see for-tenant.ts).
 * This one also covers a database that does not answer at all.
 */
const ANSWER_TIME_LIMIT_MS = 10_000;

/**
 * The address of one database's Hyperdrive. Every database on the list in
 * tenant.ts has a line here, and the compiler complains when one is missing.
 */
export function addressOf(env: Env, database: DatabaseName): string {
  switch (database) {
    case "HYPERDRIVE":
      return env.HYPERDRIVE.connectionString;
    case "HYPERDRIVE_DEDICATED_1":
      return env.HYPERDRIVE_DEDICATED_1.connectionString;
  }
}

/**
 * What a connection is for: a tool's or a job's own work, or writing one row
 * of the audit log (step 16, see audit.ts). The server treats both the same.
 * The label is there for the tests, which check exactly what a tool sends to
 * the database, and keep the audit's own statements apart from it.
 */
export type ConnectionPurpose = "work" | "audit";

/** Borrows a connection to one database from its Hyperdrive. */
export async function openConnection(env: Env, database: DatabaseName, _purpose: ConnectionPurpose = "work"): Promise<Connection> {
  const client = new Client({
    connectionString: addressOf(env, database),
    connectionTimeoutMillis: CONNECT_TIME_LIMIT_MS,
    query_timeout: ANSWER_TIME_LIMIT_MS,
  });
  // A connection that drops while nobody is waiting for an answer reports it
  // here. Without a listener that report would stop the whole request. The
  // next query on the connection fails anyway, and that failure is handled.
  client.on("error", () => undefined);

  await client.connect();
  return {
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    // "command" is the word the database answered with: COMMIT or ROLLBACK.
    commit: async () => (await client.query("commit")).command === "COMMIT",
    close: () => client.end(),
  };
}
