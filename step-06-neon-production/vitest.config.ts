import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { startTestDatabase } from "./test/database-server.ts";

// The Worker has a Hyperdrive binding, and the test runner will not start
// without an address for it. This one is never used: test/setup.ts hands the
// server the test database instead.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = "postgresql://not-used:in-tests@127.0.0.1:5432/none";

export default defineConfig(async () => {
  // The same SQL files that create the sign-in tables on Cloudflare.
  const authMigrations = await readD1Migrations("./migrations");
  // A real Postgres for the sales data, started here and used by every test.
  const testDatabaseUrl = await startTestDatabase();

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // The tests run at this made-up address, and never use a real secret.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "a-secret-for-tests-only-never-used-anywhere-else",
            TEST_MIGRATIONS: authMigrations,
            TEST_DATABASE_URL: testDatabaseUrl,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
    },
  };
});
