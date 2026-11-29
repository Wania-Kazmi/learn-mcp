// npm run db:migrate
//
// Applies the SQL files in db/migrations/ to the Neon branch that
// MIGRATION_DATABASE_URL points at (see .env.example).

import { Client } from "@neondatabase/serverless";
import { applyMigrations, readMigrations } from "./migrations.ts";

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
}

// Migrations need one steady connection, because a transaction lives on a
// connection. So they use the direct address, not the pooled one.
if (new URL(url).hostname.includes("-pooler")) {
  console.error("MIGRATION_DATABASE_URL is a pooled address. Use the direct one, without -pooler.");
  process.exit(1);
}

const client = new Client(url);
await client.connect();
try {
  // The runner asks for two things, and this driver does both with query().
  const database = {
    exec: (sql: string) => client.query(sql),
    query: (sql: string, params?: unknown[]) => client.query(sql, params),
  };
  const applied = await applyMigrations(database, readMigrations("db/migrations"));
  console.log(applied.length === 0 ? "Nothing to do: every migration has already run." : `Applied: ${applied.join(", ")}`);
} finally {
  await client.end();
}
