// npm run db:server-access                                for the Worker on your own computer
// npm run db:server-access -- --hyperdrive --env=production  for the production Worker on Cloudflare
// npm run db:server-access -- --hyperdrive --env=staging     for the staging Worker (step 18)
//
// Gives "stockroom_server", the database user the Worker connects as, a new
// password, and hands the Worker a way in to EVERY sales database: the shared
// one, and the enterprise company's own. The password is made here, used
// once, and never shown.
//
//   On your own computer it goes into .env, as the addresses "wrangler dev"
//   connects to in place of Hyperdrive, one line for each database.
//
//   With --hyperdrive it goes to Cloudflare, inside one Hyperdrive
//   configuration for each database, and only their ids come back. The first
//   run makes the configurations and writes their ids into wrangler.jsonc. A
//   later run gives the same configurations the new password.
//
// A database user belongs to the whole Neon branch, so there is one user and
// one password for all the databases on it. What the user may do is set in
// each database by the migrations.
//
// It works on the Neon branch that MIGRATION_DATABASE_URL points at. Each
// environment has a branch of its own (see PRODUCTION.md). With --hyperdrive,
// --env says which environment's configurations to make or update (it is
// required: production is never touched unasked), and an update is refused,
// before anything changes, when the environment's configurations already point
// at another branch. So a run with one environment's name and another's
// address cannot move a Worker onto the wrong database. Run it again whenever
// you want to replace the password.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ALL_DATABASES, type DatabaseName, NEON_NAME_OF, SHARED_DATABASE, describe, ownerAddressOf } from "./databases.ts";
import { environmentOf, hyperdriveIdIn, workerNameOf } from "./environments.ts";
import { asOwner } from "./owner.ts";
import { SERVER_ROLE } from "./role-check.ts";

const toHyperdrive = process.argv.includes("--hyperdrive");
/** The environment of wrangler.jsonc whose Hyperdrive bindings are made or updated: "" for production, the top level. */
let environment = "";
try {
  environment = toHyperdrive ? environmentOf(process.argv.slice(2), { required: true }) : "";
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)} Nothing was changed.`);
  process.exit(1);
}
const environmentName = environment === "" ? "production" : environment;

/** The line in .env that "wrangler dev" reads for one database. Its last word is the binding in wrangler.jsonc. */
const localLine = (database: DatabaseName) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${database}`;

/** What Cloudflare says a Hyperdrive configuration holds now: its cache, user, database and host. */
function configurationOf(id: string): { ok: boolean; cacheIsOff: boolean; user?: string; database?: string; host?: string } {
  const check = spawnSync("npx", ["wrangler", "hyperdrive", "get", id], { encoding: "utf8" });
  return {
    ok: check.status === 0,
    cacheIsOff: /"disabled":\s*true/.test(check.stdout),
    user: /"user":\s*"([^"]+)"/.exec(check.stdout)?.[1],
    database: /"database":\s*"([^"]+)"/.exec(check.stdout)?.[1],
    host: /"host":\s*"([^"]+)"/.exec(check.stdout)?.[1],
  };
}

// With --hyperdrive, the environment's configurations are looked at BEFORE the password changes: a configuration
// that already points at another branch means the address and --env do not belong together, and nothing is done.
let config = readFileSync("wrangler.jsonc", "utf8");
const branchHost = new URL(ownerAddressOf(SHARED_DATABASE)).hostname;
if (toHyperdrive) {
  for (const database of ALL_DATABASES) {
    const entry = hyperdriveIdIn(config, environment, database);
    if (entry === null || !/^[0-9a-f]{32}$/.test(entry.id)) continue;
    const now = configurationOf(entry.id);
    if (!now.ok || now.host === undefined) {
      console.error(`Cloudflare could not say where ${environmentName}'s Hyperdrive configuration ${entry.id} points. Nothing was changed.`);
      process.exit(1);
    }
    if (now.host !== branchHost) {
      console.error(
        `${environmentName}'s Hyperdrive configuration for ${describe(database)} points at another Neon branch than MIGRATION_DATABASE_URL. ` +
          `Is MIGRATION_DATABASE_URL the address of ${environmentName}'s branch, and --env the right environment? Nothing was changed.`,
      );
      process.exit(1);
    }
  }
}

// 32 random bytes written as 64 letters and digits. It holds nothing but
// 0-9 and a-f, so it is safe to place inside the SQL below, which cannot
// take a password as a parameter.
const password = randomBytes(32).toString("hex");

// The password travels inside this one statement. Postgres can also be given
// a ready-made "verifier" in its place, so that no log could ever hold the
// password. Neon refuses that ("Neon only supports being given plaintext
// passwords"), because its own front door needs the password to check logins.
// So this is the way on Neon, over an encrypted connection.
await asOwner((db) => db.exec(`alter role ${SERVER_ROLE} with login password '${password}'`), ownerAddressOf(SHARED_DATABASE));

/**
 * The server's address of one database: the same branch, as another user. It
 * is the DIRECT address. Hyperdrive keeps the pool of connections itself, so
 * it must not go through Neon's pooler as well.
 */
