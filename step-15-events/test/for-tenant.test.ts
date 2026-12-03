// forTenant: one tool call, one transaction, one company.
//
// These tests call forTenant directly, the way a tool does, and then look at
// the database and at the statements that were sent.

import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant";
import { ServerFault, didNotAnswer } from "../src/failures";
import { NothingSaved, QueryRefused, SaveNotConfirmed, forTenant, forTenantOneByOne } from "../src/for-tenant";
import { asServer, breakNextStatement, opened, seedCompany, sent, sql, tenantFor } from "./sales-db";

const alpha: TenantContext = tenantFor("for-tenant-alpha");
const beta: TenantContext = tenantFor("for-tenant-beta");

/** A query with no company filter at all. Only row-level security decides what it sees. */
const COUNT_CUSTOMERS = "select count(*)::int as n from customers";
const ADD_ORDER = "insert into orders (org_id, order_no, customer_id, ordered_on) values ($1, $2, 1, '2026-11-01')";

async function ordersNumbered(orgId: string, orderNo: string): Promise<number> {
  const rows = await sql("select count(*)::int as n from orders where org_id = $1 and order_no = $2", [orgId, orderNo]);
  return Number(rows[0]?.n);
}

beforeAll(async () => {
  await seedCompany(alpha.orgId);
  await seedCompany(beta.orgId);
  // Beta gets one more customer, so the two companies can be told apart by a count.
  await sql("insert into customers (org_id, name, email, city) values ($1, 'Beta Only', 'only@beta.example', 'Quetta')", [beta.orgId]);
});

describe("background work, one piece at a time on one connection", () => {
  it("opens one connection, and runs each piece in a transaction of its own with the company set", async () => {
    const openedBefore = opened.length;
    const start = sent.length;
    const counts = await forTenantOneByOne(alpha, async (inTurn) => [await inTurn((db) => db(COUNT_CUSTOMERS)), await inTurn((db) => db(COUNT_CUSTOMERS))]);

    expect(counts.map((count) => count.rows)).toEqual([[{ n: 12 }], [{ n: 12 }]]);
    expect(opened.length - openedBefore).toBe(1);
    const setCompany = { sql: "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", params: [alpha.orgId, "5000"] };
    expect(sent.slice(start)).toEqual([
      { sql: "begin read only", params: [] },
      setCompany,
      { sql: COUNT_CUSTOMERS, params: [] },
      { sql: "commit", params: [] },
      { sql: "begin read only", params: [] },
      setCompany,
      { sql: COUNT_CUSTOMERS, params: [] },
      { sql: "commit", params: [] },
    ]);
  });

  it("undoes a piece that fails, and only that piece, and the next piece still runs", async () => {
    const orderNo = `SO-${Math.floor(Math.random() * 900_000) + 100_000}`;
    const after = await forTenantOneByOne(alpha, async (inTurn) => {
      await inTurn((db) => db(ADD_ORDER, [alpha.orgId, orderNo]), "write");
      await expect(
        inTurn(async (db) => {
          await db(ADD_ORDER, [alpha.orgId, `${orderNo}-2`]);
          throw new Error("this piece fails");
        }, "write"),
      ).rejects.toThrow("this piece fails");
      return inTurn((db) => db("select count(*)::int as n from orders where org_id = $1 and order_no like $2", [alpha.orgId, `${orderNo}%`]));
    });
    expect(after.rows).toEqual([{ n: 1 }]);
    expect(await ordersNumbered(alpha.orgId, orderNo)).toBe(1);
    expect(await ordersNumbered(alpha.orgId, `${orderNo}-2`)).toBe(0);
  });

  it("refuses a query of a piece whose first value is another company", async () => {
    await expect(forTenantOneByOne(alpha, (inTurn) => inTurn((db) => db("select count(*) from orders where org_id = $1", [beta.orgId])))).rejects.toBeInstanceOf(QueryRefused);
  });
});

describe("the company is set for one transaction", () => {
  it("shows each caller the rows of their own company, even to a query with no filter", async () => {
    expect((await forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 12 }]);
    expect((await forTenant(beta, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 13 }]);
  });

  it("sends begin, the company, the query and commit, in that order", async () => {
    const start = sent.length;
    await forTenant(alpha, (db) => db("select count(*)::int as n from orders where org_id = $1", [alpha.orgId]));

    expect(sent.slice(start)).toEqual([
      { sql: "begin read only", params: [] },
      {
        // The company and the time limit travel as values, never inside the SQL text.
        sql: "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
        params: [alpha.orgId, "5000"],
      },
      { sql: "select count(*)::int as n from orders where org_id = $1", params: [alpha.orgId] },
      { sql: "commit", params: [] },
    ]);
  });

  it("leaves no company behind on the connection", async () => {
    await forTenant(alpha, (db) => db(COUNT_CUSTOMERS));

    // The very next user of the same connection, who sets nothing.
    const after = await asServer((run) => run(`select current_setting('app.tenant_id', true) as company, (${COUNT_CUSTOMERS}) as n`));
    // Once a connection has used the setting, it reads as an empty text afterwards.
    expect(after).toEqual([{ company: "", n: 0 }]);
  });

  it("leaves no time limit behind either", async () => {
    await forTenant(alpha, (db) => db(COUNT_CUSTOMERS));
    const after = await asServer((run) => run("select current_setting('statement_timeout') as time_limit"));
    expect(after).toEqual([{ time_limit: "0" }]);
  });
});

