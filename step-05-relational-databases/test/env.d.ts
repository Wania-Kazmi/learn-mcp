// Bindings that only the tests have (see vitest.config.ts).

import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      /** The SQL files that create the sign-in tables in D1. */
      TEST_MIGRATIONS: D1Migration[];
      /** The address of the test sales database (see test/database-server.ts). */
      TEST_DATABASE_URL: string;
    }
  }
}
