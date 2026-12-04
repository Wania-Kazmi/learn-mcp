// One tool call, one transaction, one company.
//
// This is the only place where the company is told to the database, and the
// only file that opens a connection. Every tool does its database work
// inside forTenant, so no query can run for the wrong company or for none.
//
// WHAT IT DOES, for every call:
//
//   BEGIN READ ONLY;                                  (BEGIN for a tool that writes)
//   SELECT set_config('app.tenant_id', $1, true), ... ($1 is the company from the token)
//   ... the tool's queries ...
//   COMMIT;                                           (ROLLBACK if anything failed)
//
// WHY A TRANSACTION. The database shows the server a row only when its org_id
// equals app.tenant_id (see db/migrations/0008_row_level_security.sql). The
// last "true" in set_config means "for this transaction only": at COMMIT the
// setting is gone. That matters because connections are shared. Hyperdrive
// lends the same connection to one request after another, often for
// different companies. A company that stayed on the connection would be
// there for the next request to read with.
//
// WHERE THE COMPANY COMES FROM. From the tenant context, which the front door
// built from the verified token and the membership table (see tenant.ts).
// Never from a tool's input.
//
// BACKGROUND WORK that writes many rows one by one (the import of Step 12)
// uses forTenantOneByOne: one connection, and a transaction of its own for
// each row, each with the company set exactly as above.
//
// WHICH DATABASE. The one named in the tenant context: the shared database,
// or the company's own. A tool cannot tell the difference and has no say in
// it. The company is set for the transaction in either one, so the policies
// hold in a dedicated database exactly as they do in the shared one.

import { env } from "cloudflare:workers";
import { type SpanLike, inSpan } from "./spans";
import { type DatabaseName, SHARED_DATABASE, type TenantContext, tenantKey } from "./tenant";
import { type Connection, type ConnectionPurpose, openConnection } from "./connection";
import { type Database, asTable } from "./db";
import { SaveNotConfirmed, ServerFault } from "./failures";

/**
 * How long the database may spend on one query before it stops it. It is set
 * in the same statement as the company, so it also ends with the transaction.
 */
const QUERY_TIME_LIMIT_MS = 5_000;

const SET_COMPANY_SQL = "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)";

/**
 * The same, with one more setting, for a search by meaning.
 *
 * A vector index finds the nearest passages of ANY company, and the database
 * then drops the ones that are not the caller's. After that there can be
 * fewer than were asked for. "hnsw.iterative_scan" tells the index to keep
 * looking for the company's own, still nearest first, until enough are found
 * or pgvector's own limit is reached (20,000 passages scanned, unless
 * "hnsw.max_scan_tuples" is changed). Like the company, it is set for this
 * one transaction only.
 */
const SET_FOR_SEARCH_SQL = `${SET_COMPANY_SQL}, set_config('hnsw.iterative_scan', 'strict_order', true)`;

/** What a transaction is for: only reading, writing, or reading with a search by meaning. */
type Access = "read" | "write" | "search";

// SaveNotConfirmed is defined in failures.ts, and handed on from here for the files that import it from this one.
export { SaveNotConfirmed };

/** A query broke one of the rules below. It is a mistake in this project's code, never in the caller's input. */
export class QueryRefused extends ServerFault {
  constructor(message: string) {
    super(message);
    this.name = "QueryRefused";
  }
}

/**
 * The work ended as if all was well, but the database undid the transaction
 * instead of saving it. That happens when a statement failed along the way
 * and the work carried on regardless. Nothing was saved, and saying
 * otherwise would be a lie.
 */
export class NothingSaved extends ServerFault {
  constructor() {
    super("The database undid the changes instead of saving them.");
    this.name = "NothingSaved";
  }
}

/**
 * Runs a tool's database work for the tenant's company, in one transaction,
 * in that company's database.
 *
 * A tool that only reads gets a read-only transaction: the database refuses
 * any write in it, whatever the SQL says. Only a tool that must write passes
 * "write". A tool that searches by meaning passes "search": it only reads
 * too, with one more setting for the vector index (see SET_FOR_SEARCH_SQL).
 * If the work throws, everything it wrote is undone.
 */
export function forTenant<T>(
  tenant: TenantContext,
  work: (db: Database) => Promise<T>,
  access: Access = "read",
): Promise<T> {
  return inTransaction(tenant.database, tenant.orgId, work, access);
}

