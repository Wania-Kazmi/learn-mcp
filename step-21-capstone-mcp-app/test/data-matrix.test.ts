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

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ALERT_QUERIES } from "../src/alerts";
import { AUDIT_QUERIES } from "../src/audit";
import { BILLING_QUERIES } from "../src/billing";
import { checkoutLink } from "../src/billing-links";
import { CATALOGUE_QUERIES } from "../src/catalogue";
import { DASHBOARD_QUERIES } from "../src/dashboard";
import { DELIVERY_QUERIES } from "../src/deliveries";
import { forTenant } from "../src/for-tenant";
import { MOVEMENT_QUERIES } from "../src/movements";
import { PLAYBOOK_QUERIES } from "../src/playbook";
import { PURCHASE_ORDER_QUERIES } from "../src/purchase-orders";
import { SETTINGS_QUERIES } from "../src/settings";
import { STOCK_QUERIES } from "../src/stock";
import { SUPPLIER_QUERIES } from "../src/suppliers";
import type { TenantContext } from "../src/tenant";
import { RIVAL_ONLY, RIVAL_OWN, RIVAL_VALUE, SAMPLE_VALUE, type User, twoCompanies } from "./companies";
import { emails, emailsSettled, giveAddress, resetEmails } from "./emails";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { DISTRIBUTOR } from "./sample";
import { asOwnerAlone, asServer, auditSent, checkRoles, sent, sql, sqlAsServer, tenantFor, withoutRowLevelSecurity } from "./sales-db";
import { checkoutCompleted, fakeStripe, sendStripeEvent, subscriptionEvent } from "./stripe-fake";

/** The eight tables of the stockroom. */
const STOCK_TABLES = ["categories", "suppliers", "products", "purchase_orders", "purchase_order_lines", "stock_movements", "stock_movement_lines", "stock_alerts"] as const;
/** And the two that hold one row for each company. */
const TABLES = [...STOCK_TABLES, "company_settings", "company_playbooks"] as const;

let ours: User;
let rival: User;

const tenantOf = (user: User): TenantContext => tenantFor(user.orgId, { userId: user.userId, role: "admin" });

/** How many rows a company really has in a table, counted by the owner, who sees everything. */
async function rowsOf(orgId: string, table: string): Promise<number> {
  return Number((await sql(`select count(*)::int as n from ${table} where org_id = $1`, [orgId]))[0]?.n);
}

