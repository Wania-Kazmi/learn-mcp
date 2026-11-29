// Privacy between companies. If any test here fails, one customer could see
// another customer's sales, so the step is not done.
//
// Two companies each get a copy of the sample data. One of them, "the rival",
// also gets a customer and an order that nobody else has. The first company
// must never see them, whatever it asks.
//
// A copy has the same ids as the original. So a join that forgot the company
// would pair our rows with the rival's rows of the same id, and the result
// would look like ordinary data. To make that visible, every name of the
// rival's is marked "(rival)" and every quantity of the rival's is a thousand
// times ours. Then our answers are compared before and after the rival
// arrives: not one figure may change.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { type Browser, type Connection, connect, newUser } from "./connect";
import { dataOf, mcpClient } from "./mcp";
import { seedCompany, sql } from "./sales-db";

type Row = Record<string, string | number | null>;
type Answer = { rows: Row[] };
type Schema = { tables: { name: string; rowsInYourCompany: number }[] };

const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "recent_orders",
  "repeat_customers",
  "slow_products",
  "price_changes",
];
const COMPARISONS = ["customer_cities", "revenue_by_product", "revenue_by_category", "total_revenue"];

/** What only the rival company has. None of it may ever reach another company. */
const RIVAL_ONLY = /Only In Rival Traders|Gwadar|SO-9001|Secret Product|\(rival\)/;

/** Puts a user into another company as a member, the way a company sign-in would. */
async function addToCompany(userId: string, orgId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), orgId, userId, new Date().toISOString())
    .run();
}

async function ask(user: Connection, question: string, more: Record<string, unknown> = {}): Promise<Row[]> {
  const reply = await mcpClient(user.accessToken).callTool("answer_business_question", { question, limit: 50, ...more });
  return dataOf<Answer>(reply).rows;
}

const total = (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row.revenue), 0);

/**
 * Everything the three tools can say to one user, as one value to compare:
 * all ten questions, all four comparisons, and the row counts.
 */
async function everyAnswer(user: Connection): Promise<Record<string, unknown>> {
  const client = mcpClient(user.accessToken);
  const answers: Record<string, unknown> = {};
  for (const question of QUESTIONS) {
    answers[`question ${question}`] = dataOf(await client.callTool("answer_business_question", { question, limit: 50 }));
  }
  for (const comparison of COMPARISONS) {
    // A question and a comparison may share a name, so each kind is labelled.
    answers[`comparison ${comparison}`] = dataOf(await client.callTool("compare_designs", { comparison }));
  }
  answers.schema = dataOf(await client.callTool("describe_schema"));
  return answers;
}

let ours: Connection & { browser: Browser };
let rival: Connection & { browser: Browser };
/** What our company was told before the rival had any data. */
let oursBeforeTheRival: Record<string, unknown>;

beforeAll(async () => {
  [ours, rival] = await Promise.all([newUser("Our Admin"), newUser("Rival Admin")]);
  await seedCompany(ours.orgId);
  oursBeforeTheRival = await everyAnswer(ours);

  // The rival's copy: the same ids as ours, and nothing else the same.
  await seedCompany(rival.orgId);
  for (const table of ["categories", "customers", "products"]) {
    await sql(`update ${table} set name = name || ' (rival)' where org_id = $1`, [rival.orgId]);
  }
  await sql("update order_items set quantity = quantity * 1000 where org_id = $1", [rival.orgId]);

  // The rival's own business: a customer, a product and a very large order.
  await sql("insert into customers (org_id, customer_id, name, email, city) values ($1, 9001, 'Only In Rival Traders', 'buyer@rivalonly.example', 'Gwadar')", [rival.orgId]);
  await sql("insert into products (org_id, product_id, category_id, name, list_price) values ($1, 9001, 1, 'Secret Product', 5000)", [rival.orgId]);
  await sql("insert into orders (org_id, order_id, order_no, customer_id, ordered_on) values ($1, 9001, 'SO-9001', 9001, '2026-10-20')", [rival.orgId]);
  await sql("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, 9001, 9001, 1000, 5000)", [rival.orgId]);
});

