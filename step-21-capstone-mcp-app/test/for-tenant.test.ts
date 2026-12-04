// forTenant: one tool call, one transaction, one company.
//
// These tests call forTenant directly, the way a tool does, and then look at
// the database and at the statements that were sent.

import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant";
import { ServerFault, didNotAnswer } from "../src/failures";
import { NothingSaved, QueryRefused, SaveNotConfirmed, forTenant } from "../src/for-tenant";
import { asServer, breakNextStatement, opened, seedCompany, sent, sql, tenantFor } from "./sales-db";

const alpha: TenantContext = tenantFor("for-tenant-alpha");
const beta: TenantContext = tenantFor("for-tenant-beta");

/** A query with no company filter at all. Only row-level security decides what it sees. */
const COUNT_SUPPLIERS = "select count(*)::int as n from suppliers";
/** A row the server's own user may write: a category, under a number the test chooses. */
const ADD_CATEGORY = "insert into categories (org_id, category_id, name) values ($1, $2, $3)";

async function categoriesNamed(orgId: string, name: string): Promise<number> {
  const rows = await sql("select count(*)::int as n from categories where org_id = $1 and name = $2", [orgId, name]);
  return Number(rows[0]?.n);
}

beforeAll(async () => {
  await seedCompany(alpha.orgId);
  await seedCompany(beta.orgId);
  // Beta gets one more supplier, so the two companies can be told apart by a count.
  await sql("insert into suppliers (org_id, supplier_id, name, city, lead_time_days, updated_by) values ($1, 99, 'Beta Only', 'Quetta', 3, 'the-test')", [beta.orgId]);
});

describe("the company is set for one transaction", () => {
  it("shows each caller the rows of their own company, even to a query with no filter", async () => {
    expect((await forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 5 }]);
    expect((await forTenant(beta, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 6 }]);
  });

  it("sends begin, the company, the query and commit, in that order", async () => {
    const start = sent.length;
    await forTenant(alpha, (db) => db("select count(*)::int as n from purchase_orders where org_id = $1", [alpha.orgId]));

    expect(sent.slice(start)).toEqual([
      { sql: "begin isolation level repeatable read read only", params: [] },
      {
        // The company and the time limit travel as values, never inside the SQL text.
        sql: "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
        params: [alpha.orgId, "5000"],
      },
      { sql: "select count(*)::int as n from purchase_orders where org_id = $1", params: [alpha.orgId] },
      { sql: "commit", params: [] },
    ]);
  });

  it("leaves no company behind on the connection", async () => {
    await forTenant(alpha, (db) => db(COUNT_SUPPLIERS));

    // The very next user of the same connection, who sets nothing.
    const after = await asServer((run) => run(`select current_setting('app.tenant_id', true) as company, (${COUNT_SUPPLIERS}) as n`));
    // Once a connection has used the setting, it reads as an empty text afterwards.
    expect(after).toEqual([{ company: "", n: 0 }]);
  });

  it("leaves no time limit behind either", async () => {
    await forTenant(alpha, (db) => db(COUNT_SUPPLIERS));
    const after = await asServer((run) => run("select current_setting('statement_timeout') as time_limit"));
    expect(after).toEqual([{ time_limit: "0" }]);
  });
});

describe("reading and writing", () => {
  it("refuses a write in a call that only reads", async () => {
    await expect(forTenant(alpha, (db) => db(ADD_CATEGORY, [alpha.orgId, 901, "READ-ONLY"]))).rejects.toThrow(/read-only transaction/);
    expect(await categoriesNamed(alpha.orgId, "READ-ONLY")).toBe(0);
  });

  it("keeps what a writing call wrote when it succeeds", async () => {
    await forTenant(alpha, (db) => db(ADD_CATEGORY, [alpha.orgId, 902, "KEPT"]), "write");
    expect(await categoriesNamed(alpha.orgId, "KEPT")).toBe(1);
  });

  it("undoes everything a writing call wrote when it fails afterwards", async () => {
    const work = forTenant(
      alpha,
      async (db) => {
        await db(ADD_CATEGORY, [alpha.orgId, 903, "UNDONE"]);
        throw new Error("something went wrong after the row was written");
      },
      "write",
    );

    await expect(work).rejects.toThrow("something went wrong");
    expect(sent.at(-1)).toEqual({ sql: "rollback", params: [] });
    expect(await categoriesNamed(alpha.orgId, "UNDONE")).toBe(0);
  });

  it("refuses to write a row for another company, even in a writing call", async () => {
    // The first value is the caller's company, as it must be. The row is for somebody else.
    const sneaky = "insert into categories (org_id, category_id, name) values ($2, 905, 'SNEAKY') returning $1::text";
    await expect(forTenant(alpha, (db) => db(sneaky, [alpha.orgId, beta.orgId]), "write")).rejects.toThrow(/row-level security policy/);
    expect(await categoriesNamed(beta.orgId, "SNEAKY")).toBe(0);
  });
});

