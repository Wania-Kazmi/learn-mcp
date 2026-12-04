// The tool-selection eval set (evals/tool-selection.json) still fits the
// server, checked on every push.
//
// The eval itself runs through the Claude API (npm run evals): it needs a
// deployed server and an API key, and costs a little, so CI never runs it.
// What CI checks without a model: that the cases use every screen and every
// stock and purchasing tool, that every case names a tool the server has, that each case expects the screen its tool
// shows, that each example call is one the tool accepts, and that each
// example passes its own case. So renaming a tool, changing its screen or
// tightening its arguments fails here, the day it happens, and the eval set is
// mended with it.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import manualPass from "../evals/manual-pass.md?raw";
import evalSet from "../evals/tool-selection.json";
import { CONNECT_TRIES, type EvalCase, type EvalSet, type Expectation, MOST_ORDERS_CANCELLED_BEFORE_A_CASE, STANDING_RULE, type ToolCall, askAgain, grade, inPlaceOf, matches, sameLines, screenOf, withoutReorderRule } from "../scripts/tool-selection";
import { userWithSampleData } from "./companies";
import { type ToolInfo, dataOf, mcpClient, textOf } from "./mcp";

const set = evalSet as EvalSet;
const answersOf = (testCase: EvalCase): Expectation[] => [testCase.expected, ...(testCase.also_right ?? [])];

/** The server's tools, and the screen each shows, as a chat app reads them. */
async function serverTools(): Promise<{ tools: ToolInfo[]; screens: Map<string, string | null> }> {
  const admin = await userWithSampleData("Eval Set Reader");
  const tools = await mcpClient(admin.accessToken).listTools();
  return { tools, screens: new Map(tools.map((tool) => [tool.name, screenOf(tool._meta?.ui?.resourceUri)])) };
}

