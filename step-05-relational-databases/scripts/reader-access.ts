// npm run db:reader-access                 for the Worker on your own computer
// npm run db:reader-access -- --deployed   for the Worker on Cloudflare
//
// Gives the read-only database user a new password, and hands the Worker the
// address it connects with. The password is made here, used once, and never
// shown: it goes straight into .dev.vars or into a Cloudflare secret.
//
// It works on the Neon branch that MIGRATION_DATABASE_URL points at, and it
// says which one, by the branch's endpoint id. Check that id before you use
// the other variant: a new password for the branch the deployed Worker uses
// stops that Worker until its secret is replaced with --deployed.
// Run it again whenever you want to replace the password.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Client } from "@neondatabase/serverless";

const READER = "stockroom_reader";
const deployed = process.argv.includes("--deployed");

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl) {
  console.error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env and fill it in.");
  process.exit(1);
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
const client = new Client(ownerUrl);
await client.connect();
try {
  await client.query(`alter role ${READER} with login password '${password}'`);
} finally {
  await client.end();
}

// The first part of the host names the branch's endpoint, such as
// "ep-quiet-sun-12345". It is not a secret, and it shows which branch changed.
const endpoint = new URL(ownerUrl).hostname.split(".")[0]?.replace(/-pooler$/, "") ?? "unknown";
console.log(`${READER} has a new password on the Neon endpoint ${endpoint}.`);

// The reader's address: the same database, another user, and Neon's pooled
// host, which is the one meant for an application. The pooled host is the
// direct one with "-pooler" after its first part.
const readerUrl = new URL(ownerUrl);
readerUrl.username = READER;
readerUrl.password = password;
if (!readerUrl.hostname.includes("-pooler")) {
  const [endpoint, ...rest] = readerUrl.hostname.split(".");
  readerUrl.hostname = [`${endpoint}-pooler`, ...rest].join(".");
}

if (deployed) {
  // wrangler reads the secret from its input, so it is never on the screen
  // or in the shell's history.
  const put = spawnSync("npx", ["wrangler", "secret", "put", "DATABASE_URL"], {
    input: readerUrl.href,
    stdio: ["pipe", "inherit", "inherit"],
  });
  process.exit(put.status ?? 1);
}

// Replace the DATABASE_URL line in .dev.vars, or add one, and keep the rest.
const file = ".dev.vars";
const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
const kept = lines.filter((line) => !line.startsWith("DATABASE_URL="));
while (kept.at(-1) === "") kept.pop();
writeFileSync(file, [...kept, `DATABASE_URL=${readerUrl.href}`, ""].join("\n"));
console.log(`${file} now holds its address. Nothing secret was printed.`);
