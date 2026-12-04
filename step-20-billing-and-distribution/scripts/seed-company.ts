// npm run db:seed -- <company id>                 into the shared database
// npm run db:seed -- <company id> --dedicated     into the enterprise company's own database
//
// Copies the sample sales data into your own company, so your signed-in
// account has something to ask about. NOTES.md shows how to find your company id.
//
// Put the rows where the company's data lives. A company on the shared tier
// reads the shared database, and an enterprise company reads its own (see
// "npm run tenant:tier").

import { COMPANY_ID, DEMO_COMPANY, copyCompany } from "./company-data.ts";
import { databaseFromArguments, describe, ownerAddressOf } from "./databases.ts";
import { asOwner } from "./owner.ts";

const args = process.argv.slice(2);
const companyId = args.find((arg) => !arg.startsWith("--")) ?? "";
if (!COMPANY_ID.test(companyId)) {
  console.error("Usage: npm run db:seed -- <company id> [--dedicated]   (MIGRATION_DATABASE_URL must be set in .env)");
  process.exit(1);
}

const database = databaseFromArguments(args);
const outcome = await asOwner((db) => copyCompany(db, DEMO_COMPANY, companyId), ownerAddressOf(database));
console.log(
  outcome === "copied"
    ? `Copied the sample sales data into company ${companyId}, in ${describe(database)}.`
    : `Company ${companyId} already has sales data in ${describe(database)}. Nothing was changed.`,
);
