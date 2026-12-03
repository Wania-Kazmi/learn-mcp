// The screens, from the server's side: the pages it hands out, the tools
// that point at them, and the promise that a screen and its tool agree.
//
// A screen runs in a browser frame inside the chat app, which these tests do
// not have. What they can check is everything the server is responsible for:
//
//   - each page is one self-contained file that loads nothing from outside;
//   - each tool with a screen still answers in words (a chat app that shows
//     no screens shows those);
//   - what a tool really returns passes the very check its screen makes;
//   - what a screen sends back (the next page, another split, an order) is
//     an ordinary tool call that the tool accepts.
//
// That one company's screen never shows another company's data is proved in
// tests/tenancy/. That a screen really draws was checked in a real browser
// (see NOTES.md).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NOT_CONFIRMED, recordedButNotShown } from "../src/create-order-tool";
import { MOST_CHOICES } from "../src/order-form";
import { MOST_IN_WORDS } from "../src/order-form-tool";
import { PERIODS } from "../src/periods";
import { GROUPINGS } from "../src/summary";
import {
  MOST_LINES_ON_AN_ORDER,
  MOST_UNITS_ON_A_LINE,
  SCREENS,
  SUMMARY_GROUPINGS,
  type OrderFormData,
  type OrdersPage,
  foundOrderSchema,
  orderFormSchema,
  ordersPageSchema,
  recordedOrderSchema,
  salesSummarySchema,
} from "../src/widget-contract";
import { pageOf, screenUri } from "../src/widgets";
import { type Answered, read } from "../widgets/answers";
import { askAgain, barsOf } from "../widgets/chart";
import { type Draft, attemptOf, customerLabels, findTheOrder, newDraft, problemsOf, sentOf, toRecord } from "../widgets/draft";
import { type User, memberOf, userWithSampleData } from "./companies";
import type { Connection } from "./connect";
import { type ToolReply, dataOf, mcpClient, textOf } from "./mcp";
import { loseAnswerTo, sent, sql } from "./sales-db";

type Tool = { name: string; description?: string; annotations?: Record<string, boolean>; _meta?: { ui?: { resourceUri?: string; visibility?: string[] }; "ui/resourceUri"?: string } };
type Listed = { uri: string; name: string; description?: string; mimeType?: string; _meta?: { ui?: Record<string, unknown> } };
type Read = { contents: { uri: string; mimeType?: string; text?: string; _meta?: { ui?: Record<string, unknown> } }[] };

/** The MIME type that tells a chat app "this is a page to show in a frame". */
const APP_PAGE = "text/html;profile=mcp-app";
/** Which tool opens which screen. */
const SCREEN_OF = {
  list_orders: "orders-table",
  get_sales_summary: "sales-chart",
  open_order_form: "order-form",
  generate_sales_report: "task-status",
  start_sales_report: "task-status",
  get_report_status: "task-status",
} as const;

let admin: User;
let member: Connection;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
  admin = await userWithSampleData("Screens Admin");
  member = await memberOf(admin, "Screens Admin");
});

afterAll(() => {
  vi.useRealTimers();
});

const client = () => mcpClient(member.accessToken);
const call = (tool: string, input: Record<string, unknown> = {}): Promise<ToolReply> => client().callTool(tool, input);
/** The answer of a tool, as the chat app hands it to a screen. */
const asAScreenGetsIt = (reply: ToolReply) => reply.result;
/** What a screen does to call a tool: the chat app makes the call with the user's token, and the screen reads the answer against a shape. */
const callAs =
  (user: { accessToken: string }) =>
  async <R,>(tool: string, input: Record<string, unknown>, shape: Parameters<typeof read<R>>[1]): Promise<Answered<R>> =>
    read(asAScreenGetsIt(await mcpClient(user.accessToken).callTool(tool, input)), shape);
/** What the form sends as customer: the email of the customer chosen by name. */
const emailOf = (form: OrderFormData, name: string): string => form.customers.find((customer) => customer.name === name)?.email ?? "";

// ---------------------------------------------------------------------------
// What the server says it has
// ---------------------------------------------------------------------------

