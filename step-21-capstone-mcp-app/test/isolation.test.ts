// Who a call is answered for.
//
// data-matrix.test.ts proves that one company's rows cannot reach another by
// any route. This file is about the caller: the company comes from the token
// and from nowhere else, a person in two companies gets the one they
// connected as, and no tool can be handed a company, a person or a cost.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { RIVAL_ONLY, RIVAL_OWN, RIVAL_TIMES, RIVAL_VALUE, SAMPLE_VALUE, type User, twoCompanies } from "./companies";
import { type Connection, connect, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { DISTRIBUTOR } from "./sample";
import { sql } from "./sales-db";

type Matching = { products: number; units: number; value: number; low: number };
type Recorded = { order: { po_number: string } };

/** Puts a user into another company as one of its staff, the way a company sign-in would. */
async function addToCompany(userId: string, orgId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), orgId, userId, new Date().toISOString())
    .run();
}

/** All of a company's stock, as its own people see it: how many products, how many units, what they are worth. */
const stockOf = async (user: Connection) => dataOf<{ matching: Matching }>(await mcpClient(user.accessToken).callTool("list_stock", {})).matching;

const NOTHING = { products: 0, units: 0, value: 0, low: 0 };

let ours: User;
let rival: User;

beforeAll(async () => {
  ({ ours, rival } = await twoCompanies());
});

