// npm run db:check-roles
//
// Runs the role check (role-check.ts) on the database of the Neon branch that
// MIGRATION_DATABASE_URL points at, and prints what it found. It only reads.
// It ends with an error when anything is wrong, so a build can stop on it.

import { asOwner } from "./owner.ts";
import { SERVER_ROLE, checkRoles } from "./role-check.ts";

const { problems, canSkipRowLevelSecurity, companyTables } = await asOwner((db) => checkRoles(db));

console.log(`Tables with company data: ${companyTables.join(", ") || "none"}`);
console.log(`Roles that can skip row-level security: ${canSkipRowLevelSecurity.join(", ") || "none"}`);
console.log(`(${SERVER_ROLE}, the server's database user, must not be in that list.)`);

if (problems.length === 0) {
  console.log("No problems found: every table with company data is locked, and the server's user cannot get around it.");
} else {
  console.error(`${problems.length} problem(s):`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
}