describe("what the server tells a chat app about its screens", () => {
  it("says it supports MCP Apps, the standard extension for screens", async () => {
    const discovered = await client().ask<{ capabilities: { extensions?: Record<string, unknown>; tools?: unknown; resources?: unknown } }>("server/discover");

    // Beside the Skills extension of this step (see test/skills.test.ts).
    expect(discovered.capabilities.extensions).toMatchObject({ "io.modelcontextprotocol/ui": {} });
    expect(discovered.capabilities.tools).toBeDefined();
    expect(discovered.capabilities.resources).toBeDefined();
  });

  it("lists six pages, each marked as a page for a frame", async () => {
    // The list also holds the pages of the caller's skills (see test/skills.test.ts). The screens' pages come first.
    const resources = (await client().ask<{ resources: Listed[] }>("resources/list")).resources.filter((resource) => resource.uri.startsWith("ui://"));

    expect(resources.map((resource) => resource.uri)).toEqual(SCREENS.map(screenUri));
    for (const resource of resources) {
      expect(resource.mimeType, resource.uri).toBe(APP_PAGE);
      expect(resource.uri, resource.uri).toMatch(/^ui:\/\/stockroom\/[0-9a-f]{10}\/(orders-table|sales-chart|order-form|task-status|dashboard|my-plan)\.html$/);
      expect(resource.description, resource.uri).toMatch(/It is the screen of (list_orders|get_sales_summary|open_order_form|generate_sales_report, start_sales_report and get_report_status|show_dashboard|get_my_plan)\./);
    }
  });

  it("points eight tools at their screens, in the standard place and in the older one", async () => {
    const tools = await client().ask<{ tools: Tool[] }>("tools/list");
    const withAScreen = tools.tools.filter((tool) => tool._meta?.ui?.resourceUri !== undefined || tool._meta?.["ui/resourceUri"] !== undefined);

    expect(Object.fromEntries(withAScreen.map((tool) => [tool.name, tool._meta?.ui?.resourceUri]))).toEqual({
      list_orders: screenUri("orders-table"),
      get_sales_summary: screenUri("sales-chart"),
      open_order_form: screenUri("order-form"),
      generate_sales_report: screenUri("task-status"),
      start_sales_report: screenUri("task-status"),
      get_report_status: screenUri("task-status"),
      show_dashboard: screenUri("dashboard"),
      // The plan screen (step 20).
      get_my_plan: screenUri("my-plan"),
    });
    // Some chat apps still read the older key. Both name the same page.
    for (const tool of withAScreen) expect(tool._meta?.["ui/resourceUri"], tool.name).toBe(tool._meta?.ui?.resourceUri);
    // A tool is never hidden from the model, and never kept from a screen.
    for (const tool of withAScreen) expect(tool._meta?.ui?.visibility, tool.name).toBeUndefined();
    // create_order has no screen of its own: the form calls it.
    expect(tools.tools.find((tool) => tool.name === "create_order")?._meta).toBeUndefined();
  });

  it("points every tool at a page the server really has", async () => {
    const { resources } = await client().ask<{ resources: Listed[] }>("resources/list");
    const tools = await client().ask<{ tools: Tool[] }>("tools/list");

    for (const [name, screen] of Object.entries(SCREEN_OF)) {
      const uri = tools.tools.find((tool) => tool.name === name)?._meta?.ui?.resourceUri ?? "";
      expect(resources.map((resource) => resource.uri), name).toContain(uri);
      const page = await client().ask<Read>("resources/read", { uri });
      expect(page.contents[0]?.text, name).toContain(`data-screen="${screen}"`);
    }
  });
});

// ---------------------------------------------------------------------------
// The pages themselves
// ---------------------------------------------------------------------------

