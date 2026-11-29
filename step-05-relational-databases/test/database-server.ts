// A real Postgres for the tests, with no Neon account and no internet.
//
// PGlite is Postgres built to run inside a program. This file starts one,
// runs this project's own migrations on it, and answers queries over a small
// local web address. The tests then work with the same tables, rules and
// sample data as the real database on Neon.
//
// It runs in Node, beside the test runner (see vitest.config.ts). The tests
// themselves run inside the Workers runtime and reach it through test/sales-db.ts.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { DEMO_COMPANY, copyCompany } from "../scripts/company-data.ts";
import { applyMigrations, readMigrations } from "../scripts/migrations.ts";

/** What a test may ask the test database to do. */
export type TestDatabaseRequest =
  // Run one statement. With a role, run it as that database user.
  | { action: "query"; sql: string; params?: unknown[]; role?: string }
  // Copy the sample data into a company.
  | { action: "seed"; orgId: string }
  // Run the migrations again, and say which ones were applied.
  | { action: "migrate" };

/** Starts the test database and returns its address. */
export async function startTestDatabase(): Promise<string> {
  const db = new PGlite();
  const migrations = readMigrations("db/migrations");
  await applyMigrations(db, migrations);

  async function handle(request: TestDatabaseRequest): Promise<unknown> {
    switch (request.action) {
      case "migrate":
        return { applied: await applyMigrations(db, migrations) };

      case "seed":
        return { outcome: await copyCompany(db, DEMO_COMPANY, request.orgId) };

      case "query": {
        if (!request.role) return { rows: (await db.query(request.sql, request.params)).rows };

        // Become the given database user for this one statement, exactly as
        // the server is on Neon, then undo. "set local" lasts until the
        // transaction ends.
        await db.exec("begin");
        try {
          await db.exec(`set local role ${request.role}`);
          return { rows: (await db.query(request.sql, request.params)).rows };
        } finally {
          await db.exec("rollback");
        }
      }
    }
  }

  // Requests are answered one at a time. Test files run side by side, and a
  // statement of one must not land inside the transaction of another.
  let previous: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<unknown>): Promise<unknown> => {
    const mine = previous.then(work, work);
    previous = mine.catch(() => undefined);
    return mine;
  };

  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      inTurn(() => handle(JSON.parse(body) as TestDatabaseRequest)).then(
        (answer) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer)),
        (error) =>
          response
            .writeHead(400, { "content-type": "application/json" })
            .end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) })),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // The test runner should not wait for this server before it exits.
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
