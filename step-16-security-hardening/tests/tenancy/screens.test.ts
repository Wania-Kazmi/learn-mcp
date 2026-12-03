// The screens, across companies: can a screen of one company ever show, or
// change, anything of another?
//
// A screen is a page in the user's browser. Nothing it holds can be trusted
// by the server, and nothing here relies on it: the page holds no data, and
// everything a screen asks for is an ordinary tool call, made by the chat app
// with the signed-in user's own token and checked at the same front door.
//
// Two companies: Alpha on the shared tables, and Bravo, an enterprise
// company with a database of its own. Each test acts as a screen of one of
// them would, and tries to reach the other.

import { beforeAll, describe, expect, it } from "vitest";
import { type OrderFormData, type OrdersPage, orderFormSchema, ordersPageSchema, recordedOrderSchema, salesSummarySchema } from "../../src/widget-contract";
import { screenUri } from "../../src/widgets";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, sql, withoutRowLevelSecurity } from "../../test/sales-db";
import { read } from "../../widgets/answers";
import { askAgain } from "../../widgets/chart";
import { type Draft, problemsOf, toRecord } from "../../widgets/draft";
import { ALPHA_ONLY, ALPHA_OWN, ALPHA_REVENUE, BRAVO_ONLY, BRAVO_OWN, BRAVO_REVENUE, type User, WRONG_DATABASE, sharedAndDedicated } from "./two-companies";

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
});

const call = (user: User, tool: string, input: Record<string, unknown> = {}) => mcpClient(user.accessToken).callTool(tool, input);
/** The order form's data, as the form of that user's company is handed it. */
const formOf = async (user: User, input: Record<string, unknown> = {}): Promise<OrderFormData> => {
  const arrived = read((await call(user, "open_order_form", input)).result, orderFormSchema);
  if (arrived.kind !== "data") throw new Error(`The form of ${user.email} has no data: ${JSON.stringify(arrived)}`);
  return arrived.data;
};

describe("what a screen is handed", () => {
  it("the order form: each company's own customers and products, and nobody else's", async () => {
    const [forAlpha, forBravo] = [await formOf(alpha), await formOf(bravo)];

    // Each has the sample catalogue and the one customer and product that only it has.
    expect(forAlpha.customers.map((customer) => customer.name)).toContain(ALPHA_OWN.customer);
    expect(forAlpha.products.map((product) => product.name)).toContain(ALPHA_OWN.product);
    expect(forBravo.customers.map((customer) => customer.name)).toContain(`${BRAVO_OWN.customer}`);
    expect(forBravo.products.map((product) => product.name)).toContain(BRAVO_OWN.product);
    expect(forAlpha.customers).toHaveLength(13);
    expect(forBravo.products).toHaveLength(16);

    expect(JSON.stringify(forAlpha)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(forBravo)).not.toMatch(ALPHA_ONLY);
    // Nor a row that sits in the database the company does not use.
    expect(JSON.stringify(forAlpha)).not.toMatch(WRONG_DATABASE);
    expect(JSON.stringify(forBravo)).not.toMatch(WRONG_DATABASE);
    // Every name on Bravo's form carries Bravo's mark, except the one that is only Bravo's.
    for (const customer of forBravo.customers) expect(customer.name === BRAVO_OWN.customer || customer.name.endsWith("(bravo)"), customer.name).toBe(true);
  });

  it("the order form's own queries keep to the caller's company, with row-level security out of the way", async () => {
    // The shared database also holds a stale copy of Bravo's rows. As the owner, the database hides nothing,
    // so only the queries' own "where org_id = $1" keeps them off Alpha's form.
    const form = await withoutRowLevelSecurity(() => formOf(alpha));

    expect(form.customers).toHaveLength(13);
    expect(form.products).toHaveLength(16);
    // A join that forgot the company would list a product once for each company's category of that id.
    expect(new Set(form.products.map((product) => product.name)).size).toBe(16);
    expect(JSON.stringify(form)).not.toMatch(WRONG_DATABASE);
    expect(JSON.stringify(form)).not.toMatch(BRAVO_ONLY);
    // By a part of a name, too.
    const some = await withoutRowLevelSecurity(() => formOf(alpha, { customer: "Traders" }));
    expect(some.customers.map((customer) => customer.name).sort()).toEqual(["Lahore Traders", ALPHA_OWN.customer].sort());
  });

  it("the order form opened for a customer of the other company: no such customer", async () => {
    for (const [user, theirs] of [[alpha, BRAVO_OWN.customer], [bravo, ALPHA_OWN.customer]] as const) {
      const reply = await call(user, "open_order_form", { customer: theirs });
      expect(dataOf<OrderFormData>(reply)).toMatchObject({ customers: [], customer: null });
      // The same words as for a name nobody has: the reply does not say that somebody else has it.
      expect(textOf(reply)).toBe(`Your company has no customer whose name contains "${theirs}". Call open_order_form without a customer to offer all of them.`);
    }
  });

  it("the table and the chart: each company's own figures, from its own database", async () => {
    const figures = async (user: User) => {
      const table = read((await call(user, "list_orders", { limit: 50 })).result, ordersPageSchema);
      const chart = read((await call(user, "get_sales_summary", { group_by: "customer", limit: 50 })).result, salesSummarySchema);
      if (table.kind !== "data" || chart.kind !== "data") throw new Error("a screen was handed no data");
      return { table: table.data, chart: chart.data };
    };
    const [forAlpha, forBravo] = [await figures(alpha), await figures(bravo)];

    expect(forAlpha.table.matching.revenue).toBe(ALPHA_REVENUE);
    expect(forAlpha.chart.totals.revenue).toBe(ALPHA_REVENUE);
    expect(forBravo.table.matching.revenue).toBe(BRAVO_REVENUE);
    expect(forBravo.chart.totals.revenue).toBe(BRAVO_REVENUE);
    expect(JSON.stringify(forAlpha)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(forBravo)).not.toMatch(ALPHA_ONLY);
  });

  it("the enterprise company's screens are fed from its own database only", async () => {
    await call(bravo, "list_orders"); // the first call looks the route up
    const start = opened.length;
    await call(bravo, "open_order_form");
    await call(bravo, "list_orders", { limit: 5 });
    await call(bravo, "get_sales_summary", { group_by: "month" });

    expect(opened.slice(start)).toEqual([DEDICATED, DEDICATED, DEDICATED]);
  });
});

