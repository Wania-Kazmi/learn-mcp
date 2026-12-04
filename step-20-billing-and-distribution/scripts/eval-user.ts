// npm run evals:user -- --env=production          the eval user, on this step's server
// npm run evals:user -- --env=production --rival  a second person, in a company of their own, for npm run check:isolation
// (--env=production for production. --env is required: a person is never made in production unasked.)
//
// Makes the person the evals run as, on a deployed server (step 17): signs
// up a new person with a made-up address and a long random password, which
// also makes their company, and registers the app the evals connect as. It
// writes the three into .dev.vars as EVAL_EMAIL, EVAL_PASSWORD and
// EVAL_CLIENT_ID, with EVAL_ENV saying which environment they belong to. The
// password is never printed. Run it once; it stops when .dev.vars already
// names an eval user.
//
// With --rival it makes the RIVAL: another person, admin of another company,
// on the same server, written as RIVAL_EMAIL and RIVAL_PASSWORD (step 18). The
// live cross-company check signs in as both and makes sure neither company can
// reach the other's data. It connects with the eval user's app.
//
// Each environment has its own sign-in database, so a person made on staging
// exists only there. Step 18 kept both people on staging; steps 19 and 20
// have production only, so they live in a company of their own on it, as in
// step 17.
//
// The new company is empty. It prints the two commands that give it the
// sample sales data and the sample policies on the server's Neon branch, so
// the evals ask about a company that looks like a real one.

import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { connect, environmentName, readDevVars, registerApp, serverOrStop, signUp } from "./staging.ts";

const args = process.argv.slice(2);
const rival = args.includes("--rival");
const prefix = rival ? "RIVAL" : "EVAL";
const vars = readDevVars([`${prefix}_EMAIL`, "EVAL_CLIENT_ID", "EVAL_ENV", "EVAL_SERVER_URL"]);
if (vars[`${prefix}_EMAIL`]) {
  console.log(`.dev.vars already names ${rival ? "a rival" : "an eval user"} (${prefix}_EMAIL). Nothing was changed.`);
  process.exit(0);
}
if (rival && !vars.EVAL_CLIENT_ID) {
  console.error("Make the eval user first (npm run evals:user, with the same --env): the rival connects with its app.");
  process.exit(1);
}
const { url, environment } = serverOrStop(args, vars.EVAL_SERVER_URL);
const base = new URL(url).origin;
// The rival connects with the eval user's app, which exists only where the eval user was made.
if (rival && vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment)) {
  console.error(`The eval user in .dev.vars was made on ${vars.EVAL_ENV}: make the rival there too (--env=${vars.EVAL_ENV}).`);
  process.exit(1);
}

// example.com-style addresses can never receive mail, so no invitation or message can reach a real person.
const person = {
  email: `${rival ? "rival" : "evals"}-${randomBytes(4).toString("hex")}@stockroom-evals.example`,
  password: randomBytes(24).toString("base64url"),
  name: rival ? "Rival Sales Manager" : "Eval Sales Manager",
};
console.log(`Signing up ${rival ? "the rival" : "the eval user"} on ${base} ...`);
await signUp(base, person);
const clientId = vars.EVAL_CLIENT_ID ?? (await registerApp(base));
const connection = await connect(base, person, "openid stockroom:read", clientId);

appendFileSync(
  ".dev.vars",
  rival
    ? `\n# The rival "npm run check:isolation" signs in as: another person, admin of another company (made by npm run evals:user -- --rival).\nRIVAL_EMAIL=${person.email}\nRIVAL_PASSWORD=${person.password}\n`
    : `\n# The person "npm run evals" signs in as, the app it connects as, and where they exist (made by npm run evals:user).\nEVAL_EMAIL=${person.email}\nEVAL_PASSWORD=${person.password}\nEVAL_CLIENT_ID=${clientId}\nEVAL_ENV=${environmentName(environment)}\n`,
  // Only the owner of this computer's account may read the file, if this makes it.
  { mode: 0o600 },
);
console.log(`Done: ${rival ? "RIVAL_EMAIL and RIVAL_PASSWORD are" : "EVAL_EMAIL, EVAL_PASSWORD, EVAL_CLIENT_ID and EVAL_ENV are"} in .dev.vars.`);
console.log(`The ${rival ? "rival's" : "eval user's"} company: ${connection.orgId}`);
console.log("Give it the sample data and policies on the server's Neon branch, with that branch's MIGRATION_DATABASE_URL:");
console.log(`  npm run db:seed -- ${connection.orgId}`);
console.log(`  npm run embed -- ${connection.orgId} --policies standard`);
