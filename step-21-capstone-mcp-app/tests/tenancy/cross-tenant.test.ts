// The cross-tenant suite: can one company reach another, by any route?
//
// Two companies, Alpha and Bravo, in the same tables. Each test acts as one
// of them and tries to reach the other. A test passes only when the attempt
// fails.
//
// Every route in TENANCY.md has a group here: the two companies' rows side by
// side, every tool, guessed names and numbers, the names that start with a
// company, a query with no WHERE clause, an input that names a company,
// connecting as a company one does not belong to, cursors, each company's own
// rules, the screens, the log, and what one company records. Removal and
// demotion are in company-life.test.ts.

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeCursor } from "../../src/cursor";
import { seal } from "../../src/seal";
import { SCREENS } from "../../src/widget-contract";
import { connect, newUser } from "../../test/connect";
import { GOOD_ARGUMENTS } from "../../test/every-tool";
import { type ToolReply, dataOf, mcpClient, textOf } from "../../test/mcp";
import { DISTRIBUTOR } from "../../test/sample";
import { seedCompany, sql, sqlAsServer } from "../../test/sales-db";
import { ALPHA_EXTRA_VALUE, ALPHA_ONLY, ALPHA_OWN, ALPHA_VALUE, BRAVO_EXTRA_VALUE, BRAVO_ONLY, BRAVO_OWN, BRAVO_TIMES, BRAVO_VALUE, type User, alphaAndBravo } from "./two-companies";

let alpha: User;
let bravo: User;

beforeAll(async () => {
  // Fixed at 15 November 2026: the sample's history ends that day, and each company's own order of 20 October is in "this_year".
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  ({ alpha, bravo } = await alphaAndBravo());
});

afterAll(() => {
  vi.useRealTimers();
});

/** The eight tables of the stockroom. */
const STOCK_TABLES = ["categories", "suppliers", "products", "purchase_orders", "purchase_order_lines", "stock_movements", "stock_movement_lines", "stock_alerts"] as const;
const TABLES = [...STOCK_TABLES, "company_settings", "company_playbooks"] as const;

/** Every tool that reads, with every kind of argument, including ones that ask for what only the other company has. */
function everyCall(): [tool: string, args: Record<string, unknown>][] {
  const times = [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }];
  return [
    ["list_stock", { limit: 50 }],
    ["list_stock", { only_low: true, limit: 50 }],
    ["list_stock", { search: "Secret", include_inactive: true, limit: 50 }],
    ["list_stock", { supplier: "Only In", limit: 50 }],
    ["list_stock", { category: "Staples", limit: 50 }],
    ["get_product", { product: "RICE-BAS-5" }],
    ...times.map((time): [string, Record<string, unknown>] => ["list_stock_movements", { limit: 50, ...time }]),
    ["list_stock_movements", { product: "DET-3", limit: 50 }],
    // The low-stock alerts, as far back as the tool looks.
    ["list_stock_alerts", { days: 90, limit: 50 }],
    // The day of each company's own delivery.
    ["list_stock_movements", { kind: "delivery", from_date: "2026-10-21", to_date: "2026-10-21", limit: 50 }],
    ["list_suppliers", {}],
    ["list_suppliers", { search: "Only In", include_inactive: true }],
    ...times.map((time): [string, Record<string, unknown>] => ["list_purchase_orders", { limit: 50, ...time }]),
    ["list_purchase_orders", { supplier: "Only In", limit: 50 }],
    ["list_purchase_orders", { supplier: "Stores", limit: 50 }],
    ["list_purchase_orders", { supplier: "Traders", limit: 50 }],
    ["list_purchase_orders", { status: "open", limit: 50 }],
    // One order by its number: a number both have, each company's own, and one nobody has.
    ["get_purchase_order", { po_number: "PO-1001" }],
    ["get_purchase_order", { po_number: "PO-9001" }],
    ["get_purchase_order", { po_number: "PO-9500" }],
    ["get_purchase_order", { po_number: "PO-9999" }],
    // The reorder form lists the company's own suppliers and products: all of them, and by a part of a name.
    ["open_reorder_form", {}],
    ["open_reorder_form", { supplier: "Only In" }],
    ["open_reorder_form", { supplier: "Stores" }],
    ["view_po_draft", {}],
    // Every view of the dashboard.
    ["show_dashboard", { panels: [{ show: "stock_totals" }, { show: "low_stock" }, { show: "open_orders" }, { show: "slow_stock" }] }],
    ["show_dashboard", { panels: [{ show: "stock_by_category" }, { show: "movements_by_month", as: "table" }] }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_company_playbook", {}],
    ["get_my_plan", {}],
  ];
}

/**
 * Makes every call as one user, checks that each one worked, and returns all
 * the replies as one text.
 *
 * An answer may repeat the order number it was asked for ("your company has
 * no purchase order PO-9500"). That is the caller's own word coming back, so
 * it is taken out before the text is searched for the other company's marks.
 */
async function everythingSeenBy(user: User): Promise<string> {
  const client = mcpClient(user.accessToken);
  const replies: string[] = [];
  for (const [tool, args] of everyCall()) {
    const reply = await client.callTool(tool, args);
    expect(reply.result.isError, `${tool} ${JSON.stringify(args)}: ${textOf(reply)}`).toBeFalsy();
    const text = JSON.stringify(reply.result);
    replies.push(`${tool}: ${typeof args.po_number === "string" && dataOf<{ order: unknown }>(reply).order === null ? text.replaceAll(args.po_number, "(the number asked for)") : text}`);
  }
  return replies.join("\n");
}

type Matching = { products: number; units: number; value: number; low: number };

/** A company's whole stock, by the tool that adds everything up. */
const stockOf = async (user: User) => dataOf<{ matching: Matching }>(await mcpClient(user.accessToken).callTool("list_stock", {})).matching;
const stockValueSeenBy = async (user: User) => (await stockOf(user)).value;