describe("one company cannot see another company's sales", () => {
  it("gives exactly the same answers after a rival with the same ids arrives", async () => {
    const now = await everyAnswer(ours);

    // Compared one by one, so a failure names the question that changed.
    for (const name of Object.keys(oursBeforeTheRival)) expect(now[name], name).toEqual(oursBeforeTheRival[name]);
    expect(Object.keys(now)).toHaveLength(QUESTIONS.length + COMPARISONS.length + 1);
  });

  it("answers every business question without a single row of the rival's", async () => {
    for (const question of QUESTIONS) {
      const rows = await ask(ours, question);
      expect(rows.length, question).toBeGreaterThan(0);
      expect(JSON.stringify(rows), question).not.toMatch(RIVAL_ONLY);
    }
  });

  it("runs every comparison without a single row of the rival's", async () => {
    for (const comparison of COMPARISONS) {
      const reply = await mcpClient(ours.accessToken).callTool("compare_designs", { comparison });
      expect(JSON.stringify(reply.result), comparison).not.toMatch(RIVAL_ONLY);
    }
  });

  it("adds up only its own money", async () => {
    // The rival sells a thousand times as much, plus one order of 5,000,000.
    // Any of it would show in our total.
    expect(total(await ask(ours, "monthly_revenue"))).toBe(6406310);
    expect(total(await ask(rival, "monthly_revenue"))).toBe(6406310 * 1000 + 5000000);
  });

  it("lets the rival see its own data, so it really is there", async () => {
    const best = await ask(rival, "best_customers");
    expect(best[0]).toMatchObject({ customer: "Lahore Traders (rival)", revenue: 1000270 * 1000 });
    expect(best.find((row) => row.customer === "Only In Rival Traders")).toMatchObject({ city: "Gwadar", revenue: 5000000 });
  });

  it("counts only its own rows when describing the schema", async () => {
    const counts = async (user: Connection) => {
      const { tables } = dataOf<Schema>(await mcpClient(user.accessToken).callTool("describe_schema"));
      return Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]));
    };

    expect(await counts(ours)).toMatchObject({ customers: 12, products: 15, orders: 123, order_items: 296 });
    expect(await counts(rival)).toMatchObject({ customers: 13, products: 16, orders: 124, order_items: 297 });
  });

  it("shows a brand-new company nothing at all, not even the sample company's data", async () => {
    const newcomer = await newUser("Newcomer");

    for (const question of QUESTIONS) {
      // The list of slow products shows a company's own products, and a new company has none.
      expect(await ask(newcomer, question), question).toEqual([]);
    }
    const { tables } = dataOf<Schema>(await mcpClient(newcomer.accessToken).callTool("describe_schema"));
    expect(tables.every((table) => table.rowsInYourCompany === 0)).toBe(true);
  });
});

describe("one person in two companies", () => {
  it("makes them choose one, and puts only that one in the token", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, ours.orgId);

    const inOwn = await connect(guest.browser, { company: "Guest's company" });
    const inOurs = await connect(guest.browser, { company: "Our Admin's company" });

    expect(inOwn.orgId).toBe(guest.orgId);
    expect(inOurs.orgId).toBe(ours.orgId);
    expect(inOwn.userId).toBe(inOurs.userId);
  });

  it("shows them the sales of the company they connected as, and no other", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, ours.orgId);
    const inOwn = await connect(guest.browser, { company: "Guest's company" });
    const inOurs = await connect(guest.browser, { company: "Our Admin's company" });

    // Connected as our company, the guest sees our sales.
    expect(total(await ask(inOurs, "monthly_revenue"))).toBe(6406310);
    // Connected as their own, empty company, the same person sees nothing.
    expect(await ask(inOwn, "monthly_revenue")).toEqual([]);
  });

  it("does not let a person choose a company they do not belong to", async () => {
    const outsider = await newUser("Outsider");

    const response = await outsider.browser.fetch("/api/auth/organization/set-active", {
      json: { organizationId: ours.orgId },
    });
    expect(response.ok).toBe(false);

    const again = await connect(outsider.browser);
    expect(again.orgId).toBe(outsider.orgId);
  });
});

describe("what a tool can be given", () => {
  it("takes no company, no user and no SQL as input in any tool", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();

    for (const tool of tools) {
      const inputs = Object.keys((tool.inputSchema as { properties?: object }).properties ?? {});
      for (const input of inputs) {
        expect(input, `${tool.name} takes "${input}"`).not.toMatch(/org|company|tenant|user|owner|member|sql|query|table|where/i);
      }
    }
  });

  it("only takes a question, a comparison, a period and a limit, each from a fixed list or range", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const inputsOf = (name: string) =>
      Object.keys((tools.find((tool) => tool.name === name)?.inputSchema as { properties?: object }).properties ?? {}).sort();

    expect(inputsOf("describe_schema")).toEqual([]);
    expect(inputsOf("answer_business_question")).toEqual(["limit", "period", "question"]);
    expect(inputsOf("compare_designs")).toEqual(["comparison"]);
  });
});
