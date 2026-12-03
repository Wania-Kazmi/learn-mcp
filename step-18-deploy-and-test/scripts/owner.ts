// How the scripts in this folder connect to the sales database.
//
// They run on your own computer and connect straight to Neon, as the owner of
// the database or, for a trial, as the server's database user. The Worker
// never uses this file: it goes through Hyperdrive (see src/connection.ts).

import { Client } from "pg";
import type { MigrationDatabase } from "./migrations.ts";

/** Opens a connection to the address in a connection string. Nothing in the string is printed. */
export function clientFor(connectionString: string): Client {
  const url = new URL(connectionString);
  const onThisComputer = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return new Client({
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    // Neon is reached over the internet, so the connection is encrypted and
    // the server's certificate is checked.
    ssl: !onThisComputer,
  });
}

/** The owner's address, from .env. Stops the script with a clear message when it is missing or wrong. */
export function ownerAddress(): string {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    console.error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
    process.exit(1);
  }
  // It must be an address at all. A command that was meant to print one can
  // print an error in its place, and that text would otherwise be read as
  // "a database on this computer". The value is not shown: it may hold a password.
  const address = URL.canParse(url) ? new URL(url) : null;
  if (!address || !["postgres:", "postgresql:"].includes(address.protocol) || address.hostname === "") {
    console.error("MIGRATION_DATABASE_URL is not the address of a Postgres database. It must start with postgresql:// and name a host.");
    process.exit(1);
  }
  // A transaction lives on one connection, so the scripts need a steady one:
  // the direct address, not Neon's pooled one.
  if (address.hostname.includes("-pooler")) {
    console.error("MIGRATION_DATABASE_URL is a pooled address. Use the direct one, without -pooler.");
    process.exit(1);
  }
  return url;
}

/**
 * Runs some work as the owner of a database, and closes the connection
 * afterwards. Without an address it is the database in MIGRATION_DATABASE_URL.
 * For another one, pass ownerAddressOf(database) from databases.ts.
 */
export async function asOwner<T>(work: (db: MigrationDatabase, client: Client) => Promise<T>, address: string = ownerAddress()): Promise<T> {
  const client = clientFor(address);
  await client.connect();
  try {
    // The migration runner asks for two things, and this driver does both with query().
    const db: MigrationDatabase = {
      exec: (sql) => client.query(sql),
      query: (sql, params) => client.query(sql, params),
    };
    return await work(db, client);
  } finally {
    await client.end();
  }
}
