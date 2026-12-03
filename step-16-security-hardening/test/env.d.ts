// Bindings that only the tests have (see vitest.config.ts).

import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      /** The SQL files that create the sign-in tables in D1. */
      TEST_MIGRATIONS: D1Migration[];
      /** The address of the test sales database with the shared tables (see test/database-server.ts). */
      TEST_DATABASE_URL: string;
      /** The address of the test database that one enterprise company has to itself. */
      TEST_DATABASE_URL_DEDICATED: string;
    }
  }
}
