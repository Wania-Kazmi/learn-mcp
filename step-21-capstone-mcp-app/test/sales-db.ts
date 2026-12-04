// How the tests reach the test database (see database-server.ts).
//
// The server under test borrows its connections here instead of from
// Hyperdrive (see setup.ts). Everything above the connection is the real
// code: forTenant opens the transaction and sets the company exactly as it
// does on Cloudflare, against a database with the same roles and policies.

import { env } from "cloudflare:workers";
import { expect } from "vitest";
import type { Connection } from "../src/connection";
import type { Cell } from "../src/results";
import type { TenantContext } from "../src/tenant";
import type { SampleName } from "../scripts/sample-data";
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

/** Every statement the server has sent for its work, so a test can check what was asked. */
export const sent: { sql: string; params: unknown[] }[] = [];
/** One entry for each connection the server opened for its work, in order: a test counts them. */
export const opened: "work"[] = [];
/**
 * The same for the audit log's own connections: one after every
 * call, which writes the call's audit row. Kept apart, so that a test of what
 * a tool asks the database sees only the tool's own statements.
 */
export const auditSent: { sql: string; params: unknown[] }[] = [];
export const auditOpened: "audit"[] = [];

let connectAs: "server" | "owner" = "server";
let breakOn: { matching: RegExp; error: Error } | null = null;
let loseAnswerOn: { matching: RegExp; onlyInWrites: boolean } | null = null;
let slipIn: { before: RegExp; sql: string; params: unknown[] } | null = null;

/** The test that is running, and what for: named when the test database has to take a connection back. */
function borrower(purpose: string): string {
  const { testPath, currentTestName } = expect.getState();
  return `"${currentTestName ?? "no test"}" in ${testPath?.split("/").slice(-2).join("/") ?? "a file"} (${purpose})`;
}

