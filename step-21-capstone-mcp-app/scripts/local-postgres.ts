// A real Postgres inside this program, with this project's own migrations,
// for work that must need no Neon account and no internet: the tests
// (test/database-server.ts).
//
// PGlite is Postgres built to run inside a program.

import { PGlite } from "@electric-sql/pglite";
import { type Migration, applyMigrations, readMigrations } from "./migrations.ts";

/** The role that owns the database here, with the same rights as the owner on Neon. */
export const OWNER_ROLE = "test_owner";

export type LocalPostgres = {
  db: PGlite;
  /** The migrations that were applied. */
  migrations: Migration[];
  /** Become one of the database users. The superuser is only used to switch between them. */
  become(role: string): Promise<void>;
};

/**
 * Starts a Postgres and applies every migration to it, as its owner.
 *
 * THE OWNER IS NOT ALL-POWERFUL, ON PURPOSE. The migrations run as
 * "test_owner", a role with the same rights as Neon's owner: it may create
 * roles and skip row-level security, but it is not a superuser. So a
 * migration that would fail on Neon fails here too.
 */
export async function startLocalPostgres(): Promise<LocalPostgres> {
  const db = new PGlite();

  // PGlite starts as a superuser. Make an owner like Neon's, and hand it the database.
  const { rows } = await db.query<{ name: string }>("select current_database() as name");
  await db.exec(`
    create role ${OWNER_ROLE} login createrole createdb bypassrls;
    alter database "${rows[0]?.name}" owner to ${OWNER_ROLE};
    grant all on schema public to ${OWNER_ROLE};
  `);

  const become = async (role: string): Promise<void> => {
    await db.exec(`reset role; set role ${role}`);
  };

  const migrations = readMigrations("db/migrations");
  await become(OWNER_ROLE);
  await applyMigrations(db, migrations);
  await db.exec("reset role");

  return { db, migrations, become };
}
