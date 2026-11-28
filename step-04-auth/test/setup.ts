// Runs before every test file: creates the sign-in tables in the test
// database, from the same migration files that create them on Cloudflare.

import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
