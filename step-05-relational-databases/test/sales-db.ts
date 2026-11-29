// How the tests reach the test database (see database-server.ts).

import { env } from "cloudflare:workers";
import { type Database, asTable } from "../src/db";
import type { Cell } from "../src/results";
import type { TestDatabaseRequest } from "./database-server";

async function ask<Answer>(request: TestDatabaseRequest): Promise<Answer> {
  const response = await fetch(env.TEST_DATABASE_URL, { method: "POST", body: JSON.stringify(request) });
  const answer = (await response.json()) as Answer & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? "The test database refused the request.");
  return answer;
}

/**
 * The database as the server sees it in the tests: every statement runs as
 * "stockroom_reader", the user that may only read. So a tool that tried to
 * write would fail here just as it would on Neon.
 */
export const readerDatabase: Database = async (sql, params = []) => {
  const { rows } = await ask<{ rows: unknown }>({ action: "query", sql, params, role: "stockroom_reader" });
  return asTable(rows);
};

/** Runs one statement as the owner of the database, for setting a test up. */
export async function sql(text: string, params: unknown[] = []): Promise<Record<string, Cell>[]> {
  const { rows } = await ask<{ rows: Record<string, Cell>[] }>({ action: "query", sql: text, params });
  return rows;
}

/** Runs one statement as the user the server connects as. */
export async function sqlAsReader(text: string, params: unknown[] = []): Promise<Record<string, Cell>[]> {
  return (await readerDatabase(text, params)).rows;
}

/** Copies the sample sales data into a company, as "npm run db:seed" does. */
export async function seedCompany(orgId: string): Promise<string> {
  return (await ask<{ outcome: string }>({ action: "seed", orgId })).outcome;
}

/** Runs the migrations again and returns the ones that were applied. */
export async function migrateAgain(): Promise<string[]> {
  return (await ask<{ applied: string[] }>({ action: "migrate" })).applied;
}
