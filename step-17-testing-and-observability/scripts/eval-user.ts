// npm run evals:user
//
// Makes the person the evals run as, on the staging server (step 17): signs
// up a new person with a made-up address and a long random password, which
// also makes their company, and registers the app the evals connect as. It
// writes the three into .dev.vars as EVAL_EMAIL, EVAL_PASSWORD and
// EVAL_CLIENT_ID. The password is never printed. Run it once; it stops when
// .dev.vars already names an eval user.
//
// The new company is empty. It prints the two commands that give it the
// sample sales data and the sample policies on the staging branch, so the
// evals ask about a company that looks like a real one.

import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { connect, readDevVars, registerApp, signUp, stagingAddress } from "./staging.ts";

const vars = readDevVars(["EVAL_EMAIL", "EVAL_SERVER_URL"]);
if (vars.EVAL_EMAIL) {
  console.log(".dev.vars already names an eval user (EVAL_EMAIL). Nothing was changed.");
  process.exit(0);
}
const base = new URL(vars.EVAL_SERVER_URL ?? stagingAddress()).origin;

// example.com-style addresses can never receive mail, so no invitation or message can reach a real person.
const person = {
  email: `evals-${randomBytes(4).toString("hex")}@stockroom-evals.example`,
  password: randomBytes(24).toString("base64url"),
  name: "Eval Sales Manager",
};
console.log(`Signing up the eval user on ${base} ...`);
await signUp(base, person);
const clientId = await registerApp(base);
const connection = await connect(base, person, "openid stockroom:read", clientId);

appendFileSync(
  ".dev.vars",
  `\n# The person "npm run evals" signs in as, on the staging server, and the app it connects as (made by npm run evals:user).\nEVAL_EMAIL=${person.email}\nEVAL_PASSWORD=${person.password}\nEVAL_CLIENT_ID=${clientId}\n`,
  // Only the owner of this computer's account may read the file, if this makes it.
  { mode: 0o600 },
);
console.log("Done: EVAL_EMAIL, EVAL_PASSWORD and EVAL_CLIENT_ID are in .dev.vars.");
console.log(`The eval user's company: ${connection.orgId}`);
console.log("Give it the sample data and policies on the branch the staging server uses, with that branch's MIGRATION_DATABASE_URL:");
console.log(`  npm run db:seed -- ${connection.orgId}`);
console.log(`  npm run embed -- ${connection.orgId} --policies standard`);