/**
 * FOR THE TENANT ROUTER ONLY (see tenant-router.ts).
 *
 * The router has to ask the shared database where a company's data lives
 * before a tenant context exists. This runs that one question the same way
 * as everything else: in a read-only transaction with the company set, so
 * the policies let the server see that company's own row and no other.
 *
 * The company id it is given comes from the verified token, after the
 * membership check. A test fails if any other file calls this.
 */
export function forRouteLookup<T>(orgId: string, work: (db: Database) => Promise<T>): Promise<T> {
  return inTransaction(SHARED_DATABASE, orgId, work, "read");
}

/**
 * FOR BILLING ONLY (step 20, see billing.ts): one transaction for one company
 * on the SHARED database, where every company's plan, Checkout Sessions and
 * Stripe events are kept (like the tenants table, it is what Stockroom knows
 * about a customer, not the customer's own data). Otherwise exactly forTenant:
 * the company set for the transaction, every query naming it as $1.
 */
export function forBilling<T>(orgId: string, work: (db: Database) => Promise<T>, access: Access = "read"): Promise<T> {
  return inTransaction(SHARED_DATABASE, orgId, work, access);
}

/** The webhook's two narrow lookups (see companyOfStripeObject), and nothing else. */
const STRIPE_LOOKUP_SQL = {
  session: "select billing_company_of_session($1) as org_id",
  subscription: "select billing_company_of_subscription($1) as org_id",
} as const;
export type StripeObjectKind = keyof typeof STRIPE_LOOKUP_SQL;

