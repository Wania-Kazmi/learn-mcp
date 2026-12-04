// npm run db:server-access                                for the Worker on your own computer
// npm run db:server-access -- --hyperdrive --env=production  for the production Worker on Cloudflare
//
// Gives "stockroom_server", the database user the Worker connects as, a new
// password, and hands the Worker its way in to the database. The password is
// made here, used once, and never shown.
//
//   On your own computer it goes into .env, as the address "wrangler dev"
//   connects to in place of Hyperdrive.
//
//   With --hyperdrive it goes to Cloudflare, inside a Hyperdrive
//   configuration, and only its id comes back. The first run makes the
//   configuration and writes its id into wrangler.jsonc. A later run gives
//   the same configuration the new password.
//
// It works on the Neon branch that MIGRATION_DATABASE_URL points at. Each
// environment has a branch of its own (see PRODUCTION.md). With --hyperdrive,
// --env says which environment's configuration to make or update (it is
// required: production is never touched unasked), and an update is refused,
// before anything changes, when the environment's configuration already
// points at another branch. So a run with one environment's name and
// another's address cannot move a Worker onto the wrong database. Run it
// again whenever you want to replace the password.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { environmentOf, hyperdriveIdIn, workerNameOf } from "./environments.ts";
import { asOwner, ownerAddress } from "./owner.ts";
import { SERVER_ROLE } from "./role-check.ts";

/** The Hyperdrive binding in wrangler.jsonc: the Worker's one way to the database. */
const BINDING = "HYPERDRIVE";
/** The line in .env that "wrangler dev" reads in place of Hyperdrive. Its last word is the binding. */
const LOCAL_LINE = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${BINDING}`;

const toHyperdrive = process.argv.includes("--hyperdrive");
/** The environment of wrangler.jsonc whose Hyperdrive binding is made or updated: "" for production, the top level. */
let environment = "";
try {
  environment = toHyperdrive ? environmentOf(process.argv.slice(2), { required: true }) : "";
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)} Nothing was changed.`);
  process.exit(1);
}
const environmentName = environment === "" ? "production" : environment;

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

// With --hyperdrive, the environment's configuration is looked at BEFORE the password changes: a configuration that
// already points at another branch means the address and --env do not belong together, and nothing is done.
let config = readFileSync("wrangler.jsonc", "utf8");
const entry = toHyperdrive ? hyperdriveIdIn(config, environment, BINDING) : null;
if (toHyperdrive && entry === null) {
  console.error(`wrangler.jsonc has no Hyperdrive binding called ${BINDING} for ${environmentName}. Nothing was changed.`);
  process.exit(1);
}
const existingId = entry !== null && /^[0-9a-f]{32}$/.test(entry.id) ? entry.id : undefined;
if (existingId) {
  const now = configurationOf(existingId);
  if (!now.ok || now.host === undefined) {
    console.error(`Cloudflare could not say where ${environmentName}'s Hyperdrive configuration ${existingId} points. Nothing was changed.`);
    process.exit(1);
  }
  if (now.host !== new URL(ownerAddress()).hostname) {
    console.error(
      `${environmentName}'s Hyperdrive configuration points at another Neon branch than MIGRATION_DATABASE_URL. ` +
        `Is MIGRATION_DATABASE_URL the address of ${environmentName}'s branch, and --env the right environment? Nothing was changed.`,
    );
    process.exit(1);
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
await asOwner((db) => db.exec(`alter role ${SERVER_ROLE} with login password '${password}'`));

/**
 * The server's address of the database: the same branch, as another user. It
 * is the DIRECT address. Hyperdrive keeps the pool of connections itself, so
 * it must not go through Neon's pooler as well.
 */
const address = new URL(ownerAddress());
address.username = SERVER_ROLE;
address.password = password;
address.port = "5432";
address.search = "";

if (!toHyperdrive || entry === null) {
  // Replace the line in .env, or add it, and keep the rest.
  const file = ".env";
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const kept = lines.filter((line) => !line.startsWith(`${LOCAL_LINE}=`));
  while (kept.at(-1) === "") kept.pop();
  writeFileSync(file, [...kept, `${LOCAL_LINE}=${address.href}?sslmode=require`, ""].join("\n"));
  console.log(`${SERVER_ROLE} has a new password, and ${file} now holds its address of the database. Nothing secret was printed.`);
  process.exit(0);
}

// Cloudflare names an environment's Worker <name>-<environment>, and its configuration is named the same way.
const name = workerNameOf(config, environment);

/** Says what went wrong, and that the new password is already set. */
function stop(message: string): never {
  console.error(message);
  console.error(`\n${SERVER_ROLE} already has its new password, so run this again once the problem is fixed. Until then the deployed Worker cannot reach the database.`);
  process.exit(1);
}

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
if (wrangler.status !== 0) stop(`Cloudflare did not accept the Hyperdrive configuration:\n${answer.trim()}`);

// wrangler names the new configuration's id twice: "config: <id>" and "id": "<id>".
const id = existingId ?? (/config: ([0-9a-f]{32})\b/.exec(answer) ?? /"id":\s*"([0-9a-f]{32})"/.exec(answer))?.[1];
if (!id) stop(`The Hyperdrive configuration was made, but its id could not be read from wrangler's answer:\n${answer.trim()}`);
if (!existingId) {
  // Written at the very place the entry was found, not at the first entry with the same text.
  config = `${config.slice(0, entry.at)}${id}${config.slice(entry.at + entry.length)}`;
  writeFileSync("wrangler.jsonc", config);
}

// Do not take the cache on trust: ask Cloudflare what the configuration says now, the branch it opens included.
const now = configurationOf(id);
const shouldOpen = decodeURIComponent(address.pathname.slice(1));
if (!now.ok || !now.cacheIsOff || now.user !== SERVER_ROLE || now.database !== shouldOpen || now.host !== address.hostname) {
  stop(
    `The Hyperdrive configuration ${id} exists, but it could not be confirmed that its query cache is off, that it connects as ${SERVER_ROLE} and that it opens ${shouldOpen} on the branch of MIGRATION_DATABASE_URL. Check it with: npx wrangler hyperdrive get ${id}`,
  );
}

console.log(
  `${existingId ? "Gave" : "Made"} ${environmentName}'s Hyperdrive configuration "${name}" (${id})${existingId ? " the new password" : ""}. Checked: it opens the database as ${SERVER_ROLE} on this branch, and its query cache is off.`,
);
console.log("wrangler.jsonc holds the id. Nothing secret was printed.");