describe("what a screen sends back", () => {
  it("a cursor from the other company's table is refused", async () => {
    const theirs = dataOf<OrdersPage>(await call(bravo, "list_orders", { limit: 5 }));
    expect(theirs.nextCursor).toBeTruthy();

    // Alpha's table sends Bravo's cursor, as a changed page could.
    const arrived = read((await call(alpha, "list_orders", { cursor: theirs.nextCursor })).result, ordersPageSchema);
    expect(arrived).toEqual({
      kind: "problem",
      why: "refused",
      message: "cursor is not one this server gave you for this company. Call list_orders again without a cursor to start from the newest order.",
    });
  });

  it("an order for the other company's customer or product is not recorded", async () => {
    const counts = async () => [
      await sql("select count(*)::int as n from orders where org_id = $1", [alpha.orgId]),
      await sql("select count(*)::int as n from orders where org_id = $1", [bravo.orgId], DEDICATED),
    ];
    const before = await counts();
    const theirs = await formOf(bravo);

    // Alpha's form is made to send what only Bravo's form could offer.
    const theirCustomer = await call(alpha, "create_order", { customer: BRAVO_OWN.customer, items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
    expect(theirCustomer.result.isError).toBe(true);
    expect(textOf(theirCustomer)).toContain("Nothing was recorded");
    const theirProduct = await call(alpha, "create_order", { customer: ALPHA_OWN.customer, items: [{ product: BRAVO_OWN.product, quantity: 1 }] });
    expect(theirProduct.result.isError).toBe(true);
    expect(textOf(theirProduct)).toContain("Nothing was recorded");
    // Even a name that is on both forms, as Bravo's form spells it, is not Alpha's.
    const marked = theirs.customers.find((customer) => customer.name.endsWith("(bravo)"))?.name ?? "";
    expect((await call(alpha, "create_order", { customer: marked, items: [{ product: "Cooking Oil 5L", quantity: 1 }] })).result.isError).toBe(true);

    // A refusal repeats the name that was sent. Apart from that echo, nothing of Bravo's is in it.
    for (const reply of [theirCustomer, theirProduct]) {
      const withoutTheEcho = JSON.stringify(reply.result).split(BRAVO_OWN.customer).join("").split(BRAVO_OWN.product).join("");
      expect(withoutTheEcho).not.toMatch(BRAVO_ONLY);
    }
    expect(await counts()).toEqual(before);
  });

  it("an order from the form is recorded in the caller's company, in the caller's database, at the caller's prices", async () => {
    for (const [user, own, database] of [[alpha, ALPHA_OWN, undefined], [bravo, BRAVO_OWN, DEDICATED]] as const) {
      const form = await formOf(user);
      // The form names a customer by email, which it was given with the caller's own customers.
      const email = form.customers.find((customer) => customer.name === own.customer)?.email ?? "";
      const draft: Draft = { customer: email, orderedOn: form.orderedOn.today, lines: [{ product: own.product, quantity: "2" }] };
      expect(problemsOf(draft, form)).toEqual([]);

      const recorded = read((await call(user, "create_order", toRecord(draft))).result, recordedOrderSchema);
      expect(recorded.kind).toBe("data");
      if (recorded.kind !== "data") continue;
      const { order } = recorded.data;
      // The price is the one in the caller's own catalogue. The form sent none.
      expect(order.lines).toEqual([{ product: own.product, quantity: 2, unit_price: 5000, line_total: 10_000 }]);

      // It is in the caller's company, in the caller's database, and nowhere else.
      const here = "select count(*)::int as n from orders where org_id = $1 and order_no = $2";
      expect(await sql(here, [user.orgId, order.order_no], database)).toEqual([{ n: 1 }]);
      const elsewhere = database === DEDICATED ? undefined : DEDICATED;
      expect(await sql("select count(*)::int as n from orders where order_no = $1 and ordered_on = $2::date and org_id <> $3", [order.order_no, order.ordered_on, user.orgId], elsewhere)).toEqual([{ n: 0 }]);

      // Clean up: the other suites count each company's orders.
      await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 and order_no = $2)", [user.orgId, order.order_no], database);
      await sql("delete from orders where org_id = $1 and order_no = $2", [user.orgId, order.order_no], database);
    }
  });

  it("another split of the chart is the caller's own figures again", async () => {
    const first = read((await call(alpha, "get_sales_summary", { group_by: "month", period: "this_year" })).result, salesSummarySchema);
    if (first.kind !== "data") throw new Error("no chart");

    for (const user of [alpha, bravo]) {
      // The same request, whoever's screen sends it: the answer is the sender's own.
      const again = read((await call(user, "get_sales_summary", askAgain(first.data, "customer"))).result, salesSummarySchema);
      expect(again.kind).toBe("data");
      if (again.kind !== "data") continue;
      expect(JSON.stringify(again.data)).not.toMatch(user === alpha ? BRAVO_ONLY : ALPHA_ONLY);
    }
  });

  it("a screen cannot name a company, a person or a price in anything it sends", async () => {
    for (const [tool, input] of [
      ["list_orders", { limit: 5 }],
      ["get_sales_summary", { group_by: "month" }],
      ["open_order_form", {}],
      ["create_order", { customer: ALPHA_OWN.customer, items: [{ product: ALPHA_OWN.product, quantity: 1 }] }],
    ] as const) {
      for (const field of ["org_id", "tenant", "user_id", "company_id"]) {
        const reply = await call(alpha, tool, { ...input, [field]: bravo.orgId });
        expect(reply.result.isError, `${tool} with ${field}`).toBe(true);
        expect(textOf(reply), `${tool} with ${field}`).toContain(`does not take: ${field}`);
      }
    }
  });
});

describe("the page of a screen", () => {
  it("is the same for both companies, under today's address and under an earlier build's", async () => {
    const page = async (user: User) => (await mcpClient(user.accessToken).ask<{ contents: { text: string }[] }>("resources/read", { uri: screenUri("order-form") })).contents[0]?.text;
    expect(await page(alpha)).toBe(await page(bravo));
    // An earlier build's address is answered with the same page, for one company as for the other.
    const earlier = async (user: User) => (await mcpClient(user.accessToken).ask<{ contents: { text: string }[] }>("resources/read", { uri: "ui://stockroom/0123456789/order-form.html" })).contents[0]?.text;
    expect(await earlier(alpha)).toBe(await page(alpha));
    expect(await earlier(bravo)).toBe(await page(alpha));
  });

  it("is refused to a caller with no token, a made-up token, or a token of this server for another audience", async () => {
    const uri = screenUri("orders-table");
    for (const token of [null, "not-a-token", alpha.idToken]) {
      const response = await mcpClient(token).raw("resources/read", { uri });
      expect(response.status, String(token).slice(0, 12)).toBe(401);
      expect(await response.text()).not.toContain("<!doctype html>");
    }
  });
});
