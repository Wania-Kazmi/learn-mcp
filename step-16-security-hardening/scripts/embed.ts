// npm run embed -- <company id> --policies standard
// npm run embed -- <company id> --policies strict
//
// THE OPERATOR'S SCRIPT for search by meaning. For one company it
//
//   1. reads the sales policies in policies/<set>/ and splits each document
//      into one passage for each numbered rule,
//   2. finds the company's products whose description has no embedding yet,
//   3. asks the real model (bge-m3 on Workers AI) for the embedding of every
//      rule and every description,
//   4. stores all of it in one transaction, in the database the company's
//      data lives in: the shared one, or an enterprise company's own.
//
// Run it once for each company. Running it again replaces the documents, so
// it is safe to repeat. Run it AFTER "npm run db:seed" (the products must be
// there) and after "npm run tenant:tier" (it loads into the database the
// company reads now). NOTES.md shows how to find your company id.
//
// It needs MIGRATION_DATABASE_URL in .env, and "npx wrangler login" once,
// for the model. Embedding 15 rules and 15 descriptions costs about one
// neuron of the 10,000 that Workers AI gives free each day.

import { COMPANY_ID } from "./company-data.ts";
import { type DatabaseName, NEON_NAME_OF, SHARED_DATABASE, describe, ownerAddressOf } from "./databases.ts";
import { ModelDidNotAnswer, realEmbedder } from "./embedders.ts";
import { asOwner } from "./owner.ts";
import { POLICY_SETS, type PolicySet, prepareCompany } from "./search-data.ts";

const args = process.argv.slice(2);
const companyId = args.find((arg) => !arg.startsWith("--") && !POLICY_SETS.includes(arg as PolicySet)) ?? "";
const set = args[args.indexOf("--policies") + 1] as PolicySet | undefined;
if (!COMPANY_ID.test(companyId) || !args.includes("--policies") || !set || !POLICY_SETS.includes(set)) {
  console.error(`Usage: npm run embed -- <company id> --policies ${POLICY_SETS.join("|")}   (MIGRATION_DATABASE_URL must be set in .env)`);
  process.exit(1);
}

// Where does this company's data live? The "tenants" table of the shared
// database says so. A company with no row there is on the shared tables.
const binding = await asOwner(async (db) => {
  const { rows } = await db.query("select database_binding from tenants where org_id = $1", [companyId]);
  return (rows[0] as { database_binding?: string } | undefined)?.database_binding ?? SHARED_DATABASE;
}, ownerAddressOf(SHARED_DATABASE));
if (!(binding in NEON_NAME_OF)) {
  console.error(`The tenants table sends company ${companyId} to "${binding}", which is not a database this project knows. Nothing was changed.`);
  process.exit(1);
}
const database = binding as DatabaseName;

let embedder;
try {
  embedder = await realEmbedder();
} catch {
  console.error('Could not reach Workers AI. Sign in first with "npx wrangler login", then run this again. Nothing was changed.');
  process.exit(1);
}

try {
  const loaded = await asOwner((db) => prepareCompany(db, companyId, set, embedder), ownerAddressOf(database));
  console.log(`Company ${companyId}, in ${describe(database)}, with ${embedder.model}:`);
  console.log(`  loaded ${loaded.documents} policy documents from policies/${set}/, as ${loaded.passages} passages, one for each rule.`);
  console.log(
    loaded.productsEmbedded > 0
      ? `  embedded the descriptions of ${loaded.productsEmbedded} products.`
      : "  no product description needed a new embedding.",
  );
  if (loaded.productsWithoutDescription > 0) {
    console.log(`  ${loaded.productsWithoutDescription} products have no description, so they cannot be found by meaning.`);
  }
} catch (error) {
  // Everything is stored in one transaction, so a failure leaves nothing behind.
  if (error instanceof ModelDidNotAnswer) {
    console.error("Nothing was changed: the embeddings model on Workers AI did not answer. The free allowance for today may be used up (it starts again at midnight UTC), or the network dropped. Try again later.");
  } else {
    // Only the kind of failure is shown: a database error can quote a row.
    console.error(`Nothing was changed: the loading failed (${error instanceof Error ? error.name : "unknown"}). If the tables are missing, run the migrations first (npm run db:migrate:all).`);
  }
  process.exitCode = 1;
} finally {
  await embedder.close();
}
