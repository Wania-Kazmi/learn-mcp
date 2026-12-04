// The cross-tenant suite: can one company reach another, by any route?
//
// Two companies, Alpha and Bravo, in the same tables. Each test acts as one
// of them and tries to reach the other. A test passes only when the attempt
// fails.
//
// Every route in TENANCY.md has a group here: the two companies' rows side by
// side, every tool, guessed names and ids, the names that start with a
// company, a query with no WHERE clause, an input that names a company,
// connecting as a company one does not belong to, and cursors. Removal and
// demotion are in company-life.test.ts.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { QUESTION_NAMES } from "../../src/questions";
import { GROUPINGS } from "../../src/summary";
import { writeCursor } from "../../src/cursor";
import { seal } from "../../src/seal";
import { connect, newUser } from "../../test/connect";
import { type ToolReply, dataOf, mcpClient, textOf } from "../../test/mcp";
import { sql, sqlAsServer } from "../../test/sales-db";
import { ALPHA_EXTRA_REVENUE, ALPHA_ONLY, ALPHA_OWN, ALPHA_REVENUE, BRAVO_EXTRA_REVENUE, BRAVO_ONLY, BRAVO_OWN, BRAVO_REVENUE, BRAVO_SELLS_TIMES, type User, alphaAndBravo } from "./two-companies";
import { GOOD_ARGUMENTS } from "../../test/every-tool";

let alpha: User;
let bravo: User;

beforeAll(async () => {
  // Fixed at 15 November 2026, so "this_year" is 2026, the year of each company's own order.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  ({ alpha, bravo } = await alphaAndBravo());
});

afterAll(() => {
  vi.useRealTimers();
});

const TABLES = ["categories", "customers", "products", "orders", "order_items", "company_settings", "company_playbooks", "policy_documents", "policy_passages", "tenants"] as const;

/** Every tool that reads, with every kind of argument, including ones that ask for what only the other company has. */
function everyCall(): [tool: string, args: Record<string, unknown>][] {
  const times = [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }];
  return [
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
    ...GROUPINGS.flatMap((group_by) => times.map((time): [string, Record<string, unknown>] => ["get_sales_summary", { group_by, limit: 50, ...time }])),
    ...times.map((time): [string, Record<string, unknown>] => ["list_orders", { limit: 50, ...time }]),
    ["list_orders", { customer: "Only In", limit: 50 }],
    ["list_orders", { customer: "Stores", limit: 50 }],
    ["list_orders", { customer: "Traders", limit: 50 }],
    ["list_orders", { product: "Secret", limit: 50 }],
    // One order by its number: a number both have, each company's own, and one nobody has.
    ["get_order", { order_no: "SO-1001" }],
    ["get_order", { order_no: "SO-9001" }],
    ["get_order", { order_no: "SO-9002" }],
    ["get_order", { order_no: "SO-9999" }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_company_playbook", {}],
    // The order form lists the company's own customers and products: all of them, and by a part of a name.
    ["open_order_form", {}],
    ["open_order_form", { customer: "Only In" }],
    ["open_order_form", { customer: "Stores" }],
  ];
}

/** Makes every call as one user, checks that each one worked, and returns all the replies as one text. */
async function everythingSeenBy(user: User): Promise<string> {
  const client = mcpClient(user.accessToken);
  const replies: string[] = [];
  for (const [tool, args] of everyCall()) {
    const reply = await client.callTool(tool, args);
    expect(reply.result.isError, `${tool} ${JSON.stringify(args)}: ${textOf(reply)}`).toBeFalsy();
    replies.push(JSON.stringify(reply.result));
  }
  return replies.join("\n");
}

/** The revenue a company sees, by the tool that adds everything up. */
async function revenueSeenBy(user: User): Promise<number> {
  const reply = await mcpClient(user.accessToken).callTool("get_sales_summary", { group_by: "month" });
  return dataOf<{ totals: { revenue: number } }>(reply).totals.revenue;
}