describe("reading and writing", () => {
  it("refuses a write in a call that only reads", async () => {
    await expect(forTenant(alpha, (db) => db(ADD_ORDER, [alpha.orgId, "SO-READ-ONLY"]))).rejects.toThrow(/read-only transaction/);
    expect(await ordersNumbered(alpha.orgId, "SO-READ-ONLY")).toBe(0);
  });

  it("keeps what a writing call wrote when it succeeds", async () => {
    await forTenant(alpha, (db) => db(ADD_ORDER, [alpha.orgId, "SO-KEPT"]), "write");
    expect(await ordersNumbered(alpha.orgId, "SO-KEPT")).toBe(1);
  });

  it("undoes everything a writing call wrote when it fails afterwards", async () => {
    const work = forTenant(
      alpha,
      async (db) => {
        await db(ADD_ORDER, [alpha.orgId, "SO-UNDONE"]);
        throw new Error("something went wrong after the order was written");
      },
      "write",
    );

    await expect(work).rejects.toThrow("something went wrong");
    expect(sent.at(-1)).toEqual({ sql: "rollback", params: [] });
    expect(await ordersNumbered(alpha.orgId, "SO-UNDONE")).toBe(0);
  });

  it("refuses to write a row for another company, even in a writing call", async () => {
    // The first value is the caller's company, as it must be. The row is for somebody else.
    const sneaky = "insert into orders (org_id, order_no, customer_id, ordered_on) values ($2, 'SO-SNEAKY', 1, '2026-11-01') returning $1::text";
    await expect(forTenant(alpha, (db) => db(sneaky, [alpha.orgId, beta.orgId]), "write")).rejects.toThrow(/row-level security policy/);
    expect(await ordersNumbered(beta.orgId, "SO-SNEAKY")).toBe(0);
  });
});

describe("the rules a query must follow", () => {
  it("refuses a query whose first value is another company, before it reaches the database", async () => {
    const start = sent.length;
    const work = forTenant(alpha, (db) => db("select count(*)::int as n from customers where org_id = $1", [beta.orgId]));

    await expect(work).rejects.toBeInstanceOf(QueryRefused);
    expect(sent.slice(start).map((statement) => statement.sql)).toEqual([
      "begin read only",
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
    await expect(forTenant(alpha, (db) => db(ADD_ORDER, [alpha.orgId, "SO-IN-DOUBT"]), "write")).rejects.toBeInstanceOf(SaveNotConfirmed);
  });

  it("does not call a write saved when the database undid it without a word", async () => {
    // The work catches a failed statement and carries on, as careless code
    // might. Postgres then answers COMMIT with "ROLLBACK" and raises no error.
    const careless = forTenant(
      alpha,
      async (db) => {
        await db(ADD_ORDER, [alpha.orgId, "SO-UNDONE"]);
        // order_no must be unique in a company, so this second one fails.
        await db(ADD_ORDER, [alpha.orgId, "SO-UNDONE"]).catch(() => undefined);
        return "the work thinks all is well";
      },
      "write",
    );

    await expect(careless).rejects.toBeInstanceOf(NothingSaved);
    expect(await ordersNumbered(alpha.orgId, "SO-UNDONE")).toBe(0);
  });

  it("still returns a read that swallowed a failed query, because nothing was to be saved", async () => {
    const answer = await forTenant(alpha, async (db) => {
      await db("select 1 / 0 as never").catch(() => undefined);
      return "read";
    });
    expect(answer).toBe("read");
    // And the connection is clean for the next tenant.
    expect((await forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 12 }]);
  });

  it("still returns a read whose commit failed, because it has its answer", async () => {
    breakNextStatement(/^commit$/);
    expect((await forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 12 }]);
  });

  it("gives the connection back after every kind of failure", async () => {
    breakNextStatement(/^begin/);
    await expect(forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rejects.toThrow();
    breakNextStatement(/set_config/);
    await expect(forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rejects.toThrow();
    breakNextStatement(/from customers/);
    await expect(forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rejects.toThrow();

    // If a connection had been kept, this would wait for it and time out.
    expect((await forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 12 }]);
  });

  it("does not let a failure in one call reach the next call's company", async () => {
    breakNextStatement(/from customers/);
    await expect(forTenant(beta, (db) => db(COUNT_CUSTOMERS))).rejects.toThrow();

    expect(await asServer((run) => run(COUNT_CUSTOMERS))).toEqual([{ n: 0 }]);
    expect((await forTenant(alpha, (db) => db(COUNT_CUSTOMERS))).rows).toEqual([{ n: 12 }]);
  });
});
