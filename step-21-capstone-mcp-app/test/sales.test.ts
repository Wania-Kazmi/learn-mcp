// The two tools kept from step 5, called the way Claude or ChatGPT calls
// them, by a signed-in user whose company holds a copy of the sample data.
// The three tools of this step are in orders.test.ts and create-order.test.ts.
//
// The sample data never changes, so the tests can expect exact figures.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Connection, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { breakNextStatement, seedCompany } from "./sales-db";

type Row = Record<string, string | number | null>;
type Answer = { question: string; title: string; period: { name: string; from: string | null; to: string | null }; columns: string[]; rows: Row[]; rowCount: number; moreRows: boolean };
type Schema = {
  tables: {
    name: string;
    description: string;
    rowsInYourCompany: number;
    columns: { name: string; type: string; required: boolean; description: string | null }[];
    primaryKey: string;
    foreignKeys: string[];
    uniqueRules: string[];
    checks: string[];
    rowLevelSecurity: string;
    policies: string[];
  }[];
  designNotes: string[];
};

let user: Connection;
let client: ReturnType<typeof mcpClient>;

/** Asks one business question and returns its rows. */
async function ask(question: string, more: Record<string, unknown> = {}): Promise<Answer> {
  return dataOf<Answer>(await client.callTool("answer_business_question", { question, ...more }));
}