/** Stands in for openConnection (src/connection.ts) in the tests. */
export async function openTestConnection(purpose: "work" | "audit" = "work"): Promise<Connection> {
  const record = purpose === "audit" ? { sent: auditSent } : { sent };
  if (purpose === "audit") auditOpened.push("audit");
  else opened.push("work");
  const { connection } = await ask<{ connection: number }>({ action: "open", as: connectAs, who: borrower(purpose) });

  /** Whether the transaction that is open on this connection may write: it began with a plain BEGIN. */
  let writing = false;

  /** Sends one statement, unless a test asked for it to fail. */
  async function send(sql: string, params: unknown[]): Promise<{ rows: unknown[]; command: string }> {
    record.sent.push({ sql, params });
    if (/^begin\b/i.test(sql)) writing = !/read only/i.test(sql);
    // A test's traps are for a tool's own work. The audit row written after every call has its own
    // connection, and would otherwise spring a trap meant for the next statement of the tool. Its own failure is
    // tried with breakNextAuditRow below.
    if (purpose === "audit") {
      if (breakAudit && /^insert into audit_log/i.test(sql.trim())) {
        breakAudit = false;
        throw Object.assign(new Error("The test broke this audit row on purpose."), { code: "XX000" });
      }
      return ask<{ rows: unknown[]; command: string }>({ action: "query", connection, sql, params });
    }
    if (slipIn?.before.test(sql)) {
      // Somebody else's change, landing just before this statement.
      const other = slipIn;
      slipIn = null;
      await ask({ action: "query", connection, sql: other.sql, params: other.params });
    }
    if (breakOn?.matching.test(sql)) {
      const { error } = breakOn;
      breakOn = null;
      throw error;
    }
    const answer = await ask<{ rows: unknown[]; command: string }>({ action: "query", connection, sql, params });
    if (loseAnswerOn?.matching.test(sql) && (writing || !loseAnswerOn.onlyInWrites)) {
      // The database did the work. Its answer is the thing that gets lost.
      loseAnswerOn = null;
      throw new Error("The test lost the answer to this statement on purpose.");
    }
    return answer;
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

/** When true, the next audit row the server writes fails, as if the database had refused it. */
let breakAudit = false;

/** Makes the next audit row fail to be written. */
export function breakNextAuditRow(): void {
  breakAudit = true;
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
 * Slips one statement in just before the server's next matching statement:
 * what the database would look like if somebody else's change had landed at
 * that very moment, between two statements of one call.
 *
 * The test database has a single connection (see database-server.ts), so a
 * second caller cannot really act in the middle of a call. The statement
 * therefore runs on the server's own connection. What the server's next
 * statement then meets is the same as after a real change by somebody else:
 * a row that is no longer what the call read.
 */
export function slipInBefore(before: RegExp, sql: string, params: unknown[] = []): void {
  slipIn = { before, sql, params };
}

/**
 * Makes the ANSWER to the server's next matching statement get lost, as when
 * a connection drops at the wrong moment. Unlike breakNextStatement, the
 * statement itself runs: for a COMMIT, the change really is saved, and the
 * server just never hears so.
 *
 * With onlyInWrites, only a statement inside a transaction that may write
 * counts: work that reads first and writes later then loses the answer that
 * matters, the one to the COMMIT of a write.
 */
export function loseAnswerTo(matching: RegExp, { onlyInWrites = false } = {}): void {
  loseAnswerOn = { matching, onlyInWrites };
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
  const { connection } = await ask<{ connection: number }>({ action: "open", as: "server", who: borrower("a test's own statements") });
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

/** How a test asks for a sample company: which one, the last day of its history, and whose ids its rows carry. */
export type SeedOptions = { sample?: SampleName; asOf?: string; manager?: string; staff?: string; again?: boolean; playbook?: boolean };

/**
 * Writes a sample company into a company, as "npm run db:seed" does: the
 * grocery distributor unless another sample is named, with a history that
 * ends today unless a day is given. With "again", the company's stockroom is
 * emptied first. With "playbook: false", the sample's playbook is taken away
 * again, for a test about a company that has set none.
 */
export async function seedCompany(orgId: string, options: SeedOptions = {}): Promise<string> {
  const { sample = "distributor", asOf = new Date().toISOString().slice(0, 10), manager, staff, again, playbook = true } = options;
  const outcome = (await ask<{ outcome: string }>({ action: "seed", orgId, sample, asOf, manager, staff, again })).outcome;
  if (!playbook) await sql("delete from company_playbooks where org_id = $1", [orgId]);
  return outcome;
}

/** Runs the migrations again and returns the ones that were applied. */
export async function migrateAgain(): Promise<string[]> {
  return (await ask<{ applied: string[] }>({ action: "migrate" })).applied;
}

/** Runs the role check (scripts/role-check.ts) on a test database. */
/** What the role check found. */
export type RoleCheck = { problems: string[]; canSkipRowLevelSecurity: string[]; companyTables: string[] };

export async function checkRoles(): Promise<RoleCheck> {
  return ask({ action: "check-roles" });
}

/**
 * Borrows the connection as the owner, for a test that changes the database
 * for a moment, runs the role check, and changes it back. Every other test
 * waits in line for the connection meanwhile, so none of them meets the
 * change: the test files run side by side, and another file's role check
 * would otherwise find it.
 */
export async function asOwnerAlone<T>(work: (run: Session, check: () => Promise<RoleCheck>) => Promise<T>): Promise<T> {
  const { connection } = await ask<{ connection: number }>({ action: "open", as: "owner", who: borrower("a test's own statements") });
  try {
    return await work(
      async (text, params = []) => (await ask<{ rows: Row[] }>({ action: "query", connection, sql: text, params })).rows,
      () => ask<RoleCheck>({ action: "check-roles", connection }),
    );
  } finally {
    await ask({ action: "close", connection });
  }
}

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

/** A tenant context made by hand, for a test that calls forTenant itself. */
export function tenantFor(orgId: string, more: Partial<TenantContext> = {}): TenantContext {
  return { orgId, userId: "a-test-user", role: "member", app: "a-test", requestId: "test-request-0001", ...more };
}
