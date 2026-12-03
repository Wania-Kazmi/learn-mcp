// npm run db:migrate                 the shared database
// npm run db:migrate -- --dedicated  the database of the enterprise company
// npm run db:migrate:all             every database, one after another
//
// Applies the SQL files in db/migrations/ to the Neon branch that
// MIGRATION_DATABASE_URL points at (see .env.example).
//
// Every database gets the SAME numbered files, in the same order. So the
// shared database and a company's own database have the same tables, the
// same roles and the same policies, and the server's code never has to know
// which one it is talking to.

import { ALL_DATABASES, databaseFromArguments, describe, ownerAddressOf } from "./databases.ts";
import { applyMigrations, readMigrations } from "./migrations.ts";
import { asOwner } from "./owner.ts";

const args = process.argv.slice(2);
const databases = args.includes("--all") ? ALL_DATABASES : [databaseFromArguments(args)];
const migrations = readMigrations("db/migrations");

for (const database of databases) {
  // One database at a time, and stop at the first failure: the databases
  // after it are left as they were, and the error says where it stopped.
  const applied = await asOwner((db) => applyMigrations(db, migrations), ownerAddressOf(database));
  console.log(`${describe(database)}: ${applied.length === 0 ? "nothing to do, every migration has already run." : `applied ${applied.join(", ")}`}`);
}