describe("the eval set", () => {
  it("has 27 cases from a stockroom worker or a manager, each with an id of its own, a prompt and what it checks", () => {
    expect(set.cases).toHaveLength(27);
    // Both voices are there: most of the work is the stockroom's, and some of it only a manager may do.
    expect(set.cases.filter((testCase) => testCase.persona === "manager").length).toBeGreaterThanOrEqual(5);
    expect(set.cases.filter((testCase) => testCase.persona === "staff").length).toBeGreaterThanOrEqual(10);
    expect(new Set(set.cases.map((testCase) => testCase.id)).size).toBe(set.cases.length);
    for (const testCase of set.cases) {
      expect(testCase.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(["manager", "staff"]).toContain(testCase.persona);
      expect(testCase.prompt.trim().length, testCase.id).toBeGreaterThan(10);
      expect(testCase.checks.trim().length, testCase.id).toBeGreaterThan(10);
    }
    // The system prompt says what day it is, so "last month" means the same to the model as to the server.
    expect(set.system).toContain("{today}");
  });

  it("has a floor for releases that a full run must reach: most of the cases, and no more than there are", () => {
    expect(Number.isInteger(set.mustPass)).toBe(true);
    expect(set.mustPass).toBeLessThanOrEqual(set.cases.length);
    // A floor far below the cases would let a release through with many tools missed.
    expect(set.mustPass).toBeGreaterThanOrEqual(Math.ceil(set.cases.length * 0.9));
  });

  it("has the same cases, in the same order and with the same prompts, in the manual-pass sheet", () => {
    const rows = [...manualPass.matchAll(/^\| (\d+) \| ([a-z0-9-]+) \|/gm)];
    expect(rows.map((row) => row[2])).toEqual(set.cases.map((testCase) => testCase.id));
    expect(rows.map((row) => Number(row[1]))).toEqual(set.cases.map((_, index) => index + 1));
    for (const testCase of set.cases) expect(manualPass, testCase.id).toContain(`\`\`\`text\n${testCase.prompt}\n\`\`\``);
  });

  it("uses every screen and every stock and purchasing tool, and names no tool the server lacks", async () => {
    const { tools, screens } = await serverTools();
    const names = tools.map((tool) => tool.name);
    for (const testCase of set.cases) for (const answer of answersOf(testCase)) expect(names, testCase.id).toContain(answer.tool);

    const expected = new Set(set.cases.map((testCase) => testCase.expected.tool));
    // The tools of the stockroom itself: every one of them is the right answer to some case.
    const stockAndPurchasing = [
      "list_stock", "get_product", "list_stock_movements", "list_suppliers", "record_stock_movement", "record_stock_count", "receive_delivery",
      "save_product", "save_supplier", "open_reorder_form", "create_purchase_order", "add_to_po_draft", "view_po_draft", "clear_po_draft",
      "submit_po_draft", "list_purchase_orders", "get_purchase_order", "approve_purchase_order", "cancel_purchase_order", "show_dashboard",
      "list_stock_alerts",
    ];
    for (const tool of stockAndPurchasing) {
      expect(names, tool).toContain(tool);
      expect(expected.has(tool), `no case expects ${tool}`).toBe(true);
    }
    // The tools no case expects are the ones about the company itself, which their own tests cover.
    expect(names.filter((name) => !expected.has(name)).sort()).toEqual(["get_company_settings", "invite_member", "list_audit_log", "list_company_members", "list_my_companies", "remove_member", "upgrade_plan"]);
    // And every screen the server has is the screen of some case's right answer.
    const shown = new Set([...screens.values()].filter((screen): screen is string => screen !== null));
    expect([...new Set(set.cases.map((testCase) => testCase.expected.widget).filter((widget): widget is string => widget !== null))].sort()).toEqual([...shown].sort());
  });

  it("expects of each tool the screen it shows, or none", async () => {
    const { screens } = await serverTools();
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase)) expect(screens.get(answer.tool), `${testCase.id}: ${answer.tool}`).toBe(answer.widget);
    }
  });

  it("marks as asking first exactly the cases whose tool asks the person first", async () => {
    const { tools } = await serverTools();
    // A tool that asks first takes the confirmation back as an argument.
    const takesConfirmation = (tool: ToolInfo) => (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.confirmation !== undefined;
    const asking = new Set(tools.filter(takesConfirmation).map((tool) => tool.name));
    for (const testCase of set.cases) {
      const { tool, example } = testCase.expected;
      // Taking one product off a draft does not ask; only clearing the whole draft does.
      const onlyOneProduct = tool === "clear_po_draft" && example.product !== undefined;
      // Goods out does not ask; a correction does, whichever way it goes.
      const onlyGoodsOut = tool === "record_stock_movement" && example.kind !== "correction";
      // Saving a product asks only when it changes the cost of one that is there. The set's case adds a product,
      // and sent again it sends the cost that is there: neither asks.
      const noChangeOfCost = tool === "save_product";
      const asks = asking.has(tool) && !onlyOneProduct && !onlyGoodsOut && !noChangeOfCost;
      expect(testCase.asks_first === true, testCase.id).toBe(asks);
    }
  });

  it("gives an example call for each right answer that passes its own case", async () => {
    const { screens } = await serverTools();
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase)) {
        const verdict = grade(testCase, [{ name: answer.tool, input: answer.example }], screens);
        expect(verdict.reasons, `${testCase.id}: ${answer.tool}`).toEqual([]);
        expect(verdict.pass).toBe(true);
      }
    }
  });

  it("makes the delivery case repeatable: before it, a fresh order stands in for the one the case names", async () => {
    // PO-1043's delivery can be recorded once. On a company where an earlier run recorded it, a model that looks first
    // rightly records nothing, and the case could never pass again. So the automated run makes an order like it first.
    const delivery = set.cases.find((testCase) => testCase.before?.fresh_order !== undefined);
    const fresh = delivery?.before?.fresh_order;
    if (!delivery || !fresh) throw new Error("no case makes a fresh order");
    expect(delivery.prompt).toContain(`PO-${fresh.in_place_of_order}`);
    expect(delivery.prompt).toContain(fresh.in_place_of_note);

    // The stand-ins go everywhere in the case, and the case as written is left alone.
    const written = JSON.stringify(delivery);
    const asked = inPlaceOf(delivery, "1052", "730415");
    expect(JSON.stringify(delivery)).toBe(written);
    expect(asked.prompt).toBe("60 of the 120 packs of red chilli powder from PO-1052 have arrived. The delivery note is KSH-730415.");
    expect(JSON.stringify(asked)).not.toMatch(new RegExp(`${fresh.in_place_of_order}|${fresh.in_place_of_note}`));
    const { screens } = await serverTools();
    const rightCall = { name: "receive_delivery", input: { po_number: "PO-1052", delivery_note: "KSH-730415", lines: [{ product: "CHILLI-400", quantity: 60 }] } };
    expect(grade(asked, [rightCall], screens).pass).toBe(true);
    // A call for the order the case names as written is wrong in such a run.
    expect(grade(asked, [{ name: "receive_delivery", input: delivery.expected.example }], screens).pass).toBe(false);
    expect(() => inPlaceOf(delivery, "PO-1052", "730415")).toThrow("digits only");

    // The order the runner makes is approved at once in a company with the sample, so goods can arrive on it, and it
    // holds what the case says arrives.
    const manager = await userWithSampleData("Eval Set Fresh Order");
    const made = await mcpClient(manager.accessToken).callTool("create_purchase_order", { supplier: fresh.supplier, lines: fresh.lines });
    const order = dataOf<{ order: { po_number: string; status: string } }>(made).order;
    expect(order.status).toBe("ordered");
    const arrived = await mcpClient(manager.accessToken).callTool("receive_delivery", { ...inPlaceOf(delivery, order.po_number.replace("PO-", ""), "730415").expected.example });
    expect(arrived.result.isError, textOf(arrived)).toBeFalsy();
  });

  it("gives example calls that each tool accepts", async () => {
    {
      const admin = await userWithSampleData("Eval Set Examples");
      const client = mcpClient(admin.accessToken);
      // Sent as a chat app without forms sends them: a tool that asks first answers that it asks, and changes nothing.
      const refusedForArguments = async (tool: string, args: Record<string, unknown>) => {
        const reply = await client.send<{ isError?: boolean; content: { text?: string }[] }>("tools/call", { name: tool, arguments: args });
        return reply.error?.code === -32602 || (reply.result?.isError === true && /Input validation error/.test(reply.result.content[0]?.text ?? ""));
      };
      // The check itself works: arguments a tool does not take are caught.
      expect(await refusedForArguments("get_purchase_order", { po_number: "not an order number" })).toBe(true);
      expect(await refusedForArguments("list_purchase_orders", { period: "last_decade" })).toBe(true);

      for (const testCase of set.cases) {
        for (const answer of answersOf(testCase)) expect(await refusedForArguments(answer.tool, answer.example), `${testCase.id}: ${answer.tool}`).toBe(false);
      }
    }
  });
});

