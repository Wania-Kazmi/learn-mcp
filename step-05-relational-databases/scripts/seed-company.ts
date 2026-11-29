// npm run db:seed -- <company id>
//
// Copies the sample sales data into your own company, so your signed-in
// account has something to ask about. NOTES.md shows how to find your company id.

import { Client } from "@neondatabase/serverless";
import { COMPANY_ID, DEMO_COMPANY, copyCompany } from "./company-data.ts";

const companyId = process.argv[2] ?? "";
const url = process.env.MIGRATION_DATABASE_URL;
if (!url || !COMPANY_ID.test(companyId)) {
  console.error("Usage: npm run db:seed -- <company id>   (MIGRATION_DATABASE_URL must be set in .env)");
  process.exit(1);
}

const client = new Client(url);
await client.connect();
try {
  const database = {
    exec: (sql: string) => client.query(sql),
    query: (sql: string, params?: unknown[]) => client.query(sql, params),
  };
  const outcome = await copyCompany(database, DEMO_COMPANY, companyId);
  console.log(
    outcome === "copied"
      ? `Copied the sample sales data into company ${companyId}.`
      : `Company ${companyId} already has sales data. Nothing was changed.`,
  );
} finally {
  await client.end();
}
