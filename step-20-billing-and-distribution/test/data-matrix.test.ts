// The data matrix: can one company's rows reach another, by any route?
//
// It asks the question twice. First of the database directly, as the user the
// server connects as: every table, with every company set and with none.
// Then through the server: every tool, with one company's token, looking for
// anything of the other's. If any check here fails, the step is not done.
//
// Row-level security and the "where org_id = $1" in every query are two
// separate locks. The matrix tests each one with the other out of the way:
// the database is asked with queries that have no filter at all, and the
// tools are run once more as a database user that skips row-level security.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type TenantContext, tenantKey } from "../src/tenant";
import { ROUTER_QUERIES } from "../src/tenant-router";
import { forTenant } from "../src/for-tenant";
import { IMPORT_QUERIES } from "../src/imports";
import { ORDER_FORM_QUERIES } from "../src/order-form";
import { ORDER_QUERIES } from "../src/orders";
import { PLAYBOOK_QUERIES } from "../src/playbook";
import { POLICY_QUERIES } from "../src/policies";
import { QUESTIONS, QUESTION_NAMES } from "../src/questions";
import { REPORT_QUERIES } from "../src/sales-reports";
import { CATALOG_QUERIES, SCHEMA_QUERIES } from "../src/schema";
import { SETTINGS_QUERIES } from "../src/settings";
import { EVENT_QUERIES } from "../src/events";
import { AUDIT_QUERIES } from "../src/audit";
import { GROUPINGS, SUMMARY_QUERIES } from "../src/summary";
import { BILLING_QUERIES } from "../src/billing";
import { checkoutLink } from "../src/billing-links";
import { checkoutCompleted, fakeStripe, sendStripeEvent, subscriptionEvent } from "./stripe-fake";
import { RIVAL_ONLY, RIVAL_REVENUE, SAMPLE_REVENUE, type User, memberOf, twoCompanies } from "./companies";
import { runEventQueue } from "./event-queue";
import { deliver, queueTrouble, takeQueued } from "./import-queue";
import { hookUrl, newSecret, withFakeInternet } from "./webhook-endpoint";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { asOwnerAlone, asServer, auditSent, checkRoles, prepareForSearch, sent, sql, sqlAsServer, tenantFor, withoutRowLevelSecurity } from "./sales-db";

const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;
const STAGING_TABLES = ["flat_sales", "sales_1nf", "orders_2nf", "products_2nf", "order_items_2nf"] as const;

let ours: User;
let rival: User;

const tenantOf = (user: User): TenantContext => tenantFor(user.orgId, { userId: user.userId, role: "admin" });

/** How many rows a company really has in a table, counted by the owner, who sees everything. */
async function rowsOf(orgId: string, table: string): Promise<number> {
  return Number((await sql(`select count(*)::int as n from ${table} where org_id = $1`, [orgId]))[0]?.n);
}

beforeAll(async () => {
  // Fixed at 15 November 2026, so "this_year" is 2026, the year of the rival's own order.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  ({ ours, rival } = await twoCompanies());

  // Each company has settings of its own, and they differ. By the rival's
  // threshold every order is a large sale, and by ours hardly any is. So a
  // query that read the wrong company's row would give a different answer.
  for (const [company, values] of [
    [ours, { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 }],
    [rival, { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1 }],
  ] as const) {
    const reply = await mcpClient(company.accessToken).callTool("update_company_settings", values);
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
  }

  // An event of the rival's (step 15), in its log, naming its own customer: a query of the events that forgot the
  // company would show it to us. Written as the owner, so that the rival's orders and figures stay as they are.
  await eventFor(rival.orgId, "now()", { order_no: "SO-9001", ordered_on: "2026-10-20", customer: "Only In Rival Traders", total: 5_000_000 });

  // And a playbook of its own. Every line of the rival's is marked, so one
  // of them in an answer of ours shows at once.
  for (const [company, mark] of [[ours, ""], [rival, " (rival)"]] as const) {
    const reply = await mcpClient(company.accessToken).callTool("update_company_playbook", {
      sales_targets: [`Monthly revenue of Rs 600,000${mark}`],
      product_terms: [`Cooking Oil 5L by the carton only${mark}`],
      sign_off_steps: [`The owner signs the monthly review${mark}`],
      // The company has no playbook yet.
      expected_version: 0,
    });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
  }
});

