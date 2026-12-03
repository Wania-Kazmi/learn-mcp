// The last step from a company to its database: the name the router chose
// must open that database's own Hyperdrive, and no other.
//
// Every other test replaces the connection with one to a test database (see
// test/setup.ts), so this file checks the real one, and the bindings in
// wrangler.jsonc that it reads.

import { describe, expect, it, vi } from "vitest";
import { DATABASES, SHARED_DATABASE } from "../../src/tenant";
import wranglerConfig from "../../wrangler.jsonc?raw";

/** A stand-in for the Worker's bindings, each with an address that says which one it is. */
const fakeEnv = Object.fromEntries(DATABASES.map((database) => [database, { connectionString: `the address of ${database}` }])) as unknown as Env;

describe("opening a company's database", () => {
  it("opens the Hyperdrive that carries the database's own name, for every database on the list", async () => {
    // The real file, not the stand-in the other tests use.
    const { addressOf } = await vi.importActual<typeof import("../../src/connection")>("../../src/connection");

    for (const database of DATABASES) expect(addressOf(fakeEnv, database)).toBe(`the address of ${database}`);
    // No two databases share an address.
    expect(new Set(DATABASES.map((database) => addressOf(fakeEnv, database))).size).toBe(DATABASES.length);
  });

  it("has one Hyperdrive binding in wrangler.jsonc for each database, each with its own configuration", () => {
    // The part of the file between "hyperdrive": [ and its closing bracket, without comment lines.
    const hyperdrive = /"hyperdrive":\s*\[([\s\S]*?)\]/.exec(wranglerConfig.replace(/^\s*\/\/.*$/gm, ""))?.[1] ?? "";
    const bindings = [...hyperdrive.matchAll(/"binding":\s*"([^"]+)",\s*"id":\s*"([^"]+)"/g)].map(([, binding, id]) => ({ binding, id }));

    expect(bindings.map((entry) => entry.binding).sort()).toEqual([...DATABASES].sort());
    expect(bindings[0]?.binding).toBe(SHARED_DATABASE);
    // Two bindings that named the same configuration would send two companies to one database.
    expect(new Set(bindings.map((entry) => entry.id)).size).toBe(bindings.length);
  });

  it("lets no tool know which tier or which database it is using", () => {
    // Four files know that there is more than one database: the tenant
    // context, the router, forTenant and the connection. Every other file,
    // and so every tool, works the same for a company on either tier.
    const MAY_KNOW = ["tenant.ts", "tenant-router.ts", "for-tenant.ts", "connection.ts"];
    const sources = import.meta.glob<string>("../../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    let checked = 0;

    for (const [path, text] of Object.entries(sources)) {
      if (MAY_KNOW.some((name) => path.endsWith(`/${name}`))) continue;
      // Comment lines are left out: they may explain the tiers.
      const code = text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      expect(code, path).not.toMatch(/\.tier\b|\.database\b|\bHYPERDRIVE|\bSHARED_DATABASE\b|\bDATABASES\b|\bopenConnection\b|\bforRouteLookup\b/);
      checked++;
    }
    expect(checked).toBeGreaterThan(25);
  });

  it("gives the Worker no other way to a sales database", () => {
    const config = wranglerConfig.replace(/^\s*\/\/.*$/gm, "");
    // No address of a database is written in the config, as a variable or anywhere else.
    expect(config).not.toMatch(/postgres(ql)?:\/\//i);
    expect(config).not.toMatch(/"vars"\s*:\s*\{[^}]*(DATABASE|POSTGRES|NEON)/i);
  });
});
