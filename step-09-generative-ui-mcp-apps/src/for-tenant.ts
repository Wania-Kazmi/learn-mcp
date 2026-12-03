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
// WHICH DATABASE. The one named in the tenant context: the shared database,
// or the company's own. A tool cannot tell the difference and has no say in
// it. The company is set for the transaction in either one, so the policies
// hold in a dedicated database exactly as they do in the shared one.

import { env } from "cloudflare:workers";
import { type DatabaseName, SHARED_DATABASE, type TenantContext } from "./tenant";
import { openConnection } from "./connection";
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

/** One transaction for one company in one database. Everything above goes through here. */
async function inTransaction<T>(
  database: DatabaseName,
  orgId: string,
  work: (db: Database) => Promise<T>,
  access: Access,
): Promise<T> {
  const connection = await openConnection(env, database);
  try {
    await connection.query(access === "write" ? "begin" : "begin read only");
    await connection.query(access === "search" ? SET_FOR_SEARCH_SQL : SET_COMPANY_SQL, [orgId, String(QUERY_TIME_LIMIT_MS)]);

    const db: Database = async (sql, params = []) => {
      // The second lock. Row-level security already hides other companies'
      // rows. Every query also names its own company as $1, so that the two
      // guards do not depend on each other. Here that company must be the
      // caller's, and nothing else. (A query with no parameters at all reads
      // the database's description of the tables, which holds no company data.)
      if (params.length > 0 && params[0] !== orgId) {
        throw new QueryRefused("The first parameter of a query must be the caller's company.");
      }
      return asTable(await connection.query(sql, params));
    };

    let value: T;
    try {
      value = await work(db);
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    }

    let saved: boolean;
    try {
      saved = await connection.commit();
    } catch {
      // No answer to the commit. A read has its answer already. A write is in doubt.
      if (access === "write") throw new SaveNotConfirmed();
      return value;
    }
    // The database did answer, and said it undid everything. For a write
    // that must not be reported as a success.
    if (!saved && access === "write") throw new NothingSaved();
    return value;
  } finally {
    await connection.close().catch(() => undefined);
  }
}