/** What a company id may look like (the same rule as tenant.ts). */
const COMPANY_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * FOR STRIPE'S WEBHOOK ONLY (step 20, see stripe-webhook.ts): the company the
 * server itself recorded a Checkout Session or a subscription for, or null.
 *
 * THE ONE QUERY OF THIS SERVER THAT RUNS WITH NO COMPANY SET (ARCHITECTURE.md,
 * rule 1's one exception). The webhook has no signed-in person, and the
 * policies hide every row from a transaction with no company. So this runs one
 * fixed statement, which calls one of two database functions that run with
 * their owner's rights and return one company id for one Stripe id, and
 * nothing else (scripts/role-check.ts checks their bodies). It takes no work
 * of the caller's: only the kind of id, and the id. The caller then sets that
 * company with forBilling before it reads or changes anything.
 */
export async function companyOfStripeObject(kind: StripeObjectKind, id: string): Promise<string | null> {
  const connection = await connect(SHARED_DATABASE, "work");
  try {
    return await inSpan("postgres transaction", { "db.system.name": "postgresql", "stockroom.tenant": "none", "stockroom.access": "stripe-lookup" }, async () => {
      await connection.query("begin read only");
      let found: unknown;
      try {
        // No company: the empty one, which no row has (every org_id is checked not to be empty), and the time limit,
        // both for this transaction only, with the same statement as every other transaction.
        await connection.query(SET_COMPANY_SQL, ["", String(QUERY_TIME_LIMIT_MS)]);
        found = asTable(await connection.query(STRIPE_LOOKUP_SQL[kind], [id])).rows[0]?.org_id;
      } catch (error) {
        await connection.query("rollback").catch(() => undefined);
        throw error;
      }
      await connection.commit().catch(() => false);
      return typeof found === "string" && COMPANY_ID.test(found) ? found : null;
    });
  } finally {
    await connection.close().catch(() => undefined);
  }
}

/**
 * FOR THE AUDIT LOG ONLY (see audit.ts): writes the audit row of a call, for
 * the tenant's company, in a write transaction of its own, like forTenant.
 * The connection is labelled as the audit's (see ConnectionPurpose).
 */
export function forAudit(tenant: TenantContext, work: (db: Database) => Promise<unknown>): Promise<unknown> {
  return inTransaction(tenant.database, tenant.orgId, work, "write", "audit");
}

/** Runs one piece of work in a transaction of its own, on a connection that stays open (see forTenantOneByOne). */
export type InTurn = <R>(work: (db: Database) => Promise<R>, access?: Access) => Promise<R>;

/**
 * FOR BACKGROUND WORK THAT WRITES MANY SMALL THINGS ONE BY ONE (see
 * import-consumer.ts).
 *
 * Opens ONE connection to the tenant's database, and gives the work a
 * function, inTurn, that runs one piece of it in a transaction of its own on
 * that connection. Each piece is run exactly as forTenant runs a whole call:
 * the company is set for that transaction only, every query must name it as
 * $1, and a failure undoes that piece and nothing before it.
 *
 * Why not forTenant for each piece: every call of forTenant opens a
 * connection of its own, and opening one is the costliest part of a small
 * transaction. A queue consumer on the Free plan has 10 ms of CPU time and 50
 * subrequests for a whole invocation.
 */
export async function forTenantOneByOne<T>(tenant: TenantContext, work: (inTurn: InTurn) => Promise<T>): Promise<T> {
  const connection = await connect(tenant.database, "work");
  try {
    return await work((piece, access = "read") => transactionOn(connection, tenant.orgId, piece, access));
  } finally {
    await connection.close().catch(() => undefined);
  }
}

/** One transaction for one company in one database, on a connection of its own. forTenant and the router go through here. */
async function inTransaction<T>(
  database: DatabaseName,
  orgId: string,
  work: (db: Database) => Promise<T>,
  access: Access,
  purpose: ConnectionPurpose = "work",
): Promise<T> {
  const connection = await connect(database, purpose);
  try {
    return await transactionOn(connection, orgId, work, access);
  } finally {
    await connection.close().catch(() => undefined);
  }
}

/**
 * Opens a connection to one database, in a span of its own (step 17): it goes through Hyperdrive, a socket that
 * Cloudflare's traces do not see by themselves.
 */
function connect(database: DatabaseName, purpose: ConnectionPurpose): Promise<Connection> {
  return inSpan("postgres connect", { "db.system.name": "postgresql", "stockroom.database": database, "stockroom.purpose": purpose }, () => openConnection(env, database, purpose));
}

/**
 * One transaction on a connection that is open already. Every transaction of this server is run here, each in a span
 * of its own (step 17): the company key, read or write, how many statements, and how it ended. Never the SQL's values.
 */
function transactionOn<T>(connection: Connection, orgId: string, work: (db: Database) => Promise<T>, access: Access): Promise<T> {
  return inSpan("postgres transaction", { "db.system.name": "postgresql", "stockroom.tenant": tenantKey({ orgId }), "stockroom.access": access }, (span) =>
    transactionCounted(connection, orgId, work, access, span),
  );
}

async function transactionCounted<T>(connection: Connection, orgId: string, work: (db: Database) => Promise<T>, access: Access, span: SpanLike): Promise<T> {
  let statements = 0;
  const ended = (how: string) => span.setAttributes({ "stockroom.transaction": how, "db.statements": statements });
  try {
    await connection.query(access === "write" ? "begin" : "begin read only");
    await connection.query(access === "search" ? SET_FOR_SEARCH_SQL : SET_COMPANY_SQL, [orgId, String(QUERY_TIME_LIMIT_MS)]);
  } catch (error) {
    // Closing the connection, which the caller does, undoes whatever was begun.
    ended("failed to start");
    throw error;
  }

  const db: Database = async (sql, params = []) => {
    // The second lock. Row-level security already hides other companies'
    // rows. Every query also names its own company as $1, so that the two
    // guards do not depend on each other. Here that company must be the
    // caller's, and nothing else. (A query with no parameters at all reads
    // the database's description of the tables, which holds no company data.)
    if (params.length > 0 && params[0] !== orgId) {
      throw new QueryRefused("The first parameter of a query must be the caller's company.");
    }
    statements++;
    return asTable(await connection.query(sql, params));
  };

  let value: T;
  try {
    value = await work(db);
  } catch (error) {
    ended("rolled back");
    await connection.query("rollback").catch(() => undefined);
    throw error;
  }

  let saved: boolean;
  try {
    saved = await connection.commit();
  } catch {
    // No answer to the commit. A read has its answer already. A write is in doubt.
    ended("no answer to commit");
    if (access === "write") throw new SaveNotConfirmed();
    return value;
  }
  ended(saved ? "committed" : "undone by the database");
  // The database did answer, and said it undid everything. For a write
  // that must not be reported as a success.
  if (!saved && access === "write") throw new NothingSaved();
  return value;
}