describe("the rules a query must follow", () => {
  it("refuses a query whose first value is another company, before it reaches the database", async () => {
    const start = sent.length;
    const work = forTenant(alpha, (db) => db("select count(*)::int as n from suppliers where org_id = $1", [beta.orgId]));

    await expect(work).rejects.toBeInstanceOf(QueryRefused);
    expect(sent.slice(start).map((statement) => statement.sql)).toEqual([
      "begin isolation level repeatable read read only",
      "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
      "rollback",
    ]);
  });

  it("refuses a query whose first value is not a company at all", async () => {
    await expect(forTenant(alpha, (db) => db("select $1::int as n", [42]))).rejects.toBeInstanceOf(QueryRefused);
  });

  it("refuses rows that hold anything but text, numbers and empty cells", async () => {
    // A true or false, a date or a list would be read differently by different drivers.
    const wrongKind = forTenant(alpha, (db) => db("select true as yes"));
    // It is a mistake in a query of this project, so it is a fault of the server's own.
    await expect(wrongKind).rejects.toBeInstanceOf(ServerFault);
    await expect(forTenant(alpha, (db) => db("select 'yes' as yes"))).resolves.toMatchObject({ rows: [{ yes: "yes" }] });
  });

  it("counts its own faults as faults, not as a database that was slow", async () => {
    // "Try again in a few seconds" would be the wrong thing to tell the model.
    const refused = await forTenant(alpha, (db) => db("select $1::int as n", [42])).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(QueryRefused);
    expect(didNotAnswer(refused)).toBe(false);
    expect(didNotAnswer(new NothingSaved())).toBe(false);
  });
});

describe("when the database fails", () => {
  it("says so when a write could not be confirmed, because it may have been saved", async () => {
    breakNextStatement(/^commit$/);
    await expect(forTenant(alpha, (db) => db(ADD_CATEGORY, [alpha.orgId, 904, "IN-DOUBT"]), "write")).rejects.toBeInstanceOf(SaveNotConfirmed);
  });

  it("does not call a write saved when the database undid it without a word", async () => {
    // The work catches a failed statement and carries on, as careless code
    // might. Postgres then answers COMMIT with "ROLLBACK" and raises no error.
    const careless = forTenant(
      alpha,
      async (db) => {
        await db(ADD_CATEGORY, [alpha.orgId, 903, "UNDONE"]);
        // A category's number must be unique in a company, so this second one fails.
        await db(ADD_CATEGORY, [alpha.orgId, 903, "UNDONE"]).catch(() => undefined);
        return "the work thinks all is well";
      },
      "write",
    );

    await expect(careless).rejects.toBeInstanceOf(NothingSaved);
    expect(await categoriesNamed(alpha.orgId, "UNDONE")).toBe(0);
  });

  it("still returns a read that swallowed a failed query, because nothing was to be saved", async () => {
    const answer = await forTenant(alpha, async (db) => {
      await db("select 1 / 0 as never").catch(() => undefined);
      return "read";
    });
    expect(answer).toBe("read");
    // And the connection is clean for the next tenant.
    expect((await forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 5 }]);
  });

  it("still returns a read whose commit failed, because it has its answer", async () => {
    breakNextStatement(/^commit$/);
    expect((await forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 5 }]);
  });

  it("gives the connection back after every kind of failure", async () => {
    breakNextStatement(/^begin/);
    await expect(forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rejects.toThrow();
    breakNextStatement(/set_config/);
    await expect(forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rejects.toThrow();
    breakNextStatement(/from suppliers/);
    await expect(forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rejects.toThrow();

    // If a connection had been kept, this would wait for it and time out.
    expect((await forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 5 }]);
  });

  it("does not let a failure in one call reach the next call's company", async () => {
    breakNextStatement(/from suppliers/);
    await expect(forTenant(beta, (db) => db(COUNT_SUPPLIERS))).rejects.toThrow();

    expect(await asServer((run) => run(COUNT_SUPPLIERS))).toEqual([{ n: 0 }]);
    expect((await forTenant(alpha, (db) => db(COUNT_SUPPLIERS))).rows).toEqual([{ n: 5 }]);
  });
});