describe("the page of a screen", () => {
  const pages = async (): Promise<{ uri: string; screen: string; page: string; mimeType?: string }[]> =>
    Promise.all(
      SCREENS.map(async (screen) => {
        const content = (await client().ask<Read>("resources/read", { uri: screenUri(screen) })).contents[0];
        return { uri: screenUri(screen), screen, page: content?.text ?? "", mimeType: content?.mimeType };
      }),
    );

  it("is served as a page for a frame, and says which screen it is", async () => {
    for (const { uri, screen, page, mimeType } of await pages()) {
      expect(mimeType, uri).toBe(APP_PAGE);
      expect(page.startsWith("<!doctype html>"), uri).toBe(true);
      expect(page.match(/data-screen="([^"]*)"/g), uri).toEqual([`data-screen="${screen}"`]);
      expect(page, uri).toBe(pageOf(screen as (typeof SCREENS)[number]));
    }
  });

  it("is one self-contained file: one script, one stylesheet, and nothing from outside", async () => {
    for (const { uri, page } of await pages()) {
      // One <script> and one <style>, both written into the page.
      expect(page.match(/<script[\s>]/g)?.length, uri).toBeGreaterThanOrEqual(1);
      expect(page.match(/<\/script>/g), uri).toHaveLength(1);
      expect(page.match(/<style>/g), uri).toHaveLength(1);
      expect(page, uri).not.toMatch(/<script[^>]*\ssrc=/i);

      // Nothing is fetched: no stylesheet, image, frame, font or import by address.
      const markup = page.slice(0, page.indexOf("<script")) + page.slice(page.lastIndexOf("</script>"));
      expect(markup, uri).not.toMatch(/<(link|img|iframe|object|embed|base|form)\b/i);
      expect(markup, uri).not.toMatch(/@import|url\(|https?:\/\//i);
      // No handler written into the markup (onclick="..."): the frame's rules forbid them.
      expect(markup, uri).not.toMatch(/\son[a-z]+\s*=/i);
    }
  });

  it("does not use eval, and never writes text into the page as markup", async () => {
    for (const { uri, page } of await pages()) {
      // The frame forbids turning text into code. React and the MCP Apps library do not need to.
      expect(page, uri).not.toMatch(/\beval\(/);
      expect(page, uri).not.toMatch(/new Function\(/);
      // The screens' own code never puts data into the page as HTML. React writes every value as text.
      expect(page, uri).not.toContain("dangerouslySetInnerHTML:{");
      expect(page, uri).not.toMatch(/document\.write\(/);
    }
  });

  it("is small enough to hand out, and the four differ only in the screen's name", async () => {
    const [table, chart, form, status] = await pages();
    for (const { uri, page } of [table, chart, form, status]) {
      expect(page.length, uri).toBeGreaterThan(300_000);
      // React and the MCP Apps library make up nearly all of it. A page much
      // larger than this means something heavy was added by mistake.
      expect(page.length, uri).toBeLessThan(1_200_000);
    }
    expect(table?.page.replace('data-screen="orders-table"', 'data-screen="X"')).toBe(chart?.page.replace('data-screen="sales-chart"', 'data-screen="X"'));
    expect(table?.page.replace('data-screen="orders-table"', 'data-screen="X"')).toBe(form?.page.replace('data-screen="order-form"', 'data-screen="X"'));
    expect(table?.page.replace('data-screen="orders-table"', 'data-screen="X"')).toBe(status?.page.replace('data-screen="task-status"', 'data-screen="X"'));
  });

  it("carries the name of its own build in its address, so a changed page gets a new address", async () => {
    const page = pageOf("orders-table").replace('data-screen="orders-table"', 'data-screen="__STOCKROOM_SCREEN__"');
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(page)));
    const build = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 10);

    for (const screen of SCREENS) expect(screenUri(screen)).toBe(`ui://stockroom/${build}/${screen}.html`);
  });

  it("is still handed out under the address of an earlier build, so a deploy does not blank the screens", async () => {
    // A chat app keeps the list of tools for a while, and old messages keep the address they were made with.
    for (const screen of SCREENS) {
      const earlier = `ui://stockroom/0123456789/${screen}.html`;
      expect(earlier).not.toBe(screenUri(screen));
      const read = await client().ask<Read & { cacheScope?: string }>("resources/read", { uri: earlier });
      expect(read.contents).toEqual([{ uri: earlier, mimeType: APP_PAGE, text: pageOf(screen), _meta: { ui: { prefersBorder: true } } }]);
      expect(read.cacheScope).toBe("private");
    }
    // The list holds today's three pages and no earlier one.
    expect((await client().ask<{ resources: Listed[] }>("resources/list")).resources.filter((resource) => resource.uri.startsWith("ui://"))).toHaveLength(SCREENS.length);
  });

  it("is not found under an address that only looks like a screen's", async () => {
    const wrong = [
      "ui://stockroom/0123456789/no-such-screen.html",
      "ui://stockroom/012345678/orders-table.html", // nine characters
      "ui://stockroom/0123456789a/orders-table.html", // eleven
      "ui://stockroom/0123456789/extra/orders-table.html",
      "ui://stockroom/ABCDEF0123/orders-table.html", // a build's name is in small letters
      "ui://stockroom/..%2F..%2Fetc/orders-table.html",
      `ui://stockroom/${admin.orgId}/orders-table.html`,
      "ui://elsewhere/0123456789/orders-table.html",
      "ui://stockroom/0123456789/orders-table.html?x=1",
      "ui://stockroom/0123456789/orders-table.htm",
    ];
    for (const uri of wrong) {
      const reply = await client().send<Read>("resources/read", { uri });
      expect(reply.error, uri).toBeDefined();
      expect(JSON.stringify(reply), uri).not.toContain("<!doctype html>");
    }
  });

  it("is the same page for a plain member as for an admin", async () => {
    const asAdmin = await mcpClient(admin.accessToken).ask<Read>("resources/read", { uri: screenUri("order-form") });
    const asMember = await mcpClient(member.accessToken).ask<Read>("resources/read", { uri: screenUri("order-form") });
    expect(asMember).toEqual(asAdmin);
  });

  it("is not kept by a shared cache as if it were for everybody, by the server's own word", async () => {
    // The page is the same for everybody, but nothing here is told to be shared: the server marks
    // every list and every read as private, so no cache in between can hand one caller's reply to another.
    const listed = await client().ask<{ cacheScope?: string }>("resources/list");
    const page = await client().ask<{ cacheScope?: string }>("resources/read", { uri: screenUri("order-form") });
    const tools = await client().ask<{ cacheScope?: string }>("tools/list");
    expect([listed.cacheScope, page.cacheScope, tools.cacheScope]).toEqual(["private", "private", "private"]);
  });
});

// ---------------------------------------------------------------------------
// A text answer behind every screen, and a result its screen can read
// ---------------------------------------------------------------------------

describe("a tool with a screen", () => {
  it("still answers in words, for a chat app that shows no screens", async () => {
    for (const [tool, input] of [["list_orders", { limit: 5 }], ["get_sales_summary", { group_by: "month" }], ["open_order_form", {}]] as const) {
      const reply = await call(tool, input);
      expect(reply.result.isError, tool).toBeFalsy();
      // Real words with the figures in them, not "see the screen".
      expect(textOf(reply).length, tool).toBeGreaterThan(200);
      expect(textOf(reply), tool).toMatch(/Lahore Traders|Cooking Oil 5L|rupees/);
    }
  });

  it("returns what its screen can read: the orders table", async () => {
    const reply = await call("list_orders", { limit: 5 });
    const arrived = read(asAScreenGetsIt(reply), ordersPageSchema);

    expect(arrived.kind).toBe("data");
    if (arrived.kind !== "data") return;
    expect(arrived.data.orders).toHaveLength(5);
    expect(arrived.data.matching.orders).toBe(123);
    expect(arrived.data.nextCursor).toBeTruthy();
    // Exactly what the tool returned: the check drops nothing the screen draws.
    expect(arrived.data).toEqual(dataOf<OrdersPage>(reply));
  });

  it("returns what its screen can read: the sales chart, for every way of splitting", async () => {
    // The screen offers the same splits as the tool, no more and no fewer.
    expect([...SUMMARY_GROUPINGS]).toEqual([...GROUPINGS]);

    for (const group_by of GROUPINGS) {
      for (const when of [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }, { period: "last_month" }]) {
        expect(PERIODS as readonly string[]).toContain((when as { period?: string }).period ?? "all_time");
        const reply = await call("get_sales_summary", { group_by, ...when });
        const arrived = read(asAScreenGetsIt(reply), salesSummarySchema);

        expect(arrived.kind, `${group_by} ${JSON.stringify(when)}: ${textOf(reply)}`).toBe("data");
        if (arrived.kind !== "data") continue;
        const bars = barsOf(arrived.data);
        expect(bars).toHaveLength(arrived.data.rows.length);
        // Every bar has a real name and a real amount: the screen found the columns it looks for.
        for (const bar of bars) {
          expect(bar.label, group_by).not.toBe("(no name)");
          expect(bar.revenue, group_by).toBeGreaterThan(0);
          expect(bar.detail, group_by).toMatch(/\d/);
        }
        // What is shown and what is left out add up to the total.
        const shown = bars.reduce((sum, bar) => sum + bar.revenue, 0);
        expect(Math.round(shown + arrived.data.notShown.revenue)).toBe(Math.round(arrived.data.totals.revenue));
      }
    }
  });

  it("returns what its screen can read: the order form", async () => {
    const reply = await call("open_order_form");
    const arrived = read(asAScreenGetsIt(reply), orderFormSchema);

    expect(arrived.kind, textOf(reply)).toBe("data");
    if (arrived.kind !== "data") return;
    expect(arrived.data.customers).toHaveLength(12);
    expect(arrived.data.products).toHaveLength(15);
    expect(newDraft(arrived.data)).toEqual({ customer: "", orderedOn: "2026-11-15", lines: [{ product: "", quantity: "1" }] });
  });

  it("shows the refusal's own words on the screen when the tool refuses", async () => {
    const refusal = await call("list_orders", { cursor: "not-a-cursor-this-server-made" });
    expect(read(asAScreenGetsIt(refusal), ordersPageSchema)).toEqual({
      kind: "problem",
      why: "refused",
      message: "cursor is not one this server gave you for this company. Call list_orders again without a cursor to start from the newest order.",
    });
  });
});

// ---------------------------------------------------------------------------
// What a screen sends back
// ---------------------------------------------------------------------------

describe("what a screen asks the chat app to call", () => {
  it("gets the next page of the table with the cursor alone, down to the last order", async () => {
    const seen: string[] = [];
    let page = dataOf<OrdersPage>(await call("list_orders", { limit: 50, period: "this_year" }));
    seen.push(...page.orders.map((order) => order.order_no));

    while (page.nextCursor) {
      // Exactly what "Show more" sends.
      const next = read(asAScreenGetsIt(await call("list_orders", { cursor: page.nextCursor })), ordersPageSchema);
      expect(next.kind).toBe("data");
      if (next.kind !== "data") break;
      page = next.data;
      seen.push(...page.orders.map((order) => order.order_no));
    }

    expect(seen).toHaveLength(page.matching.orders);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("gets the same days split another way, with the dates the chart was given", async () => {
    for (const when of [{}, { period: "this_year" }, { from_date: "2026-10-01", to_date: "2026-10-31" }, { from_date: "2026-06-01" }, { to_date: "2026-03-31" }]) {
      const first = read(asAScreenGetsIt(await call("get_sales_summary", { group_by: "month", ...when })), salesSummarySchema);
      expect(first.kind).toBe("data");
      if (first.kind !== "data") continue;

      for (const groupBy of SUMMARY_GROUPINGS) {
        // Exactly what a "By product" button sends.
        const again = read(asAScreenGetsIt(await call("get_sales_summary", askAgain(first.data, groupBy))), salesSummarySchema);
        expect(again.kind, `${groupBy} ${JSON.stringify(when)}`).toBe("data");
        if (again.kind !== "data") continue;
        expect(again.data.groupBy).toBe(groupBy);
        // The same days, so the same totals, whichever way they are split.
        expect(again.data.dates, JSON.stringify(when)).toEqual(first.data.dates);
        expect(again.data.totals, JSON.stringify(when)).toEqual(first.data.totals);
      }
    }
  });

  it("gets as many groups as were asked for at first, after any number of other splits", async () => {
    const summary = async (input: Record<string, unknown>) => {
      const arrived = read(asAScreenGetsIt(await call("get_sales_summary", input)), salesSummarySchema);
      if (arrived.kind !== "data") throw new Error(JSON.stringify(arrived));
      return arrived.data;
    };
    // The model asked for the three best products. The default would be twelve.
    const three = await summary({ group_by: "product", limit: 3 });
    expect(three).toMatchObject({ limit: 3 });
    expect(three.rows).toHaveLength(3);
    expect((await summary({ group_by: "product" })).limit).toBe(12);

    // "By month", then "By product" again: still three, not twelve.
    const months = await summary(askAgain(three, "month"));
    expect(months.limit).toBe(3);
    expect(months.rows).toHaveLength(3);
    const back = await summary(askAgain(months, "product"));
    expect(back.rows).toEqual(three.rows);
    expect(back.notShown).toEqual(three.notShown);
  });

  it("records the order the form holds, as the caller, at the server's own prices", async () => {
    const form = dataOf<OrderFormData>(await call("open_order_form"));
    const draft: Draft = { customer: emailOf(form, "Lahore Traders"), orderedOn: form.orderedOn.today, lines: [{ product: "Cooking Oil 5L", quantity: "4" }, { product: "Sugar 5kg", quantity: "10" }, { product: "", quantity: "1" }] };
    expect(problemsOf(draft, form)).toEqual([]);

    // Exactly what "Record the order" sends.
    const recorded = read(asAScreenGetsIt(await call("create_order", toRecord(draft))), recordedOrderSchema);

    expect(recorded.kind).toBe("data");
    if (recorded.kind !== "data") return;
    const { order } = recorded.data;
    expect(order).toMatchObject({ customer: "Lahore Traders", ordered_on: "2026-11-15" });
    // The prices are the catalogue's, as the form showed them. The form sent none.
    const price = (name: string) => form.products.find((product) => product.name === name)?.list_price;
    expect(order.lines.map((line) => [line.product, line.quantity, line.unit_price]).sort()).toEqual([["Cooking Oil 5L", 4, price("Cooking Oil 5L")], ["Sugar 5kg", 10, price("Sugar 5kg")]].sort());
    // It is in the caller's own company, and who recorded it is the caller.
    expect(await sql("select count(*)::int as n from orders where org_id = $1 and order_no = $2", [admin.orgId, order.order_no])).toEqual([{ n: 1 }]);

    // Clean up, so the other tests still count 123 orders.
    await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 and order_no = $2)", [admin.orgId, order.order_no]);
    await sql("delete from orders where org_id = $1 and order_no = $2", [admin.orgId, order.order_no]);
  });

  it("records an order for either of two customers who share a name, each by its own choice on the form", async () => {
    // Two shops may share a name: the database keeps customers apart by email. By name, create_order
    // could not tell which was meant, and the form could never have recorded an order for either.
    const twins = await userWithSampleData("Two Shops One Name");
    const asTwins = (tool: string, input: Record<string, unknown> = {}) => mcpClient(twins.accessToken).callTool(tool, input);
    await sql("insert into customers (org_id, name, email, city) values ($1, 'Twin Shop', 'karachi@twinshop.example', 'Karachi'), ($1, 'Twin Shop', 'lahore@twinshop.example', 'Lahore')", [twins.orgId]);

    const form = dataOf<OrderFormData>(await asTwins("open_order_form", { customer: "Twin Shop" }));
    expect(form.customers).toEqual([
      { name: "Twin Shop", city: "Karachi", email: "karachi@twinshop.example" },
      { name: "Twin Shop", city: "Lahore", email: "lahore@twinshop.example" },
    ]);
    expect(customerLabels(form)).toEqual(["Twin Shop (Karachi)", "Twin Shop (Lahore)"]);
    // The name fits two, so the form starts with neither.
    expect(form.customer).toBeNull();
    // By name, the tool cannot tell which one is meant. That is what the form used to send.
    expect(textOf(await asTwins("create_order", { customer: "Twin Shop", items: [{ product: "Sugar 5kg", quantity: 1 }] }))).toContain('More than one customer is named "Twin Shop"');

    for (const shop of form.customers) {
      const draft: Draft = { customer: shop.email, orderedOn: form.orderedOn.today, lines: [{ product: "Sugar 5kg", quantity: "1" }] };
      expect(problemsOf(draft, form), shop.city).toEqual([]);
      const attempt = attemptOf(read(asAScreenGetsIt(await asTwins("create_order", toRecord(draft))), recordedOrderSchema));
      expect(attempt.ended, shop.city).toBe("recorded");
      if (attempt.ended !== "recorded") continue;
      expect(attempt.order).toMatchObject({ customer: "Twin Shop", city: shop.city });
      // And in the database the order belongs to that shop, not to its namesake.
      expect(await sql("select c.email from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id where o.org_id = $1 and o.order_no = $2", [twins.orgId, attempt.order.order_no])).toEqual([{ email: shop.email }]);
    }
  });

  it("does not offer to record again when the order was saved and only the answer was lost", async () => {
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    const form = dataOf<OrderFormData>(await call("open_order_form"));
    const draft: Draft = { customer: emailOf(form, "Lahore Traders"), orderedOn: form.orderedOn.today, lines: [{ product: "Sugar 5kg", quantity: "1" }] };

    // The COMMIT runs, and its answer never reaches the server.
    loseAnswerTo(/^commit$/);
    const attempt = attemptOf(read(asAScreenGetsIt(await call("create_order", toRecord(draft))), recordedOrderSchema));

    // The tool says it cannot tell, in the words the contract names, and the form keeps its button off.
    expect(attempt).toEqual({ ended: "unknown", words: NOT_CONFIRMED });
    // The order is there. A form that had said "not recorded, try again" would have made a second one.
    const after = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    expect(Number(after[0]?.n)).toBe(Number(before[0]?.n) + 1);

    // Clean up, so the other tests still count 123 orders.
    await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 order by order_id desc limit 1)", [admin.orgId]);
    await sql("delete from orders where org_id = $1 and order_id in (select order_id from orders where org_id = $1 order by order_id desc limit 1)", [admin.orgId]);
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("finds an order whose answer was lost, even one dated months back, and so does not record it twice", async () => {
    // What a fresh pair of eyes found on the live server: the form used to show the customer's five NEWEST orders.
    // An order dated in January was not among them, the form offered to record it again, and it was recorded twice.
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    const form = dataOf<OrderFormData>(await call("open_order_form"));
    const draft: Draft = { customer: emailOf(form, "Karachi Foods"), orderedOn: "2026-01-15", lines: [{ product: "Daal Chana 1kg", quantity: "2" }] };
    expect(problemsOf(draft, form)).toEqual([]);
    const sent = sentOf(draft, form);
    if (!sent) throw new Error("the draft has a customer");
    // The customer has newer orders, more than five of them, and none on that day.
    expect(await sql("select count(*)::int as n from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id where o.org_id = $1 and c.name = 'Karachi Foods' and o.ordered_on > '2026-01-15'", [admin.orgId])).toEqual([{ n: expect.any(Number) }]);
    expect(await findTheOrder(sent, callAs(member))).toEqual({ found: "not-there" });

    // The COMMIT runs, and its answer never reaches the server.
    loseAnswerTo(/^commit$/);
    expect(attemptOf(read(asAScreenGetsIt(await call("create_order", toRecord(draft))), recordedOrderSchema)).ended).toBe("unknown");

    // The form looks for that very order: this customer, that day, these lines. It is there.
    const looked = await findTheOrder(sent, callAs(member));
    expect(looked).toMatchObject({ found: "there", orders: [{ customer: "Karachi Foods", ordered_on: "2026-01-15", lines: [{ product: "Daal Chana 1kg", quantity: 2 }] }] });
    // So the form shows it as recorded, and nothing is recorded a second time.
    const after = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    expect(Number(after[0]?.n)).toBe(Number(before[0]?.n) + 1);
    // The customer's five newest orders, which the form used to show, do not hold it.
    const newest = dataOf<OrdersPage>(await call("list_orders", { customer: "Karachi Foods", limit: 5 }));
    expect(newest.orders.map((order) => order.ordered_on)).not.toContain("2026-01-15");

    // Clean up, so the other tests still count 123 orders.
    if (looked.found === "there") {
      expect(looked.orders).toHaveLength(1);
      await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 and order_no = $2)", [admin.orgId, looked.orders[0]?.order_no]);
      await sql("delete from orders where org_id = $1 and order_no = $2", [admin.orgId, looked.orders[0]?.order_no]);
    }
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("reads get_order's answer with the shape the tool promises, for an order and for no order", async () => {
    const one = read(asAScreenGetsIt(await call("get_order", { order_no: "SO-1001" })), foundOrderSchema);
    expect(one.kind).toBe("data");
    if (one.kind === "data") expect(one.data.order).toMatchObject({ order_no: "SO-1001", lines: expect.any(Array), total: expect.any(Number) });
    expect(read(asAScreenGetsIt(await call("get_order", { order_no: "SO-9999" })), foundOrderSchema)).toEqual({ kind: "data", data: { order: null } });
  });

  it("knows the MCP SDK's own refusal of a wrong input for what it is: nothing was recorded", async () => {
    // The SDK checks what was sent before the tool runs. Its words are not this server's, so the test
    // sends a wrong input through the real server and checks that the form still knows the answer.
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    for (const wrong of [{ customer: "Lahore Traders", items: [] }, { customer: "", items: [{ product: "Sugar 5kg", quantity: 1 }] }, { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1.5 }] }, { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1 }], price: 1 }]) {
      const attempt = attemptOf(read(asAScreenGetsIt(await call("create_order", wrong)), recordedOrderSchema));
      expect(attempt.ended, JSON.stringify(wrong)).toBe("not-recorded");
    }
    // And the tool's own refusals, through the real server.
    for (const refused of [{ customer: "Nobody By This Name", items: [{ product: "Sugar 5kg", quantity: 1 }] }, { customer: "Lahore Traders", items: [{ product: "No Such Product", quantity: 1 }] }, { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1 }], ordered_on: "2020-01-01" }]) {
      expect(attemptOf(read(asAScreenGetsIt(await call("create_order", refused)), recordedOrderSchema)).ended, JSON.stringify(refused)).toBe("not-recorded");
    }
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("never says 'nothing was saved' of an order that was saved, when the server fails while writing its answer", async () => {
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    // The order is saved, and then something in the server breaks before the answer is written.
    const results = await import("../src/results");
    const broken = vi.spyOn(results, "tableAsText").mockImplementationOnce(() => {
      throw new Error("a fault after the save");
    });
    const reply = await call("create_order", { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1 }] });
    broken.mockRestore();

    const newest = (await sql("select order_no from orders where org_id = $1 order by order_id desc limit 1", [admin.orgId]))[0]?.order_no;
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toBe(recordedButNotShown(String(newest)));
    expect(textOf(reply)).not.toMatch(/Nothing was saved|was not recorded|safe to try again/);
    // The form does not turn its button back on for this answer: it does not know, and looks.
    expect(attemptOf(read(asAScreenGetsIt(reply), recordedOrderSchema)).ended).toBe("unknown");
    expect(Number((await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]))[0]?.n)).toBe(Number(before[0]?.n) + 1);

    // Clean up, so the other tests still count 123 orders.
    await sql("delete from order_items where org_id = $1 and order_id in (select order_id from orders where org_id = $1 and order_no = $2)", [admin.orgId, newest]);
    await sql("delete from orders where org_id = $1 and order_no = $2", [admin.orgId, newest]);
  });

  it("cannot set a price, a company or a number for the order, whatever a page was changed to send", async () => {
    const order = { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1 }] };
    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);

    for (const [extra, where] of [
      [{ ...order, total: 1 }, "total"],
      [{ ...order, order_no: "SO-0001" }, "order_no"],
      [{ ...order, org_id: "another-company" }, "org_id"],
      [{ ...order, items: [{ product: "Sugar 5kg", quantity: 1, unit_price: 0.01 }] }, "unit_price"],
      [{ ...order, items: [{ product: "Sugar 5kg", quantity: 1, price: 0.01 }] }, "price"],
    ] as const) {
      const reply = await call("create_order", extra);
      expect(reply.result.isError, where).toBe(true);
      expect(textOf(reply), where).toContain(`does not take: ${where}`);
    }
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("keeps the form to the limits the tool itself keeps", async () => {
    expect(MOST_LINES_ON_AN_ORDER).toBe(50);
    expect(MOST_UNITS_ON_A_LINE).toBe(100_000);
    const tooMany = await call("create_order", { customer: "Lahore Traders", items: Array.from({ length: MOST_LINES_ON_AN_ORDER + 1 }, (_, index) => ({ product: `Product ${index}`, quantity: 1 })) });
    expect(textOf(tooMany)).toContain(`items may hold at most ${MOST_LINES_ON_AN_ORDER} products`);
    const tooMuch = await call("create_order", { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: MOST_UNITS_ON_A_LINE + 1 }] });
    expect(textOf(tooMuch)).toContain("quantity must be a whole number from 1 to 100000");
  });
});

