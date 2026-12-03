// npm run tenant:tier -- <company id> dedicated            give a company its own database
// npm run tenant:tier -- <company id> shared               put it back on the shared tables
// npm run tenant:tier -- <company id> dedicated --deployed also clear the deployed Worker's copy
//
// THE OPERATOR'S SCRIPT. It changes which database a company's data lives in,
// by writing that company's row in the "tenants" table of the shared database
// (see db/migrations/0011_tenants.sql). It runs as the owner, on your own
// computer. The server cannot do this: its database user may only read that table.
//
// It moves no data. A company's rows must already be in the database it is
// pointed at (see "npm run db:seed -- <company id> --dedicated"). Move a
// company in a quiet hour: the server remembers a route for up to five
// minutes, and a call in between still goes to the old database.
//
// One dedicated database is for one company. The script refuses to point a
// second company at a database that already has one.

import { spawnSync } from "node:child_process";
import { COMPANY_ID } from "./company-data.ts";
import { SHARED_DATABASE, ownerAddressOf, routeKeyOf } from "./databases.ts";
import { asOwner } from "./owner.ts";

const DEDICATED = "HYPERDRIVE_DEDICATED_1";

const args = process.argv.slice(2);
const [companyId = "", tier = ""] = args.filter((arg) => !arg.startsWith("--"));
if (!COMPANY_ID.test(companyId) || (tier !== "dedicated" && tier !== "shared")) {
  console.error("Usage: npm run tenant:tier -- <company id> dedicated|shared [--deployed]");
  process.exit(1);
}

const outcome = await asOwner(async (db) => {
  if (tier === "shared") {
    // A company with no row is on the shared tier, so the row is removed.
    await db.query("delete from tenants where org_id = $1", [companyId]);
    return "now reads the shared tables";
  }
  const taken = await db.query("select 1 from tenants where database_binding = $1 and org_id <> $2", [DEDICATED, companyId]);
  if (taken.rows.length > 0) return null;
  await db.query(
    `insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2)
     on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding, changed_at = now()`,
    [companyId, DEDICATED],
  );
  return `now reads its own database, through ${DEDICATED}`;
}, ownerAddressOf(SHARED_DATABASE));

if (outcome === null) {
  console.error(`Another company already has ${DEDICATED} to itself. A dedicated database is for one company. Nothing was changed.`);
  process.exit(1);
}
console.log(`Company ${companyId} ${outcome}.`);

// The server keeps a copy of a company's route in Workers KV for up to five
// minutes. Clearing it makes the change take effect sooner.
const where = args.includes("--deployed") ? "--remote" : "--local";
const cleared = spawnSync("npx", ["wrangler", "kv", "key", "delete", routeKeyOf(companyId), "--binding", "TENANT_KV", where], { encoding: "utf8" });
console.log(
  cleared.status === 0
    ? `Cleared the ${where === "--remote" ? "deployed" : "local"} Worker's remembered route for this company.`
    : "The Worker's remembered route could not be cleared. It forgets it by itself within five minutes.",
);