afterAll(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. The database, asked directly
// ---------------------------------------------------------------------------

describe("each table, as the server's database user", () => {
  it("shows nothing when no company is set", async () => {
    for (const table of TABLES) {
      expect(await sqlAsServer(null, `select count(*)::int as n from ${table}`), table).toEqual([{ n: 0 }]);
    }
  });

  it("shows each company all of its own rows and no others, to a query with no filter", async () => {
    for (const orgId of [ours.orgId, rival.orgId, "demo"]) {
      for (const table of TABLES) {
        const real = await rowsOf(orgId, table);
        const seen = await sqlAsServer(
          orgId,
          `select count(*)::int as all_rows, count(*) filter (where org_id = $1)::int as own_rows from ${table}`,
          [orgId],
        );

        expect(real, `${table} of ${orgId}`).toBeGreaterThan(0);
        expect(seen, `${table} of ${orgId}`).toEqual([{ all_rows: real, own_rows: real }]);
      }
    }
  });

  it("shows nothing for a company that does not exist, or for an empty company", async () => {
    for (const table of TABLES) {
      expect(await sqlAsServer("no-such-company", `select count(*)::int as n from ${table}`), table).toEqual([{ n: 0 }]);
      expect(await sqlAsServer("", `select count(*)::int as n from ${table}`), table).toEqual([{ n: 0 }]);
    }
  });

  it("cannot find another company's rows by asking for them", async () => {
    for (const table of TABLES) {
      const seen = await sqlAsServer(ours.orgId, `select count(*)::int as n from ${table} where org_id = $1`, [rival.orgId]);
      expect(seen, table).toEqual([{ n: 0 }]);
    }
  });
});

describe("writes that must be refused", () => {
  // Each statement writes one row for the company in $1.
  const ADD_A_ROW: Record<(typeof TABLES)[number], string> = {
    categories: "insert into categories (org_id, name) values ($1, 'Planted')",
    customers: "insert into customers (org_id, name, email, city) values ($1, 'Planted', 'planted@matrix.example', 'Nowhere')",
    products: "insert into products (org_id, category_id, name, list_price) values ($1, 1, 'Planted', 1)",
    // Customer 9001 and order 9001 are the rival's own, so these rows would be valid there.
    orders: "insert into orders (org_id, order_no, customer_id, ordered_on) values ($1, 'SO-PLANTED', 9001, '2026-11-01')",
    order_items: "insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, 9001, 1, 1, 1)",
  };

  it("refuses a row for another company in every table", async () => {
    for (const table of TABLES) {
      const before = await rowsOf(rival.orgId, table);
      await expect(sqlAsServer(ours.orgId, ADD_A_ROW[table], [rival.orgId]), table).rejects.toThrow(
        /row-level security policy|permission denied/,
      );
      expect(await rowsOf(rival.orgId, table), table).toBe(before);
    }
  });

  it("is refused by the policy itself where the server may add rows", async () => {
    // The server may insert into these two tables. So here it is WITH CHECK,
    // and nothing else, that stops a row for another company.
    for (const table of ["orders", "order_items"] as const) {
      await expect(sqlAsServer(ours.orgId, ADD_A_ROW[table], [rival.orgId]), table).rejects.toThrow(
        `new row violates row-level security policy for table "${table}"`,
      );
    }
  });

  it("refuses a row when no company is set, even for a company that exists", async () => {
    await expect(sqlAsServer(null, ADD_A_ROW.orders, [rival.orgId])).rejects.toThrow(/row-level security policy/);
  });

  it("lets it add an order for its own company, so the refusals above are not just a locked table", async () => {
    const added = await sqlAsServer(
      rival.orgId,
      "insert into orders (org_id, order_no, customer_id, ordered_on) values ($1, 'SO-PLANTED', 9001, '2026-11-01') returning order_no",
      [rival.orgId],
    );
    expect(added).toEqual([{ order_no: "SO-PLANTED" }]);
    // sqlAsServer undoes its transaction, so nothing stays.
    expect(await sql("select 1 from orders where order_no = 'SO-PLANTED'")).toEqual([]);
  });

  it("cannot change or remove any row, not even its own company's", async () => {
    for (const table of TABLES) {
      for (const orgId of [ours.orgId, rival.orgId]) {
        await expect(sqlAsServer(ours.orgId, `update ${table} set org_id = org_id where org_id = $1`, [orgId]), table).rejects.toThrow(
          /permission denied/,
        );
        await expect(sqlAsServer(ours.orgId, `delete from ${table} where org_id = $1`, [orgId]), table).rejects.toThrow(/permission denied/);
      }
    }
  });

  it("refuses an order of its own that points at another company's customer or product", async () => {
    // Postgres checks a foreign key against every company's rows, whatever the
    // policies say. The company is in every key, so the rival's customer 9001
    // is simply not there for us to point at.
    await expect(
      sqlAsServer(ours.orgId, "insert into orders (org_id, order_no, customer_id, ordered_on) values ($1, 'SO-PLANTED', 9001, '2026-11-01')", [ours.orgId]),
    ).rejects.toThrow(/foreign key constraint/);
    await expect(
      sqlAsServer(ours.orgId, "insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, 1, 9001, 1, 1)", [ours.orgId]),
    ).rejects.toThrow(/foreign key constraint/);
  });

  it("cannot empty a table, change a table or make one", async () => {
    for (const attempt of [
      "truncate order_items",
      "truncate orders cascade",
      "drop table customers cascade",
      "alter table orders disable row level security",
      "alter table orders no force row level security",
      "drop policy orders_own_company on orders",
      "create policy let_me_in on orders for select using (true)",
      "create table public.loot (stolen text)",
      "alter role stockroom_server bypassrls",
    ]) {
      await expect(sqlAsServer(ours.orgId, attempt), attempt).rejects.toThrow(/permission denied|must be owner/);
    }
  });

  it("cannot look at the spreadsheet or the tables that tidied it", async () => {
    for (const table of STAGING_TABLES) {
      await expect(sqlAsServer(ours.orgId, `select count(*) from staging.${table}`), table).rejects.toThrow(/permission denied for schema staging/);
    }
    await expect(sqlAsServer(ours.orgId, "select * from schema_migrations")).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// 2. One shared connection
// ---------------------------------------------------------------------------

describe("one connection, lent to one company after another", () => {
  it("serves two companies in turn 200 times, and sees nothing in between", async () => {
    // The test database has a single connection, which every call borrows.
    const expected = { [ours.orgId]: await rowsOf(ours.orgId, "orders"), [rival.orgId]: await rowsOf(rival.orgId, "orders") };
    expect(expected[ours.orgId]).not.toBe(expected[rival.orgId]);

    for (let turn = 0; turn < 200; turn++) {
      const tenant = tenantOf(turn % 2 === 0 ? ours : rival);
      // No filter in the query: only the company set for the transaction decides.
      const inside = await forTenant(tenant, (db) => db("select count(*)::int as n from orders"));
      expect(inside.rows, `turn ${turn}`).toEqual([{ n: expected[tenant.orgId] }]);

      // Between two calls, whoever holds the connection and sets nothing sees nothing.
      const between = await asServer((run) => run("select count(*)::int as n from orders"));
      expect(between, `after turn ${turn}`).toEqual([{ n: 0 }]);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 3. The roles themselves
// ---------------------------------------------------------------------------

describe("the roles, the locks and the keys, read from the database's own catalog", () => {
  it("finds nothing wrong", async () => {
    expect((await checkRoles()).problems).toEqual([]);
  });

  it("notices each new way around the locks, when one is opened on purpose for a moment", async () => {
    // Each line opens a door as the owner, runs the check, and closes the door again, all on one borrowed connection:
    // no other test, and no other file's role check, gets a turn while a door is open.
    const doors: [open: string, close: string, found: RegExp][] = [
      [
        "grant update (city) on customers to stockroom_server",
        "revoke update (city) on customers from stockroom_server",
        /stockroom_server may SELECT, UPDATE on public\.customers/,
      ],
      [
        "grant usage on sequence orders_order_id_seq to stockroom_server",
        "revoke usage on sequence orders_order_id_seq from stockroom_server",
        /may use the sequence public\.orders_order_id_seq/,
      ],
      [
        // Unique, but not within a company: its first column is not org_id.
        "create unique index a_key_across_companies on order_items (order_id, product_id, org_id)",
        "drop index a_key_across_companies",
        /unique index a_key_across_companies on public\.order_items does not start with org_id/,
      ],
    ];
    // The right to create temporary tables comes from the database, so the
    // database's name is written into the statement, as migration 0010 does.
    const temporary = (verb: string, word: string) =>
      `do $$ begin execute format('${verb} temporary on database %I ${word} stockroom_server', current_database()); end $$`;
    doors.push([temporary("grant", "to"), temporary("revoke", "from"), /stockroom_server may create temporary tables/]);
    await asOwnerAlone(async (run, check) => {
      for (const [open, close, found] of doors) {
        await run(open);
        try {
          expect((await check()).problems.join("\n"), open).toMatch(found);
        } finally {
          await run(close);
        }
      }
    });

    expect((await checkRoles()).problems).toEqual([]);
  });

  it("finds every table that holds company data, and all of them are covered", async () => {
    const { companyTables } = await checkRoles();
    expect(companyTables).toEqual([
      // The five sales tables, each company's settings and policies, and the list of which database each company uses.
      ...[
        ...TABLES,
        "audit_log",
        // What each company pays for (step 20).
        "checkout_sessions",
        "company_event_heads",
        "company_events",
        "company_playbooks",
        "company_plans",
        "company_settings",
        "import_rows",
        "imports",
        "policy_documents",
        "policy_passages",
        "sales_reports",
        "stripe_events",
        "tenants",
      ]
        .map((table) => `public.${table}`)
        .sort(),
      ...STAGING_TABLES.map((table) => `staging.${table}`).sort(),
    ]);
  });

  it("knows who can skip row-level security, and the server's user is not one of them", async () => {
    const { canSkipRowLevelSecurity } = await checkRoles();
    // The owner can, as on Neon. That is why the server never connects as the owner.
    expect(canSkipRowLevelSecurity).toContain("test_owner");
    expect(canSkipRowLevelSecurity).not.toContain("stockroom_server");
  });

  it("does not let even the owner empty a table", async () => {
    for (const table of [...TABLES, ...STAGING_TABLES.map((name) => `staging.${name}`)]) {
      await expect(sql(`truncate ${table} cascade`), table).rejects.toThrow(/permission denied/);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Through the server
// ---------------------------------------------------------------------------

/** Every tool, with every kind of argument, including ones that ask for what only the rival has. */
function everyCall(): [tool: string, args: Record<string, unknown>][] {
  const times = [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }];
  return [
    ["describe_schema", {}],
    ...QUESTION_NAMES.flatMap((question): [string, Record<string, unknown>][] => [
      ["answer_business_question", { question, limit: 50 }],
      ["answer_business_question", { question, period: "this_year", limit: 50 }],
    ]),
    ...GROUPINGS.flatMap((group_by) =>
      times.map((time): [string, Record<string, unknown>] => ["get_sales_summary", { group_by, limit: 50, ...time }]),
    ),
    ...times.map((time): [string, Record<string, unknown>] => ["list_orders", { limit: 50, ...time }]),
    ["list_orders", { customer: "Traders", limit: 50 }],
    ["list_orders", { customer: "Only In Rival", limit: 50 }],
    ["list_orders", { product: "Secret", limit: 50 }],
    ["list_orders", { product: "Oil", from_date: "2026-10-20", to_date: "2026-10-20", limit: 50 }],
    // One order by its number: a number both companies have, and one only the rival has.
    ["get_order", { order_no: "SO-1001" }],
    ["get_order", { order_no: "SO-9001" }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_company_playbook", {}],
    // The company's events (step 15), both kinds and one.
    ["list_recent_events", { limit: 50 }],
    ["list_recent_events", { name: "order.created", limit: 50 }],
    // The company's audit log (step 16): every action, and one.
    ["list_audit_log", { limit: 50 }],
    ["list_audit_log", { action: "create_order", limit: 50 }],
  ];
}

/**
 * Adds an order.created event to a company's log as the database's owner, at
 * a time given in SQL: for the rival's own event, and for an old one that
 * the log is to forget.
 */
async function eventFor(orgId: string, when: string, data: Record<string, unknown>): Promise<void> {
  const [head] = await sql(
    "insert into company_event_heads (org_id, last_position) values ($1, 1) on conflict (org_id) do update set last_position = company_event_heads.last_position + 1 returning last_position::float8 as position",
    [orgId],
  );
  await sql(`insert into company_events (org_id, position, event_id, name, occurred_at, data) values ($1, $2, $3, 'order.created', ${when}, $4::jsonb)`, [
    orgId,
    head?.position,
    `order.created:SO-TEST-${crypto.randomUUID().slice(0, 8)}`,
    JSON.stringify(data),
  ]);
}

/** Makes every call as one user, and checks that each one worked. */
async function callEverything(user: User): Promise<ToolReply[]> {
  const client = mcpClient(user.accessToken);
  const replies: ToolReply[] = [];
  // The server remembers a company's settings in KV. Forget them, so that
  // this round asks the database, like every other call here does.
  await env.TENANT_KV.delete(tenantKey(user, "settings"));
  for (const [tool, args] of everyCall()) {
    const reply = await client.callTool(tool, args);
    expect(reply.result.isError, `${tool} ${JSON.stringify(args)}: ${textOf(reply)}`).toBeFalsy();
    replies.push(reply);
  }
  return replies;
}

/**
 * Every way create_order can go: an order that is recorded, a customer and
 * products that are not found, and a product that is named twice.
 */
async function everyWayToRecord(user: User): Promise<ToolReply[]> {
  const client = mcpClient(user.accessToken);
  const oil = { product: "Cooking Oil 5L", quantity: 1 };
  return [
    await client.callTool("create_order", { customer: "Lahore Traders", items: [oil, { product: "Sugar 5kg", quantity: 2 }] }),
    await client.callTool("create_order", { customer: "Lahore", items: [oil] }),
    await client.callTool("create_order", { customer: "Lahore Traders", items: [oil, { product: "Tea", quantity: 1 }] }),
    await client.callTool("create_order", { customer: "accounts@lahoretraders.example", items: [oil, { product: "cooking oil 5l", quantity: 1 }] }),
  ];
}

/** Asks for something only the rival has, and for something nobody has, and returns both replies. */
async function notFoundPairs(user: User): Promise<[forRivals: string, forNobodys: string][]> {
  const client = mcpClient(user.accessToken);
  const reply = async (customer: string, product: string, typed: string) =>
    textOf(await client.callTool("create_order", { customer, items: [{ product, quantity: 1 }] })).replaceAll(typed, "(typed)");
  return [
    [
      await reply("Only In Rival Traders", "Cooking Oil 5L", "Only In Rival Traders"),
      await reply("Only In Nobodys Traders", "Cooking Oil 5L", "Only In Nobodys Traders"),
    ],
    [
      await reply("buyer@rivalonly.example", "Cooking Oil 5L", "buyer@rivalonly.example"),
      await reply("buyer@nobodyonly.example", "Cooking Oil 5L", "buyer@nobodyonly.example"),
    ],
    [await reply("Lahore Traders", "Secret Product", "Secret Product"), await reply("Lahore Traders", "Hidden Product", "Hidden Product")],
  ];
}

/** The revenue a company sees, by the tool that adds everything up. */
async function revenueSeenBy(user: User): Promise<number> {
  const reply = await mcpClient(user.accessToken).callTool("get_sales_summary", { group_by: "month" });
  return dataOf<{ totals: { revenue: number } }>(reply).totals.revenue;
}

/** Follows the cursor through every page, and returns every order number. */
async function everyOrderNumber(user: User, search: Record<string, unknown> = {}): Promise<string[]> {
  const client = mcpClient(user.accessToken);
  const numbers: string[] = [];
  let cursor: string | null = null;
  do {
    const reply = await client.callTool("list_orders", cursor ? { cursor, limit: 50 } : { ...search, limit: 50 });
    const page = dataOf<{ orders: { order_no: string }[]; nextCursor: string | null }>(reply);
    numbers.push(...page.orders.map((order) => order.order_no));
    cursor = page.nextCursor;
  } while (cursor);
  return numbers;
}

describe("every tool, with one company's token", () => {
  it("returns nothing of the rival's, whatever is asked", async () => {
    for (const reply of await callEverything(ours)) {
      expect(JSON.stringify(reply.result)).not.toMatch(RIVAL_ONLY);
    }
  });

  it("really holds the rival's data, so the check above could have failed", async () => {
    const seen = (await callEverything(rival)).map((reply) => JSON.stringify(reply.result)).join("\n");
    for (const marker of ["Only In Rival Traders", "Gwadar", "SO-9001", "Secret Product"]) {
      expect(seen, marker).toContain(marker);
    }
  });

  it("adds up only its own money", async () => {
    expect(await revenueSeenBy(ours)).toBe(SAMPLE_REVENUE);
    expect(await revenueSeenBy(rival)).toBe(RIVAL_REVENUE);
  });

  it("pages through every one of its own orders and never meets the rival's", async () => {
    const numbers = await everyOrderNumber(ours);

    expect(numbers).toHaveLength(123);
    expect(new Set(numbers).size).toBe(123);
    expect(numbers).not.toContain("SO-9001");
    expect(await everyOrderNumber(rival)).toContain("SO-9001");
  });

  it("finds no order by searching for the rival's customer or product", async () => {
    expect(await everyOrderNumber(ours, { customer: "Only In Rival" })).toEqual([]);
    expect(await everyOrderNumber(ours, { product: "Secret" })).toEqual([]);
    expect(await everyOrderNumber(rival, { customer: "Only In Rival" })).toEqual(["SO-9001"]);
  });

  it("says 'not found' in the same words for the rival's customer and for one that exists nowhere", async () => {
    const before = await rowsOf(ours.orgId, "orders");

    for (const [forRivals, forNobodys] of await notFoundPairs(ours)) {
      expect(forRivals).toContain("was found");
      // The two replies are the same, apart from the name that was typed. A
      // single different word would tell us that the rival has such a customer.
      expect(forRivals).toBe(forNobodys);
    }
    expect(await rowsOf(ours.orgId, "orders")).toBe(before);
  });

  it("answers each company with its own figures when 100 pairs of calls arrive at once", async () => {
    const calls = Array.from({ length: 100 }, () => [revenueSeenBy(ours), revenueSeenBy(rival)]).flat();
    const answers = await Promise.all(calls);

    for (let pair = 0; pair < 100; pair++) {
      expect(answers[pair * 2], `pair ${pair}, ours`).toBe(SAMPLE_REVENUE);
      expect(answers[pair * 2 + 1], `pair ${pair}, rival`).toBe(RIVAL_REVENUE);
    }
  }, 120_000);
});

describe("the queries on their own, with row-level security out of the way", () => {
  // Here the server connects as the owner, who skips row-level security. If a
  // query forgot its company, the rival's rows would now come through.
  it("still returns nothing of the rival's from any tool", async () => {
    await withoutRowLevelSecurity(async () => {
      for (const reply of await callEverything(ours)) {
        expect(JSON.stringify(reply.result)).not.toMatch(RIVAL_ONLY);
      }
    });
  });

  it("gives exactly the same answers as with row-level security on, figure for figure", async () => {
    // A join that forgot the company would pair our rows with the rival's
    // rows of the same id. No marker of the rival's might show, but a count
    // or a sum would change. So every reply is compared in full.
    const guarded = await callEverything(ours);
    const unguarded = await withoutRowLevelSecurity(() => callEverything(ours));
    const calls = everyCall();

    expect(unguarded).toHaveLength(guarded.length);
    for (const [index, reply] of unguarded.entries()) {
      const [tool, args] = calls[index] ?? [];
      if (tool === "list_audit_log") {
        // The audit log grows with every call, this test's own included (step 16), so its two answers differ. What
        // must not change is whose rows it shows: only this company's people, never the rival's.
        const people = new Set(dataOf<{ entries: { user_id: string }[] }>(reply).entries.map((entry) => entry.user_id));
        expect([...people], `${tool} ${JSON.stringify(args)}`).toEqual([ours.userId]);
        continue;
      }
      expect(reply.result, `${tool} ${JSON.stringify(args)}`).toEqual(guarded[index]?.result);
    }
  });

  it("still adds up only its own money, and pages through only its own orders", async () => {
    await withoutRowLevelSecurity(async () => {
      expect(await revenueSeenBy(ours)).toBe(SAMPLE_REVENUE);
      expect(await everyOrderNumber(ours)).toHaveLength(123);
      expect(await everyOrderNumber(ours, { customer: "Only In Rival" })).toEqual([]);
    });
  });

  it("still cannot record an order for the rival's customer or product, and still says so in the same words", async () => {
    await withoutRowLevelSecurity(async () => {
      for (const [forRivals, forNobodys] of await notFoundPairs(ours)) {
        expect(forRivals).toContain("was found");
        expect(forRivals).toBe(forNobodys);
      }
    });
    expect(await rowsOf(ours.orgId, "orders")).toBe(123);
  });

  it("still cannot see, list or approve the rival's report, and says so in the same words as for a report nobody has", async () => {
    // A report of the rival's that waits for approval, with a product only the rival sells in it. A report's id is a
    // UUID that only one company has, so only asking for the rival's very id can show whether a query names its company.
    const theirs = crypto.randomUUID();
    const summary = {
      totals: { orders: 1, units: 1, revenue: 1, averageOrderValue: 1 },
      months: [],
      topProducts: [{ product: "Secret Product", revenue: 1 }],
      otherProducts: { groups: 0, revenue: 0 },
      topCustomers: [],
      otherCustomers: { groups: 0, revenue: 0 },
    };
    await sql("insert into sales_reports (org_id, report_id, first_month, month_count, created_by, stage, months_read, summary) values ($1, $2::uuid, '2019-01-01', 12, $3, 'waiting-approval', 12, $4::jsonb)", [
      rival.orgId,
      theirs,
      rival.userId,
      JSON.stringify(summary),
    ]);
    try {
      await withoutRowLevelSecurity(async () => {
        const nobodys = crypto.randomUUID();
        for (const tool of ["get_report_status", "approve_report"]) {
          const forRivals = await mcpClient(ours.accessToken).callTool(tool, { report_id: theirs });
          const forNobodys = await mcpClient(ours.accessToken).callTool(tool, { report_id: nobodys });
          expect(forRivals.result.isError, tool).toBe(true);
          expect(textOf(forRivals).split(theirs).join("<id>"), tool).toBe(textOf(forNobodys).split(nobodys).join("<id>"));
          expect(JSON.stringify(forRivals.result), tool).not.toMatch(RIVAL_ONLY);
        }
        const listed = await mcpClient(ours.accessToken).callTool("get_report_status", {});
        expect(JSON.stringify(listed.result)).not.toContain(theirs);
      });
    } finally {
      await sql("delete from sales_reports where org_id = $1 and report_id = $2::uuid", [rival.orgId, theirs]);
    }
  });

  it("still measures a new order against its own company's threshold, and records each line once", async () => {
    type Recorded = { order: { order_no: string; total: number; lines: unknown[]; largeSale: boolean | null; salesThreshold: number | null } };
    const { order } = await withoutRowLevelSecurity(async () =>
      dataOf<Recorded>(await mcpClient(ours.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })),
    );
    try {
      // By the rival's threshold of 1 this would be a large sale. By ours of 50,000 it is not.
      expect(order).toMatchObject({ total: 3150, largeSale: false, salesThreshold: 50_000 });
      // A join that met both companies' settings would return the line twice.
      expect(order.lines).toHaveLength(1);
      expect(await sql("select count(*)::int as n from order_items i join orders o on o.org_id = i.org_id and o.order_id = i.order_id where o.org_id = $1 and o.order_no = $2", [ours.orgId, order.order_no])).toEqual([{ n: 1 }]);
    } finally {
      // Leave the company as it was found: the tests around this one count its orders.
      await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 and order_no = $2)", [ours.orgId, order.order_no]);
      await sql("delete from orders where org_id = $1 and order_no = $2", [ours.orgId, order.order_no]);
    }
    expect(await rowsOf(ours.orgId, "orders")).toBe(123);
  });
});

describe("every statement the server sends", () => {
  const CONTROL = [
    "begin",
    "begin read only",
    "commit",
    "rollback",
    "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
    // A search by meaning sets one more thing, for the vector index (see for-tenant.ts).
    "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true), set_config('hnsw.iterative_scan', 'strict_order', true)",
  ];
  /**
   * Stripe's webhook finds a company by one of two narrow lookups (step 20, see ARCHITECTURE.md rule 1's exception):
   * the only statements sent with no company set, and with a Stripe id, never a company, as their value.
   */
  const NARROW_LOOKUPS = ["select billing_company_of_session($1) as org_id", "select billing_company_of_subscription($1) as org_id"];
  /** A statement that adds rows must put the company, as $1, in the first column. */
  const ADDS_FOR_THE_COMPANY = /^\s*insert into \w+ \(org_id,[^)]*\)\s*(values \(\$1,|select \$1,)/;
  /** A statement that touches no table at all, such as taking the lock for order numbers. */
  const TOUCHES_NO_TABLE = (text: string) => !/\b(from|join|into|update)\b/i.test(text);

  /**
   * The rule after "on" of every join in a statement. A join may be with a
   * table or with a whole query in brackets, and a query in brackets may hold
   * joins of its own. Each of them is found.
   */
  function joinRules(text: string): string[] {
    const rules: string[] = [];
    const joinWord = /\bjoin\b/gi;
    for (let found = joinWord.exec(text); found; found = joinWord.exec(text)) {
      let at = found.index + found[0].length;
      // A query in brackets comes first: skip to the bracket that closes it.
      const firstLetter = at + text.slice(at).search(/\S/);
      if (text[firstLetter] === "(") {
        let depth = 0;
        for (at = firstLetter; at < text.length; at++) {
          if (text[at] === "(") depth++;
          else if (text[at] === ")" && --depth === 0) break;
        }
      }
      // The rule runs from "on" to wherever the next part of the query starts.
      const rule = /\bon\b([\s\S]*?)(?=\bjoin\b|\bwhere\b|\bgroup by\b|\border by\b|\bleft\b|\bcross\b|\blimit\b|$)/i.exec(text.slice(at));
      rules.push(rule?.[1] ?? "");
    }
    return rules;
  }

  /**
   * Every way of searching by meaning, so that every query behind it is sent:
   * a company with no policies and a catalogue that is not embedded yet (the
   * two queries that find out why nothing came back), loading a document
   * twice (the second time replaces the first), and then searches that find
   * something.
   */
  async function everySearch(user: User): Promise<void> {
    const client = mcpClient(user.accessToken);
    // Start from nothing, whatever an earlier run left behind.
    await sql("delete from policy_documents where org_id = $1", [user.orgId]);
    await sql("update products set description_embedding = null, description_embedding_model = null, description_embedded_of = null where org_id = $1", [user.orgId]);

    await client.callTool("search_sales_policy", { question: "How much discount can I give?" });
    await client.callTool("find_products", { looking_for: "something to wash clothes with" });

    for (let times = 0; times < 2; times++) {
      const loaded = await client.callTool("add_policy_document", { document_id: "discounts", title: "Discount policy", text: "1. A salesperson may give a discount of up to 15%.\n2. A discount above 15% needs approval." });
      expect(loaded.result.isError, textOf(loaded)).toBeFalsy();
    }
    await prepareForSearch(user.orgId, "standard");

    for (const [tool, args] of [
      ["search_sales_policy", { question: "How much discount can I give?" }],
      ["find_products", { looking_for: "something to wash clothes with" }],
      ["find_products", { looking_for: "Secret" }],
    ] as const) {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, `${tool}: ${textOf(reply)}`).toBeFalsy();
    }
  }

  /** Makes every call there is, and returns every statement that was sent for them. */
  async function everyStatement(): Promise<{ sql: string; params: unknown[] }[]> {
    const start = sent.length;
    // The audit rows of all these calls (step 16) are written on connections of their own (see test/sales-db.ts):
    // their statements are checked here too, like every other.
    const auditStart = auditSent.length;
    await callEverything(ours);
    await everyWayToRecord(ours);
    await notFoundPairs(ours);
    // The other tools that write to the sales database. The settings twice (step 16): as a company's first, which are
    // written only while it has none, and then the same values again, written only while they are as they were read.
    await sql("delete from company_settings where org_id = $1", [ours.orgId]);
    await env.TENANT_KV.delete(tenantKey(ours, "settings"));
    for (let time = 0; time < 2; time++) {
      const set = await mcpClient(ours.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 });
      expect(set.result.isError, textOf(set)).toBeFalsy();
    }
    // The playbook: the lines that are there already (nothing is written, and
    // the row is read back), and then new ones.
    const { signOffSteps: steps, version } = dataOf<{ playbook: { signOffSteps: string[]; version: number } }>(await mcpClient(ours.accessToken).callTool("get_company_playbook")).playbook;
    // The second list is always another one than the first, so that the write really is sent each time this runs.
    const others = steps.includes("The accountant files it") ? ["The owner signs the monthly review"] : [...steps, "The accountant files it"];
    for (const sign_off_steps of [steps, others]) {
      // Both are based on the version that was read: the first writes nothing, so the second still is.
      const set = await mcpClient(ours.accessToken).callTool("update_company_playbook", { sales_targets: ["Monthly revenue of Rs 600,000"], product_terms: ["Cooking Oil 5L by the carton only"], sign_off_steps, expected_version: version });
      expect(set.result.isError, textOf(set)).toBeFalsy();
    }
    // The skills: the list, one entry and one page each ask for the company's playbook.
    for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: "skill://company-playbook/SKILL.md" }], ["resources/read", { uri: "skill://company-playbook/SKILL.md" }], ["resources/list", {}]] as const) {
      const reply = await mcpClient(ours.accessToken).send<unknown>(method, params);
      expect(reply.error, `${method}: ${JSON.stringify(reply.error)}`).toBeUndefined();
      expect(JSON.stringify(reply), method).not.toMatch(RIVAL_ONLY);
    }
    await everySearch(ours);
    // A draft order: the names are looked up when they are put on it and when it is shown,
    // and submitting it looks for an order with the draft's key before it records one.
    const draft = mcpClient(ours.accessToken);
    for (const [tool, input] of [["add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 2 }] }], ["view_draft", {}], ["submit_draft", {}]] as const) {
      const reply = await draft.callTool(tool, input);
      expect(reply.result.isError, `${tool}: ${textOf(reply)}`).toBeFalsy();
      expect(JSON.stringify(reply.result), tool).not.toMatch(RIVAL_ONLY);
    }
    // A bulk import, every way it can go: a new file and its background work, the same file again once
    // it has finished, a file whose rows cannot be queued, the same file again (it starts again), its
    // background work for a person who is not a member (nothing is written, and nothing is stopped),
    // the same file again while it is under way (nothing is sent), and its status.
    const importer = mcpClient(ours.accessToken);
    const file = (marker: string) => `ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1\n2026-11-02,${marker},Sugar 5kg,2`;
    // Random names: the clock in the Workers runtime does not always move between two lines of a test.
    const first = file(`Nobody ${crypto.randomUUID()}`);
    expect((await importer.callTool("bulk_import_orders", { csv: first })).result.isError).toBeFalsy();
    await deliver(takeQueued());
    expect((await importer.callTool("bulk_import_orders", { csv: first })).result.isError).toBeFalsy();
    const second = file(`Nobody else ${crypto.randomUUID()}`);
    queueTrouble.failNext = true;
    const unqueued = await importer.callTool("bulk_import_orders", { csv: second });
    expect(unqueued.result.isError, textOf(unqueued)).toBe(true);
    const queuedNow = await importer.callTool("bulk_import_orders", { csv: second });
    expect(queuedNow.result.isError, textOf(queuedNow)).toBeFalsy();
    const restarted = takeQueued();
    // Delivered as if a person who is not a member had sent it: nothing is written, and nothing is stopped.
    await deliver(restarted.map((message) => ({ ...message, envelope: { ...message.envelope, userId: rival.userId } })));
    // The same file while it is under way: nothing is sent. Then its own messages come, and one row fails.
    const underWay = await importer.callTool("bulk_import_orders", { csv: second });
    expect(dataOf<{ sent: boolean }>(underWay).sent, textOf(underWay)).toBe(false);
    expect(takeQueued()).toEqual([]);
    await deliver(restarted);
    const importId = String(restarted[0]?.importId);
    for (const input of [{ import_id: importId }, {}]) {
      const status = await importer.callTool("get_import_status", input);
      expect(status.result.isError, textOf(status)).toBeFalsy();
      expect(JSON.stringify(status.result)).not.toMatch(RIVAL_ONLY);
    }
    // The order form reads the customers and the products: all of them, and by a part of a name.
    for (const input of [{}, { customer: "Traders" }, { customer: "Only In Rival" }]) {
      const form = await mcpClient(ours.accessToken).callTool("open_order_form", input);
      expect(form.result.isError, textOf(form)).toBeFalsy();
    }
    // A sales report, every way it can go: started, asked for again while it is made, every step of its Workflow,
    // shown and listed, approved and published; and one of another year that nobody approves in time.
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      await reports.modifyAll(async (m) => {
        await m.forceEventTimeout({ name: "wait for an admin's approval" });
      });
      const reporter = mcpClient(ours.accessToken);
      // The year that expires: nobody approves it.
      const expiring = await reporter.callTool("start_sales_report", { year: 2025 });
      expect(expiring.result.isError, textOf(expiring)).toBeFalsy();
      for (const run of await reports.get()) await run.waitForStatus("complete");
    } finally {
      await reports.dispose();
    }
    const approvedReports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const reporter = mcpClient(ours.accessToken);
      const begun = await reporter.callTool("start_sales_report", { year: 2026 });
      expect(begun.result.isError, textOf(begun)).toBeFalsy();
      const reportId = dataOf<{ report: { report_id: string } }>(begun).report.report_id;
      const [run] = await approvedReports.get();
      await run?.waitForStepResult({ name: "save the report" });
      await reporter.callTool("start_sales_report", { year: 2026 });
      for (const input of [{ report_id: reportId }, {}]) {
        const shown = await reporter.callTool("get_report_status", input);
        expect(shown.result.isError, textOf(shown)).toBeFalsy();
        expect(JSON.stringify(shown.result)).not.toMatch(RIVAL_ONLY);
      }
      const approved = await reporter.callTool("approve_report", { report_id: reportId });
      expect(approved.result.isError, textOf(approved)).toBeFalsy();
      await run?.waitForStatus("complete");
    } finally {
      await approvedReports.dispose();
    }
    // A report of more than a year, as an MCP task (step 14): it asks to be confirmed, which counts its orders, is
    // confirmed with tasks/update, and is made; its task is followed with tasks/get all the way.
    const taskReports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const tasker = mcpClient(ours.accessToken, { tasks: true });
      const created = await tasker.ask<{ taskId: string }>("tools/call", { name: "generate_sales_report", arguments: { from_month: "2025-01", to_month: "2026-06" } });
      const [run] = await taskReports.get();
      const asking = await tasker.ask<{ status: string }>("tasks/get", { taskId: created.taskId });
      expect(asking.status).toBe("input_required");
      await tasker.ask("tasks/update", { taskId: created.taskId, inputResponses: { "confirm-period": { action: "accept", content: { confirm: true } } } });
      await run?.waitForStepResult({ name: "save the report" });
      const done = await tasker.ask<{ status: string }>("tasks/get", { taskId: created.taskId });
      expect(done.status).toBe("completed");
      expect(JSON.stringify(done)).not.toMatch(RIVAL_ONLY);
      // One that its asker cancels.
      const cancelled = await tasker.ask<{ taskId: string }>("tools/call", { name: "generate_sales_report", arguments: { from_month: "2021-01", to_month: "2022-06" } });
      await tasker.ask("tasks/cancel", { taskId: cancelled.taskId });
      // And one that waits for a colleague, who is then removed: remove_member cancels it.
      const colleague = await memberOf(ours, "Our Admin");
      await mcpClient(colleague.accessToken, { tasks: true }).ask("tools/call", { name: "generate_sales_report", arguments: { from_month: "2019-01", to_month: "2020-06" } });
      const email = (await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(colleague.userId).first<{ email: string }>())?.email;
      const removed = await mcpClient(ours.accessToken).callTool("remove_member", { email: String(email) });
      expect(dataOf<{ reportsCancelled: number }>(removed).reportsCancelled, textOf(removed)).toBe(1);
    } finally {
      await taskReports.dispose();
    }
    // The company's events (step 15): an order that takes its month to the monthly target, while the log forgets an
    // event older than a week; the events polled from now and from a cursor; a webhook subscription caught up from
    // that cursor; and the hand-out of the events to it, with their deliveries.
    await withFakeInternet(async (internet) => {
      const month = new Date().toISOString().slice(0, 7);
      const [sales] = await sql(
        "select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as total from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id where o.org_id = $1 and o.ordered_on >= $2::date and o.ordered_on < ($2::date + interval '1 month')",
        [ours.orgId, `${month}-01`],
      );
      const target = Math.floor(Number(sales?.total ?? 0)) + 1;
      const setTarget = await mcpClient(ours.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000, monthly_sales_target: target });
      expect(setTarget.result.isError, textOf(setTarget)).toBeFalsy();
      await eventFor(ours.orgId, "now() - interval '8 days'", { order_no: "SO-OLD", ordered_on: "2026-01-01", customer: "Old Customer", total: 1 });
      const watcher = mcpClient(ours.accessToken, { events: true });
      const before = await watcher.ask<{ cursor: string }>("events/poll", { name: "order.created", cursor: null });
      const recorded = await mcpClient(ours.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
      expect(recorded.result.isError, textOf(recorded)).toBeFalsy();
      const polled = await watcher.ask<{ events: unknown[] }>("events/poll", { name: "order.created", cursor: before.cursor, maxAgeMs: 3_600_000 });
      expect(polled.events.length).toBeGreaterThan(0);
      expect(JSON.stringify(polled)).not.toMatch(RIVAL_ONLY);
      await watcher.ask("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hookUrl("data-matrix"), secret: newSecret() }, cursor: before.cursor, maxAgeMs: 3_600_000 });
      await runEventQueue();
      expect(JSON.stringify(internet.events())).not.toMatch(RIVAL_ONLY);
    });
    // The company's plan (step 20): read by get_my_plan; an upgrade link opened in the admin's own browser, which
    // records a Checkout Session; and Stripe's events about it, which find the company by the two narrow lookups and
    // change its plan. The plan is put back to Free first, so that every run records a session again.
    await sql("delete from company_plans where org_id = $1", [ours.orgId]);
    const plan = await mcpClient(ours.accessToken).callTool("get_my_plan", {});
    expect(plan.result.isError, textOf(plan)).toBeFalsy();
    const stripe = fakeStripe();
    try {
      const link = new URL(await checkoutLink(ours, "pro"));
      expect((await ours.browser.fetch(`${link.pathname}${link.search}`)).status).toBe(303);
    } finally {
      stripe.restore();
    }
    const session = stripe.made[0]?.id ?? "";
    expect((await sendStripeEvent(checkoutCompleted(session))).status).toBe(200);
    expect((await sendStripeEvent(subscriptionEvent("updated", `sub_${session.slice(-12)}`, "active", env.STRIPE_PRICE_TEAM))).status).toBe(200);
    return [...sent.slice(start), ...auditSent.slice(auditStart)];
  }

  it("names the caller's company, as its first value, in every query on company data", async () => {
    const all = await everyStatement();
    // The two narrow lookups carry a Stripe id, never a company (step 20).
    const lookups = all.filter((statement) => NARROW_LOOKUPS.includes(statement.sql));
    expect(lookups.length).toBe(2);
    for (const { params } of lookups) {
      expect(params).toHaveLength(1);
      expect(String(params[0])).toMatch(/^(cs_test|sub)_[A-Za-z0-9]+$/);
    }
    const statements = all.filter((statement) => !CONTROL.includes(statement.sql) && !NARROW_LOOKUPS.includes(statement.sql));
    expect(statements.length).toBeGreaterThan(50);

    for (const { sql: text, params } of statements) {
      // The database's own description of the tables holds no company's data.
      if (CATALOG_QUERIES.includes(text)) {
        expect(params, text).toEqual([]);
        continue;
      }
      expect(params[0], text).toBe(ours.orgId);
      expect(text.includes("org_id = $1") || ADDS_FOR_THE_COMPANY.test(text) || TOUCHES_NO_TABLE(text), text).toBe(true);
    }
  });

  it("matches the company in every join, so a row can only meet rows of its own company", async () => {
    const texts = [...new Set((await everyStatement()).map((statement) => statement.sql))].filter((text) => !CATALOG_QUERIES.includes(text));
    let joins = 0;

    for (const text of texts) {
      for (const rule of joinRules(text)) {
        expect(rule, `a join in: ${text}`).toMatch(/\borg_id\b/);
        joins++;
      }
    }
    // The check above must have had something to look at.
    expect(joins).toBeGreaterThan(20);
  });

  it("was really checked for every query this project has", async () => {
    // The server remembers a company's route and its settings in KV. Forget
    // both, so that the queries behind them are sent again here.
    await env.TENANT_KV.delete(tenantKey(ours, "route"));
    await env.TENANT_KV.delete(tenantKey(ours, "settings"));
    const texts = new Set((await everyStatement()).map((statement) => statement.sql));
    const named = { ...ORDER_QUERIES, ...SCHEMA_QUERIES, ...SUMMARY_QUERIES, ...ROUTER_QUERIES, ...SETTINGS_QUERIES, ...POLICY_QUERIES, ...ORDER_FORM_QUERIES, ...PLAYBOOK_QUERIES, ...IMPORT_QUERIES, ...REPORT_QUERIES, ...EVENT_QUERIES, ...AUDIT_QUERIES, ...BILLING_QUERIES };

    for (const name of QUESTION_NAMES) expect(texts.has(QUESTIONS[name].sql), name).toBe(true);
    for (const [name, query] of Object.entries(named)) expect(texts.has(query), name).toBe(true);

    // And nobody added a query without adding it to the lists above: every
    // name that ends in _SQL in the server's code is one of them.
    const sources = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    const inTheCode = Object.values(sources).flatMap((text) => [...text.matchAll(/^(?:export )?const ([A-Z][A-Z_]*_SQL)\b/gm)].map((match) => match[1]));
    // STRIPE_LOOKUP_SQL holds the two narrow lookups of Stripe's webhook (step 20), checked above as sent.
    for (const lookup of NARROW_LOOKUPS) expect(texts.has(lookup), lookup).toBe(true);
    expect(inTheCode.sort()).toEqual([...Object.keys(named), "SET_COMPANY_SQL", "SET_FOR_SEARCH_SQL", "STRIPE_LOOKUP_SQL"].sort());
  });

  it("sets the company in one place only, for one transaction only, and sends every company as a value", async () => {
    for (const { sql: text } of await everyStatement()) {
      // A company written into the SQL text, instead of sent beside it, could change the command.
      expect(text, text).not.toContain(ours.orgId);
      if (text.includes("set_config")) expect([CONTROL[4], CONTROL[5]]).toContain(text);
      expect(text, text).not.toMatch(/\bset\s+(session|role|local)\b|reset\s+role|security\s+definer/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. The code itself
// ---------------------------------------------------------------------------

describe("the server's own code", () => {
  // The text of every file in src/ and in any folder inside it, read as it is on disk.
  const sources = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
  const others = (...names: string[]) => Object.entries(sources).filter(([path]) => !names.some((name) => path.endsWith(`/${name}`)));

  it("has sources to read", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(15);
    expect(Object.keys(sources).some((path) => path.endsWith("/for-tenant.ts"))).toBe(true);
  });

  it("opens a database connection in one file only, so no query can run outside forTenant", () => {
    for (const [path, text] of others("for-tenant.ts", "connection.ts")) {
      // Any way of naming the module counts: import ... from, import("..."), require("..."),
      // with either kind of quote, from this folder or from one inside it.
      expect(text, path).not.toMatch(/["'](?:\.{1,2}\/)+(?:[\w-]+\/)*connection(?:\.ts|\.js)?["']/);
      expect(text, path).not.toMatch(/["']pg(?:\/[^"']*)?["']/);
      expect(text, path).not.toMatch(/["']@neondatabase\/serverless["']|["']postgres["']/);
      // The names of the databases are a list in tenant.ts. Their addresses are read in connection.ts only.
      expect(text, path).not.toMatch(/env\.HYPERDRIVE|connectionString/);
    }
  });

  it("sets the company in one file only, and never for the whole connection", () => {
    for (const [path, text] of others("for-tenant.ts")) {
      expect(text.replace(/^\s*\/\/.*$/gm, ""), path).not.toContain("set_config");
    }
    const code = (sources["../src/for-tenant.ts"] ?? "").replace(/^\s*\/\/.*$/gm, "");
    const settings = code.match(/set_config\([^)]*\)/g) ?? [];
    // The third is for a search by meaning only. It names no company and takes no value from anybody.
    expect(settings).toEqual(["set_config('app.tenant_id', $1, true)", "set_config('statement_timeout', $2, true)", "set_config('hnsw.iterative_scan', 'strict_order', true)"]);
  });

  it("gives forTenant the caller, and nothing a tool was sent", () => {
    let calls = 0;
    for (const [path, text] of Object.entries(sources)) {
      // forTenantOneByOne (background work, one connection for many rows) is held to the same rule.
      for (const call of text.match(/forTenant(?:OneByOne)?\(\s*[^,)]+[,)]/g) ?? []) {
        expect(call.replace(/\s/g, ""), path).toMatch(/^forTenant(OneByOne)?\(tenant,$/);
        calls++;
      }
    }
    expect(calls).toBeGreaterThan(20);
  });
});
