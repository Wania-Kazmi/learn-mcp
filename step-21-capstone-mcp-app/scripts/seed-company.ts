// npm run db:seed -- <company id>
//
// Copies the sample sales data into your own company, so your signed-in
// account has something to ask about. NOTES.md shows how to find your company id.

import { COMPANY_ID, DEMO_COMPANY, copyCompany } from "./company-data.ts";
import { asOwner } from "./owner.ts";

const companyId = process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "";
if (!COMPANY_ID.test(companyId)) {
  console.error("Usage: npm run db:seed -- <company id>   (MIGRATION_DATABASE_URL must be set in .env)");
  process.exit(1);
}

const outcome = await asOwner((db) => copyCompany(db, DEMO_COMPANY, companyId));
console.log(outcome === "copied" ? `Copied the sample sales data into company ${companyId}.` : `Company ${companyId} already has sales data. Nothing was changed.`);