describe("a company's own view", () => {
  it("counts only its own products and its own stock", async () => {
    expect(await stockOf(ours)).toMatchObject({ products: DISTRIBUTOR.products, units: DISTRIBUTOR.units, value: SAMPLE_VALUE });
    // The rival has the same products with a thousand times the stock, and one product more.
    expect(await stockOf(rival)).toMatchObject({ products: DISTRIBUTOR.products + 1, units: DISTRIBUTOR.units * RIVAL_TIMES + 1000, value: RIVAL_VALUE });
  });

  it("shows a brand-new company nothing at all, not even the sample company's data", async () => {
    const newcomer = mcpClient((await newUser("Newcomer")).accessToken);

    expect(dataOf<{ products: unknown[]; matching: Matching }>(await newcomer.callTool("list_stock", {}))).toMatchObject({ products: [], matching: NOTHING });
    expect(dataOf<{ suppliers: unknown[] }>(await newcomer.callTool("list_suppliers", {})).suppliers).toEqual([]);
    expect(dataOf<{ orders: unknown[]; matching: { orders: number } }>(await newcomer.callTool("list_purchase_orders", {}))).toMatchObject({ orders: [], matching: { orders: 0 } });
    expect(dataOf<{ movements: unknown[]; matching: { movements: number } }>(await newcomer.callTool("list_stock_movements", {}))).toMatchObject({ movements: [], matching: { movements: 0 } });
    expect(dataOf<{ suppliers: unknown[] }>(await newcomer.callTool("open_reorder_form", {})).suppliers).toEqual([]);
    expect(dataOf<{ settings: unknown }>(await newcomer.callTool("get_company_settings", {})).settings).toBeNull();
    expect(dataOf<{ playbook: unknown }>(await newcomer.callTool("get_company_playbook", {})).playbook).toBeNull();
    expect(dataOf<{ draft: unknown }>(await newcomer.callTool("view_po_draft", {})).draft).toBeNull();

    // Every view of the dashboard: no figure above nothing, no row, and no name of anybody's.
    const dashboard = await newcomer.callTool("show_dashboard", { panels: [{ show: "stock_totals" }, { show: "low_stock" }, { show: "open_orders" }, { show: "slow_stock" }] });
    expect(dashboard.result.isError, textOf(dashboard)).toBeFalsy();
    const more = await newcomer.callTool("show_dashboard", { panels: [{ show: "stock_by_category" }, { show: "movements_by_month" }] });
    expect(more.result.isError, textOf(more)).toBeFalsy();
    for (const reply of [dashboard, more]) {
      const shown = JSON.stringify(reply.result);
      expect(shown).not.toMatch(RIVAL_ONLY);
      expect(shown).not.toMatch(/Ravi Rice Mills|Basmati|RICE-BAS-5|PO-10\d\d/);
    }
  });

  it("cannot order from a supplier of the sample company, which a new company does not have", async () => {
    const newcomer = mcpClient((await newUser("Newcomer")).accessToken);
    const reply = await newcomer.callTool("create_purchase_order", { supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 1 }] });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toMatch(/No (supplier is named "Ravi Rice Mills"|product has the code or the exact name "RICE-BAS-5")/);
    // The words for a name nobody has: no list of what other companies call theirs.
    expect(textOf(reply)).not.toMatch(/Indus|Khyber|Margalla|Clifton|Basmati/);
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

  it("shows them the stock of the company they connected as, and no other", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, ours.orgId);
    const inOwn = await connect(guest.browser, { company: "Guest's company" });
    const inOurs = await connect(guest.browser, { company: "Our Admin's company" });

    // Connected as our company, the guest sees our stock.
    expect(await stockOf(inOurs)).toMatchObject({ products: DISTRIBUTOR.products, value: SAMPLE_VALUE });
    // Connected as their own, empty company, the same person sees nothing.
    expect(await stockOf(inOwn)).toEqual(NOTHING);
  });

  it("records their order in the company they connected as, under their own name", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, rival.orgId);
    const inRival = await connect(guest.browser, { company: "Rival Admin's company" });

    const reply = await mcpClient(inRival.accessToken).callTool("create_purchase_order", { supplier: RIVAL_OWN.supplier, lines: [{ product: RIVAL_OWN.sku, quantity: 1 }] });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const number = Number(dataOf<Recorded>(reply).order.po_number.replace("PO-", ""));

    // An order number is counted in each company on its own, so the person who asked says which order it is.
    expect(await sql("select org_id, po_number from purchase_orders where requested_by = $1", [guest.userId])).toEqual([{ org_id: rival.orgId, po_number: number }]);

    // Our company is untouched, and still sees nothing of it.
    expect(await stockOf(ours)).toMatchObject({ products: DISTRIBUTOR.products, value: SAMPLE_VALUE });
    const listed = dataOf<{ matching: { orders: number } }>(await mcpClient(ours.accessToken).callTool("list_purchase_orders", { limit: 50 }));
    expect(listed.matching.orders).toBe(DISTRIBUTOR.orders.all);
    expect(JSON.stringify(listed)).not.toMatch(RIVAL_ONLY);
  });

  it("stops answering a person who was removed from the company, on their very next call", async () => {
    const guest = await newUser("Guest");
    await addToCompany(guest.userId, ours.orgId);
    const inOurs = await connect(guest.browser, { company: "Our Admin's company" });
    expect(await stockOf(inOurs)).toMatchObject({ products: DISTRIBUTOR.products });
    const ordersBefore = await sql("select count(*)::int as n from purchase_orders where org_id = $1", [ours.orgId]);

    await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(guest.userId, ours.orgId).run();

    // The token is still valid for ten minutes. The membership is checked on every call.
    const refused = await mcpClient(inOurs.accessToken)
      .callTool("create_purchase_order", { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] })
      .catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    const looked = await mcpClient(inOurs.accessToken)
      .callTool("list_stock", {})
      .catch((error: Error) => error);
    expect(looked).toBeInstanceOf(Error);
    expect(await sql("select count(*)::int as n from purchase_orders where org_id = $1", [ours.orgId])).toEqual(ordersBefore);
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
  type Input = { properties?: Record<string, { items?: { properties?: object; additionalProperties?: unknown } }>; additionalProperties?: unknown };

  it("takes no company, no person and no SQL as input in any tool", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    for (const tool of tools) {
      const inputs = Object.keys((tool.inputSchema as Input).properties ?? {});
      for (const input of inputs) {
        expect(input, `${tool.name} takes "${input}"`).not.toMatch(/org|company|tenant|user|owner|member|sql|query|table|where|requested_by|approved_by|created_by/i);
      }
    }
  });

  it("takes a cost in one tool only, the one a manager uses to set a product's cost", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const withACost: string[] = [];
    for (const tool of tools) {
      const schema = tool.inputSchema as Input;
      const names = [...Object.keys(schema.properties ?? {}), ...Object.values(schema.properties ?? {}).flatMap((input) => Object.keys(input.items?.properties ?? {}))];
      if (names.some((name) => /cost|price|worth|amount|total/i.test(name))) withACost.push(tool.name);
    }
    expect(withACost).toEqual(["save_product"]);
  });

  it("takes exactly these inputs, each from a fixed list, a range or a short text", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const inputsOf = (name: string) => Object.keys((tools.find((tool) => tool.name === name)?.inputSchema as Input).properties ?? {}).sort();

    expect(inputsOf("list_stock")).toEqual(["category", "cursor", "include_inactive", "limit", "only_low", "search", "supplier"]);
    expect(inputsOf("get_product")).toEqual(["product"]);
    expect(inputsOf("list_stock_movements")).toEqual(["cursor", "from_date", "kind", "limit", "period", "product", "to_date"]);
    expect(inputsOf("list_purchase_orders")).toEqual(["cursor", "from_date", "limit", "period", "status", "supplier", "to_date"]);
    expect(inputsOf("get_purchase_order")).toEqual(["po_number"]);
    // A note is written by a person and shown as data. The confirmation is sealed by the server.
    expect(inputsOf("create_purchase_order")).toEqual(["lines", "note", "ordered_on", "supplier"]);
    expect(inputsOf("record_stock_movement")).toEqual(["confirmation", "kind", "lines", "moved_on", "note"]);
    expect(inputsOf("record_stock_count")).toEqual(["confirmation", "counted_on", "lines", "note"]);
    expect(inputsOf("receive_delivery")).toEqual(["delivery_note", "lines", "note", "po_number", "received_on"]);
    expect(inputsOf("approve_purchase_order")).toEqual(["confirmation", "po_number"]);
    expect(inputsOf("cancel_purchase_order")).toEqual(["confirmation", "po_number", "reason"]);
    expect(inputsOf("open_reorder_form")).toEqual(["supplier"]);
    expect(inputsOf("show_dashboard")).toEqual(["panels", "title"]);
    expect(inputsOf("list_company_members")).toEqual(["cursor", "limit"]);
    // Nothing that was not named is taken, by any tool.
    for (const tool of tools) expect((tool.inputSchema as Input).additionalProperties, tool.name).toBe(false);
  });

  it("takes only a product and a number for each line: of an order, a movement, a count, a delivery and a draft", async () => {
    const tools = await mcpClient(ours.accessToken).listTools();
    const lineOf = (name: string) => (tools.find((tool) => tool.name === name)?.inputSchema as Input).properties?.lines?.items;
    for (const [tool, fields] of [
      ["create_purchase_order", ["product", "quantity"]],
      ["add_to_po_draft", ["product", "quantity"]],
      ["receive_delivery", ["product", "quantity"]],
      ["record_stock_movement", ["product", "units"]],
      ["record_stock_count", ["counted", "product"]],
    ] as const) {
      expect(Object.keys(lineOf(tool)?.properties ?? {}).sort(), tool).toEqual([...fields]);
      expect(lineOf(tool)?.additionalProperties, tool).toBe(false);
    }
  });
});
