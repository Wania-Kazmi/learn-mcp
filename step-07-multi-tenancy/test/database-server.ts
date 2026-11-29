// A real Postgres for the tests, with no Neon account and no internet.
//
// PGlite is Postgres built to run inside a program. This file starts one,
// runs this project's own migrations on it, and answers queries over a small
// local web address. The tests then work with the same tables, roles,
// policies and sample data as the real database on Neon.
//
// It runs in Node, beside the test runner (see vitest.config.ts). The tests
// themselves run inside the Workers runtime and reach it through test/sales-db.ts.
//
// TWO THINGS ARE SET UP LIKE NEON ON PURPOSE.
//
// 1. The owner is not all-powerful. The migrations run as "test_owner", a role
//    with the same rights as Neon's owner: it may create roles and skip
//    row-level security, but it is not a superuser. So a migration that would
//    fail on Neon fails here too.
//
// 2. There is one connection, and everybody shares it. PGlite has a single
//    connection, exactly like one pooled connection that is lent to one caller
//    after another. Nothing is reset between two callers. So a company setting
//    that is left behind on the connection is really there for the next caller
//    to trip over, and a test can catch it.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { DEMO_COMPANY, copyCompany } from "../scripts/company-data.ts";
import { applyMigrations, readMigrations } from "../scripts/migrations.ts";
import { SERVER_ROLE, checkRoles } from "../scripts/role-check.ts";

const OWNER_ROLE = "test_owner";

/** What a test may ask the test database to do. */
export type TestDatabaseRequest =
  // Borrow the connection, as the server's database user or as the owner.
  | { action: "open"; as: "server" | "owner" }
  // Run one statement: on a borrowed connection, or else once, as the owner.
  // On a borrowed connection the answer also holds "command", the word the
  // database answered with, such as COMMIT or ROLLBACK.
  | { action: "query"; sql: string; params?: unknown[]; connection?: number }
  // Give the connection back.
  | { action: "close"; connection: number }
  // Copy the sample data into a company.
  | { action: "seed"; orgId: string }
  // Run the migrations again, and say which ones were applied.
  | { action: "migrate" }
  // Run the role check (scripts/role-check.ts).
  | { action: "check-roles" };

/** A connection that is left open this long is taken back, so one broken test cannot stop all the others. */
const IDLE_LIMIT_MS = 20_000;

/** Starts the test database and returns its address. */
export async function startTestDatabase(): Promise<string> {
  const db = new PGlite();

  // PGlite starts as a superuser. Make an owner like Neon's, and hand it the database.
  const { rows } = await db.query<{ name: string }>("select current_database() as name");
  await db.exec(`
    create role ${OWNER_ROLE} login createrole createdb bypassrls;
    alter database "${rows[0]?.name}" owner to ${OWNER_ROLE};
    grant all on schema public to ${OWNER_ROLE};
  `);

  /** Become one of the two database users. The superuser is only used to switch between them. */
  const become = (role: string) => db.exec(`reset role; set role ${role}`);

  const migrations = readMigrations("db/migrations");
  await become(OWNER_ROLE);
  await applyMigrations(db, migrations);
  await db.exec("reset role");

  // THE ONE CONNECTION. Whoever holds it has the database to themselves until
  // they give it back. Everybody else waits in line.
  let line: Promise<void> = Promise.resolve();
  function borrow(): Promise<() => void> {
    let giveBack!: () => void;
    const returned = new Promise<void>((resolve) => (giveBack = resolve));
    const myTurn = line.then(() => giveBack);
    line = line.then(() => returned);
    return myTurn;
  }

  let lastId = 0;
  // "failed" is true from the moment a statement fails inside a transaction
  // until that transaction ends. Postgres undoes such a transaction when it
  // is asked to COMMIT, and answers with the word ROLLBACK.
  let borrowed: { id: number; giveBack: () => void; idle: NodeJS.Timeout; inTransaction: boolean; failed: boolean } | null = null;

  async function close(id: number): Promise<void> {
    if (borrowed?.id !== id) return;
    const { giveBack, idle } = borrowed;
    borrowed = null;
    clearTimeout(idle);
    try {
      // A transaction that was never finished is undone, as a pooler would do.
      // The company setting is NOT cleared: see the note at the top.
      await db.exec("rollback; reset role");
    } finally {
      giveBack();
    }
  }

  function watch(id: number): NodeJS.Timeout {
    return setTimeout(() => {
      console.error(`The test database took back connection ${id}: it was open for ${IDLE_LIMIT_MS / 1000} s without a query.`);
      void close(id);
    }, IDLE_LIMIT_MS).unref();
  }

  /** Borrows the connection as the owner for one piece of work. */
  async function once<T>(work: () => Promise<T>): Promise<T> {
    const giveBack = await borrow();
    try {
      await become(OWNER_ROLE);
      return await work();
    } finally {
      await db.exec("rollback; reset role");
      giveBack();
    }
  }

  async function handle(request: TestDatabaseRequest): Promise<unknown> {
    switch (request.action) {
      case "open": {
        const giveBack = await borrow();
        try {
          await become(request.as === "owner" ? OWNER_ROLE : SERVER_ROLE);
        } catch (error) {
          giveBack();
          throw error;
        }
        const id = ++lastId;
        borrowed = { id, giveBack, idle: watch(id), inTransaction: false, failed: false };
        return { connection: id };
      }

      case "close":
        await close(request.connection);
        return {};

      case "query": {
        if (request.connection === undefined) {
          return once(async () => ({ rows: (await db.query(request.sql, request.params)).rows }));
        }
        if (borrowed?.id !== request.connection) throw new Error("This connection is closed.");
        clearTimeout(borrowed.idle);
        borrowed.idle = watch(request.connection);
        const holder = borrowed;

        // The word a Postgres driver reports for the statement, such as COMMIT.
        // Only the ones that matter to the server are worked out here.
        const first = /^\s*(\w+)/.exec(request.sql)?.[1]?.toLowerCase();
        let command = first?.toUpperCase() ?? "";
        if (first === "commit" || first === "end") command = holder.failed ? "ROLLBACK" : "COMMIT";

        try {
          const { rows } = await db.query(request.sql, request.params);
          if (first === "begin" || first === "start") Object.assign(holder, { inTransaction: true, failed: false });
          if (first === "commit" || first === "end" || first === "rollback" || first === "abort") {
            Object.assign(holder, { inTransaction: false, failed: false });
          }
          return { rows, command };
        } catch (error) {
          if (holder.inTransaction) holder.failed = true;
          throw error;
        }
      }

      case "seed":
        return once(async () => ({ outcome: await copyCompany(db, DEMO_COMPANY, request.orgId) }));

      case "migrate":
        return once(async () => ({ applied: await applyMigrations(db, migrations) }));

      case "check-roles":
        return once(() => checkRoles(db));
    }
  }

  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      handle(JSON.parse(body) as TestDatabaseRequest).then(
        (answer) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer)),
        (error: { message?: string; code?: string; constraint?: string; table?: string }) =>
          response.writeHead(400, { "content-type": "application/json" }).end(
            // The same fields a Postgres driver puts on its errors.
            JSON.stringify({
              error: {
                message: error?.message ?? String(error),
                code: error?.code,
                constraint: error?.constraint,
                table: error?.table,
              },
            }),
          ),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The test runner should not wait for this server before it exits.
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