function serverAddressOf(database: DatabaseName): URL {
  const address = new URL(ownerAddressOf(database));
  address.username = SERVER_ROLE;
  address.password = password;
  address.port = "5432";
  address.search = "";
  return address;
}

if (!toHyperdrive) {
  // Replace the lines in .env, or add them, and keep the rest.
  const file = ".env";
  const names = ALL_DATABASES.map(localLine);
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const kept = lines.filter((line) => !names.some((name) => line.startsWith(`${name}=`)));
  while (kept.at(-1) === "") kept.pop();
  const added = ALL_DATABASES.map((database) => `${localLine(database)}=${serverAddressOf(database).href}?sslmode=require`);
  writeFileSync(file, [...kept, ...added, ""].join("\n"));
  console.log(`${SERVER_ROLE} has a new password, and ${file} now holds its address of ${ALL_DATABASES.length} databases. Nothing secret was printed.`);
  process.exit(0);
}

// Cloudflare names an environment's Worker <name>-<environment>, and its configurations are named the same way.
const workerName = workerNameOf(config, environment);

let failed = false;
for (const database of ALL_DATABASES) {
  // Found in this environment's own block of wrangler.jsonc only: the bindings have the same names in each block.
  const entry = hyperdriveIdIn(config, environment, database);
  if (entry === null) {
    console.error(`wrangler.jsonc has no Hyperdrive binding called ${database} for ${environmentName}. Nothing was changed on Cloudflare for it.`);
    failed = true;
    continue;
  }
  const existingId = /^[0-9a-f]{32}$/.test(entry.id) ? entry.id : undefined;
  const address = serverAddressOf(database);
  // The shared database's configuration has the Worker's name. A dedicated one adds which database it is.
  const name = database === SHARED_DATABASE ? workerName : `${workerName}-${NEON_NAME_OF[database]?.replaceAll("_", "-")}`;

  // --caching-disabled turns Hyperdrive's query cache off. The cache recognizes
  // a query by its text and values alone. It does not see which company was set
  // for the transaction, so it must not be allowed to hand out old answers.
  //
  // wrangler takes the address, password included, as an argument. For the few
  // seconds it runs, another user of this same computer could read it in the
  // list of running programs. Run this on a computer that only you use.
  const settings = ["--connection-string", address.href, "--caching-disabled", "--sslmode", "require"];
  const wrangler = spawnSync("npx", ["wrangler", "hyperdrive", ...(existingId ? ["update", existingId] : ["create", name]), ...settings], { encoding: "utf8" });
  // wrangler's answer is not printed as it is: an error could repeat the address.
  const answer = `${wrangler.stdout}\n${wrangler.stderr}`.replaceAll(address.href, "<the address>").replaceAll(password, "<the password>");
  if (wrangler.status !== 0) {
    console.error(`Cloudflare did not accept the Hyperdrive configuration for ${describe(database)}:\n${answer.trim()}`);
    failed = true;
    continue;
  }

  // wrangler names the new configuration's id twice: "config: <id>" and "id": "<id>".
  const id = existingId ?? (/config: ([0-9a-f]{32})\b/.exec(answer) ?? /"id":\s*"([0-9a-f]{32})"/.exec(answer))?.[1];
  if (!id) {
    console.error(`The Hyperdrive configuration for ${describe(database)} was made, but its id could not be read from wrangler's answer:\n${answer.trim()}`);
    failed = true;
    continue;
  }
  if (!existingId) {
    // Written at the very place the entry was found, not at the first entry with the same text.
    config = `${config.slice(0, entry.at)}${id}${config.slice(entry.at + entry.length)}`;
    writeFileSync("wrangler.jsonc", config);
  }

  // Do not take the cache on trust: ask Cloudflare what the configuration says now, the branch it opens included.
  const now = configurationOf(id);
  const shouldOpen = decodeURIComponent(address.pathname.slice(1));
  if (!now.ok || !now.cacheIsOff || now.user !== SERVER_ROLE || now.database !== shouldOpen || now.host !== address.hostname) {
    console.error(
      `The Hyperdrive configuration ${id} exists, but it could not be confirmed that its query cache is off, that it connects as ${SERVER_ROLE} and that it opens ${shouldOpen} on the branch of MIGRATION_DATABASE_URL. Check it with: npx wrangler hyperdrive get ${id}`,
    );
    failed = true;
    continue;
  }

  console.log(
    `${database}: ${existingId ? "gave" : "made"} ${environmentName}'s Hyperdrive configuration "${name}" (${id})${existingId ? " the new password" : ""}. Checked: it opens ${describe(database)} as ${SERVER_ROLE} on this branch, and its query cache is off.`,
  );
}

if (failed) {
  console.error(`\n${SERVER_ROLE} already has its new password, so run this again once the problem is fixed. Until then the deployed Worker cannot reach a database whose configuration was not updated.`);
  process.exit(1);
}
console.log("wrangler.jsonc holds the ids. Nothing secret was printed.");