beforeAll(async () => {
  // Fixed at 15 November 2026: the sample's history ends that day, and the rival's own order of 20 October is in "this_year".
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  ({ ours, rival } = await twoCompanies());

  // Each company has settings of its own, and they differ. By the rival's
  // limit every order waits for a manager, and by ours a small one is
  // approved at once. So a query that read the wrong company's row would
  // give a different answer.
  const settings = await mcpClient(rival.accessToken).callTool("update_company_settings", { currency: "USD", approval_threshold: 1 });
  expect(settings.result.isError, textOf(settings)).toBeFalsy();

  // And a playbook of its own. Every line of the rival's is marked, so one
  // of them in an answer of ours shows at once. Ours keeps the sample's.
  const playbook = await mcpClient(rival.accessToken).callTool("update_company_playbook", {
    reorder_rules: ["Order rice on Mondays only (rival)"],
    stock_terms: ["A bag is one sealed sack (rival)"],
    sign_off_steps: ["The owner signs every order (rival)"],
    // The sample's playbook, at its first version.
    expected_version: 1,
  });
  expect(playbook.result.isError, textOf(playbook)).toBeFalsy();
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
    for (const orgId of [ours.orgId, rival.orgId]) {
      for (const table of TABLES) {
        const real = await rowsOf(orgId, table);
        const seen = await sqlAsServer(orgId, `select count(*)::int as all_rows, count(*) filter (where org_id = $1)::int as own_rows from ${table}`, [orgId]);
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
  // Each statement writes one row for the company in $1. Supplier, product, order and movement 9001 are the
  // rival's own, so these rows would be valid there.
  const ADD_A_ROW: Record<(typeof STOCK_TABLES)[number], string> = {
    categories: "insert into categories (org_id, category_id, name) values ($1, 777, 'Planted')",
    suppliers: "insert into suppliers (org_id, supplier_id, name, lead_time_days, updated_by) values ($1, 777, 'Planted', 1, 'planted')",
    products:
      "insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, updated_by) values ($1, 777, 'PLANTED', 'Planted', 1, 9001, 'box', 1, 1, 1, 'planted')",
    purchase_orders: "insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, requested_by) values ($1, 7777, 9001, '2026-11-01', 'planted')",
    purchase_order_lines: "insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost) values ($1, 9001, 1, 1, 1)",
    stock_movements: "insert into stock_movements (org_id, movement_id, kind, moved_on, created_by) values ($1, 7777, 'goods_out', '2026-11-01', 'planted')",
    stock_movement_lines: "insert into stock_movement_lines (org_id, movement_id, product_id, quantity) values ($1, 9001, 1, 1)",
    // An alert on the rival's own delivery line (movement 9001, product 9001).
    stock_alerts: "insert into stock_alerts (org_id, alert_no, movement_id, product_id, on_hand, reorder_level) values ($1, 7777, 9001, 9001, 1, 1)",
  };

  it("refuses a row for another company in every table, by the policy itself", async () => {
    // The server may add rows to each of these tables. So it is WITH CHECK, and nothing else, that stops a row
    // for another company.
    for (const table of STOCK_TABLES) {
      const before = await rowsOf(rival.orgId, table);
      await expect(sqlAsServer(ours.orgId, ADD_A_ROW[table], [rival.orgId]), table).rejects.toThrow(`new row violates row-level security policy for table "${table}"`);
      expect(await rowsOf(rival.orgId, table), table).toBe(before);
    }
  });

  it("refuses a row when no company is set, even for a company that exists", async () => {
    for (const table of STOCK_TABLES) await expect(sqlAsServer(null, ADD_A_ROW[table], [rival.orgId]), table).rejects.toThrow(/row-level security policy/);
  });

  it("lets it add each of those rows for its own company, so the refusals above are not just locked tables", async () => {
    for (const table of STOCK_TABLES) {
      const added = await sqlAsServer(rival.orgId, `${ADD_A_ROW[table]} returning org_id`, [rival.orgId]);
      expect(added, table).toEqual([{ org_id: rival.orgId }]);
    }
    // sqlAsServer undoes its transaction, so nothing stays.
    expect(await sql("select 1 from purchase_orders where po_number = 7777")).toEqual([]);
    expect(await sql("select 1 from products where sku = 'PLANTED'")).toEqual([]);
  });

  it("cannot remove any row, not even its own company's, and cannot change what is only ever added", async () => {
    for (const table of TABLES) {
      for (const orgId of [ours.orgId, rival.orgId]) {
        await expect(sqlAsServer(ours.orgId, `delete from ${table} where org_id = $1`, [orgId]), table).rejects.toThrow(/permission denied/);
      }
    }
    // Movements, their lines, an order's lines and categories are only ever added: no column of them may be changed.
    for (const table of ["stock_movements", "stock_movement_lines", "purchase_order_lines", "categories"]) {
      await expect(sqlAsServer(ours.orgId, `update ${table} set org_id = org_id where org_id = $1`, [ours.orgId]), table).rejects.toThrow(/permission denied/);
    }
    // Of an order, the server may write who approved or cancelled it, and nothing else: not its supplier, its day or its number.
    for (const column of ["org_id", "po_number", "supplier_id", "ordered_on", "note", "requested_by", "submission_key"]) {
      await expect(sqlAsServer(ours.orgId, `update purchase_orders set ${column} = ${column} where org_id = $1`, [ours.orgId]), column).rejects.toThrow(/permission denied/);
    }
    // Of an alert, the server may write what became of its email, and nothing else: not its product, its figures or its time.
    for (const column of ["org_id", "alert_no", "movement_id", "product_id", "on_hand", "reorder_level", "happened_at"]) {
      await expect(sqlAsServer(ours.orgId, `update stock_alerts set ${column} = ${column} where org_id = $1`, [ours.orgId]), column).rejects.toThrow(/permission denied/);
    }
    // What it may write, it writes for its own company only: the rival's alerts are not there to change.
    expect(await sqlAsServer(ours.orgId, "update stock_alerts set email = 'failed', email_note = 'planted', emailed_at = now() where org_id = $1 returning 1 as changed", [rival.orgId])).toEqual([]);
  });

  it("can change a supplier or a product of its own company only, and cannot hand one to another company", async () => {
    for (const table of ["suppliers", "products"]) {
      // The rival's rows are not there to change: the statement finds none of them.
      expect(await sqlAsServer(ours.orgId, `update ${table} set name = name || ' (changed)' where org_id = $1 returning 1 as changed`, [rival.orgId]), table).toEqual([]);
      // With no filter at all, it changes its own rows and no others.
      expect(await sqlAsServer(ours.orgId, `update ${table} set name = name || ' (changed)' returning 1 as changed`), table).toHaveLength(await rowsOf(ours.orgId, table));
      // And a row of its own cannot be handed to the rival: the policy checks the row as it would be afterwards.
      await expect(sqlAsServer(ours.orgId, `update ${table} set org_id = $2 where org_id = $1`, [ours.orgId, rival.orgId]), table).rejects.toThrow(/row-level security policy/);
    }
    // sqlAsServer undoes its transaction, so nothing stays.
    expect(await sql("select count(*)::int as n from suppliers where name like '% (changed)'")).toEqual([{ n: 0 }]);
  });

  it("refuses a row of its own that points at another company's supplier, product, order or movement", async () => {
    // Postgres checks a foreign key against every company's rows, whatever the
    // policies say. The company is in every key, so the rival's supplier 9001
    // is simply not there for us to point at.
    const attempts = [
      ADD_A_ROW.purchase_orders,
      ADD_A_ROW.products,
      ADD_A_ROW.purchase_order_lines,
      "insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost) values ($1, 1001, 9001, 1, 1)",
      ADD_A_ROW.stock_movement_lines,
      "insert into stock_movement_lines (org_id, movement_id, product_id, quantity) values ($1, 1, 9001, 1)",
      // An alert of ours on the rival's movement line.
      ADD_A_ROW.stock_alerts,
      "insert into stock_movements (org_id, movement_id, kind, moved_on, po_number, delivery_note, created_by) values ($1, 7777, 'delivery', '2026-11-01', 9001, 'PLANTED', 'planted')",
    ];
    for (const attempt of attempts) await expect(sqlAsServer(ours.orgId, attempt, [ours.orgId]), attempt).rejects.toThrow(/foreign key constraint/);
  });

  it("cannot empty a table, change a table or make one", async () => {
    for (const attempt of [
      "truncate stock_movement_lines",
      "truncate purchase_orders cascade",
      "drop table suppliers cascade",
      "alter table purchase_orders disable row level security",
      "alter table purchase_orders no force row level security",
      "drop policy purchase_orders_own_company on purchase_orders",
      "create policy let_me_in on purchase_orders for select using (true)",
      "create table public.loot (stolen text)",
      "alter role stockroom_server bypassrls",
    ]) {
      await expect(sqlAsServer(ours.orgId, attempt), attempt).rejects.toThrow(/permission denied|must be owner/);
    }
  });

  it("cannot read the list of migrations, which is the owner's", async () => {
    await expect(sqlAsServer(ours.orgId, "select * from schema_migrations")).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// 2. One shared connection
// ---------------------------------------------------------------------------

describe("one connection, lent to one company after another", () => {
  it("serves two companies in turn 200 times, and sees nothing in between", async () => {
    // The test database has a single connection, which every call borrows.
    const expected = { [ours.orgId]: await rowsOf(ours.orgId, "purchase_orders"), [rival.orgId]: await rowsOf(rival.orgId, "purchase_orders") };
    expect(expected[ours.orgId]).not.toBe(expected[rival.orgId]);

    for (let turn = 0; turn < 200; turn++) {
      const tenant = tenantOf(turn % 2 === 0 ? ours : rival);
      // No filter in the query: only the company set for the transaction decides.
      const inside = await forTenant(tenant, (db) => db("select count(*)::int as n from purchase_orders"));
      expect(inside.rows, `turn ${turn}`).toEqual([{ n: expected[tenant.orgId] }]);
      // Between two calls, whoever holds the connection and sets nothing sees nothing.
      const between = await asServer((run) => run("select count(*)::int as n from purchase_orders"));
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
        // A movement is only ever added. A right to change one is a way to rewrite the stock.
        "grant update (quantity) on stock_movement_lines to stockroom_server",
        "revoke update (quantity) on stock_movement_lines from stockroom_server",
        /stockroom_server may [^.]*UPDATE[^.]* on public\.stock_movement_lines/,
      ],
      [
        // Of an order the server writes who approved or cancelled it, and nothing else. One more column is a way
        // to send an approved order to another supplier.
        "grant update (supplier_id) on purchase_orders to stockroom_server",
        "revoke update (supplier_id) on purchase_orders from stockroom_server",
        /stockroom_server may change these columns of public\.purchase_orders: [a-z_, ]*supplier_id/,
      ],
      [
        // Of an alert the server writes what became of its email, and nothing else. One more column is a way to
        // rewrite what the stock was when it happened.
        "grant update (on_hand) on stock_alerts to stockroom_server",
        "revoke update (on_hand) on stock_alerts from stockroom_server",
        /stockroom_server may change these columns of public\.stock_alerts: [a-z_, ]*on_hand/,
      ],
      [
        "grant delete on suppliers to stockroom_server",
        "revoke delete on suppliers from stockroom_server",
        /stockroom_server may [^.]*DELETE[^.]* on public\.suppliers/,
      ],
      [
        // No table of this server needs a sequence: each company numbers its own rows.
        "create sequence a_door_sequence",
        "drop sequence a_door_sequence",
        /may use the sequence public\.a_door_sequence/,
      ],
      [
        // Unique, but not within a company: its first column is not org_id.
        "create unique index a_key_across_companies on purchase_order_lines (po_number, product_id, org_id)",
        "drop index a_key_across_companies",
        /unique index a_key_across_companies on public\.purchase_order_lines does not start with org_id/,
      ],
    ];
    // The right to create temporary tables comes from the database, so the
    // database's name is written into the statement, as the first migration does.
    const temporary = (verb: string, word: string) =>
      `do $$ begin execute format('${verb} temporary on database %I ${word} stockroom_server', current_database()); end $$`;
    doors.push([temporary("grant", "to"), temporary("revoke", "from"), /stockroom_server may create temporary tables/]);

    await asOwnerAlone(async (run, check) => {
      for (const [open, close, found] of doors) {
        await run(open);
        // The sequence is a door only once the server's user may use it.
        if (open.startsWith("create sequence")) await run("grant usage on sequence a_door_sequence to stockroom_server");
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
    expect(companyTables).toEqual(
      [
        ...TABLES,
        "audit_log",
        // What each company pays for.
        "checkout_sessions",
        "company_plans",
        "stripe_events",
      ]
        .map((table) => `public.${table}`)
        .sort(),
    );
  });

  it("knows who can skip row-level security, and the server's user is not one of them", async () => {
    const { canSkipRowLevelSecurity } = await checkRoles();
    // The owner can, as on Neon. That is why the server never connects as the owner.
    expect(canSkipRowLevelSecurity).toContain("test_owner");
    expect(canSkipRowLevelSecurity).not.toContain("stockroom_server");
  });

  it("does not let even the owner empty a table", async () => {
    for (const table of [...TABLES, "audit_log"]) {
      await expect(sql(`truncate ${table} cascade`), table).rejects.toThrow(/permission denied/);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Through the server
// ---------------------------------------------------------------------------

/** Every tool that reads, with every kind of argument, including ones that ask for what only the rival has. */
function everyCall(): [tool: string, args: Record<string, unknown>][] {
  const times = [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }];
  return [
    ["list_stock", { limit: 50 }],
    ["list_stock", { only_low: true, limit: 50 }],
    ["list_stock", { search: "Secret", include_inactive: true, limit: 50 }],
    ["list_stock", { supplier: "Only In Rival", limit: 50 }],
    ["list_stock", { category: "Staples", limit: 50 }],
    // One product both companies have, by its code, in capitals and without.
    ["get_product", { product: "RICE-BAS-5" }],
    ["get_product", { product: "sugar-5" }],
    ...times.map((time): [string, Record<string, unknown>] => ["list_stock_movements", { limit: 50, ...time }]),
    ["list_stock_movements", { product: "DET-3", limit: 50 }],
    // The low-stock alerts: the usual week, and as far back as the tool looks.
    ["list_stock_alerts", {}],
    ["list_stock_alerts", { days: 90, limit: 50 }],
    // The day of the rival's own delivery.
    ["list_stock_movements", { kind: "delivery", from_date: "2026-10-21", to_date: "2026-10-21", limit: 50 }],
    ["list_suppliers", {}],
    ["list_suppliers", { search: "Only In Rival", include_inactive: true }],
    ...times.map((time): [string, Record<string, unknown>] => ["list_purchase_orders", { limit: 50, ...time }]),
    ["list_purchase_orders", { supplier: "Only In Rival", limit: 50 }],
    ["list_purchase_orders", { status: "open", limit: 50 }],
    // One order by its number: a number both companies have, and one only the rival has.
    ["get_purchase_order", { po_number: "PO-1001" }],
    ["get_purchase_order", { po_number: "PO-9001" }],
    ["open_reorder_form", {}],
    ["open_reorder_form", { supplier: "Only In Rival" }],
    ["view_po_draft", {}],
    // Every view of the dashboard.
    ["show_dashboard", { panels: [{ show: "stock_totals" }, { show: "low_stock" }, { show: "open_orders" }, { show: "slow_stock" }] }],
    ["show_dashboard", { panels: [{ show: "stock_by_category" }, { show: "movements_by_month", as: "table" }] }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_company_playbook", {}],
    ["get_my_plan", {}],
    // The company's audit log: every action, and one.
    ["list_audit_log", { limit: 50 }],
    ["list_audit_log", { action: "create_purchase_order", limit: 50 }],
  ];
}

/** The calls whose answers change with every call, this file's own included: who called what, and the units used. */
const CHANGES_WITH_EVERY_CALL = ["list_audit_log", "get_my_plan"];

/** Makes every call as one user, and checks that each one worked. */
async function callEverything(user: User): Promise<ToolReply[]> {
  const client = mcpClient(user.accessToken);
  const replies: ToolReply[] = [];
  for (const [tool, args] of everyCall()) {
    const reply = await client.callTool(tool, args);
    expect(reply.result.isError, `${tool} ${JSON.stringify(args)}: ${textOf(reply)}`).toBeFalsy();
    replies.push(reply);
  }
  return replies;
}

/**
 * Every way create_purchase_order can go: an order that is recorded, a
 * supplier and products that are not found, a product of another supplier,
 * and a product that is named twice.
 */
async function everyWayToRecord(user: User): Promise<ToolReply[]> {
  const client = mcpClient(user.accessToken);
  const bag = { product: "DET-3", quantity: 1 };
  const clifton = "Clifton Household Supplies";
  return [
    await client.callTool("create_purchase_order", { supplier: clifton, lines: [bag, { product: "Dish Soap 1L", quantity: 2 }], note: "A note for the matrix" }),
    await client.callTool("create_purchase_order", { supplier: "Clifton", lines: [bag] }),
    await client.callTool("create_purchase_order", { supplier: clifton, lines: [bag, { product: "Soap", quantity: 1 }] }),
    await client.callTool("create_purchase_order", { supplier: clifton, lines: [bag, { product: "det-3", quantity: 1 }] }),
    await client.callTool("create_purchase_order", { supplier: clifton, lines: [bag, { product: "RICE-BAS-5", quantity: 1 }] }),
  ];
}

/** Asks for something only the rival has, and for something nobody has, and returns both replies. */
async function notFoundPairs(user: User): Promise<[forRivals: string, forNobodys: string][]> {
  const client = mcpClient(user.accessToken);
  const order = async (supplier: string, product: string, typed: string) =>
    textOf(await client.callTool("create_purchase_order", { supplier, lines: [{ product, quantity: 1 }] })).replaceAll(typed, "(typed)");
  const one = async (tool: string, args: Record<string, unknown>, typed: string) => textOf(await client.callTool(tool, args)).replaceAll(typed, "(typed)");
  const clifton = "Clifton Household Supplies";
  return [
    [await order(RIVAL_OWN.supplier, "DET-3", RIVAL_OWN.supplier), await order("Only In Nobodys Traders", "DET-3", "Only In Nobodys Traders")],
    [await order(clifton, RIVAL_OWN.sku, RIVAL_OWN.sku), await order(clifton, "NOBODY-SECRET", "NOBODY-SECRET")],
    [await order(clifton, RIVAL_OWN.product, RIVAL_OWN.product), await order(clifton, "Hidden Product", "Hidden Product")],
    [await one("get_product", { product: RIVAL_OWN.sku }, RIVAL_OWN.sku), await one("get_product", { product: "NOBODY-SECRET" }, "NOBODY-SECRET")],
    [await one("record_stock_movement", { kind: "goods_out", lines: [{ product: RIVAL_OWN.sku, units: 1 }] }, RIVAL_OWN.sku), await one("record_stock_movement", { kind: "goods_out", lines: [{ product: "NOBODY-SECRET", units: 1 }] }, "NOBODY-SECRET")],
    [await one("receive_delivery", { po_number: "PO-9001", delivery_note: "DN-MATRIX" }, "PO-9001"), await one("receive_delivery", { po_number: "PO-8001", delivery_note: "DN-MATRIX" }, "PO-8001")],
    [await one("approve_purchase_order", { po_number: "PO-9001" }, "PO-9001"), await one("approve_purchase_order", { po_number: "PO-8001" }, "PO-8001")],
    [await one("cancel_purchase_order", { po_number: "PO-9001", reason: "A reason" }, "PO-9001"), await one("cancel_purchase_order", { po_number: "PO-8001", reason: "A reason" }, "PO-8001")],
  ];
}

/** Which of the replies to everyCall hold something of the rival's, and what: the call, and the words that were found. */
function rivalsIn(replies: ToolReply[]): string[] {
  const calls = everyCall();
  return replies.flatMap((reply, index) => {
    const [tool, args] = calls[index] ?? ["", {}];
    // An answer may repeat the order number it was asked for ("your company has no purchase order PO-9001").
    // That is the caller's own word coming back, so it is taken out before the answer is searched.
    const asked = typeof args.po_number === "string" ? args.po_number : null;
    const text = asked ? JSON.stringify(reply.result).replaceAll(asked, "(the number asked for)") : JSON.stringify(reply.result);
    const found = RIVAL_ONLY.exec(text);
    return found ? [`${tool} ${JSON.stringify(args)} holds "${found[0]}"`] : [];
  });
}

/** What a company's stock is worth, by the tool that adds everything up. */
async function stockValueSeenBy(user: User): Promise<number> {
  const reply = await mcpClient(user.accessToken).callTool("list_stock", {});
  return dataOf<{ matching: { value: number } }>(reply).matching.value;
}

/** Follows the cursor through every page, and returns every order number. */
async function everyOrderNumber(user: User, search: Record<string, unknown> = {}): Promise<string[]> {
  const client = mcpClient(user.accessToken);
  const numbers: string[] = [];
  let cursor: string | null = null;
  do {
    const reply = await client.callTool("list_purchase_orders", cursor ? { cursor, limit: 50 } : { ...search, limit: 20 });
    const page = dataOf<{ orders: { po_number: string }[]; nextCursor: string | null }>(reply);
    numbers.push(...page.orders.map((order) => order.po_number));
    cursor = page.nextCursor;
  } while (cursor);
  return numbers;
}

describe("every tool, with one company's token", () => {
  it("returns nothing of the rival's, whatever is asked", async () => {
    expect(rivalsIn(await callEverything(ours))).toEqual([]);
    // The order only the rival has is no order of ours, and the answer holds nothing but the number we asked for.
    const theirs = await mcpClient(ours.accessToken).callTool("get_purchase_order", { po_number: "PO-9001" });
    expect(dataOf<{ order: unknown }>(theirs).order).toBeNull();
    expect(dataOf<{ order: { supplier: string } }>(await mcpClient(rival.accessToken).callTool("get_purchase_order", { po_number: "PO-9001" })).order.supplier).toBe(RIVAL_OWN.supplier);
  });

  it("really holds the rival's data, so the check above could have failed", async () => {
    const seen = (await callEverything(rival)).map((reply) => JSON.stringify(reply.result)).join("\n");
    for (const marker of [RIVAL_OWN.supplier, RIVAL_OWN.city, "PO-9001", RIVAL_OWN.sku, RIVAL_OWN.product, RIVAL_OWN.note, "(rival)"]) {
      expect(seen, marker).toContain(marker);
    }
  });

  it("adds up only its own stock", async () => {
    expect(await stockValueSeenBy(ours)).toBe(SAMPLE_VALUE);
    expect(await stockValueSeenBy(rival)).toBe(RIVAL_VALUE);
  });

  it("pages through every one of its own orders and never meets the rival's", async () => {
    const numbers = await everyOrderNumber(ours);
    expect(numbers).toHaveLength(DISTRIBUTOR.orders.all);
    expect(new Set(numbers).size).toBe(DISTRIBUTOR.orders.all);
    expect(numbers).not.toContain("PO-9001");
    expect(await everyOrderNumber(rival)).toContain("PO-9001");
  });

  it("finds no order and no product by searching for the rival's supplier or product", async () => {
    expect(await everyOrderNumber(ours, { supplier: "Only In Rival" })).toEqual([]);
    expect(await everyOrderNumber(rival, { supplier: "Only In Rival" })).toEqual(["PO-9001"]);
    const found = async (user: User) => dataOf<{ products: unknown[] }>(await mcpClient(user.accessToken).callTool("list_stock", { search: "Secret" })).products;
    expect(await found(ours)).toEqual([]);
    expect(await found(rival)).toHaveLength(1);
  });

  it("says 'not found' in the same words for what only the rival has and for what exists nowhere", async () => {
    const before = [await rowsOf(ours.orgId, "purchase_orders"), await rowsOf(ours.orgId, "stock_movements")];
    for (const [forRivals, forNobodys] of await notFoundPairs(ours)) {
      expect(forRivals).toMatch(/\bNo |\bno /);
      // The two replies are the same, apart from the name that was typed. A
      // single different word would tell us that the rival has such a thing.
      expect(forRivals).toBe(forNobodys);
      expect(forRivals).not.toMatch(RIVAL_ONLY);
    }
    expect([await rowsOf(ours.orgId, "purchase_orders"), await rowsOf(ours.orgId, "stock_movements")]).toEqual(before);
  });

  it("answers each company with its own figures when 100 pairs of calls arrive at once", async () => {
    const calls = Array.from({ length: 100 }, () => [stockValueSeenBy(ours), stockValueSeenBy(rival)]).flat();
    const answers = await Promise.all(calls);
    for (let pair = 0; pair < 100; pair++) {
      expect(answers[pair * 2], `pair ${pair}, ours`).toBe(SAMPLE_VALUE);
      expect(answers[pair * 2 + 1], `pair ${pair}, rival`).toBe(RIVAL_VALUE);
    }
  }, 120_000);
});

describe("the queries on their own, with row-level security out of the way", () => {
  // Here the server connects as the owner, who skips row-level security. If a
  // query forgot its company, the rival's rows would now come through.

  it("still returns nothing of the rival's from any tool", async () => {
    await withoutRowLevelSecurity(async () => {
      expect(rivalsIn(await callEverything(ours))).toEqual([]);
    });
  });

  it("gives exactly the same answers as with row-level security on, figure for figure", async () => {
    // A join that forgot the company would pair our rows with the rival's
    // rows of the same number. No marker of the rival's might show, but a
    // count or a sum would change. So every reply is compared in full.
    const guarded = await callEverything(ours);
    const unguarded = await withoutRowLevelSecurity(() => callEverything(ours));
    const calls = everyCall();

    expect(unguarded).toHaveLength(guarded.length);
    for (const [index, reply] of unguarded.entries()) {
      const [tool, args] = calls[index] ?? [];
      if (tool === "list_audit_log") {
        // The audit log grows with every call, this test's own included, so its two answers differ. What must
        // not change is whose rows it shows: only this company's people, never the rival's.
        const people = new Set(dataOf<{ entries: { user_id: string }[] }>(reply).entries.map((entry) => entry.user_id));
        expect([...people], `${tool} ${JSON.stringify(args)}`).toEqual([ours.userId]);
        continue;
      }
      if (CHANGES_WITH_EVERY_CALL.includes(tool ?? "")) continue;
      expect(reply.result, `${tool} ${JSON.stringify(args)}`).toEqual(guarded[index]?.result);
    }
  });

  it("still adds up only its own stock, and pages through only its own orders", async () => {
    await withoutRowLevelSecurity(async () => {
      expect(await stockValueSeenBy(ours)).toBe(SAMPLE_VALUE);
      expect(await everyOrderNumber(ours)).toHaveLength(DISTRIBUTOR.orders.all);
      expect(await everyOrderNumber(ours, { supplier: "Only In Rival" })).toEqual([]);
    });
  });

  it("still cannot order, move or receive what only the rival has, and still says so in the same words", async () => {
    const before = [await rowsOf(ours.orgId, "purchase_orders"), await rowsOf(ours.orgId, "stock_movements"), await rowsOf(rival.orgId, "purchase_orders"), await rowsOf(rival.orgId, "stock_movements")];
    await withoutRowLevelSecurity(async () => {
      for (const [forRivals, forNobodys] of await notFoundPairs(ours)) {
        expect(forRivals).toMatch(/\bNo |\bno /);
        expect(forRivals).toBe(forNobodys);
      }
    });
    expect([await rowsOf(ours.orgId, "purchase_orders"), await rowsOf(ours.orgId, "stock_movements"), await rowsOf(rival.orgId, "purchase_orders"), await rowsOf(rival.orgId, "stock_movements")]).toEqual(before);
  });

  it("still measures a new order against its own company's limit, at its own product's cost, and records each line once", async () => {
    type Recorded = { order: { po_number: string; worth: number; status: string; lines: unknown[]; approval: { kind: string; limit: number | null } | null } };
    // The rival's product of the same number costs ten times as much, from here to the end of this test.
    await sql("update products set unit_cost = unit_cost * 10 where org_id = $1 and sku = 'DET-3'", [rival.orgId]);
    try {
      const { order } = await withoutRowLevelSecurity(async () =>
        dataOf<Recorded>(await mcpClient(ours.accessToken).callTool("create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 10 }] })),
      );
      // By the rival's limit of 1 this order would wait for a manager, and at the rival's cost it would be worth 115,000.
      // By ours it is worth 11,500, under our limit of 100,000, and approved at once.
      expect(order).toMatchObject({ worth: 11_500, status: "ordered", approval: { kind: "under_limit", limit: 100_000 } });
      // A join that met both companies' rows would return the line twice.
      expect(order.lines).toHaveLength(1);
      const number = Number(order.po_number.replace("PO-", ""));
      expect(await sql("select quantity::float8 as quantity, unit_cost::float8 as unit_cost from purchase_order_lines where org_id = $1 and po_number = $2", [ours.orgId, number])).toEqual([{ quantity: 10, unit_cost: 1150 }]);
      // And the rival got no order from it.
      expect(await sql("select count(*)::int as n from purchase_orders where org_id = $1 and po_number = $2", [rival.orgId, number])).toEqual([{ n: 0 }]);
    } finally {
      await sql("update products set unit_cost = unit_cost / 10 where org_id = $1 and sku = 'DET-3'", [rival.orgId]);
    }
  });

  it("still makes the rival's order wait by the rival's own limit, though it is far under ours", async () => {
    // The rival's limit is 1 and ours is 100,000. A statement that met another company's settings row would find a
    // limit this order is under, and approve it. Row-level security hides that mistake, which is why it is looked
    // for here, with row-level security out of the way.
    const reply = await withoutRowLevelSecurity(() => mcpClient(rival.accessToken).callTool("create_purchase_order", { supplier: "Clifton Household Supplies (rival)", lines: [{ product: "DET-3", quantity: 1 }] }));
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const { order } = dataOf<{ order: { po_number: string; status: string; approval: unknown; worth: number } }>(reply);
    try {
      expect(order.worth).toBeLessThan(100_000);
      expect(order).toMatchObject({ status: "waiting", approval: null });
    } finally {
      // The rival's company goes back to what the other tests of this file expect of it.
      const number = Number(order.po_number.replace("PO-", ""));
      await sql("delete from purchase_order_lines where org_id = $1 and po_number = $2", [rival.orgId, number]);
      await sql("delete from purchase_orders where org_id = $1 and po_number = $2", [rival.orgId, number]);
    }
  });
});

describe("the day's orders that count together, with row-level security out of the way", () => {
  it("still counts a person's orders together inside their own company only", async () => {
    // Planted in the rival's company: an order under OUR person's id, to the supplier of the same number, recorded
    // now and worth far more than our limit. Row-level security would hide it. Without it, a count that forgot the
    // company would add it to our person's day: their first order would wait, and their second would be said to
    // have been counted with five million.
    const [supplier] = await sql("select supplier_id from suppliers where org_id = $1 and name = 'Khyber Spice House'", [ours.orgId]);
    const [product] = await sql("select product_id from products where org_id = $1 and sku = 'TURM-400'", [ours.orgId]);
    await sql("insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, requested_by) values ($1, 8888, $2, current_date, $3)", [rival.orgId, supplier?.supplier_id, ours.userId]);
    await sql("insert into purchase_order_lines (org_id, po_number, product_id, quantity, unit_cost) values ($1, 8888, $2, 1000, 5000)", [rival.orgId, product?.product_id]);
    try {
      type Recorded = { order: { worth: number; status: string } };
      const turmeric = () => mcpClient(ours.accessToken).callTool("create_purchase_order", { supplier: "Khyber Spice House", lines: [{ product: "TURM-400", quantity: 150 }] });
      const [first, second] = await withoutRowLevelSecurity(async () => [await turmeric(), await turmeric()]);

      // 150 packs are worth 53,250, under our limit of 100,000: the first goes through. The second takes OUR day to
      // 106,500 and waits, and its answer names our one other order and what it is worth, nothing of the rival's.
      expect(dataOf<Recorded>(first as ToolReply).order).toMatchObject({ worth: 53_250, status: "ordered" });
      expect(dataOf<Recorded>(second as ToolReply).order).toMatchObject({ worth: 53_250, status: "waiting" });
      expect(textOf(second as ToolReply)).toContain("together with your other order to Khyber Spice House from the same day, worth PKR 53,250, it reaches your company's limit of PKR 100,000.");
    } finally {
      await sql("delete from purchase_order_lines where org_id = $1 and po_number = 8888", [rival.orgId]);
      await sql("delete from purchase_orders where org_id = $1 and po_number = 8888", [rival.orgId]);
    }
  });
});

describe("every statement the server sends", () => {
  const CONTROL = [
    "begin isolation level read committed",
    "begin isolation level repeatable read read only",
    "commit",
    "rollback",
    "select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
  ];

  /**
   * Stripe's webhook finds a company by one of two narrow lookups (see ARCHITECTURE.md rule 1's exception): the only
   * statements sent with no company set, and with a Stripe id, never a company, as their value.
   */
  const NARROW_LOOKUPS = ["select billing_company_of_session($1) as org_id", "select billing_company_of_subscription($1) as org_id"];

  /** A statement that adds rows must put the company, as $1, in the first column. */
  const ADDS_FOR_THE_COMPANY = /^\s*insert into \w+ \(org_id,[^)]*\)\s*(values \(\$1,|select \$1,)/;

  /** A statement that touches no table at all, such as taking a company's lock before its stock is changed. */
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

  let collected: Promise<{ sql: string; params: unknown[] }[]> | undefined;
  /** Every statement that is sent for every call there is. Collected once, and looked at by each test below. */
  const everyStatement = () => (collected ??= collect());

  async function collect(): Promise<{ sql: string; params: unknown[] }[]> {
    const start = sent.length;
    // The audit rows of all these calls are written on connections of their own (see test/sales-db.ts): their
    // statements are checked here too, like every other.
    const auditStart = auditSent.length;
    const client = mcpClient(ours.accessToken);
    const done = async (tool: string, args: Record<string, unknown> = {}) => {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, `${tool} ${JSON.stringify(args)}: ${textOf(reply)}`).toBeFalsy();
      expect(JSON.stringify(reply.result), tool).not.toMatch(RIVAL_ONLY);
      return reply;
    };

    await callEverything(ours);
    await everyWayToRecord(ours);
    await notFoundPairs(ours);

    // What happens to the stock: goods out, a correction, a count that differs from the books (the person is asked,
    // and says yes), and a delivery of a part of an order, recorded once by its delivery note and asked for again.
    await done("record_stock_movement", { kind: "goods_out", lines: [{ product: "DET-3", units: 1 }] });
    await done("record_stock_movement", { kind: "correction", lines: [{ product: "DET-3", units: 2 }], note: "Two bags found behind the rack" });
    await done("record_stock_count", { lines: [{ product: "DET-3", counted: 5 }, { product: "Sugar 5kg", counted: 7 }] });
    for (let time = 0; time < 2; time++) await done("receive_delivery", { po_number: `PO-${DISTRIBUTOR.orderedOrder}`, delivery_note: "DN-MATRIX-1", lines: [{ product: "CHILLI-400", quantity: 1 }] });

    // Purchasing: the order that waits is approved, and a new one that has to wait is cancelled.
    await done("approve_purchase_order", { po_number: `PO-${DISTRIBUTOR.waitingOrder}` });
    const waits = await done("create_purchase_order", { supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 100 }] });
    await done("cancel_purchase_order", { po_number: dataOf<{ order: { po_number: string } }>(waits).order.po_number, reason: "Made for the matrix, and not wanted" });

    // The catalogue: a supplier and a product are changed, and a new supplier, a new category and a new product are added.
    await done("save_supplier", { name: "Ravi Rice Mills", lead_time_days: 4 });
    await done("save_supplier", { name: "Matrix Traders", lead_time_days: 2, city: "Multan" });
    await done("save_product", { sku: "DET-3", reorder_level: 30 });
    await done("save_product", { name: "Matrix Mop", category: "Matrix Cleaning", supplier: "Matrix Traders", unit: "piece", unit_cost: 250, reorder_level: 5, reorder_quantity: 20 });

    // The settings twice: as a company's first, which are written only while it has none, and then the same values
    // again, written only while they are as they were read.
    await sql("delete from company_settings where org_id = $1", [ours.orgId]);
    for (let time = 0; time < 2; time++) await done("update_company_settings", { currency: "PKR", approval_threshold: 100_000 });

    // Low-stock alerts. The count above made two products low while the company's emails were off. Now a manager
    // turns them on, and goods out take one more product to its level: its alert is written with the movement, the
    // managers are mailed after the answer, and what became of the email is written on the alert.
    resetEmails();
    await giveAddress(ours.userId, "our-admin@matrix.internal");
    await done("update_company_settings", { currency: "PKR", approval_threshold: 100_000, low_stock_email: true });
    await done("record_stock_movement", { kind: "goods_out", lines: [{ product: "TEA-GRN-100", units: 10 }] });
    await emailsSettled(ours.orgId);
    expect(emails.sent.map((email) => email.to)).toEqual(["our-admin@matrix.internal"]);
    expect(JSON.stringify(emails.sent)).not.toMatch(RIVAL_ONLY);

    // The same alerts as the event stock.low: where the company's log stands, and everything after its first alert.
    const pollFrom = async (cursor: string | null) => {
      const reply = await client.send<{ events: unknown[]; cursor: string }>("events/poll", { name: "stock.low", cursor });
      expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
      expect(JSON.stringify(reply), "events/poll").not.toMatch(RIVAL_ONLY);
      return reply.result?.cursor ?? null;
    };
    const now = await pollFrom(null);
    await done("record_stock_movement", { kind: "goods_out", lines: [{ product: "JUICE-MNG-12", units: 3 }] });
    await emailsSettled(ours.orgId);
    await pollFrom(now);

    // The playbook: the lines that are there already (nothing is written, and the row is read back), and then new ones.
    const { reorderRules, stockTerms, signOffSteps, version } = dataOf<{ playbook: { reorderRules: string[]; stockTerms: string[]; signOffSteps: string[]; version: number } }>(await done("get_company_playbook")).playbook;
    for (const sign_off_steps of [signOffSteps, [...signOffSteps.slice(0, 2), "The accountant files it"]]) {
      // Both are based on the version that was read: the first writes nothing, so the second still is.
      await done("update_company_playbook", { reorder_rules: reorderRules, stock_terms: stockTerms, sign_off_steps, expected_version: version });
    }

    // The skills: the list, one entry and one page each ask for the company's playbook.
    for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: "skill://company-playbook/SKILL.md" }], ["resources/read", { uri: "skill://company-playbook/SKILL.md" }], ["resources/list", {}]] as const) {
      const reply = await client.send<unknown>(method, params);
      expect(reply.error, `${method}: ${JSON.stringify(reply.error)}`).toBeUndefined();
      expect(JSON.stringify(reply), method).not.toMatch(RIVAL_ONLY);
    }

    // A draft purchase order: the products are looked up when they are put on it and when it is shown, and
    // submitting it looks for an order with the draft's key before it records one.
    for (const [tool, input] of [["add_to_po_draft", { lines: [{ product: "DET-3", quantity: 2 }], note: "A draft for the matrix" }], ["view_po_draft", {}], ["submit_po_draft", {}]] as const) await done(tool, input);

    // The reorder form reads the suppliers and their products: all of them, and by a part of a name.
    for (const input of [{}, { supplier: "Ravi" }, { supplier: "Only In Rival" }]) await done("open_reorder_form", input);

    // The company's plan: read by get_my_plan; an upgrade link opened in the manager's own browser, which records a
    // Checkout Session; and Stripe's events about it, which find the company by the two narrow lookups and change
    // its plan.
    await sql("delete from company_plans where org_id = $1", [ours.orgId]);
    await done("get_my_plan");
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
    // The two narrow lookups carry a Stripe id, never a company.
    const lookups = all.filter((statement) => NARROW_LOOKUPS.includes(statement.sql));
    expect(lookups.length).toBe(2);
    for (const { params } of lookups) {
      expect(params).toHaveLength(1);
      expect(String(params[0])).toMatch(/^(cs_test|sub)_[A-Za-z0-9]+$/);
    }

    const statements = all.filter((statement) => !CONTROL.includes(statement.sql) && !NARROW_LOOKUPS.includes(statement.sql));
    expect(statements.length).toBeGreaterThan(150);
    for (const { sql: text, params } of statements) {
      expect(params[0], text).toBe(ours.orgId);
      expect(text.includes("org_id = $1") || ADDS_FOR_THE_COMPANY.test(text) || TOUCHES_NO_TABLE(text), text).toBe(true);
    }
  }, 120_000);

  it("matches the company in every join, so a row can only meet rows of its own company", async () => {
    const texts = [...new Set((await everyStatement()).map((statement) => statement.sql))];
    let joins = 0;
    for (const text of texts) {
      for (const rule of joinRules(text)) {
        expect(rule, `a join in: ${text}`).toMatch(/\borg_id\b/);
        joins++;
      }
    }
    // The check above must have had something to look at.
    expect(joins).toBeGreaterThan(40);
  }, 120_000);

  it("was really checked for every query this project has", async () => {
    const texts = new Set((await everyStatement()).map((statement) => statement.sql));
    const named = {
      ...STOCK_QUERIES,
      ...MOVEMENT_QUERIES,
      ...ALERT_QUERIES,
      ...SUPPLIER_QUERIES,
      ...CATALOGUE_QUERIES,
      ...PURCHASE_ORDER_QUERIES,
      ...DELIVERY_QUERIES,
      ...DASHBOARD_QUERIES,
      ...SETTINGS_QUERIES,
      ...PLAYBOOK_QUERIES,
      ...AUDIT_QUERIES,
      ...BILLING_QUERIES,
    };
    const notSent = Object.entries(named).filter(([, query]) => !texts.has(query)).map(([name]) => name);
    expect(notSent).toEqual([]);

    // And nobody added a query without adding it to the lists above: every
    // name that ends in _SQL in the server's code is one of them.
    const sources = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    const inTheCode = Object.values(sources).flatMap((text) => [...text.matchAll(/^(?:export )?const ([A-Z][A-Z_]*_SQL)\b/gm)].map((match) => match[1]));
    // STRIPE_LOOKUP_SQL holds the two narrow lookups of Stripe's webhook, checked above as sent.
    for (const lookup of NARROW_LOOKUPS) expect(texts.has(lookup), lookup).toBe(true);
    expect(inTheCode.sort()).toEqual([...Object.keys(named), "SET_COMPANY_SQL", "STRIPE_LOOKUP_SQL"].sort());
  }, 120_000);

  it("sets the company in one place only, for one transaction only, and sends every company as a value", async () => {
    for (const { sql: text } of await everyStatement()) {
      // A company written into the SQL text, instead of sent beside it, could change the command.
      expect(text, text).not.toContain(ours.orgId);
      if (text.includes("set_config")) expect(text).toBe(CONTROL[4]);
      expect(text, text).not.toMatch(/\bset\s+(session|role|local)\b|reset\s+role|security\s+definer/i);
    }
  }, 120_000);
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
      // The database's address is read in connection.ts only.
      expect(text, path).not.toMatch(/env\.HYPERDRIVE|connectionString/);
    }
  });

  it("sets the company in one file only, and never for the whole connection", () => {
    for (const [path, text] of others("for-tenant.ts")) {
      expect(text.replace(/^\s*\/\/.*$/gm, ""), path).not.toContain("set_config");
    }
    const code = (sources["../src/for-tenant.ts"] ?? "").replace(/^\s*\/\/.*$/gm, "");
    const settings = code.match(/set_config\([^)]*\)/g) ?? [];
    expect(settings).toEqual(["set_config('app.tenant_id', $1, true)", "set_config('statement_timeout', $2, true)"]);
  });

  it("gives forTenant the caller, and nothing a tool was sent", () => {
    let calls = 0;
    for (const [path, text] of Object.entries(sources)) {
      for (const call of text.match(/forTenant\(\s*[^,)]+[,)]/g) ?? []) {
        expect(call.replace(/\s/g, ""), path).toMatch(/^forTenant\(tenant,$/);
        calls++;
      }
    }
    expect(calls).toBeGreaterThan(10);
  });
});
