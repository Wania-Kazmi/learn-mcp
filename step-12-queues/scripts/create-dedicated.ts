// npm run db:create-dedicated
//
// Creates the database that the enterprise company has to itself, on the
// Neon branch that MIGRATION_DATABASE_URL points at. It does nothing when the
// database is already there, so it is safe to run twice.
//
// The new database is empty. Run "npm run db:migrate:all" afterwards to give
// it the same tables, roles and policies as the shared one.

import { NEON_NAME_OF, SHARED_DATABASE, ownerAddressOf } from "./databases.ts";
import { asOwner } from "./owner.ts";

const name = NEON_NAME_OF.HYPERDRIVE_DEDICATED_1;

const made = await asOwner(async (db) => {
  const existing = await db.query("select 1 from pg_database where datname = $1", [name]);
  if (existing.rows.length > 0) return false;
  // The name is a fixed word written in databases.ts, never something typed
  // in. CREATE DATABASE cannot take a name as a parameter.
  await db.exec(`create database ${name}`);
  return true;
}, ownerAddressOf(SHARED_DATABASE));

console.log(made ? `Created the database ${name}. Now run: npm run db:migrate:all` : `The database ${name} is already there. Nothing was changed.`);