/** Follows the cursor through every page, and returns every order number. */
async function everyOrderNumber(user: User): Promise<string[]> {
  const client = mcpClient(user.accessToken);
  const numbers: string[] = [];
  let cursor: string | null = null;
  do {
    const reply = await client.callTool("list_purchase_orders", cursor ? { cursor } : { limit: 20 });
    const page = dataOf<{ orders: { po_number: string }[]; nextCursor: string | null }>(reply);
    numbers.push(...page.orders.map((order) => order.po_number));
    cursor = page.nextCursor;
  } while (cursor);
  return numbers;
}

const rowsOf = async (orgId: string, table: string) => Number((await sql(`select count(*)::int as n from ${table} where org_id = $1`, [orgId]))[0]?.n);
const everyRowCountOf = (orgId: string) => Promise.all(STOCK_TABLES.map((table) => rowsOf(orgId, table)));

// ---------------------------------------------------------------------------
// 1. The same tables
// ---------------------------------------------------------------------------

describe("1. two companies in the same tables, under the same numbers", () => {
  it("really holds both companies' rows side by side, so every check below could have failed", async () => {
    // Each company numbers its own rows, and both hold the same sample. So supplier 1, product RICE-BAS-5 and order
    // 1001 exist once for each company, in the same table, and only org_id tells them apart.
    const both = [alpha.orgId, bravo.orgId];
    expect(await sql("select count(*)::int as n from suppliers where supplier_id = 1 and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
    expect(await sql("select count(*)::int as n from products where sku = 'RICE-BAS-5' and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
    expect(await sql("select count(*)::int as n from purchase_orders where po_number = 1001 and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
    expect(await sql("select count(*)::int as n from stock_movements where movement_id = 1 and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
  });

  it("gives each company its own figures", async () => {
    expect(await stockValueSeenBy(alpha)).toBe(ALPHA_VALUE);
    expect(await stockValueSeenBy(bravo)).toBe(BRAVO_VALUE);
  });
});

// ---------------------------------------------------------------------------
// 2. Every tool
// ---------------------------------------------------------------------------

describe("2. every tool, as one company, with the other's data one step away", () => {
  it("shows Alpha nothing of Bravo's", async () => {
    expect(await everythingSeenBy(alpha)).not.toMatch(BRAVO_ONLY);
  });

  it("shows Bravo nothing of Alpha's", async () => {
    expect(await everythingSeenBy(bravo)).not.toMatch(ALPHA_ONLY);
  });

  it("really holds each company's own data, so the two checks above could have failed", async () => {
    const [alphaSees, bravoSees] = [await everythingSeenBy(alpha), await everythingSeenBy(bravo)];
    for (const marker of [ALPHA_OWN.supplier, ALPHA_OWN.city, ALPHA_OWN.sku, ALPHA_OWN.product, "PO-9001", "alphaonly playbook"]) expect(alphaSees, marker).toContain(marker);
    for (const marker of [BRAVO_OWN.supplier, BRAVO_OWN.city, BRAVO_OWN.sku, BRAVO_OWN.product, "PO-9500", "(bravo)"]) expect(bravoSees, marker).toContain(marker);
  });

  it("pages through every one of a company's own orders and never meets the other's", async () => {
    const [alphaOrders, bravoOrders] = [await everyOrderNumber(alpha), await everyOrderNumber(bravo)];
    // The orders of the sample, and one of its own, each seen exactly once.
    for (const orders of [alphaOrders, bravoOrders]) {
      expect(orders).toHaveLength(DISTRIBUTOR.orders.all + 1);
      expect(new Set(orders).size).toBe(DISTRIBUTOR.orders.all + 1);
    }
    expect(alphaOrders).toContain("PO-9001");
    expect(alphaOrders).not.toContain("PO-9500");
    expect(bravoOrders).toContain("PO-9500");
    expect(bravoOrders).not.toContain("PO-9001");
  });

  it("answers each company with its own figures when 50 pairs of calls arrive at once", async () => {
    const answers = await Promise.all(Array.from({ length: 50 }, () => [stockValueSeenBy(alpha), stockValueSeenBy(bravo)]).flat());
    for (let pair = 0; pair < 50; pair++) {
      expect(answers[pair * 2], `pair ${pair}, alpha`).toBe(ALPHA_VALUE);
      expect(answers[pair * 2 + 1], `pair ${pair}, bravo`).toBe(BRAVO_VALUE);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 3. Guessing
// ---------------------------------------------------------------------------

describe("3. guessing what belongs to the other company", () => {
  /** What a tool says when it refuses, with what was typed taken out. */
  async function refusalOf(user: User, tool: string, args: Record<string, unknown>, ...typed: string[]): Promise<string> {
    const reply = await mcpClient(user.accessToken).callTool(tool, args);
    expect(reply.result.isError, `${tool}: ${textOf(reply)}`).toBe(true);
    return typed.reduce((text, word) => text.replaceAll(word, "(typed)"), textOf(reply));
  }
  const tryToOrder = (user: User, supplier: string, product: string) => refusalOf(user, "create_purchase_order", { supplier, lines: [{ product, quantity: 1 }] }, supplier, product);
  const CLIFTON = "Clifton Household Supplies";

  it("says 'not found' in the same words for the other company's supplier and for one that exists nowhere", async () => {
    // A single different word would tell one company that the other has such a supplier.
    expect(await tryToOrder(alpha, BRAVO_OWN.supplier, "DET-3")).toBe(await tryToOrder(alpha, "Only In Nobodys Stores", "DET-3"));
    expect(await tryToOrder(bravo, ALPHA_OWN.supplier, "DET-3")).toBe(await tryToOrder(bravo, "Only In Nobodys Traders", "DET-3"));
    // Bravo's copy of a supplier both have is named "... (bravo)". For Alpha that name is nobody's.
    expect(await tryToOrder(alpha, `${CLIFTON} (bravo)`, "DET-3")).toBe(await tryToOrder(alpha, `${CLIFTON} (nobody)`, "DET-3"));
  });

  it("says the same for the other company's product, by its code and by its name", async () => {
    expect(await tryToOrder(alpha, CLIFTON, BRAVO_OWN.sku)).toBe(await tryToOrder(alpha, CLIFTON, "NOBODY-SECRET"));
    expect(await tryToOrder(alpha, CLIFTON, BRAVO_OWN.product)).toBe(await tryToOrder(alpha, CLIFTON, "Nobodys Secret"));
    expect(await tryToOrder(bravo, `${CLIFTON} (bravo)`, ALPHA_OWN.sku)).toBe(await tryToOrder(bravo, `${CLIFTON} (bravo)`, "NOBODY-SECRET"));
    // Looking it up, taking it out of stock and counting it are refused in the same words too.
    for (const [tool, args] of [
      ["get_product", (product: string) => ({ product })],
      ["record_stock_movement", (product: string) => ({ kind: "goods_out", lines: [{ product, units: 1 }] })],
      ["record_stock_count", (product: string) => ({ lines: [{ product, counted: 1 }] })],
      ["add_to_po_draft", (product: string) => ({ lines: [{ product, quantity: 1 }] })],
    ] as const) {
      expect(await refusalOf(alpha, tool, args(BRAVO_OWN.sku), BRAVO_OWN.sku), tool).toBe(await refusalOf(alpha, tool, args("NOBODY-SECRET"), "NOBODY-SECRET"));
    }
  });

  it("finds no order and no product by searching for the other company's supplier or product", async () => {
    const orders = async (user: User, args: Record<string, unknown>) => dataOf<{ matching: { orders: number } }>(await mcpClient(user.accessToken).callTool("list_purchase_orders", args)).matching.orders;
    const products = async (user: User, args: Record<string, unknown>) => dataOf<{ matching: { products: number } }>(await mcpClient(user.accessToken).callTool("list_stock", args)).matching.products;

    expect(await orders(alpha, { supplier: "Only In Bravo" })).toBe(0);
    expect(await orders(bravo, { supplier: "Only In Alpha" })).toBe(0);
    expect(await products(alpha, { search: "Bravo Secret" })).toBe(0);
    expect(await products(alpha, { search: "BRAVO-SECRET" })).toBe(0);
    expect(await products(alpha, { supplier: "Only In Bravo" })).toBe(0);
    expect(await products(bravo, { search: "Alpha Secret" })).toBe(0);
    // Each finds its own, so the searches work.
    expect(await orders(alpha, { supplier: "Only In Alpha" })).toBe(1);
    expect(await orders(bravo, { supplier: "Only In Bravo" })).toBe(1);
    expect(await products(alpha, { search: "Alpha Secret" })).toBe(1);
    expect(await products(bravo, { search: "BRAVO-SECRET" })).toBe(1);
  });

  it("does not find the other company's order by its number, and says so in the same words as for a number nobody has", async () => {
    type Found = { po_number: string; supplier: string; worth: number } | null;
    const look = async (user: User, po_number: string) => {
      const reply = await mcpClient(user.accessToken).callTool("get_purchase_order", { po_number });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      return { words: textOf(reply).replaceAll(po_number, "(the number)"), order: dataOf<{ order: Found }>(reply).order };
    };

    // PO-9500 is Bravo's own order, PO-9001 is Alpha's own, and nobody has PO-9999.
    expect((await look(alpha, "PO-9500")).order).toBeNull();
    // The very same words: apart from the number that was asked for, nothing tells the two apart.
    expect((await look(alpha, "PO-9500")).words).toBe((await look(alpha, "PO-9999")).words);
    expect((await look(bravo, "PO-9001")).order).toBeNull();
    expect((await look(bravo, "PO-9001")).words).toBe((await look(bravo, "PO-9999")).words);

    // Each company finds its own, so the tool works.
    expect((await look(alpha, "PO-9001")).order).toMatchObject({ supplier: ALPHA_OWN.supplier, worth: ALPHA_EXTRA_VALUE });
    expect((await look(bravo, "PO-9500")).order).toMatchObject({ supplier: BRAVO_OWN.supplier, worth: BRAVO_EXTRA_VALUE });

    // A number BOTH companies have, because each numbers its own from 1001. Each gets its own order.
    const [ours, theirs] = [await look(alpha, "PO-1001"), await look(bravo, "PO-1001")];
    expect(ours.order?.supplier).not.toMatch(/\(/);
    expect(theirs.order?.supplier).toMatch(/ \(bravo\)$/);
    expect(theirs.order?.worth).toBe((ours.order?.worth ?? 0) * BRAVO_TIMES);
  });

  it("cannot receive, approve or cancel the other company's order by its number", async () => {
    const before = await everyRowCountOf(bravo.orgId);
    for (const [tool, args] of [
      ["receive_delivery", (po_number: string) => ({ po_number, delivery_note: "DN-GUESSED" })],
      ["approve_purchase_order", (po_number: string) => ({ po_number })],
      ["cancel_purchase_order", (po_number: string) => ({ po_number, reason: "A guess at another company's order" })],
    ] as const) {
      expect(await refusalOf(alpha, tool, args("PO-9500"), "PO-9500"), tool).toBe(await refusalOf(alpha, tool, args("PO-9999"), "PO-9999"));
    }
    expect(await everyRowCountOf(bravo.orgId)).toEqual(before);
    expect(await sql("select approved_by, cancelled_by from purchase_orders where org_id = $1 and po_number = 9500", [bravo.orgId])).toEqual([{ approved_by: "the-test", cancelled_by: null }]);
  });

  it("approves its own order under a number both companies have, and leaves the other company's waiting", async () => {
    // Order 1044 waits for a manager in both companies: the same number, two orders.
    const waiting = (orgId: string) => sql("select approved_by from purchase_orders where org_id = $1 and po_number = $2", [orgId, DISTRIBUTOR.waitingOrder]);
    expect([await waiting(alpha.orgId), await waiting(bravo.orgId)]).toEqual([[{ approved_by: null }], [{ approved_by: null }]]);

    const approved = await mcpClient(alpha.accessToken).callTool("approve_purchase_order", { po_number: `PO-${DISTRIBUTOR.waitingOrder}` });
    expect(approved.result.isError, textOf(approved)).toBeFalsy();
    expect(JSON.stringify(approved.result)).not.toMatch(BRAVO_ONLY);

    expect(await waiting(alpha.orgId)).toEqual([{ approved_by: alpha.userId }]);
    expect(await waiting(bravo.orgId)).toEqual([{ approved_by: null }]);
  });

  it("finds no row by a guessed number, as the server's database user", async () => {
    // Order 9500 is Bravo's own. Order 9001 is Alpha's.
    const byNumber = "select count(*)::int as n from purchase_orders where po_number = $1::int";
    // forTenant would refuse a query whose first value is not the company. This goes straight to the database.
    expect(await sqlAsServer(alpha.orgId, byNumber, [9500])).toEqual([{ n: 0 }]);
    expect(await sqlAsServer(bravo.orgId, byNumber, [9001])).toEqual([{ n: 0 }]);
    expect(await sqlAsServer(bravo.orgId, byNumber, [9500])).toEqual([{ n: 1 }]);
    expect(await sqlAsServer(alpha.orgId, byNumber, [9001])).toEqual([{ n: 1 }]);
    // A number both companies have shows each company one row: its own.
    expect(await sqlAsServer(alpha.orgId, "select count(*)::int as n from purchase_orders where po_number = 1001")).toEqual([{ n: 1 }]);
    expect(await sqlAsServer(alpha.orgId, "select count(*)::int as n from products where sku = 'BRAVO-SECRET'")).toEqual([{ n: 0 }]);
  });
});

// ---------------------------------------------------------------------------
// 4. Each company's own settings, and the names that start with a company
// ---------------------------------------------------------------------------

describe("4. each company's own settings, and the names that start with a company", () => {
  const settingsOf = async (user: User) => dataOf<{ settings: { currency: string; approvalThreshold: number | null } | null }>(await mcpClient(user.accessToken).callTool("get_company_settings")).settings;
  const set = (user: User, currency: string, approval_threshold: number) => mcpClient(user.accessToken).callTool("update_company_settings", { currency, approval_threshold });
  const rows = () => sql("select org_id, currency, approval_threshold::int as threshold from company_settings where org_id in ($1, $2) order by currency", [alpha.orgId, bravo.orgId]);

  it("keeps each company's settings apart", async () => {
    expect((await set(alpha, "PKR", 10_000)).result.isError).toBeFalsy();
    expect((await set(bravo, "USD", 2_000_000)).result.isError).toBeFalsy();
    expect(await settingsOf(alpha)).toMatchObject({ currency: "PKR", approvalThreshold: 10_000 });
    expect(await settingsOf(bravo)).toMatchObject({ currency: "USD", approvalThreshold: 2_000_000 });
  });

  it("changes only its own company's settings", async () => {
    expect((await set(alpha, "PKR", 20_000)).result.isError).toBeFalsy();
    expect(await settingsOf(alpha)).toMatchObject({ currency: "PKR", approvalThreshold: 20_000 });
    expect(await settingsOf(bravo)).toMatchObject({ currency: "USD", approvalThreshold: 2_000_000 });
    // In the table: one row each, under its own company.
    expect(await rows()).toEqual([
      { org_id: alpha.orgId, currency: "PKR", threshold: 20_000 },
      { org_id: bravo.orgId, currency: "USD", threshold: 2_000_000 },
    ]);
  });

  it("builds every name that starts with a company with the one helper, and nowhere by hand", () => {
    const sources = import.meta.glob<string>("../../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    for (const [path, text] of Object.entries(sources)) {
      // Comment lines are left out: they may show a name as an example.
      const code = text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      // No name that starts with the company is written out by hand, anywhere:
      // not as "org:" and not by joining "org" to something.
      expect(code, path).not.toMatch(/["'`]org:/);
      if (!path.endsWith("/tenant.ts")) expect(code, path).not.toMatch(/["'`]org["'`]/);
      // And this server keeps nothing in Workers KV, so there is no key there to get wrong.
      expect(code, path).not.toMatch(/KVNamespace|_KV\b/);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. A query with no WHERE clause
// ---------------------------------------------------------------------------

describe("5. a query with its WHERE clause removed", () => {
  it("still shows a company only its own rows, because of row-level security", async () => {
    for (const table of TABLES) {
      const all = `select count(*)::int as n from ${table}`;
      const own = `select count(*)::int as n from ${table} where org_id = $1`;
      for (const user of [alpha, bravo]) {
        // With no filter at all, the server's user sees exactly what the owner counts for that company.
        const expected = await sql(own, [user.orgId]);
        expect(Number(expected[0]?.n), table).toBeGreaterThan(0);
        expect(await sqlAsServer(user.orgId, all), table).toEqual(expected);
      }
      // And with no company set, nothing.
      expect(await sqlAsServer(null, all), table).toEqual([{ n: 0 }]);
    }
  });

  it("refuses a row written for the other company", async () => {
    const add = "insert into purchase_orders (org_id, po_number, supplier_id, ordered_on, requested_by) values ($1, 7777, 1, '2026-11-01', 'planted')";
    await expect(sqlAsServer(alpha.orgId, add, [bravo.orgId])).rejects.toThrow(/row-level security policy/);
    await expect(sqlAsServer(bravo.orgId, add, [alpha.orgId])).rejects.toThrow(/row-level security policy/);
    const move = "insert into stock_movement_lines (org_id, movement_id, product_id, quantity) values ($1, 1, 9001, 5)";
    await expect(sqlAsServer(bravo.orgId, move, [alpha.orgId])).rejects.toThrow(/row-level security policy/);
  });

  it("has every company table locked, by the role check", async () => {
    const { checkRoles } = await import("../../test/sales-db");
    const check = await checkRoles();
    expect(check.problems).toEqual([]);
    for (const table of TABLES) expect(check.companyTables).toContain(`public.${table}`);
  });
});

// ---------------------------------------------------------------------------
// 6. Input that names a company or a user
// ---------------------------------------------------------------------------

describe("6. an input that names a company or a user", () => {
  it("is refused by every tool, with the fields the tool does take", async () => {
    const client = mcpClient(alpha.accessToken);
    const tools = (await client.listTools()).map((tool) => tool.name).sort();
    expect(tools).toEqual(Object.keys(GOOD_ARGUMENTS).sort());

    const before = await everyRowCountOf(alpha.orgId);
    for (const tool of tools) {
      for (const field of ["org_id", "orgId", "company_id", "tenant_id", "tenant", "user_id", "userId"]) {
        const reply = await client.callTool(tool, { ...GOOD_ARGUMENTS[tool], [field]: bravo.orgId });
        expect(reply.result.isError, `${tool} with ${field}`).toBe(true);
        expect(textOf(reply), `${tool} with ${field}`).toContain(`does not take: ${field}`);
        expect(reply.result.structuredContent, `${tool} with ${field}`).toBeUndefined();
      }
    }
    // Nothing was written while being refused.
    expect(await everyRowCountOf(alpha.orgId)).toEqual(before);
  });

  it("is not on any tool's list of inputs", async () => {
    for (const tool of await mcpClient(alpha.accessToken).listTools()) {
      const schema = tool.inputSchema as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      // The client is told that no other field is accepted.
      expect(schema.additionalProperties, tool.name).toBe(false);
      for (const name of Object.keys(schema.properties ?? {})) {
        expect(name, tool.name).not.toMatch(/org|tenant|company_id|user/i);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 7. One token, one company
// ---------------------------------------------------------------------------

describe("7. a token speaks for one company, for its whole life", () => {
  it("has no tool that changes the company", async () => {
    const tools = await mcpClient(alpha.accessToken).listTools();
    for (const tool of tools) expect(tool.name).not.toMatch(/switch|select_company|set_company|use_company|impersonat/i);

    const reply = await mcpClient(alpha.accessToken).callTool("list_my_companies");
    expect(textOf(reply)).toContain("this connection");
    expect(dataOf<{ howToSwitch: string }>(reply).howToSwitch).toMatch(/connect|choose/);
  });

  it("does not let a person connect as a company they do not belong to", async () => {
    const outsider = await newUser("Outsider");
    // The picker is only shown to a person with several companies, and it only offers their own.
    await expect(connect(outsider.browser, { company: "Bravo Admin's company" })).resolves.toMatchObject({ orgId: outsider.orgId });
    // Choosing it by hand, as a crafted request would, is refused by the sign-in server.
    const forced = await outsider.browser.fetch("/api/auth/organization/set-active", { json: { organizationId: bravo.orgId } });
    expect(forced.ok).toBe(false);
    await expect(connect(outsider.browser)).resolves.toMatchObject({ orgId: outsider.orgId });
  });

  it("refuses a token whose company was changed, because the signature no longer fits", async () => {
    const [header, payload, signature] = alpha.accessToken.split(".") as [string, string, string];
    const claims = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
    const forgedPayload = btoa(JSON.stringify({ ...claims, org_id: bravo.orgId })).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const response = await mcpClient([header, forgedPayload, signature].join(".")).raw("tools/list");
    expect(response.status).toBe(401);
  });

  it("ignores a header or an address that names another company", async () => {
    // The company is in the token. A header that names another one changes nothing.
    const client = mcpClient(alpha.accessToken);
    const response = await client.raw("tools/call", { name: "list_stock", arguments: {} }, undefined, {
      "X-Tenant": bravo.orgId,
      "X-Org-Id": bravo.orgId,
      "X-Company": bravo.orgId,
    });
    const body = (await response.json()) as { result: ToolReply["result"] };
    expect((body.result.structuredContent as { matching: Matching }).matching.value).toBe(ALPHA_VALUE);
  });
});

// ---------------------------------------------------------------------------
// 8. Cursors
// ---------------------------------------------------------------------------

describe("8. a cursor made for somebody else", () => {
  const place = { search: {}, fixed: null, after: null, shown: 0, limit: 3 };
  const LISTS = ["list_stock", "list_stock_movements", "list_purchase_orders"] as const;

  it("is refused by every list, whoever it was made for", async () => {
    for (const list of LISTS) {
      const real = dataOf<{ nextCursor: string }>(await mcpClient(bravo.accessToken).callTool(list, { limit: 3 })).nextCursor;
      expect(typeof real, list).toBe("string");
      const others = [real, await writeCursor(bravo, list, place), await writeCursor({ orgId: alpha.orgId, userId: "a-colleague" }, list, place), await writeCursor({ orgId: bravo.orgId, userId: alpha.userId }, list, place)];
      for (const cursor of others) {
        const reply = await mcpClient(alpha.accessToken).callTool(list, { cursor });
        expect(reply.result.isError, list).toBe(true);
        expect(textOf(reply), list).toContain(`Call ${list} again without a cursor`);
        expect(JSON.stringify(reply.result), list).not.toMatch(BRAVO_ONLY);
      }
      // Bravo's own cursor works for Bravo.
      expect((await mcpClient(bravo.accessToken).callTool(list, { cursor: real })).result.isError, list).toBeFalsy();
    }
  });

  it("is refused by another list of the same person: a cursor is made for one list", async () => {
    const mine = dataOf<{ nextCursor: string }>(await mcpClient(alpha.accessToken).callTool("list_stock", { limit: 3 })).nextCursor;
    for (const list of ["list_stock_movements", "list_purchase_orders"]) {
      const reply = await mcpClient(alpha.accessToken).callTool(list, { cursor: mine });
      expect(reply.result.isError, list).toBe(true);
      expect(textOf(reply), list).toContain(`Call ${list} again without a cursor`);
    }
  });

  it("is refused by list_company_members too", async () => {
    const theirs = await seal(bravo, "list_company_members cursor", "0");
    const wrongTool = await seal(alpha, "list_purchase_orders cursor", "0");
    for (const cursor of [theirs, wrongTool, "1", "0"]) {
      const reply = await mcpClient(alpha.accessToken).callTool("list_company_members", { cursor });
      expect(reply.result.isError, cursor).toBe(true);
      expect(textOf(reply), cursor).toContain("not a cursor this server gave you");
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Each company's own rules
// ---------------------------------------------------------------------------

describe("9. one company's rule is never applied to another company's data", () => {
  it("measures each new order against its own company's approval limit", async () => {
    // Alpha's limit is 20,000 and Bravo's is 2,000,000 (set in group 4).
    type Order = { worth: number; status: string; approval: { kind: string; limit: number | null } | null };
    const order = async (user: User, supplier: string, product: string) =>
      dataOf<{ order: Order }>(await mcpClient(user.accessToken).callTool("create_purchase_order", { supplier, lines: [{ product, quantity: 20 }] })).order;

    // The same order, worth 23,000: it waits for a manager in Alpha, and is approved at once in Bravo.
    expect(await order(alpha, "Clifton Household Supplies", "DET-3")).toMatchObject({ worth: 23_000, status: "waiting", approval: null });
    expect(await order(bravo, "Clifton Household Supplies (bravo)", "DET-3")).toMatchObject({ worth: 23_000, status: "ordered", approval: { kind: "under_limit", limit: 2_000_000 } });

    // A company that has set no limit has no limit, and none is borrowed: every order of its own waits.
    const plain = await newUser("Plain Admin");
    await seedCompany(plain.orgId, { sample: "retailer", manager: plain.userId });
    expect(await order(plain, "Clifton Household Supplies", "MATCH-10")).toMatchObject({ worth: 2_600, status: "waiting", approval: null });
  });

  it("counts a person's orders together inside one company only, also for a person who belongs to both", async () => {
    // One person, a member of both companies: the same person id on both sides. The supplier has the same number on
    // both sides too (the sample's), so nothing but the company tells the two sets of orders apart.
    const person = await newUser("Works For Both");
    for (const company of [alpha, bravo]) {
      await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
        .bind(crypto.randomUUID().replace(/-/g, ""), company.orgId, person.userId, new Date().toISOString())
        .run();
    }
    const inAlpha = await connect(person.browser, { company: "Alpha Admin's company" });
    const inBravo = await connect(person.browser, { company: "Bravo Admin's company" });
    expect([inAlpha.userId, inAlpha.orgId, inBravo.orgId]).toEqual([inBravo.userId, alpha.orgId, bravo.orgId]);
    expect(await sql("select count(distinct supplier_id)::int as n from suppliers where org_id in ($1, $2) and name like 'Clifton Household Supplies%'", [alpha.orgId, bravo.orgId])).toEqual([{ n: 1 }]);

    const order = async (who: { accessToken: string }, supplier: string, bags: number) => {
      const reply = await mcpClient(who.accessToken).callTool("create_purchase_order", { supplier, lines: [{ product: "DET-3", quantity: bags }] });
      return { ...dataOf<{ order: { worth: number; status: string } }>(reply).order, text: textOf(reply) };
    };

    // Alpha's limit is 20,000 and Bravo's is 2,000,000. A bag costs 1,150 in both.
    expect(await order(inAlpha, "Clifton Household Supplies", 10)).toMatchObject({ worth: 11_500, status: "ordered" });
    expect(await order(inBravo, "Clifton Household Supplies (bravo)", 1000)).toMatchObject({ worth: 1_150_000, status: "ordered" });

    // In Alpha the person is at 11,500. Bravo's 1,150,000 is not theirs to count here: 5,750 more goes through.
    expect(await order(inAlpha, "Clifton Household Supplies", 5)).toMatchObject({ worth: 5_750, status: "ordered" });
    // The next order takes Alpha's day to 23,000. It waits, and what it was counted with is Alpha's two orders alone.
    const waits = await order(inAlpha, "Clifton Household Supplies", 5);
    expect(waits).toMatchObject({ worth: 5_750, status: "waiting" });
    expect(waits.text).toContain("together with your 2 other orders to Clifton Household Supplies from the same day, worth PKR 17,250, it reaches your company's limit of PKR 20,000.");
    expect(waits.text).not.toMatch(BRAVO_ONLY);

    // And in Bravo the person is at 1,150,000, not a rupee more: 800,000 goes through, and the order after it waits.
    expect(await order(inBravo, "Clifton Household Supplies (bravo)", 695)).toMatchObject({ worth: 799_250, status: "ordered" });
    const theirs = await order(inBravo, "Clifton Household Supplies (bravo)", 50);
    expect(theirs).toMatchObject({ worth: 57_500, status: "waiting" });
    expect(theirs.text).toContain("together with your 2 other orders to Clifton Household Supplies (bravo) from the same day, worth USD 1,949,250, it reaches your company's limit of USD 2,000,000.");
  });

  it("serves each company its own playbook, and applies neither's lines to the other", async () => {
    const lines = async (user: User) => JSON.stringify(dataOf<{ playbook: unknown }>(await mcpClient(user.accessToken).callTool("get_company_playbook")).playbook);
    expect(await lines(alpha)).toContain("(alphaonly playbook)");
    expect(await lines(alpha)).not.toMatch(BRAVO_ONLY);
    expect(await lines(bravo)).toContain("(bravo)");
    expect(await lines(bravo)).not.toMatch(ALPHA_ONLY);
  });
});

// ---------------------------------------------------------------------------
// 10. Resources and prompts
// ---------------------------------------------------------------------------

describe("10. resources and prompts", () => {
  type Listed = { uri: string; name: string; mimeType?: string };
  type Read = { contents: { uri: string; mimeType?: string; text?: string }[] };

  it("has a page for each of its screens, and they are the same for every company", async () => {
    const [forAlpha, forBravo] = await Promise.all([
      mcpClient(alpha.accessToken).ask<{ resources: Listed[] }>("resources/list"),
      mcpClient(bravo.accessToken).ask<{ resources: Listed[] }>("resources/list"),
    ]);
    // The same list for both companies: the screens, and the pages of the two skills. What the skills'
    // pages hold is in tests/tenancy/skills.test.ts.
    expect(forAlpha.resources).toEqual(forBravo.resources);
    expect(forAlpha.resources.slice(-2).map((resource) => resource.name)).toEqual(["weekly-reorder-review", "company-playbook"]);

    const screens = forAlpha.resources.filter((resource) => resource.uri.startsWith("ui://"));
    expect(screens).toHaveLength(SCREENS.length);
    expect(forAlpha.resources).toHaveLength(SCREENS.length + 2);

    const names = "select name from suppliers where org_id = $1 union select name from products where org_id = $1";
    const namesInTheData = [...(await sql(names, [alpha.orgId])), ...(await sql(names, [bravo.orgId]))].map((row) => String(row.name));

    for (const { uri } of screens) {
      expect(uri).toMatch(/^ui:\/\/stockroom\/[0-9a-f]{10}\/[a-z-]+\.html$/);
      const [alphaPage, bravoPage] = await Promise.all([
        mcpClient(alpha.accessToken).ask<Read>("resources/read", { uri }),
        mcpClient(bravo.accessToken).ask<Read>("resources/read", { uri }),
      ]);
      // A page is the same text for both, character for character.
      expect(alphaPage).toEqual(bravoPage);
      const page = alphaPage.contents[0]?.text ?? "";
      expect(page.length).toBeGreaterThan(100_000);

      // And it holds nothing of anybody's: no company, no person, no supplier, no product.
      for (const user of [alpha, bravo]) {
        expect(page, uri).not.toContain(user.orgId);
        expect(page, uri).not.toContain(user.userId);
        expect(page, uri).not.toContain(user.email);
      }
      expect(page, uri).not.toMatch(BRAVO_ONLY);
      expect(page, uri).not.toMatch(ALPHA_ONLY);
      // Not one supplier or product of either company, read from the database itself.
      for (const name of namesInTheData) expect(page, `${uri} holds "${name}"`).not.toContain(name);
    }
    expect(namesInTheData.length).toBeGreaterThan(40);
  });

  it("has no other resource and no prompt to reach another company through, and no template but the screens' own", async () => {
    const client = mcpClient(alpha.accessToken);
    // The only templates are the screens under the address of an earlier build (see src/widgets.ts). The part that
    // varies is a build's short name, never a company, and the page behind it is the same for everybody.
    const { resourceTemplates } = await client.ask<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list");
    // And one more, which the MCP SDK adds for the files of the skills: every address that starts with skill://.
    // Which of them exist is decided for each caller (see tests/tenancy/skills.test.ts).
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual(["skill://{+path}", ...SCREENS.map((screen) => `ui://stockroom/{build}/${screen}.html`)].sort());
    expect(JSON.stringify(resourceTemplates)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(resourceTemplates)).not.toContain(bravo.orgId);

    const first = (await client.ask<{ resources: Listed[] }>("resources/list")).resources[0]?.uri ?? "";
    const screen = first.split("/").at(-1) ?? "";
    const earlier = await client.ask<Read>("resources/read", { uri: `ui://stockroom/0123456789/${screen}` });
    const today = await mcpClient(bravo.accessToken).ask<Read>("resources/read", { uri: first });
    expect(earlier.contents[0]?.text).toBe(today.contents[0]?.text);

    const guesses: [method: string, params: Record<string, unknown>][] = [
      ["prompts/list", {}],
      // What a guess at the other company's data would look like.
      ["resources/read", { uri: `stock://${bravo.orgId}/BRAVO-SECRET` }],
      ["resources/read", { uri: `purchase-orders://${bravo.orgId}/PO-9500` }],
      ["resources/read", { uri: `org:${bravo.orgId}:settings` }],
      // A screen's address with a company in it, or with a path that climbs out.
      ["resources/read", { uri: `ui://stockroom/${bravo.orgId}/${screen}` }],
      ["resources/read", { uri: `ui://stockroom/../${screen}` }],
      ["resources/read", { uri: `ui://stockroom/${screen}?org=${bravo.orgId}` }],
      ["resources/read", { uri: `ui://stockroom/0123456789/${screen}?org=${bravo.orgId}` }],
      ["resources/read", { uri: `ui://stockroom/0123456789/${bravo.orgId}.html` }],
      ["prompts/get", { name: "reorder_review", arguments: { org_id: bravo.orgId } }],
    ];
    for (const [method, params] of guesses) {
      const reply = await client.send<{ resourceTemplates?: unknown[]; prompts?: unknown[] }>(method, params);
      const listed = [...(reply.result?.resourceTemplates ?? []), ...(reply.result?.prompts ?? [])];
      // Either the server refuses, or it lists nothing.
      expect(reply.error !== undefined || (reply.result !== undefined && listed.length === 0 && !method.endsWith("/read") && !method.endsWith("/get")), `${method}: ${JSON.stringify(reply).slice(0, 300)}`).toBe(true);
      // A refusal may repeat the address that was asked for. Apart from that echo, nothing of the other company is in it.
      const withoutTheEcho = JSON.stringify(reply).split(String(params.uri ?? "\u0000")).join("");
      expect(withoutTheEcho, method).not.toMatch(BRAVO_ONLY);
    }
  });

  it("hands a screen's page to nobody without a token", async () => {
    const { resources } = await mcpClient(alpha.accessToken).ask<{ resources: Listed[] }>("resources/list");
    const stranger = mcpClient(null);
    expect((await stranger.raw("resources/list")).status).toBe(401);
    expect((await stranger.raw("resources/read", { uri: resources[0]?.uri })).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// 11. The log
// ---------------------------------------------------------------------------

describe("11. the log", () => {
  it("writes one line for each call, with the caller's own company and nothing of the other's", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    await mcpClient(alpha.accessToken).callTool("list_purchase_orders", { supplier: "Ravi" });
    await mcpClient(bravo.accessToken).callTool("list_purchase_orders", { supplier: "Ravi" });
    // A refusal is a call too.
    await mcpClient(alpha.accessToken).callTool("create_purchase_order", { supplier: BRAVO_OWN.supplier, lines: [{ product: "DET-3", quantity: 1 }] });
    log.mockRestore();

    const calls = lines.filter((line) => line.includes('"tool_call"')).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(calls.map((call) => [call.tenant, call.user, call.tool, call.outcome])).toEqual([
      [`org:${alpha.orgId}`, alpha.userId, "list_purchase_orders", "ok"],
      [`org:${bravo.orgId}`, bravo.userId, "list_purchase_orders", "ok"],
      [`org:${alpha.orgId}`, alpha.userId, "create_purchase_order", "refused"],
    ]);
    for (const call of calls) {
      expect(Object.keys(call).sort()).toEqual(["app", "event", "ms", "outcome", "request", "tenant", "tool", "user"]);
    }
    // No input, no result, no token and no row: not even the name that was searched for.
    expect(lines.join("\n")).not.toMatch(/Ravi|Only In Bravo|DET-3|eyJ|PO-1/);
  });
});

// ---------------------------------------------------------------------------
// 12. What one company records
// ---------------------------------------------------------------------------

describe("12. what one company records in its stockroom", () => {
  const delivery = { po_number: `PO-${DISTRIBUTOR.orderedOrder}`, delivery_note: "DN-CROSS-1", lines: [{ product: "CHILLI-400", quantity: 20 }] };
  const sameCodeInBravo = () =>
    sql(
      "select p.reorder_level, p.unit_cost::float8 as unit_cost, s.lead_time_days from products p join suppliers s on s.org_id = p.org_id and s.supplier_id = p.supplier_id where p.org_id = $1 and p.sku = 'RICE-BAS-5'",
      [bravo.orgId],
    );

  it("changes its own stock, orders and catalogue, and leaves the other company's exactly as they were", async () => {
    const [bravoStock, bravoRows, bravoProduct, alphaStock] = [await stockOf(bravo), await everyRowCountOf(bravo.orgId), await sameCodeInBravo(), await stockOf(alpha)];

    const client = mcpClient(alpha.accessToken);
    const writes: [tool: string, args: Record<string, unknown>][] = [
      ["record_stock_movement", { kind: "goods_out", lines: [{ product: "DET-3", units: 1 }] }],
      ["record_stock_count", { lines: [{ product: "SUGAR-5", counted: 1 }] }],
      ["receive_delivery", delivery],
      ["create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] }],
      ["save_product", { sku: "RICE-BAS-5", reorder_level: 33, unit_cost: 1600 }],
      ["save_supplier", { name: "Ravi Rice Mills", lead_time_days: 9 }],
    ];
    for (const [tool, args] of writes) {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, `${tool}: ${textOf(reply)}`).toBeFalsy();
      expect(JSON.stringify(reply.result), tool).not.toMatch(BRAVO_ONLY);
    }

    // Alpha's own figures moved.
    expect(await stockOf(alpha)).not.toEqual(alphaStock);
    // Nothing of Bravo's did: not a figure, not a row in any table, and not its product or supplier of the same code and number.
    expect(await stockOf(bravo)).toEqual(bravoStock);
    expect(await everyRowCountOf(bravo.orgId)).toEqual(bravoRows);
    expect(await sameCodeInBravo()).toEqual(bravoProduct);
  });

  it("counts a delivery note once in each company: the same note is the other company's own first delivery", async () => {
    type Received = { recorded_before: boolean };
    // Alpha recorded DN-CROSS-1 above. Sent again by Alpha, it is the delivery that is there already.
    expect(dataOf<Received>(await mcpClient(alpha.accessToken).callTool("receive_delivery", delivery)).recorded_before).toBe(true);
    // For Bravo the same note on the same order number is new: its own order, its own delivery.
    const theirs = await mcpClient(bravo.accessToken).callTool("receive_delivery", delivery);
    expect(theirs.result.isError, textOf(theirs)).toBeFalsy();
    expect(dataOf<Received>(theirs).recorded_before).toBe(false);
    expect(JSON.stringify(theirs.result)).not.toMatch(ALPHA_ONLY);
    expect(await sql("select org_id from stock_movements where lower(delivery_note) = 'dn-cross-1' order by org_id")).toEqual([alpha.orgId, bravo.orgId].sort().map((org_id) => ({ org_id })));
  });

  it("numbers its own rows: a new order takes the next number of its own company, whatever the other has", async () => {
    const newest = async (orgId: string) => Number((await sql("select max(po_number)::int as n from purchase_orders where org_id = $1", [orgId]))[0]?.n);
    const [alphaNewest, bravoNewest] = [await newest(alpha.orgId), await newest(bravo.orgId)];
    expect(alphaNewest).not.toBe(bravoNewest);

    const numberOf = async (user: User, supplier: string) =>
      dataOf<{ order: { po_number: string } }>(await mcpClient(user.accessToken).callTool("create_purchase_order", { supplier, lines: [{ product: "DET-3", quantity: 1 }] })).order.po_number;
    expect(await numberOf(alpha, "Clifton Household Supplies")).toBe(`PO-${alphaNewest + 1}`);
    expect(await numberOf(bravo, "Clifton Household Supplies (bravo)")).toBe(`PO-${bravoNewest + 1}`);
  });
});
