import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { buildWidgets } from "./scripts/widget-build.ts";
import { startTestDatabase } from "./test/database-server.ts";

// The Worker has two Hyperdrive bindings, and the test runner will not start
// without an address for each. These are never used: test/setup.ts hands the
// server the test databases instead.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = "postgresql://not-used:in-tests@127.0.0.1:5432/none";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_DEDICATED_1 = "postgresql://not-used:in-tests@127.0.0.1:5432/none";

export default defineConfig(async () => {
  // The Worker hands out the screens as one built page (see src/widgets.ts).
  // It is build output and not in git, so it is built here, before any test
  // runs, however the tests were started.
  await buildWidgets();

  // The same SQL files that create the sign-in tables on Cloudflare.
  const authMigrations = await readD1Migrations("./migrations");
  // Two real Postgres databases for the sales data, started here and used by
  // every test: the shared one, and the database of one enterprise company.
  // Both run the same migrations, as the two databases on Neon do.
  const testDatabaseUrl = await startTestDatabase();
  const dedicatedDatabaseUrl = await startTestDatabase();

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // The Worker has a binding to Workers AI, which only exists on
        // Cloudflare's network. Left alone, the test runner would sign in to
        // Cloudflare and open a connection to it for every test file. The
        // tests must run with no network and no account, so that is off, and
        // EMBEDDINGS below selects the stand-in embedder instead.
        remoteBindings: false,
        miniflare: {
          bindings: {
            // The tests run at this made-up address, and never use a real secret.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "a-secret-for-tests-only-never-used-anywhere-else",
            CONFIRMATION_SECRET: "a-confirmation-key-for-tests-only-never-used-elsewhere",
            // Stripe (step 20): a made-up test key that never leaves the tests (they answer for Stripe, see
            // test/stripe-fake.ts), a webhook secret the tests sign their own events with, and two made-up prices.
            STRIPE_SECRET_KEY: "sk_test_madeUpForTheTestsOnly0000",
            STRIPE_WEBHOOK_SECRET: "whsec_madeUpForTheTestsOnlyNeverUsedElsewhere",
            STRIPE_PRICE_PRO: "price_testPro0001",
            STRIPE_PRICE_TEAM: "price_testTeam0001",
            STRIPE_PORTAL_CONFIGURATION: "bpc_testPortal0001",
            // Embeddings come from the stand-in that needs no network (see src/test-embedder.ts).
            EMBEDDINGS: "test",
            TEST_MIGRATIONS: authMigrations,
            TEST_DATABASE_URL: testDatabaseUrl,
            TEST_DATABASE_URL_DEDICATED: dedicatedDatabaseUrl,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      // Many tests make dozens of real calls to the server and to Postgres.
      // On this computer each takes a second or two. On a slower one, such
      // as the machine that runs CI, the default limit of five seconds is
      // too tight, and a test that runs out of time also spoils the next one.
      testTimeout: 30_000,
      hookTimeout: 60_000,
    },
  };
});
