// Used only by the Better Auth command-line tool, to generate the database
// tables (see "npm run auth:schema" in package.json). The Worker never runs it.
//
// The tool cannot reach D1, which only exists inside a running Worker. So this
// file builds the same sign-in server on a throwaway database in memory. The
// tool reads which tables it needs and writes them out as SQL.

import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth";

export const auth = betterAuth({
  ...authOptions({
    baseURL: "http://localhost:8787",
    secret: "only-used-to-generate-the-schema-never-to-sign-anything",
    companiesOf: async () => [],
    roleIn: async () => null,
  }),
  database: new DatabaseSync(":memory:"),
});
