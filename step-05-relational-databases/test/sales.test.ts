// The three sales tools, called the way Claude or ChatGPT calls them, by a
// signed-in user whose company holds a copy of the sample data.
//
// The sample data never changes, so the tests can expect exact figures.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Connection, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { seedCompany } from "./sales-db";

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
  }[];
  designNotes: string[];
};
type Comparison = { flat: { rows: Row[] }; normalized: { rows: Row[] }; rowCounts: { flat: number; normalized: number; differences: number }; rowsTheFlatTableCouldNotCount: number; differences: string[]; why: string };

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

describe("compare_designs", () => {
  /** Runs one comparison. */
  async function compare(comparison: string): Promise<Comparison> {
    return dataOf<Comparison>(await client.callTool("compare_designs", { comparison }));
  }

  it("shows the customer that the spreadsheet put in two cities", async () => {
    const outcome = await compare("customer_cities");

    // A customer is named with their email: it is what tells two shops with one name apart.
    expect(outcome.differences).toEqual([
      "Lahore Traders <accounts@lahoretraders.example>: the flat table says cities Faisalabad, Lahore, number_of_cities 2; the tidy tables say cities Faisalabad, number_of_cities 1.",
    ]);
    // The counts are of every row, also when not every row is listed.
    expect(outcome.rowCounts).toEqual({ flat: 12, normalized: 12, differences: 1 });
    expect(outcome.why).toContain("stores the city once");
    // Cities are not added up, so the cells with two values do not matter here.
    expect(outcome.rowsTheFlatTableCouldNotCount).toBe(0);
  });

  it("shows the product that the spreadsheet counted twice under two spellings", async () => {
    const outcome = await compare("revenue_by_product");

    expect(outcome.differences).toContain("Only in the flat table: Cooking Oil 5 Ltr (revenue 179,650).");
    expect(outcome.differences).toContain(
      "Cooking Oil 5L: the flat table says revenue 1,190,150; the tidy tables say revenue 1,410,400.",
    );
    expect(outcome.normalized.rows).toHaveLength(15);
    expect(outcome.flat.rows).toHaveLength(16);
  });

  it("shows the category that the spreadsheet split in two", async () => {
    const outcome = await compare("revenue_by_category");

    expect(outcome.differences).toContain("Only in the flat table: Beverages (revenue 31,500).");
    expect(outcome.normalized.rows).toHaveLength(5);
  });

  it("shows the money the spreadsheet could not count", async () => {
    const outcome = await compare("total_revenue");

    expect(outcome.flat.rows).toEqual([{ what: "all sales", revenue: 6255710 }]);
    expect(outcome.normalized.rows).toEqual([{ what: "all sales", revenue: 6406310 }]);
    expect(outcome.rowsTheFlatTableCouldNotCount).toBe(3);
    expect(outcome.why).toContain("first normal form");
  });

  it("refuses a comparison that is not on the list", async () => {
    const reply = await client.callTool("compare_designs", { comparison: "everything" });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("comparison must be one of: customer_cities");
  });
});

describe("how the tools present themselves", () => {
  it("marks every tool as one that only reads", async () => {
    for (const tool of await client.listTools()) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.outputSchema, tool.name).toBeTruthy();
    }
  });

  it("has the three sales tools, and the notes tools are gone", async () => {
    const names = (await client.listTools()).map((tool) => tool.name).sort();
    expect(names).toEqual(["answer_business_question", "compare_designs", "describe_schema", "list_company_members"]);
  });

  it("hides the real cause when the database cannot be reached", async () => {
    const broken = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED ep-secret-host.neon.tech"));
    const reply = await client.callTool("answer_business_question", { question: "top_products" });
    broken.mockRestore();

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("could not be read right now");
    expect(textOf(reply)).not.toMatch(/ECONNREFUSED|neon\.tech|select|fetch/i);
  });
});