/** Follows the cursor through every page, and returns every order number. */
async function everyOrderNumber(user: User): Promise<string[]> {
  const client = mcpClient(user.accessToken);
  const numbers: string[] = [];
  let cursor: string | null = null;
  do {
    const reply = await client.callTool("list_orders", cursor ? { cursor } : { limit: 50 });
    const page = dataOf<{ orders: { order_no: string }[]; nextCursor: string | null }>(reply);
    numbers.push(...page.orders.map((order) => order.order_no));
    cursor = page.nextCursor;
  } while (cursor);
  return numbers;
}

// ---------------------------------------------------------------------------
// 1. The same tables
// ---------------------------------------------------------------------------

describe("1. two companies in the same tables, under the same ids", () => {
  it("really holds both companies' rows side by side, so every check below could have failed", async () => {
    // A copy of the sample data keeps its ids and its numbers. Customer 1 and order SO-1001 exist once for each
    // company, in the same table, and only org_id tells them apart.
    const both = [alpha.orgId, bravo.orgId];
    expect(await sql("select count(*)::int as n from customers where customer_id = 1 and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
    expect(await sql("select count(*)::int as n from orders where order_no = 'SO-1001' and org_id in ($1, $2)", both)).toEqual([{ n: 2 }]);
  });

  it("gives each company its own figures", async () => {
    expect(await revenueSeenBy(alpha)).toBe(ALPHA_REVENUE);
    expect(await revenueSeenBy(bravo)).toBe(BRAVO_REVENUE);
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
    for (const marker of [ALPHA_OWN.customer, ALPHA_OWN.city, ALPHA_OWN.product, "SO-9001"]) expect(alphaSees, marker).toContain(marker);
    for (const marker of [BRAVO_OWN.customer, BRAVO_OWN.city, BRAVO_OWN.product, "SO-9002", "(bravo)"]) expect(bravoSees, marker).toContain(marker);
  });

  it("pages through every one of a company's own orders and never meets the other's", async () => {
    const [alphaOrders, bravoOrders] = [await everyOrderNumber(alpha), await everyOrderNumber(bravo)];

    // 123 from the sample data, and one of its own, each seen exactly once.
    for (const orders of [alphaOrders, bravoOrders]) {
      expect(orders).toHaveLength(124);
      expect(new Set(orders).size).toBe(124);
    }
    expect(alphaOrders).toContain("SO-9001");
    expect(alphaOrders).not.toContain("SO-9002");
    expect(bravoOrders).toContain("SO-9002");
    expect(bravoOrders).not.toContain("SO-9001");
  });

  it("answers each company with its own figures when 50 pairs of calls arrive at once", async () => {
    const answers = await Promise.all(Array.from({ length: 50 }, () => [revenueSeenBy(alpha), revenueSeenBy(bravo)]).flat());

    for (let pair = 0; pair < 50; pair++) {
      expect(answers[pair * 2], `pair ${pair}, alpha`).toBe(ALPHA_REVENUE);
      expect(answers[pair * 2 + 1], `pair ${pair}, bravo`).toBe(BRAVO_REVENUE);
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 3. Guessing
// ---------------------------------------------------------------------------

describe("3. guessing what belongs to the other company", () => {
  /** What a tool says when asked to record an order for a customer and a product, with what was typed taken out. */
  async function tryToOrder(user: User, customer: string, product: string): Promise<string> {
    const reply = await mcpClient(user.accessToken).callTool("create_order", { customer, items: [{ product, quantity: 1 }] });
    expect(reply.result.isError, textOf(reply)).toBe(true);
    return textOf(reply).replaceAll(customer, "(customer)").replaceAll(product, "(product)");
  }

  it("says 'not found' in the same words for the other company's customer and for one that exists nowhere", async () => {
    // A single different word would tell one company that the other has such a customer.
    expect(await tryToOrder(alpha, BRAVO_OWN.customer, "Cooking Oil 5L")).toBe(await tryToOrder(alpha, "Only In Nobodys Stores", "Cooking Oil 5L"));
    expect(await tryToOrder(alpha, BRAVO_OWN.email, "Cooking Oil 5L")).toBe(await tryToOrder(alpha, "buyer@nobodyonly.example", "Cooking Oil 5L"));
    expect(await tryToOrder(bravo, ALPHA_OWN.customer, "Cooking Oil 5L (bravo)")).toBe(await tryToOrder(bravo, "Only In Nobodys Traders", "Cooking Oil 5L (bravo)"));
  });

  it("says the same for the other company's product", async () => {
    expect(await tryToOrder(alpha, "Lahore Traders", BRAVO_OWN.product)).toBe(await tryToOrder(alpha, "Lahore Traders", "Nobodys Secret"));
    expect(await tryToOrder(bravo, "Lahore Traders (bravo)", ALPHA_OWN.product)).toBe(await tryToOrder(bravo, "Lahore Traders (bravo)", "Nobodys Secret"));
  });

  it("finds no order by searching for the other company's customer, product or order number", async () => {
    const search = async (user: User, args: Record<string, unknown>) =>
      dataOf<{ matching: { orders: number } }>(await mcpClient(user.accessToken).callTool("list_orders", args)).matching.orders;

    expect(await search(alpha, { customer: "Only In Bravo" })).toBe(0);
    expect(await search(alpha, { product: "Bravo Secret" })).toBe(0);
    expect(await search(bravo, { customer: "Only In Alpha" })).toBe(0);
    expect(await search(bravo, { product: "Alpha Secret" })).toBe(0);
    // Each finds its own, so the searches work.
    expect(await search(alpha, { customer: "Only In Alpha" })).toBe(1);
    expect(await search(bravo, { customer: "Only In Bravo" })).toBe(1);
  });

  it("does not find the other company's order by its number, and says so in the same words as for a number nobody has", async () => {
    type Found = { order_no: string; customer: string; total: number } | null;
    const look = async (user: User, order_no: string) => {
      const reply = await mcpClient(user.accessToken).callTool("get_order", { order_no });
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      return { words: textOf(reply), order: dataOf<{ order: Found }>(reply).order };
    };

    // SO-9002 is Bravo's own order, SO-9001 is Alpha's own, and nobody has SO-9999.
    expect((await look(alpha, "SO-9002")).order).toBeNull();
    // The very same words, which do not even repeat the number that was asked for.
    expect((await look(alpha, "SO-9002")).words).toBe((await look(alpha, "SO-9999")).words);
    expect((await look(alpha, "SO-9002")).words).not.toContain("SO-9002");
    expect((await look(bravo, "SO-9001")).order).toBeNull();
    expect((await look(bravo, "SO-9001")).words).toBe((await look(bravo, "SO-9999")).words);
    // Each company finds its own, so the tool works.
    expect((await look(alpha, "SO-9001")).order).toMatchObject({ customer: ALPHA_OWN.customer, total: ALPHA_EXTRA_REVENUE });
    expect((await look(bravo, "SO-9002")).order).toMatchObject({ customer: BRAVO_OWN.customer, total: BRAVO_EXTRA_REVENUE });

    // A number BOTH companies have, because a copy keeps its numbers. Each gets its own order.
    const [ours, theirs] = [await look(alpha, "SO-1001"), await look(bravo, "SO-1001")];
    expect(ours.order?.customer).not.toMatch(/\(/);
    expect(theirs.order?.customer).toMatch(/ \(bravo\)$/);
    expect(theirs.order?.total).toBe((ours.order?.total ?? 0) * BRAVO_SELLS_TIMES);
  });

  it("finds no row by a guessed id, as the server's database user", async () => {
    // Order 9002 is Bravo's own. Order 9001 is Alpha's.
    const byId = "select count(*)::int as n from orders where order_id = $1::int";
    // forTenant would refuse a query whose first value is not the company. This goes straight to the database.
    expect(await sqlAsServer(alpha.orgId, byId, [9002])).toEqual([{ n: 0 }]);
    expect(await sqlAsServer(bravo.orgId, byId, [9001])).toEqual([{ n: 0 }]);
    expect(await sqlAsServer(bravo.orgId, byId, [9002])).toEqual([{ n: 1 }]);
    expect(await sqlAsServer(alpha.orgId, byId, [9001])).toEqual([{ n: 1 }]);
    // An id both companies have (copies share ids) shows each company one row: its own.
    expect(await sqlAsServer(alpha.orgId, "select count(*)::int as n from orders where order_id = 1")).toEqual([{ n: 1 }]);
  });
});

// ---------------------------------------------------------------------------
// 4. Each company's own settings, and the names that start with a company
// ---------------------------------------------------------------------------

describe("4. each company's own settings, and the names that start with a company", () => {
  const settingsOf = async (user: User) => dataOf<{ settings: { currency: string; salesThreshold: number } | null }>(await mcpClient(user.accessToken).callTool("get_company_settings")).settings;
  const set = (user: User, currency: string, sales_threshold: number) =>
    mcpClient(user.accessToken).callTool("update_company_settings", { currency, fiscal_year_start_month: 7, sales_threshold });
  const rows = () => sql("select org_id, currency, sales_threshold::int as threshold from company_settings where org_id in ($1, $2) order by currency", [alpha.orgId, bravo.orgId]);

  it("keeps each company's settings apart", async () => {
    await set(alpha, "PKR", 10_000);
    await set(bravo, "USD", 2_000_000);

    expect(await settingsOf(alpha)).toMatchObject({ currency: "PKR", salesThreshold: 10_000 });
    expect(await settingsOf(bravo)).toMatchObject({ currency: "USD", salesThreshold: 2_000_000 });
  });

  it("changes only its own company's settings", async () => {
    await set(alpha, "PKR", 20_000);

    expect(await settingsOf(alpha)).toMatchObject({ currency: "PKR", salesThreshold: 20_000 });
    expect(await settingsOf(bravo)).toMatchObject({ currency: "USD", salesThreshold: 2_000_000 });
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
        expect(await sqlAsServer(user.orgId, all), table).toEqual(expected);
      }
      // And with no company set, nothing.
      expect(await sqlAsServer(null, all), table).toEqual([{ n: 0 }]);
    }
  });

  it("refuses a row written for the other company", async () => {
    const add = "insert into orders (org_id, order_no, customer_id, ordered_on) values ($1, 'SO-PLANTED', 1, '2026-11-01')";
    await expect(sqlAsServer(alpha.orgId, add, [bravo.orgId])).rejects.toThrow(/row-level security policy/);
    await expect(sqlAsServer(bravo.orgId, add, [alpha.orgId])).rejects.toThrow(/row-level security policy/);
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

    const before = Number((await sql("select count(*)::int as n from orders where org_id = $1", [alpha.orgId]))[0]?.n);
    for (const tool of tools) {
      for (const field of ["org_id", "orgId", "company_id", "tenant_id", "tenant", "user_id", "userId"]) {
        const reply = await client.callTool(tool, { ...GOOD_ARGUMENTS[tool], [field]: bravo.orgId });
        expect(reply.result.isError, `${tool} with ${field}`).toBe(true);
        expect(textOf(reply), `${tool} with ${field}`).toContain(`does not take: ${field}`);
        expect(reply.result.structuredContent, `${tool} with ${field}`).toBeUndefined();
      }
    }
    // Nothing was written while being refused.
    expect(Number((await sql("select count(*)::int as n from orders where org_id = $1", [alpha.orgId]))[0]?.n)).toBe(before);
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
    const response = await client.raw("tools/call", { name: "get_sales_summary", arguments: { group_by: "month" } }, undefined, {
      "X-Tenant": bravo.orgId,
      "X-Org-Id": bravo.orgId,
      "X-Company": bravo.orgId,
    });
    const body = (await response.json()) as { result: ToolReply["result"] };
    expect((body.result.structuredContent as { totals: { revenue: number } }).totals.revenue).toBe(ALPHA_REVENUE);
  });
});

// ---------------------------------------------------------------------------
// 8. Cursors
// ---------------------------------------------------------------------------

describe("8. a cursor made for somebody else", () => {
  const place = { search: {}, from: null, to: null, afterDay: "2026-11-01", afterOrderNo: "SO-9999", shown: 0, limit: 3 };

  it("is refused by list_orders, whoever it was made for", async () => {
    const real = dataOf<{ nextCursor: string }>(await mcpClient(bravo.accessToken).callTool("list_orders", { limit: 3 })).nextCursor;
    const others = [real, await writeCursor(bravo, place), await writeCursor({ orgId: alpha.orgId, userId: "a-colleague" }, place), await writeCursor({ orgId: bravo.orgId, userId: alpha.userId }, place)];

    for (const cursor of others) {
      const reply = await mcpClient(alpha.accessToken).callTool("list_orders", { cursor });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toContain("Call list_orders again without a cursor");
      expect(JSON.stringify(reply.result)).not.toMatch(BRAVO_ONLY);
    }
    // Bravo's own cursor works for Bravo.
    expect((await mcpClient(bravo.accessToken).callTool("list_orders", { cursor: real })).result.isError).toBeFalsy();
  });

  it("is refused by list_company_members too", async () => {
    const theirs = await seal(bravo, "list_company_members cursor", "0");
    const wrongTool = await seal(alpha, "list_orders cursor", "0");
    for (const cursor of [theirs, wrongTool, "1", "0"]) {
      const reply = await mcpClient(alpha.accessToken).callTool("list_company_members", { cursor });
      expect(reply.result.isError, cursor).toBe(true);
      expect(textOf(reply), cursor).toContain("not a cursor this server gave you");
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Each company's own rules, and the log
// ---------------------------------------------------------------------------

describe("9. one company's rule is never applied to another company's data", () => {
  it("compares each new order with its own company's threshold", async () => {
    // Alpha's threshold is 20,000 and Bravo's is 2,000,000 (set in group 4).
    const order = async (user: User, customer: string, product: string) =>
      dataOf<{ order: { total: number; largeSale: boolean | null; salesThreshold: number | null } }>(
        await mcpClient(user.accessToken).callTool("create_order", { customer, items: [{ product, quantity: 10 }] }),
      ).order;

    // The same order, worth 31,500: large for Alpha, not for Bravo.
    expect(await order(alpha, "Lahore Traders", "Cooking Oil 5L")).toMatchObject({ total: 31500, largeSale: true, salesThreshold: 20_000 });
    expect(await order(bravo, "Lahore Traders (bravo)", "Cooking Oil 5L (bravo)")).toMatchObject({ total: 31500, largeSale: false, salesThreshold: 2_000_000 });

    // A company that has set nothing has no rule, and none is borrowed.
    const plain = await newUser("Plain Admin");
    const { seedCompany } = await import("../../test/sales-db");
    await seedCompany(plain.orgId);
    expect(await order(plain, "Lahore Traders", "Cooking Oil 5L")).toMatchObject({ total: 31500, largeSale: null, salesThreshold: null });
  });
});

describe("10. resources and prompts", () => {
  type Listed = { uri: string; name: string; mimeType?: string };
  type Read = { contents: { uri: string; mimeType?: string; text?: string }[] };

  it("has five pages for its screens, and they are the same for every company", async () => {
    const [forAlpha, forBravo] = await Promise.all([
      mcpClient(alpha.accessToken).ask<{ resources: Listed[] }>("resources/list"),
      mcpClient(bravo.accessToken).ask<{ resources: Listed[] }>("resources/list"),
    ]);
    // The same list for both companies: the five screens, and the pages of the two skills. What the skills'
    // pages hold is in tests/tenancy/skills.test.ts.
    expect(forAlpha.resources).toEqual(forBravo.resources);
    expect(forAlpha.resources.map((resource) => resource.name)).toEqual(["Orders table", "Sales chart", "Order form", "Dashboard", "Your plan", "monthly-sales-review", "company-playbook"]);
    const screens = forAlpha.resources.filter((resource) => resource.uri.startsWith("ui://"));
    expect(screens).toHaveLength(5);

    const namesInTheData = [
      ...(await sql("select name from customers where org_id = $1 union select email from customers where org_id = $1 union select name from products where org_id = $1", [alpha.orgId])),
      ...(await sql("select name from customers where org_id = $1 union select email from customers where org_id = $1 union select name from products where org_id = $1", [bravo.orgId])),
    ].map((row) => String(row.name));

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

      // And it holds nothing of anybody's: no company, no person, no customer, no order.
      for (const user of [alpha, bravo]) {
        expect(page, uri).not.toContain(user.orgId);
        expect(page, uri).not.toContain(user.userId);
        expect(page, uri).not.toContain(user.email);
      }
      expect(page, uri).not.toMatch(BRAVO_ONLY);
      expect(page, uri).not.toMatch(ALPHA_ONLY);
      // Not one customer, product or email address of either company, read from the database itself.
      for (const name of namesInTheData) expect(page, `${uri} holds "${name}"`).not.toContain(name);
    }
    expect(namesInTheData.length).toBeGreaterThan(50);
  });

  it("has no other resource and no prompt to reach another company through, and no template but the screens' own", async () => {
    const client = mcpClient(alpha.accessToken);

    // The only templates are the six screens under the address of an earlier build (see src/widgets.ts).
    // The part that varies is a build's short name, never a company, and the page behind it is the same for everybody.
    const { resourceTemplates } = await client.ask<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list");
    // And one more, which the MCP SDK adds for the files of the skills: every address that starts with skill://.
    // Which of them exist is decided for each caller (see tests/tenancy/skills.test.ts).
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual(["skill://{+path}", "ui://stockroom/{build}/dashboard.html", "ui://stockroom/{build}/my-plan.html", "ui://stockroom/{build}/order-form.html", "ui://stockroom/{build}/orders-table.html", "ui://stockroom/{build}/sales-chart.html"]);
    expect(JSON.stringify(resourceTemplates)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(resourceTemplates)).not.toContain(bravo.orgId);
    const earlier = await client.ask<Read>("resources/read", { uri: "ui://stockroom/0123456789/orders-table.html" });
    const today = await mcpClient(bravo.accessToken).ask<Read>("resources/read", { uri: (await client.ask<{ resources: Listed[] }>("resources/list")).resources[0]?.uri });
    expect(earlier.contents[0]?.text).toBe(today.contents[0]?.text);

    const guesses: [method: string, params: Record<string, unknown>][] = [
      ["prompts/list", {}],
      // What a guess at the other company's data would look like.
      ["resources/read", { uri: `notes://${bravo.orgId}/1` }],
      ["resources/read", { uri: `orders://${bravo.orgId}/SO-9002` }],
      ["resources/read", { uri: `org:${bravo.orgId}:settings` }],
      // A screen's address with a company in it, or with a path that climbs out.
      ["resources/read", { uri: `ui://stockroom/${bravo.orgId}/orders-table.html` }],
      ["resources/read", { uri: "ui://stockroom/../orders-table.html" }],
      ["resources/read", { uri: `ui://stockroom/orders-table.html?org=${bravo.orgId}` }],
      ["resources/read", { uri: `ui://stockroom/0123456789/orders-table.html?org=${bravo.orgId}` }],
      ["resources/read", { uri: `ui://stockroom/0123456789/${bravo.orgId}.html` }],
      ["prompts/get", { name: "summarize_notes", arguments: { org_id: bravo.orgId } }],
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

describe("11. the log", () => {
  it("writes one line for each call, with the caller's own company and nothing of the other's", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    await mcpClient(alpha.accessToken).callTool("list_orders", { customer: "Lahore" });
    await mcpClient(bravo.accessToken).callTool("list_orders", { customer: "Lahore" });
    // A refusal is a call too.
    await mcpClient(alpha.accessToken).callTool("create_order", { customer: BRAVO_OWN.customer, items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
    log.mockRestore();

    const calls = lines.filter((line) => line.includes('"tool_call"')).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(calls.map((call) => [call.tenant, call.user, call.tool, call.outcome])).toEqual([
      [`org:${alpha.orgId}`, alpha.userId, "list_orders", "ok"],
      [`org:${bravo.orgId}`, bravo.userId, "list_orders", "ok"],
      [`org:${alpha.orgId}`, alpha.userId, "create_order", "refused"],
    ]);
    for (const call of calls) {
      expect(Object.keys(call).sort()).toEqual(["app", "event", "ms", "outcome", "request", "tenant", "tool", "user"]);
    }
    // No input, no result, no token and no row: not even the name that was searched for.
    expect(lines.join("\n")).not.toMatch(/Lahore|Only In Bravo|Cooking Oil|eyJ|SO-1/);
  });
});