beforeAll(async () => {
  // The tests about "last month" need a fixed today: 15 November 2026.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));

  user = await newUser();
  await seedCompany(user.orgId);
  client = mcpClient(user.accessToken);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("describe_schema", () => {
  it("lists the five tables, with what each one is", async () => {
    const { tables } = dataOf<Schema>(await client.callTool("describe_schema"));

    expect(tables.map((table) => table.name)).toEqual(["categories", "customers", "products", "orders", "order_items"]);
    for (const table of tables) expect(table.description.length).toBeGreaterThan(20);
  });

  it("shows the columns, and says which ones may not be empty", async () => {
    const { tables } = dataOf<Schema>(await client.callTool("describe_schema"));
    const customers = tables.find((table) => table.name === "customers");

    expect(customers?.columns.map((column) => `${column.name} ${column.type}`)).toEqual([
      "org_id text",
      "customer_id integer",
      "name text",
      "email text",
      "city text",
    ]);
    expect(customers?.columns.every((column) => column.required)).toBe(true);
  });

  it("shows the keys, with the company first in every one", async () => {
    const { tables } = dataOf<Schema>(await client.callTool("describe_schema"));
    const orders = tables.find((table) => table.name === "orders");

    expect(orders?.primaryKey).toBe("PRIMARY KEY (org_id, order_id)");
    expect(orders?.foreignKeys).toEqual([
      "FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)",
    ]);
    expect(orders?.uniqueRules).toEqual(["UNIQUE (org_id, order_no)"]);
  });

  it("counts the rows of the caller's own company", async () => {
    const { tables } = dataOf<Schema>(await client.callTool("describe_schema"));

    expect(Object.fromEntries(tables.map((table) => [table.name, table.rowsInYourCompany]))).toEqual({
      categories: 5,
      customers: 12,
      products: 15,
      orders: 123,
      order_items: 296,
    });
  });

  it("says that row-level security is forced on every table, and what the policy is", async () => {
    const { tables, designNotes } = dataOf<Schema>(await client.callTool("describe_schema"));

    for (const table of tables) {
      expect(table.rowLevelSecurity, table.name).toBe("forced");
      expect(table.policies, table.name).toEqual([
        `${table.name}_own_company, for stockroom_server, ALL: USING (org_id = current_setting('app.tenant_id'::text, true)) WITH CHECK (org_id = current_setting('app.tenant_id'::text, true))`,
      ]);
    }
    expect(designNotes.join(" ")).toContain("Row-level security is forced on every table");
    expect(textOf(await client.callTool("describe_schema"))).toContain("  row-level security: forced");
  });

  it("shows who recorded an order among the columns", async () => {
    const { tables } = dataOf<Schema>(await client.callTool("describe_schema"));
    const orders = tables.find((table) => table.name === "orders");

    expect(orders?.columns.map((column) => column.name)).toEqual(["org_id", "order_id", "order_no", "customer_id", "ordered_on", "created_by", "created_at", "submission_key", "note"]);
    // The key of the draft an order came from (step 11). An order that was recorded directly has none.
    expect(orders?.columns.find((column) => column.name === "submission_key")?.required).toBe(false);
    expect(orders?.columns.find((column) => column.name === "created_by")?.required).toBe(false);
  });

  it("explains the design, including the copy kept on purpose", async () => {
    const reply = await client.callTool("describe_schema");
    const { tables, designNotes } = dataOf<Schema>(reply);
    const unitPrice = tables
      .find((table) => table.name === "order_items")
      ?.columns.find((column) => column.name === "unit_price");

    expect(unitPrice?.description).toContain("copy on purpose");
    expect(designNotes.join(" ")).toContain("third normal form");
    expect(textOf(reply)).toContain("orders (123 rows in your company)");
  });
});

describe("answer_business_question", () => {
  it("offers ten questions, and every one of them answers", async () => {
    const tools = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === "answer_business_question");
    const names = (tool?.inputSchema as { properties: { question: { enum: string[] } } }).properties.question.enum;
    expect(names).toHaveLength(10);

    for (const name of names) {
      const answer = await ask(name);
      expect(answer.rowCount, name).toBeGreaterThan(0);
      expect(answer.columns.length, name).toBeGreaterThan(1);
      // The model is told what each question is for.
      expect(tool?.description, name).toContain(`- ${name}:`);
    }
  });

  it("finds the best-selling products", async () => {
    const { rows } = await ask("top_products", { limit: 3 });

    expect(rows).toEqual([
      { product: "Cooking Oil 5L", category: "Oil & Ghee", units_sold: 466, revenue: 1410400 },
      { product: "Basmati Rice 5kg", category: "Staples", units_sold: 590, revenue: 1091500 },
      { product: "Wheat Flour 10kg", category: "Staples", units_sold: 496, revenue: 734600 },
    ]);
  });

  it("splits revenue by category, with shares that add up to 100", async () => {
    const { rows } = await ask("revenue_by_category");

    expect(rows[0]).toEqual({ category: "Staples", units_sold: 1949, revenue: 2360260, percent_of_revenue: 36.8 });
    expect(rows.reduce((sum, row) => sum + Number(row.revenue), 0)).toBe(6406310);
    expect(rows.reduce((sum, row) => sum + Number(row.percent_of_revenue), 0)).toBeCloseTo(100, 0);
  });

  it("works out 'last month' itself, from today's date", async () => {
    const answer = await ask("best_customers", { period: "last_month", limit: 3 });

    // Today is 15 November 2026 in this test, so last month is October.
    expect(answer.period).toEqual({ name: "last_month", from: "2026-10-01", to: "2026-11-01" });
    expect(answer.rows).toEqual([
      { customer: "Islamabad Fresh", city: "Islamabad", orders: 2, revenue: 127650 },
      { customer: "Peshawar Supplies", city: "Peshawar", orders: 1, revenue: 102000 },
      { customer: "Gujranwala Grocers", city: "Gujranwala", orders: 3, revenue: 97920 },
    ]);
  });

  it("gives revenue month by month", async () => {
    const { rows } = await ask("monthly_revenue", { period: "last_3_months" });

    expect(rows).toEqual([
      { month: "2026-08", orders: 10, revenue: 489820 },
      { month: "2026-09", orders: 9, revenue: 543860 },
      { month: "2026-10", orders: 11, revenue: 578740 },
    ]);
  });

  it("keeps a product with no sales in the list of slow products", async () => {
    // Two products did not sell at all in October. They are still listed, with 0 units.
    const { rows } = await ask("slow_products", { period: "last_month", limit: 2 });
    expect(rows).toEqual([
      { product: "Biryani Masala x12", category: "Spices", units_sold: 0, last_sold_on: null },
      { product: "Matchboxes x10", category: "Household", units_sold: 0, last_sold_on: null },
    ]);

    const allTime = await ask("slow_products", { limit: 1 });
    expect(allTime.rows[0]).toMatchObject({ product: "Matchboxes x10", units_sold: 20, last_sold_on: "2026-06-28" });
  });

  it("shows which products changed price, which is why each order line keeps its own", async () => {
    const { rows } = await ask("price_changes");

    expect(rows).toEqual([
      { product: "Cooking Oil 5L", list_price_today: 3150, lowest_price_charged: 2900, highest_price_charged: 3150, different_prices: 2 },
      { product: "Wheat Flour 10kg", list_price_today: 1520, lowest_price_charged: 1450, highest_price_charged: 1520, different_prices: 2 },
    ]);
  });

  it("returns no more rows than asked for", async () => {
    expect((await ask("recent_orders", { limit: 4 })).rows).toHaveLength(4);
    expect((await ask("recent_orders", { limit: 1 })).rows).toEqual([
      { order_no: "SO-1123", ordered_on: "2026-11-27", customer: "Sialkot Superstore", products: 2, total: 60450 },
    ]);
    // Without a limit it returns ten.
    expect((await ask("recent_orders")).rows).toHaveLength(10);
  });

  it("gives a text a person can read beside the data", async () => {
    const reply = await client.callTool("answer_business_question", { question: "top_products", limit: 1 });

    expect(textOf(reply)).toBe(
      [
        "Best-selling products, for all time:",
        "product | category | units_sold | revenue",
        "Cooking Oil 5L | Oil & Ghee | 466 | 1,410,400",
        // One of fifteen products was asked for, and the answer says there are more.
        "There are more rows. Raise limit, up to 50, to see them.",
      ].join("\n"),
    );
  });

  it("says whether an answer is complete", async () => {
    expect((await ask("top_products", { limit: 1 })).moreRows).toBe(true);
    // All fifteen products fit, so nothing is left out and the text ends with the last row.
    const all = await ask("top_products", { limit: 50 });
    expect(all.rowCount).toBe(15);
    expect(all.moreRows).toBe(false);
    expect((await ask("revenue_by_category")).moreRows).toBe(false);
  });

  it("adds up sales by the city each customer is in today", async () => {
    const { rows } = await ask("revenue_by_city");

    // Worked out a second way, straight from the rows of the spreadsheet.
    expect(rows).toEqual([
      { city: "Faisalabad", customers: 2, orders: 35, revenue: 1741100 },
      { city: "Karachi", customers: 1, orders: 13, revenue: 679720 },
      { city: "Multan", customers: 1, orders: 10, revenue: 597380 },
      { city: "Hyderabad", customers: 1, orders: 11, revenue: 567240 },
      { city: "Peshawar", customers: 1, orders: 9, revenue: 545770 },
      { city: "Islamabad", customers: 1, orders: 12, revenue: 540340 },
      { city: "Quetta", customers: 1, orders: 7, revenue: 490220 },
      { city: "Gujranwala", customers: 1, orders: 9, revenue: 466890 },
      { city: "Sialkot", customers: 1, orders: 9, revenue: 437730 },
      { city: "Rawalpindi", customers: 1, orders: 7, revenue: 332120 },
      { city: "Sukkur", customers: 1, orders: 1, revenue: 7800 },
    ]);
    // Every sale is in exactly one city.
    expect(rows.reduce((sum, row) => sum + Number(row.revenue), 0)).toBe(6406310);
    expect(rows.reduce((sum, row) => sum + Number(row.orders), 0)).toBe(123);
  });

  it("works out what a typical order is worth in each month", async () => {
    const { rows } = await ask("average_order_value");

    expect(rows).toEqual([
      { month: "2025-12", orders: 11, average_order_value: 57230.91 },
      { month: "2026-01", orders: 10, average_order_value: 52385 },
      { month: "2026-02", orders: 10, average_order_value: 51873 },
      { month: "2026-03", orders: 11, average_order_value: 51652.73 },
      { month: "2026-04", orders: 12, average_order_value: 40562.5 },
      { month: "2026-05", orders: 10, average_order_value: 47893 },
      { month: "2026-06", orders: 10, average_order_value: 47454 },
      { month: "2026-07", orders: 11, average_order_value: 52212.73 },
      { month: "2026-08", orders: 10, average_order_value: 48982 },
      { month: "2026-09", orders: 9, average_order_value: 60428.89 },
      { month: "2026-10", orders: 11, average_order_value: 52612.73 },
      { month: "2026-11", orders: 8, average_order_value: 67378.75 },
    ]);
  });

  it("lists the customers who came back, with their first and latest order", async () => {
    const { rows } = await ask("repeat_customers", { limit: 50 });

    expect(rows).toEqual([
      { customer: "Lahore Traders", city: "Faisalabad", orders: 22, first_order: "2025-12-15", latest_order: "2026-10-12" },
      { customer: "Faisalabad Wholesale", city: "Faisalabad", orders: 13, first_order: "2026-01-14", latest_order: "2026-10-14" },
      { customer: "Karachi Foods", city: "Karachi", orders: 13, first_order: "2025-12-18", latest_order: "2026-11-20" },
      { customer: "Islamabad Fresh", city: "Islamabad", orders: 12, first_order: "2025-12-04", latest_order: "2026-11-10" },
      { customer: "Hyderabad General Store", city: "Hyderabad", orders: 11, first_order: "2025-12-12", latest_order: "2026-11-23" },
      { customer: "Multan Mart", city: "Multan", orders: 10, first_order: "2025-12-30", latest_order: "2026-09-24" },
      { customer: "Gujranwala Grocers", city: "Gujranwala", orders: 9, first_order: "2025-12-01", latest_order: "2026-10-31" },
      { customer: "Peshawar Supplies", city: "Peshawar", orders: 9, first_order: "2026-02-18", latest_order: "2026-11-16" },
      { customer: "Sialkot Superstore", city: "Sialkot", orders: 9, first_order: "2026-02-25", latest_order: "2026-11-27" },
      { customer: "Quetta Stores", city: "Quetta", orders: 7, first_order: "2026-02-08", latest_order: "2026-11-14" },
      { customer: "Rawalpindi Bazaar", city: "Rawalpindi", orders: 7, first_order: "2025-12-10", latest_order: "2026-10-22" },
    ]);
    // Sukkur Kiryana ordered once, so it is not among them.
    expect(rows.map((row) => row.customer)).not.toContain("Sukkur Kiryana");
  });

  it("says so when a period has no sales, and what to try", async () => {
    // The sample data ends in November 2026. Somebody who signs in during
    // March 2028 has no sales "this month".
    vi.setSystemTime(new Date("2028-03-10T12:00:00Z"));
    try {
      const later = await newUser();
      await seedCompany(later.orgId);
      const reply = await mcpClient(later.accessToken).callTool("answer_business_question", {
        question: "top_products",
        period: "this_month",
      });

      expect(dataOf<Answer>(reply).rows).toEqual([]);
      expect(textOf(reply)).toContain("no sales in this period");
      expect(textOf(reply)).toContain("all_time");
    } finally {
      // Back to the date the other tests expect, so their token is still valid.
      vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
    }
  });

  it("refuses a question that is not on the list, and anything that looks like SQL", async () => {
    for (const question of ["revenue_by_salesperson", "select * from customers", "top_products; drop table orders"]) {
      const reply = await client.callTool("answer_business_question", { question });
      expect(reply.result.isError, question).toBe(true);
      expect(textOf(reply), question).toContain("question must be one of: monthly_revenue");
    }
  });

  it("refuses a limit or a period outside what is allowed", async () => {
    const tooMany = await client.callTool("answer_business_question", { question: "top_products", limit: 500 });
    expect(textOf(tooMany)).toContain("limit must be a whole number from 1 to 50");

    const badPeriod = await client.callTool("answer_business_question", { question: "top_products", period: "2026-10" });
    expect(textOf(badPeriod)).toContain("period must be one of: all_time");
  });
});

describe("how the tools present themselves", () => {
  it("tells the client truthfully what each tool does to what is there", async () => {
    // A tool that adds a record changes nothing that was there. A tool that
    // replaces settings or removes a member does, and says so.
    // Putting something on a draft and submitting a draft add as well: a
    // draft is the user's own note, and nothing of the company's is replaced.
    // Starting a report adds one, and approving one moves it on to be published: nothing that was there is replaced.
    const adds = ["create_order", "invite_member", "add_to_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report"];
    // Loading a policy document replaces the earlier version of that document,
    // setting a playbook replaces the lines that were there, and clearing a
    // draft removes it.
    const changes = ["update_company_settings", "remove_member", "add_policy_document", "update_company_playbook", "clear_draft"];
    // Starting an upgrade changes nothing here: it makes a link to Stripe's page, outside this server, where the person
    // may pay (step 20). Asking twice makes another link, which is harmless.
    const outside = ["upgrade_plan"];
    // A client may repeat these by itself: doing them twice ends where doing
    // them once does. It must never repeat the two that add a new record each time.
    const safeToRepeat = [...changes, ...outside, "add_to_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report"];

    for (const tool of await client.listTools()) {
      const reads = !adds.includes(tool.name) && !changes.includes(tool.name) && !outside.includes(tool.name);
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: reads, destructiveHint: changes.includes(tool.name), openWorldHint: outside.includes(tool.name) });
      if (!reads) expect(tool.annotations?.idempotentHint, tool.name).toBe(safeToRepeat.includes(tool.name));
      expect(tool.title, tool.name).toBeTruthy();
      // Every tool says what its structured content holds, but one: generate_sales_report may first answer with an MCP
      // task handle, which has none, and McpServer refuses that answer from a tool that declares an output schema.
      if (tool.name === "generate_sales_report") expect(tool.outputSchema, tool.name).toBeUndefined();
      else expect(tool.outputSchema, tool.name).toBeTruthy();
    }
  });

  it("has the twenty-eight tools of step 14, the one of step 15, the dashboard of step 19 and the plan's two of step 20", async () => {
    const names = (await client.listTools()).map((tool) => tool.name).sort();
    expect(names).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_playbook",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_order",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_audit_log",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "show_dashboard",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
  });

  it("tells the model which tool is for what", async () => {
    const tools = await client.listTools();
    const about = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";

    expect(about("answer_business_question")).toContain("For totals between two dates of your choice use get_sales_summary");
    expect(about("get_sales_summary")).toContain("For the orders themselves use list_orders");
    expect(about("list_orders")).toContain("For totals use get_sales_summary");
    expect(about("list_orders")).toContain("instead of adding up pages");
  });

  it("hides the real cause when the database cannot be reached", async () => {
    const broken = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED ep-secret-host.neon.tech"));
    const reply = await client.callTool("answer_business_question", { question: "top_products" });
    broken.mockRestore();

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toBe(
      "The sales database did not answer in time. It may be waking up after a quiet spell, or busy. Try again in a few seconds.",
    );
    expect(textOf(reply)).not.toMatch(/ECONNREFUSED|neon\.tech|select|fetch/i);
  });

  it("says the same when a query took too long and the database stopped it", async () => {
    // 57014 is the code Postgres gives a query that ran past its time limit.
    breakNextStatement(/from order_items/, Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }));
    const reply = await client.callTool("answer_business_question", { question: "top_products" });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("did not answer in time");
  });

  it("says it is the server's fault, not the caller's, when the database answers with an error", async () => {
    breakNextStatement(/from order_items/, Object.assign(new Error('column "nope" does not exist'), { code: "42703" }));
    const reply = await client.callTool("answer_business_question", { question: "top_products" });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toBe(
      "The sales database could not answer this. It is a fault on the server's side, not in what you sent. Try once more, and if it fails again, tell the user it did not work.",
    );
    expect(textOf(reply)).not.toMatch(/nope|column|42703/);
  });
});
