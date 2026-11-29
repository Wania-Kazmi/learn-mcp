// The connection to the business database, Postgres on Neon.
//
// Sign-in data stays in D1 (see auth.ts). The sales data lives here.
//
// The server connects as "stockroom_reader", a database user that may only
// read (see db/migrations/0005_reader_role.sql). So nothing in this server
// can change the sales data, whatever a tool does.

import { neon } from "@neondatabase/serverless";
import { z } from "zod";
import type { Table } from "./results";

/**
 * Runs one SQL statement and returns its rows as a table.
 *
 * The SQL is always a fixed text written in this project. The values that
 * change, such as the company, travel separately as parameters ($1, $2, ...),
 * so they can never be read as SQL.
 */
export type Database = (sql: string, params?: unknown[]) => Promise<Table>;

// Every query in this project returns only text, numbers and empty cells. The
// SQL casts its results to those on purpose, so two different database
// drivers cannot disagree about what a date or a total looks like.
const rowsSchema = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));

/** Checks what came back from the database before any tool uses it. */
export function asTable(rows: unknown): Table {
  const checked = rowsSchema.parse(rows);
  return { columns: Object.keys(checked[0] ?? {}), rows: checked };
}

/**
 * Connects to Neon. Nothing is opened here: Neon's driver sends each query as
 * one HTTPS request, which is what a Worker is good at. There is no
 * connection to keep, so nothing is kept between requests.
 */
export function connect(env: Env): Database {
  const run = neon(env.DATABASE_URL);
  return async (sql, params = []) => asTable(await run.query(sql, params));
}