describe("the grader", () => {
  const screens = new Map<string, string | null>([
    ["list_stock", "stock-table"],
    ["get_product", null],
    ["remove_member", null],
  ]);
  const listCase: EvalCase = {
    id: "stock",
    persona: "staff",
    prompt: "Show me what we buy from Ravi Rice Mills.",
    checks: "A test case.",
    expected: { tool: "list_stock", arguments: { supplier: { includes: "ravi" } }, example: { supplier: "Ravi Rice Mills" }, widget: "stock-table" },
  };
  const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({ name, input });

  it("matches text without case, a part of text, any value, no value, numbers and lists", () => {
    expect(matches("PKR", " pkr ")).toBe(true);
    expect(matches("PKR", "USD")).toBe(false);
    expect(matches({ includes: "ravi" }, "Ravi Rice Mills")).toBe(true);
    expect(matches({ includes: "ravi" }, 7)).toBe(false);
    expect(matches({ present: true }, "anything")).toBe(true);
    expect(matches({ present: true }, undefined)).toBe(false);
    expect(matches({ absent: true }, undefined)).toBe(true);
    expect(matches({ absent: true }, "")).toBe(false);
    expect(matches(7, 7)).toBe(true);
    expect(matches(7, "7")).toBe(false);
    const items = [{ product: { includes: "oil" }, quantity: 3 }];
    expect(matches(items, [{ product: "Sugar 5kg", quantity: 1 }, { product: "Cooking Oil 5L", quantity: 3 }])).toBe(true);
    expect(matches(items, [{ product: "Cooking Oil 5L", quantity: 2 }])).toBe(false);
    expect(matches(items, "Cooking Oil 5L")).toBe(false);
    // Each expected item must be found, not just one of them.
    expect(matches([{ includes: "oil" }, { includes: "sugar" }], ["Cooking Oil 5L"])).toBe(false);
    expect(matches([{ includes: "oil" }, { includes: "sugar" }], ["Sugar 5kg", "Cooking Oil 5L"])).toBe(true);
  });

  it("passes the right tool with the right arguments, even after a look-up first, and reports the first call", () => {
    const verdict = grade(listCase, [call("get_product", { product: "RICE-BAS-5" }), call("list_stock", { supplier: "Ravi Rice Mills", limit: 10 })], screens);
    expect(verdict).toMatchObject({ pass: true, firstTool: "get_product", toolOk: true, argumentsOk: true, widgetOk: true, askedFirst: true, reasons: [] });
  });

  it("fails another tool, no tool, or the right tool with other arguments, and says why", () => {
    expect(grade(listCase, [call("get_product", { product: "RICE-BAS-5" })], screens)).toMatchObject({ pass: false, toolOk: false, reasons: ["called get_product instead of list_stock"] });
    expect(grade(listCase, [], screens)).toMatchObject({ pass: false, firstTool: null, reasons: ["called no tool"] });
    const verdict = grade(listCase, [call("list_stock", { supplier: "Indus Oil Traders" })], screens);
    expect(verdict).toMatchObject({ pass: false, toolOk: true, argumentsOk: false });
    expect(verdict.reasons[0]).toContain('supplier: expected {"includes":"ravi"}, sent "Indus Oil Traders"');
  });

  it("fails the right tool when the server refused its arguments, unless another call of it was accepted", () => {
    const refused: ToolCall = { ...call("list_stock", { supplier: "Ravi" }), refusedArguments: true };
    expect(grade(listCase, [refused], screens)).toMatchObject({ pass: false, toolOk: true, argumentsOk: false, reasons: ["the server refused the arguments of list_stock"] });
    expect(grade(listCase, [refused, call("list_stock", { supplier: "Ravi Rice Mills" })], screens)).toMatchObject({ pass: true });
  });

  it("accepts an answer that is just as right, and fails a tool whose screen is not the expected one", () => {
    const either: EvalCase = { ...listCase, also_right: [{ tool: "get_product", arguments: {}, example: {}, widget: null }] };
    expect(grade(either, [call("get_product")], screens)).toMatchObject({ pass: true, matched: { tool: "get_product" } });
    const otherScreen = new Map(screens).set("list_stock", "dashboard");
    expect(grade(listCase, [call("list_stock", { supplier: "Ravi" })], otherScreen)).toMatchObject({ pass: false, widgetOk: false, reasons: ["list_stock shows dashboard, the case expects stock-table"] });
  });

  it("fails a tool that asks first when the model confirmed it in the same turn", () => {
    const removal: EvalCase = { ...listCase, expected: { tool: "remove_member", arguments: { email: "bilal@example.com" }, example: { email: "bilal@example.com" }, widget: null }, asks_first: true };
    const asked = [call("remove_member", { email: "bilal@example.com" })];
    expect(grade(removal, asked, screens)).toMatchObject({ pass: true, askedFirst: true });
    const confirmedItself = [...asked, call("remove_member", { email: "bilal@example.com", confirmation: "sealed" })];
    expect(grade(removal, confirmedItself, screens)).toMatchObject({ pass: false, askedFirst: false, reasons: ["remove_member was confirmed in the same turn, with no person to say yes"] });
  });
});

