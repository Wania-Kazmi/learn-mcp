// What a query looks like to a tool, and the check on what comes back.
//
// Sign-in data stays in D1 (see auth.ts). The sales data lives in Postgres on
// Neon. A tool never opens a connection itself: it is handed a Database by
// forTenant (see for-tenant.ts), which has already put it inside a
// transaction for one company.

import { z } from "zod";
import { ServerFault } from "./failures";
import type { Table } from "./results";

/**
 * Runs one SQL statement and returns its rows as a table.
 *
 * The SQL is always a fixed text written in this project. The values that
 * change travel separately as parameters ($1, $2, ...), so they can never be
 * read as SQL. In every statement that reads or writes company data, $1 is
 * the company.
 */
export type Database = (sql: string, params?: unknown[]) => Promise<Table>;

// Every query in this project returns only text, numbers and empty cells. The
// SQL casts its results to those on purpose, so two different database
// drivers cannot disagree about what a date or a total looks like.
const rowsSchema = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));

/** Checks what came back from the database before any tool uses it. */
export function asTable(rows: unknown): Table {
  const checked = rowsSchema.safeParse(rows);
  // A query that returns anything else was written wrongly here. The message
  // names no value: it is logged.
  if (!checked.success) throw new ServerFault("A query returned a value that is not text, a number or empty.");
  return { columns: Object.keys(checked.data[0] ?? {}), rows: checked.data };
}
