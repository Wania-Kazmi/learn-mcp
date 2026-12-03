// Who a call is answered for.
//
// data-matrix.test.ts proves that one company's rows cannot reach another by
// any route. This file is about the caller: the company comes from the token
// and from nowhere else, a person in two companies gets the one they
// connected as, and no tool can be handed a company.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { RIVAL_ONLY, type User, twoCompanies } from "./companies";
import { type Connection, connect, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";

type Row = Record<string, string | number | null>;
type Schema = { tables: { name: string; rowsInYourCompany: number }[] };
type Summary = { totals: { orders: number; revenue: number } };
type Recorded = { order: { order_no: string } };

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

/** Puts a user into another company as a member, the way a company sign-in would. */
async function addToCompany(userId: string, orgId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), orgId, userId, new Date().toISOString())
    .run();
}

const totalsOf = async (user: Connection) =>
  dataOf<Summary>(await mcpClient(user.accessToken).callTool("get_sales_summary", { group_by: "month" })).totals;

let ours: User;
let rival: User;

beforeAll(async () => {
  ({ ours, rival } = await twoCompanies());
});

describe("a company's own view", () => {
  it("counts only its own rows when describing the schema", async () => {
    const counts = async (user: Connection) => {
      const { tables } = dataOf<Schema>(await mcpClient(user.accessToken).callTool("describe_schema"));
      return Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]));
    };

    expect(await counts(ours)).toMatchObject({ customers: 12, products: 15, orders: 123, order_items: 296 });
    expect(await counts(rival)).toMatchObject({ customers: 13, products: 16, orders: 124, order_items: 297 });
  });

  it("shows a brand-new company nothing at all, not even the sample company's data", async () => {
    const newcomer = mcpClient((await newUser("Newcomer")).accessToken);

    for (const question of QUESTIONS) {
      const reply = await newcomer.callTool("answer_business_question", { question, limit: 50 });
      expect(dataOf<{ rows: Row[] }>(reply).rows, question).toEqual([]);
    }
    for (const group_by of ["month", "product", "customer"]) {
      const reply = await newcomer.callTool("get_sales_summary", { group_by });
      expect(dataOf<Summary & { rows: Row[] }>(reply), group_by).toMatchObject({ totals: { orders: 0, revenue: 0 }, rows: [] });
    }
    const listed = await newcomer.callTool("list_orders");
    expect(dataOf<{ orders: Row[] }>(listed).orders).toEqual([]);
    expect(textOf(listed)).toContain("Your company has no orders yet.");

    const { tables } = dataOf<Schema>(await newcomer.callTool("describe_schema"));
    expect(tables.every((table) => table.rowsInYourCompany === 0)).toBe(true);
  });

  it("cannot record an order for a customer of the sample company, which a new company does not have", async () => {
    const newcomer = mcpClient((await newUser("Newcomer")).accessToken);
    const reply = await newcomer.callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain('No customer "Lahore Traders" was found');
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
    expect(await totalsOf(inOurs)).toMatchObject({ orders: 123, revenue: 6406310 });
    // Connected as their own, empty company, the same person sees nothing.
    expect(await totalsOf(inOwn)).toMatchObject({ orders: 0, revenue: 0 });
  });

  it("records their order in the company they connected as, under their own name", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, rival.orgId);
    const inRival = await connect(guest.browser, { company: "Rival Admin's company" });

    const reply = await mcpClient(inRival.accessToken).callTool("create_order", {
      customer: "Only In Rival Traders",
      items: [{ product: "Secret Product", quantity: 1 }],
    });
    const { order } = dataOf<Recorded>(reply);

    const rows = await sql("select org_id, created_by from orders where order_no = $1 and created_by = $2", [order.order_no, guest.userId]);
    expect(rows).toEqual([{ org_id: rival.orgId, created_by: guest.userId }]);
    // Our company is untouched, and still sees nothing of it.
    expect(await totalsOf(ours)).toMatchObject({ orders: 123, revenue: 6406310 });
    expect(JSON.stringify((await mcpClient(ours.accessToken).callTool("list_orders", { limit: 50 })).result)).not.toMatch(RIVAL_ONLY);
  });

  it("stops answering a person who was removed from the company, on their very next call", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, ours.orgId);
    const inOurs = await connect(guest.browser, { company: "Our Admin's company" });
    expect(await totalsOf(inOurs)).toMatchObject({ orders: 123 });

    await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(guest.userId, ours.orgId).run();

    // The token is still valid for ten minutes. The membership is checked on every call.
    const refused = await mcpClient(inOurs.accessToken)
      .callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })
      .catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    expect(await totalsOf(ours)).toMatchObject({ orders: 123 });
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
        expect(input, `${tool.name} takes "${input}"`).not.toMatch(/org|company|tenant|user|owner|member|sql|query|table|where|price/i);
      }
    }
  });

  it("takes exactly these inputs, each from a fixed list, a range or a short text", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const inputsOf = (name: string) =>
      Object.keys((tools.find((tool) => tool.name === name)?.inputSchema as { properties?: object }).properties ?? {}).sort();

    expect(inputsOf("describe_schema")).toEqual([]);
    expect(inputsOf("answer_business_question")).toEqual(["limit", "period", "question"]);
    expect(inputsOf("list_orders")).toEqual(["cursor", "customer", "from_date", "limit", "period", "product", "to_date"]);
    expect(inputsOf("get_sales_summary")).toEqual(["from_date", "group_by", "limit", "period", "to_date"]);
    // A note on an order (step 16), written by a person and shown as data.
    expect(inputsOf("create_order")).toEqual(["customer", "items", "note", "ordered_on"]);
    expect(inputsOf("list_company_members")).toEqual(["cursor", "limit"]);
    expect(inputsOf("search_sales_policy")).toEqual(["question"]);
    expect(inputsOf("find_products")).toEqual(["looking_for"]);
    // The confirmation of a replacement (step 16), sent back only by a chat app that cannot show a form.
    expect(inputsOf("add_policy_document")).toEqual(["confirmation", "document_id", "text", "title"]);
    expect(inputsOf("open_order_form")).toEqual(["customer"]);
  });

  it("takes only a product and a quantity for each line of an order", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const schema = tools.find((tool) => tool.name === "create_order")?.inputSchema as {
      properties: { items: { items: { properties: object; additionalProperties: unknown } } };
    };

    expect(Object.keys(schema.properties.items.items.properties).sort()).toEqual(["product", "quantity"]);
    expect(schema.properties.items.items.additionalProperties).toBe(false);
  });
});
