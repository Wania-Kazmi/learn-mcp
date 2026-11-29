// The migration runner.
//
// A migration is a numbered SQL file in db/migrations/ that changes the
// database: 0001 first, then 0002, and so on. The runner applies each file
// once, in order, and writes down which ones it has applied in a table called
// schema_migrations. Run it twice and the second run does nothing. So every
// database that has run the same files ends up the same.
//
// This file holds the rules. It does not know which database it talks to: the
// command in migrate.ts gives it Neon, and the tests give it a Postgres that
// runs inside the test.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The few things the runner needs from a database connection. */
export type MigrationDatabase = {
  /** Runs SQL that may hold several statements. */
  exec(sql: string): Promise<unknown>;
  /** Runs one statement and returns its rows. */
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
};

export type Migration = { name: string; sql: string };

/** Four digits, an underscore and a name: 0001_flat_sales.sql */
const MIGRATION_NAME = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

/** Reads the migration files, sorted by their number. */
export function readMigrations(directory: string): Migration[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => {
      if (!MIGRATION_NAME.test(name)) {
        throw new Error(`${name} is not a migration name. Use four digits, an underscore and a name.`);
      }
      return { name, sql: readFileSync(join(directory, name), "utf8") };
    });
}

/**
 * Applies the migrations that have not run yet, and returns their names.
 *
 * Each file runs inside a transaction, together with the note that it ran. A
 * transaction is all or nothing: if any statement in the file fails, every
 * change the file made is undone and the note is not written, so the file can
 * be fixed and run again.
 */
export async function applyMigrations(db: MigrationDatabase, migrations: Migration[]): Promise<string[]> {
  await db.exec(`
    create table if not exists schema_migrations (
      name       text        primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const done = await db.query("select name from schema_migrations");
  const alreadyApplied = new Set(done.rows.map((row) => (row as { name: string }).name));

  const applied: string[] = [];
  for (const migration of migrations) {
    if (alreadyApplied.has(migration.name)) continue;

    await db.exec("begin");
    try {
      await db.exec(migration.sql);
      await db.query("insert into schema_migrations (name) values ($1)", [migration.name]);
      await db.exec("commit");
    } catch (error) {
      await db.exec("rollback");
      throw new Error(`Migration ${migration.name} failed and was undone: ${String(error)}`);
    }
    applied.push(migration.name);
  }
  return applied;
}
