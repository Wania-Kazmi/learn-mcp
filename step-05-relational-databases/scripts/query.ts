// npm run db:query -- "select * from customers limit 3"
//
// Runs SQL you type against the Neon branch in MIGRATION_DATABASE_URL and
// prints the rows. It is for looking and for trying things out.
//
// Everything runs inside a transaction that is undone at the end. So you can
// try an UPDATE or a DELETE, see what it would do, and the rows are left as
// they were. Several statements, separated by ";", run one after another.
//
// This guards against slips. It is not a lock: the script connects as the
// database's owner. Two limits to know:
//   - A statement that ends the transaction itself (COMMIT, ROLLBACK, BEGIN
//     and the like) is refused before anything is sent, because whatever
//     followed it would stay.
//   - A rollback does not undo everything. A sequence that gave out a number
//     keeps counting from there.

import { Client } from "@neondatabase/serverless";
import { transactionControlIn } from "./one-transaction.ts";

const sql = process.argv.slice(2).join(" ").trim();
const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !sql) {
  console.error('Usage: npm run db:query -- "select ..."   (MIGRATION_DATABASE_URL must be set in .env)');
  process.exit(1);
}

const forbidden = transactionControlIn(sql);
if (forbidden) {
  console.error(`Not run: ${forbidden} would end the transaction that undoes everything, so what follows it would stay.`);
  process.exit(1);
}

const client = new Client(url);
await client.connect();
try {
  await client.query("begin");
  // With several statements the driver gives back one result for each.
  const results = [await client.query(sql)].flat();
  for (const result of results) {
    if (result.rows.length > 0) console.table(result.rows);
    else console.log(`${result.command}: ${result.rowCount ?? 0} row(s)`);
  }
} catch (error) {
  console.error(`The database refused it: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await client.query("rollback");
  await client.end();
}
