// npm run db:server-access                  for the Worker on your own computer
// npm run db:server-access -- --hyperdrive  for the Worker on Cloudflare
//
// Gives "stockroom_server", the database user the Worker connects as, a new
// password, and hands the Worker a way in. The password is made here, used
// once, and never shown.
//
//   On your own computer it goes into .env, as the address "wrangler dev"
//   connects to in place of Hyperdrive.
//
//   With --hyperdrive it goes to Cloudflare, inside a Hyperdrive
//   configuration, and only the configuration's id comes back. The first run
//   makes the configuration and writes its id into wrangler.jsonc. A later
//   run gives the same configuration the new password.
//
// It works on the Neon branch that MIGRATION_DATABASE_URL points at. Run it
// again whenever you want to replace the password.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { asOwner, ownerAddress } from "./owner.ts";
import { SERVER_ROLE } from "./role-check.ts";

const LOCAL_ADDRESS = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const ID_PLACEHOLDER = "put-the-id-from-db-server-access-here";
const toHyperdrive = process.argv.includes("--hyperdrive");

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

// The server's address: the same database on the same branch, as another
// user. It is the DIRECT address. Hyperdrive keeps the pool of connections
// itself, so it must not go through Neon's pooler as well.
const address = new URL(ownerAddress());
address.username = SERVER_ROLE;
address.password = password;
address.port = "5432";
address.search = "";

if (!toHyperdrive) {
  // Replace the line in .env, or add one, and keep the rest.
  const file = ".env";
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const kept = lines.filter((line) => !line.startsWith(`${LOCAL_ADDRESS}=`));
  while (kept.at(-1) === "") kept.pop();
  writeFileSync(file, [...kept, `${LOCAL_ADDRESS}=${address.href}?sslmode=require`, ""].join("\n"));
  console.log(`${SERVER_ROLE} has a new password, and ${file} now holds its address. Nothing secret was printed.`);
  process.exit(0);
}

// The Hyperdrive configuration gets the Worker's name, and this file finds an
// earlier one by the id in wrangler.jsonc.
const config = readFileSync("wrangler.jsonc", "utf8");
const name = /"name":\s*"([^"]+)"/.exec(config)?.[1];
const existingId = /"binding":\s*"HYPERDRIVE",\s*"id":\s*"([0-9a-f]{32})"/.exec(config)?.[1];
if (!name || (!existingId && !config.includes(ID_PLACEHOLDER))) {
  console.error("wrangler.jsonc does not have the Hyperdrive binding this script expects. Nothing was changed on Cloudflare.");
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
const wrangler = spawnSync(
  "npx",
  ["wrangler", "hyperdrive", ...(existingId ? ["update", existingId] : ["create", name]), ...settings],
  { encoding: "utf8" },
);
// wrangler's answer is not printed as it is: an error could repeat the address.
const answer = `${wrangler.stdout}\n${wrangler.stderr}`.replaceAll(address.href, "<the address>").replaceAll(password, "<the password>");
if (wrangler.status !== 0) {
  console.error(`Cloudflare did not accept the Hyperdrive configuration:\n${answer.trim()}`);
  console.error(`\n${SERVER_ROLE} already has its new password, so run this again once the problem is fixed.`);
  process.exit(1);
}

// wrangler names the new configuration's id twice: "config: <id>" and "id": "<id>".
const id = existingId ?? (/config: ([0-9a-f]{32})\b/.exec(answer) ?? /"id":\s*"([0-9a-f]{32})"/.exec(answer))?.[1];
if (!id) {
  console.error(`The Hyperdrive configuration was made, but its id could not be read from wrangler's answer:\n${answer.trim()}`);
  process.exit(1);
}
if (!existingId) writeFileSync("wrangler.jsonc", config.replace(ID_PLACEHOLDER, id));

// Do not take the cache on trust: ask Cloudflare what the configuration says now.
const check = spawnSync("npx", ["wrangler", "hyperdrive", "get", id], { encoding: "utf8" });
const cacheIsOff = /"disabled":\s*true/.test(check.stdout);
const connectsAs = /"user":\s*"([^"]+)"/.exec(check.stdout)?.[1];
if (check.status !== 0 || !cacheIsOff || connectsAs !== SERVER_ROLE) {
  console.error(
    `The Hyperdrive configuration ${id} exists, but it could not be confirmed that its query cache is off and that it connects as ${SERVER_ROLE}. Check it with: npx wrangler hyperdrive get ${id}`,
  );
  process.exit(1);
}

console.log(
  existingId
    ? `The Hyperdrive configuration ${id} now uses the new password of ${SERVER_ROLE}. Checked: it connects as ${SERVER_ROLE}, and its query cache is off. Nothing secret was printed.`
    : `Made the Hyperdrive configuration "${name}" (${id}). Checked: it connects as ${SERVER_ROLE}, and its query cache is off. wrangler.jsonc now holds its id. Nothing secret was printed.`,
);