// ---------------------------------------------------------------------------
// open_order_form
// ---------------------------------------------------------------------------

describe("opening the order form", () => {
  it("offers exactly the company's own customers and products, by name, with today's prices", async () => {
    const form = dataOf<OrderFormData>(await call("open_order_form"));

    // The email is there because two customers may share a name. It is how the form says which one it means.
    expect(form.customers).toEqual(await sql("select name, city, email from customers where org_id = $1 order by name", [admin.orgId]));
    expect(form.products).toEqual(
      await sql("select p.name, c.name as category, p.list_price::float8 as list_price from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id where p.org_id = $1 order by p.name", [admin.orgId]),
    );
    expect(form).toMatchObject({ moreCustomers: false, moreProducts: false, customer: null });
  });

  it("starts with a customer only when the name fits exactly one", async () => {
    const one = dataOf<OrderFormData>(await call("open_order_form", { customer: "lahore" }));
    expect(one.customers).toEqual(await sql("select name, city, email from customers where org_id = $1 and name = 'Lahore Traders'", [admin.orgId]));
    // The form starts with that customer, named the way the form names customers: by email.
    expect(one.customer).toBe(one.customers[0]?.email);
    const words = textOf(await call("open_order_form", { customer: "lahore" }));
    expect(words).toContain(`The form starts with the customer Lahore Traders (${one.customers[0]?.city}).`);
    expect(words).toContain("Customers to choose from (the only one):");
    expect(one.customers).toHaveLength(1);

    const several = dataOf<OrderFormData>(await call("open_order_form", { customer: "a" }));
    expect(several.customers.length).toBeGreaterThan(1);
    expect(several.customer).toBeNull();

    const none = await call("open_order_form", { customer: "Nobody By This Name" });
    expect(none.result.isError).toBeFalsy();
    expect(dataOf<OrderFormData>(none)).toMatchObject({ customers: [], customer: null });
    expect(textOf(none)).toBe('Your company has no customer whose name contains "Nobody By This Name". Call open_order_form without a customer to offer all of them.');
    // The products are offered whichever customers match.
    expect(several.products).toHaveLength(15);
  });

  it("tells the form which name it was opened with, so the form can say that the name fits nobody", async () => {
    // A name that fits no customer of a company that has customers.
    const none = dataOf<OrderFormData>(await call("open_order_form", { customer: "Lahore Tradrs" }));
    expect(none).toMatchObject({ customers: [], customer: null, customerSearch: "Lahore Tradrs" });
    expect(none.products).toHaveLength(15);
    // Opened for every customer, or for one that is found.
    expect(dataOf<OrderFormData>(await call("open_order_form")).customerSearch).toBeNull();
    expect(dataOf<OrderFormData>(await call("open_order_form", { customer: "lahore" }))).toMatchObject({ customerSearch: "lahore", customers: [{ name: "Lahore Traders" }] });
  });

  it("records an order for either of two customers whose emails differ only in capitals", async () => {
    // The database keeps them apart, so the form offers both. The tool used to compare emails without
    // looking at capitals, found two, and asked for "the email of the one you mean", which it had been sent.
    const pair = await userWithSampleData("Capital Letters");
    const asPair = (tool: string, input: Record<string, unknown> = {}) => mcpClient(pair.accessToken).callTool(tool, input);
    await sql("insert into customers (org_id, name, email, city) values ($1, 'Corner Shop', 'Shop@corner.example', 'Multan'), ($1, 'Corner Shop', 'shop@corner.example', 'Multan')", [pair.orgId]);

    const form = dataOf<OrderFormData>(await asPair("open_order_form", { customer: "Corner Shop" }));
    expect(form.customers.map((customer) => customer.email).sort()).toEqual(["Shop@corner.example", "shop@corner.example"]);
    for (const shop of form.customers) {
      const draft: Draft = { customer: shop.email, orderedOn: form.orderedOn.today, lines: [{ product: "Sugar 5kg", quantity: "1" }] };
      const attempt = attemptOf(read(asAScreenGetsIt(await asPair("create_order", toRecord(draft))), recordedOrderSchema));
      expect(attempt.ended, shop.email).toBe("recorded");
      if (attempt.ended !== "recorded") continue;
      expect(await sql("select c.email from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id where o.org_id = $1 and o.order_no = $2", [pair.orgId, attempt.order.order_no])).toEqual([{ email: shop.email }]);
    }
    // Written with capitals that neither has, the email still fits two, and the tool says so.
    expect(textOf(await asPair("create_order", { customer: "SHOP@corner.example", items: [{ product: "Sugar 5kg", quantity: 1 }] }))).toContain("More than one customer");
  });

  it("gives the form the days an order may be dated, as create_order allows them", async () => {
    const { orderedOn } = dataOf<OrderFormData>(await call("open_order_form"));
    expect(orderedOn).toEqual({ today: "2026-11-15", earliest: "2025-11-14", latest: "2026-11-16" });

    const order = { customer: "Lahore Traders", items: [{ product: "Sugar 5kg", quantity: 1 }] };
    for (const day of ["2025-11-13", "2026-11-17"]) {
      const refused = await call("create_order", { ...order, ordered_on: day });
      expect(textOf(refused), day).toContain(`ordered_on must be from ${orderedOn.earliest} to ${orderedOn.latest}`);
    }
  });

  it("tells a company with nothing to order from that there is nothing to enter", async () => {
    const { newUser } = await import("./connect");
    const newcomer = await newUser("Empty Shelf");
    const reply = await mcpClient(newcomer.accessToken).callTool("open_order_form");

    expect(reply.result.isError).toBeFalsy();
    expect(dataOf<OrderFormData>(reply)).toMatchObject({ customers: [], products: [] });
    expect(textOf(reply)).toBe("Your company has no customers yet, so there is no order to enter.");
  });

  it("lists at most two hundred of each, and says when there are more", async () => {
    const { newUser } = await import("./connect");
    const big = await newUser("Big Catalogue");
    await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Everything')", [big.orgId]);
    await sql("insert into customers (org_id, customer_id, name, email, city) select $1, n, 'Customer ' || lpad(n::text, 4, '0'), 'c' || n || '@big.example', 'Karachi' from generate_series(1, $2::int) n", [big.orgId, MOST_CHOICES + 5]);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) select $1, n, 1, 'Product ' || lpad(n::text, 4, '0'), 100 from generate_series(1, $2::int) n", [big.orgId, MOST_CHOICES]);

    const reply = await mcpClient(big.accessToken).callTool("open_order_form");
    const form = dataOf<OrderFormData>(reply);
    expect(form.customers).toHaveLength(MOST_CHOICES);
    expect(form.customers[0]?.name).toBe("Customer 0001");
    expect(form.customers.at(-1)?.name).toBe("Customer 0200");
    expect(form).toMatchObject({ moreCustomers: true, moreProducts: false });
    expect(form.products).toHaveLength(MOST_CHOICES);
    // A name narrows the list to one the form can show whole.
    expect(dataOf<OrderFormData>(await mcpClient(big.accessToken).callTool("open_order_form", { customer: "0203" }))).toMatchObject({ customer: "c203@big.example", moreCustomers: false });
  });

  it("keeps its words for the model short, however long the lists for the form are", async () => {
    const { newUser } = await import("./connect");
    const big = await newUser("Long Lists");
    await sql("insert into categories (org_id, category_id, name) values ($1, 1, 'Everything')", [big.orgId]);
    await sql("insert into customers (org_id, customer_id, name, email, city) select $1, n, 'Customer ' || lpad(n::text, 4, '0'), 'c' || n || '@long.example', 'Karachi' from generate_series(1, $2::int) n", [big.orgId, MOST_CHOICES + 5]);
    await sql("insert into products (org_id, product_id, category_id, name, list_price) select $1, n, 1, 'Product ' || lpad(n::text, 4, '0'), 100 from generate_series(1, $2::int) n", [big.orgId, MOST_CHOICES]);

    const reply = await mcpClient(big.accessToken).callTool("open_order_form");
    const words = textOf(reply);
    // The form gets every choice. The model reads the first few, and is told how many there are and how to find one.
    expect(dataOf<OrderFormData>(reply).customers).toHaveLength(MOST_CHOICES);
    expect(MOST_IN_WORDS).toBe(25);
    expect(words).toContain("Customers to choose from (the first 25 by name of more than 200. Call open_order_form with a part of a customer's name to find one.):");
    expect(words).toContain("Products to choose from, with today's list price in rupees (the first 25 by name of 200. find_products finds one by name.):");
    expect(words).toContain("Customer 0025");
    expect(words).not.toContain("Customer 0026");
    expect(words).toContain("Product 0025");
    expect(words).not.toContain("Product 0026");
    // Before, these words were about 20,000 characters long.
    expect(words.length).toBeLessThan(3_500);
    // No email is in the words: the model names a customer by name, as the user does.
    expect(words).not.toContain("@long.example");

    // A short list is given whole, and says so.
    const small = textOf(await call("open_order_form"));
    expect(small).toMatch(/Customers to choose from \(all \d+\):/);
    expect(small).toContain("Products to choose from, with today's list price in rupees (all 15):");
  });

  it("only reads, and writes nothing", async () => {
    const tool = (await client().ask<{ tools: Tool[] }>("tools/list")).tools.find((candidate) => candidate.name === "open_order_form");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });

    const before = await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId]);
    const start = sent.length;
    await call("open_order_form", { customer: "Traders" });
    const statements = sent.slice(start).map((statement) => statement.sql);
    expect(statements[0]).toBe("begin read only");
    expect(statements.join("\n")).not.toMatch(/\b(insert|update|delete)\b/i);
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [admin.orgId])).toEqual(before);
  });

  it("takes a part of a customer's name, and nothing else", async () => {
    for (const customer of ["", "  ", "c".repeat(81), 7, null, ["Lahore"]]) {
      const reply = await call("open_order_form", { customer });
      expect(reply.result.isError, JSON.stringify(customer)).toBe(true);
      expect(textOf(reply), JSON.stringify(customer)).toContain("customer must be 1 to 80 characters.");
    }
    for (const field of ["org_id", "product", "items", "price", "user_id"]) {
      const reply = await call("open_order_form", { [field]: "anything" });
      expect(textOf(reply), field).toContain(`open_order_form does not take: ${field}. It takes only: customer.`);
    }
    // What was typed is text, never a pattern.
    for (const customer of ["%", "_", "' or 1=1 --"]) expect(dataOf<OrderFormData>(await call("open_order_form", { customer })).customers, customer).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Letting the model choose
// ---------------------------------------------------------------------------

describe("what the model is told, to choose the right screen", () => {
  it("says, for each of the six tools, what appears on screen and when to use it", async () => {
    const tools = (await client().ask<{ tools: Tool[] }>("tools/list")).tools;
    const about = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";

    expect(about("list_orders")).toContain("In an app that shows screens, they appear as a table on screen.");
    expect(about("get_sales_summary")).toContain("In an app that shows screens, the result appears as a chart on screen.");
    expect(about("open_order_form")).toContain("Open an order form on screen");
    // Each one says when one of the others is the better choice.
    expect(about("list_orders")).toContain("For totals use get_sales_summary");
    expect(about("get_sales_summary")).toContain("For the orders themselves use list_orders");
    expect(about("open_order_form")).toContain("use create_order instead");
    expect(about("create_order")).toContain("use open_order_form");
    // The three tools of a sales report share the task status screen.
    for (const name of ["generate_sales_report", "start_sales_report", "get_report_status"]) {
      expect(about(name), name).toContain("In an app that shows screens, the report appears on screen: how far it has got while it is made, then its figures.");
    }
  });
});
