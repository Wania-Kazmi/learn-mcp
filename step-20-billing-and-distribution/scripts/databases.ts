// The sales databases, as the scripts in this folder see them.
//
// The server has a list of the databases it may open (DATABASES in
// src/tenant.ts): the shared one, and one for each enterprise company. This
// file is the same list for the scripts, with the one thing a script needs
// that the server does not: the name of each database on Neon.
//
// The databases live on the same Neon branch, under the same owner. So the
// owner's address of each one is the address in MIGRATION_DATABASE_URL with
// another database name at the end. A test checks that this list and the
// server's list name the same databases.

import { ownerAddress } from "./owner.ts";

/**
 * Each database the server may open, by the name of its binding in
 * wrangler.jsonc, with its name on Neon. For the shared database that is
 * whatever MIGRATION_DATABASE_URL already names, so nothing is written here.
 */
export const NEON_NAME_OF = {
  HYPERDRIVE: null,
  HYPERDRIVE_DEDICATED_1: "stockroom_dedicated_1",
} as const;

export type DatabaseName = keyof typeof NEON_NAME_OF;
export const SHARED_DATABASE: DatabaseName = "HYPERDRIVE";
/** Every database, the shared one first. Migrations run in this order. */
export const ALL_DATABASES = Object.keys(NEON_NAME_OF) as DatabaseName[];

/** The owner's address of one database. Nothing in it is printed. */
export function ownerAddressOf(database: DatabaseName): string {
  const address = new URL(ownerAddress());
  const name = NEON_NAME_OF[database];
  if (name) address.pathname = `/${name}`;
  return address.href;
}

/** What to call a database in a message to a person. */
export function describe(database: DatabaseName): string {
  return database === SHARED_DATABASE ? "the shared database" : `the dedicated database ${NEON_NAME_OF[database]}`;
}

/** The database a command was asked to work on: the shared one, unless it was given --dedicated. */
export function databaseFromArguments(args: string[]): DatabaseName {
  return args.includes("--dedicated") ? "HYPERDRIVE_DEDICATED_1" : SHARED_DATABASE;
}

/**
 * The key under which the server remembers one company's route in Workers KV.
 * The server builds it with tenantKey (src/tenant.ts). A script cannot import
 * the server's code, so the same name is written here, once, and a test
 * checks that the two agree.
 */
export const routeKeyOf = (companyId: string): string => `org:${companyId}:route`;