describe("before a case, and a case started again", () => {
  const playbook = { reorderRules: ["One order for each supplier in a week", "Never order ghee in the last week of Ramadan."], stockTerms: ["A bag is one sealed sack"], signOffSteps: [], version: 4 };

  it("takes out only the rule an earlier run left, keeps every other line, and bases the change on the version read", () => {
    expect(withoutReorderRule(playbook, "RAMADAN")).toEqual({
      reorder_rules: ["One order for each supplier in a week"],
      stock_terms: ["A bag is one sealed sack"],
      sign_off_steps: [],
      expected_version: 4,
    });
  });

  it("changes nothing when there is no playbook, or the rule is not in it", () => {
    expect(withoutReorderRule(null, "ramadan")).toBeNull();
    expect(withoutReorderRule({ ...playbook, reorderRules: ["One order for each supplier in a week"] }, "ramadan")).toBeNull();
  });

  it("keeps a playbook from going empty, which the tool refuses, with the tool's own example of a rule", () => {
    const onlyIt = { reorderRules: ["Never order ghee in the last week of Ramadan."], stockTerms: [], signOffSteps: [], version: 1 };
    expect(withoutReorderRule(onlyIt, "ramadan")).toMatchObject({ reorder_rules: [STANDING_RULE], expected_version: 1 });
  });

  it("removes exactly what its case adds: the case's example rule contains the text it takes out", () => {
    // Seven cases put the eval company right first: one takes a rule out again, one makes an order (see the delivery
    // case's own test above), one cancels an earlier run's order, and four undo what a call of the eval changes for
    // good (see the test below).
    expect(set.cases.filter((testCase) => testCase.before !== undefined).map((testCase) => testCase.id)).toEqual([
      "goods-out",
      "a-delivery-arrives",
      "order-from-one-supplier",
      "a-supplier-delivers-slower",
      "raise-the-approval-limit",
      "add-a-reorder-rule",
      "message-me-when-stock-is-low",
    ]);
    const withRule = set.cases.filter((testCase) => testCase.before?.remove_reorder_rule !== undefined);
    expect(withRule.map((testCase) => testCase.id)).toEqual(["add-a-reorder-rule"]);
    for (const testCase of withRule) {
      expect(testCase.expected.tool, testCase.id).toBe("update_company_playbook");
      const added = (testCase.expected.example.reorder_rules as string[]).join("\n").toLowerCase();
      expect(added, testCase.id).toContain(String(testCase.before?.remove_reorder_rule).toLowerCase());
    }
  });

  it("puts back, before a case, exactly what that case's own call changes for good", async () => {
    // Goods out takes tins off the shelf on every run, and a lead time and the low-stock emails stay changed. On a
    // company the eval ran on before, the shelf would one day be empty, and a model that looks first would rightly
    // leave the lead time alone, and the emails on. The approval limit is the fourth: a company whose limit is
    // already what the case asks for has nothing to raise.
    const withPutBack = set.cases.filter((testCase) => testCase.before?.put_back !== undefined);
    expect(withPutBack.map((testCase) => testCase.id)).toEqual(["goods-out", "a-supplier-delivers-slower", "raise-the-approval-limit", "message-me-when-stock-is-low"]);
    const manager = await userWithSampleData("Eval Set Put Back");
    const client = mcpClient(manager.accessToken);
    for (const testCase of withPutBack) {
      const putBack = testCase.before?.put_back;
      if (!putBack) continue;
      // The server takes the call (the test client says yes when the tool asks first).
      const done = await client.callTool(putBack.tool, putBack.arguments);
      expect(done.result.isError, `${testCase.id}: ${textOf(done)}`).toBeFalsy();
      // And it is the case's own tool, about the case's own thing.
      expect(putBack.tool, testCase.id).toBe(testCase.expected.tool);
    }
    const [goodsOut, slower, raise, messageMe] = withPutBack;
    // What goes in before is what the case takes out: the same product, the same number.
    expect((goodsOut?.before?.put_back?.arguments.lines as { product: string; units: number }[])[0]).toEqual((goodsOut?.expected.example.lines as { product: string; units: number }[])[0]);
    expect(goodsOut?.before?.put_back?.arguments.kind).toBe("correction");
    // The lead time goes back to another number than the case sets, for the same supplier.
    expect(slower?.before?.put_back?.arguments.name).toBe(slower?.expected.example.name);
    expect(slower?.before?.put_back?.arguments.lead_time_days).not.toBe(slower?.expected.example.lead_time_days);
    // The limit goes back to another amount than the case asks for, the sample's, in the same currency. The case
    // itself only asks, so that is the limit every later case of a run finds.
    expect(raise?.before?.put_back?.arguments).toEqual({ currency: raise?.expected.example.currency, approval_threshold: 100_000 });
    expect(raise?.expected.example.approval_threshold).not.toBe(100_000);
    // The emails are turned off before the case that turns them on, and nothing else of the settings differs from
    // what the case's own example sends: the limit is the one the case above put back.
    expect(messageMe?.before?.put_back?.arguments).toEqual({ ...messageMe?.expected.example, low_stock_email: false });
    expect(messageMe?.expected.example.low_stock_email).toBe(true);
    expect(messageMe?.expected.example.approval_threshold).toBe(raise?.before?.put_back?.arguments.approval_threshold);
  });

  it("cancels, before the order case, only the same order that an earlier run of it made", async () => {
    // On staging, the second run of the day failed this case: the model looked at the supplier's open orders first,
    // found the order an earlier run had made, with exactly these goods, and rightly did not order them twice.
    const orderCase = set.cases.find((testCase) => testCase.before?.cancel_same_order !== undefined);
    const same = orderCase?.before?.cancel_same_order;
    if (!orderCase || !same) throw new Error("no case cancels an earlier run's order");
    expect(set.cases.filter((testCase) => testCase.before?.cancel_same_order !== undefined)).toHaveLength(1);
    expect(orderCase.expected.tool).toBe("create_purchase_order");

    // What it looks for is what the case's own example call orders: the same supplier, the same lines.
    const example = orderCase.expected.example as { supplier: string; lines: { product: string; quantity: number }[] };
    expect(same.supplier).toBe(example.supplier);
    expect(same.lines).toEqual(example.lines.map((line) => ({ sku: line.product, quantity: line.quantity })));

    // The same lines, in any order and whatever the capitals. Anything else is another order.
    const [first, second] = same.lines;
    if (!first || !second) throw new Error("the case orders two products");
    expect(sameLines([{ sku: second.sku.toLowerCase(), ordered: second.quantity }, { sku: first.sku, ordered: first.quantity }], same.lines)).toBe(true);
    expect(sameLines([{ sku: first.sku, ordered: first.quantity + 1 }, { sku: second.sku, ordered: second.quantity }], same.lines)).toBe(false);
    expect(sameLines([{ sku: first.sku, ordered: first.quantity }], same.lines)).toBe(false);
    expect(sameLines([{ sku: first.sku, ordered: first.quantity }, { sku: second.sku, ordered: second.quantity }, { sku: "SUGAR-5", ordered: 1 }], same.lines)).toBe(false);
    expect(sameLines([{ sku: first.sku, ordered: first.quantity }, { sku: "SUGAR-5", ordered: second.quantity }], same.lines)).toBe(false);
    expect(sameLines([{ sku: first.sku, ordered: first.quantity }, { sku: first.sku, ordered: first.quantity }], [first, first])).toBe(false);
    // Each cancel is two of the person's 20 changes a minute, and the cases around it change things too.
    expect(MOST_ORDERS_CANCELLED_BEFORE_A_CASE * 2).toBeLessThanOrEqual(10);

    // In a company with the sample: an earlier run's order is found by the steps the runner takes, the sample's own
    // open orders of that supplier are not, and after the cancel nothing is left to find.
    const manager = await userWithSampleData("Eval Set Same Order");
    const client = mcpClient(manager.accessToken);
    type Listed = { orders: { po_number: string; products: number; units: number; arrived: number }[] };
    type Found = { order: { po_number: string; status: string; lines: { sku: string; ordered: number }[] } };
    const units = same.lines.reduce((sum, line) => sum + line.quantity, 0);
    const theSame = async (): Promise<string[]> => {
      const open = dataOf<Listed>(await client.callTool("list_purchase_orders", { supplier: same.supplier, status: "open", limit: 50 })).orders;
      const found: string[] = [];
      for (const candidate of open.filter((order) => order.arrived === 0 && order.products === same.lines.length && order.units === units)) {
        const order = dataOf<Found>(await client.callTool("get_purchase_order", { po_number: candidate.po_number })).order;
        if (sameLines(order.lines, same.lines)) found.push(order.po_number);
      }
      return found;
    };
    const sampleOrders = dataOf<Listed>(await client.callTool("list_purchase_orders", { supplier: same.supplier, status: "open", limit: 50 })).orders;
    expect(sampleOrders.length, "the sample has open orders of this supplier, which other cases name").toBeGreaterThan(0);
    expect(await theSame(), "no order of the sample is the same").toEqual([]);

    const made = dataOf<Found>(await client.callTool("create_purchase_order", example)).order;
    expect(made.status).toBe("ordered");
    expect(await theSame()).toEqual([made.po_number]);

    // The test client says yes when the tool asks first, as the runner does.
    const cancelled = await client.callTool("cancel_purchase_order", { po_number: made.po_number, reason: "Made by an earlier run of the eval" });
    expect(cancelled.result.isError, textOf(cancelled)).toBeFalsy();
    expect(dataOf<Found>(cancelled).order.status).toBe("cancelled");
    expect(await theSame()).toEqual([]);
    // The sample's orders are as they were.
    expect(dataOf<Listed>(await client.callTool("list_purchase_orders", { supplier: same.supplier, status: "open", limit: 50 })).orders.map((order) => order.po_number)).toEqual(sampleOrders.map((order) => order.po_number));
  });

  it("starts a case again only when Claude Code was not connected and the model called nothing, a few times at most", () => {
    expect(askAgain(false, 0, 1)).toBe(true);
    expect(askAgain(false, 0, CONNECT_TRIES - 1)).toBe(true);
    expect(askAgain(false, 0, CONNECT_TRIES)).toBe(false);
    // Connected: the model had its tools, so whatever it did is graded, never asked again.
    expect(askAgain(true, 0, 1)).toBe(false);
    // Not connected, yet the model called something: it may have written, so it is not started again.
    expect(askAgain(false, 1, 1)).toBe(false);
  });
});
