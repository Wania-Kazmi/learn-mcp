// npm run db:query -- "select * from customers limit 3"
// npm run db:query -- --as-server "select count(*) from orders"
// npm run db:query -- --as-server --company <company id> "select count(*) from orders"
// npm run db:query -- --dedicated "select count(*) from orders"      the enterprise company's own database
//
// Runs SQL you type and prints the rows. It is for looking and for trying
// things out.
//
// Without --as-server it runs as the OWNER of the database, on the branch in
// MIGRATION_DATABASE_URL. The owner may skip row-level security, so it sees
// every company's rows.
//
// With --as-server it runs as the database user the Worker connects as, so
// you see exactly what the Worker would see. Add --company to set a company
// for the transaction, as forTenant does. Leave it out to see what a query
// gets when no company was set: nothing.
//
// Everything runs inside a transaction that is undone at the end. So you can
// try an INSERT or a DELETE, see what it would do, and the rows are left as
// they were. Several statements, separated by ";", run one after another.
//
// This guards against slips. It is not a lock: without --as-server the script
// connects as the database's owner. Two limits to know:
//   - A statement that ends the transaction itself (COMMIT, ROLLBACK, BEGIN
//     and the like) is refused before anything is sent, because whatever
//     followed it would stay.
//   - A rollback does not undo everything. A sequence that gave out a number
//     keeps counting from there.

import { COMPANY_ID } from "./company-data.ts";
import { type DatabaseName, databaseFromArguments, ownerAddressOf } from "./databases.ts";
import { transactionControlIn } from "./one-transaction.ts";
import { clientFor } from "./owner.ts";

const args = process.argv.slice(2);
const asServer = args.includes("--as-server");
const companyAt = args.indexOf("--company");
// The word after --company is the company, not part of the SQL.
const companyValueAt = companyAt >= 0 ? companyAt + 1 : -1;
const company = companyAt >= 0 ? (args[companyValueAt] ?? "") : null;
const sql = args
  .filter((arg, index) => arg !== "--as-server" && arg !== "--company" && arg !== "--dedicated" && index !== companyValueAt)
  .join(" ")
  .trim();

// Which database: the shared one, or with --dedicated the enterprise company's own.
const database: DatabaseName = databaseFromArguments(args);
const serverAddress = process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${database}`];
if (!sql || (company !== null && (!asServer || !COMPANY_ID.test(company)))) {
  console.error('Usage: npm run db:query -- [--dedicated] [--as-server [--company <company id>]] "select ..."');
  process.exit(1);
}
if (asServer && !serverAddress) {
  console.error('The server\'s database address is not in .env yet. Run "npm run db:server-access" first.');
  process.exit(1);
}

const forbidden = transactionControlIn(sql);
if (forbidden) {
  console.error(`Not run: ${forbidden} would end the transaction that undoes everything, so what follows it would stay.`);
  process.exit(1);
}

const client = clientFor(asServer && serverAddress ? serverAddress : ownerAddressOf(database));
await client.connect();
try {
  await client.query("begin");
  if (company !== null) await client.query("select set_config('app.tenant_id', $1, true)", [company]);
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
