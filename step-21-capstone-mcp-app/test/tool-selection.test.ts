// The tool-selection eval set (evals/tool-selection.json) still fits the
// server (step 17), checked on every push.
//
// The eval itself runs through the Claude API (npm run evals): it needs a
// deployed server and an API key, and costs a little, so CI never runs it.
// What CI checks without a model: that every tool has a case, that every case
// names a tool the server has, that each case expects the screen its tool
// shows, that each example call is one the tool accepts, and that each
// example passes its own case. So renaming a tool, changing its screen or
// tightening its arguments fails here, the day it happens, and the eval set is
// mended with it.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import manualPass from "../evals/manual-pass.md?raw";
import evalSet from "../evals/tool-selection.json";
import { CONNECT_TRIES, type EvalCase, type EvalSet, type Expectation, STANDING_TARGET, type ToolCall, askAgain, grade, matches, screenOf, withoutSalesTarget } from "../scripts/tool-selection";
import { userWithSampleData } from "./companies";
import { type ToolInfo, mcpClient } from "./mcp";

const set = evalSet as EvalSet;
const answersOf = (testCase: EvalCase): Expectation[] => [testCase.expected, ...(testCase.also_right ?? [])];

/** The server's tools, and the screen each shows, as a chat app reads them. */
async function serverTools(): Promise<{ tools: ToolInfo[]; screens: Map<string, string | null> }> {
  const admin = await userWithSampleData("Eval Set Reader");
  const tools = await mcpClient(admin.accessToken).listTools();
  return { tools, screens: new Map(tools.map((tool) => [tool.name, screenOf(tool._meta?.ui?.resourceUri)])) };
}

describe("the eval set", () => {
  it("has 33 cases from a sales manager or a salesperson, each with an id of its own, a prompt and what it checks", () => {
    // The 32nd and 33rd, for the plan, from step 20.
    expect(set.cases).toHaveLength(33);
    expect(new Set(set.cases.map((testCase) => testCase.id)).size).toBe(33);
    for (const testCase of set.cases) {
      expect(testCase.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(["sales manager", "staff"]).toContain(testCase.persona);
      expect(testCase.prompt.trim().length, testCase.id).toBeGreaterThan(10);
      expect(testCase.checks.trim().length, testCase.id).toBeGreaterThan(10);
    }
    // The system prompt says what day it is, so "last month" means the same to the model as to the server.
    expect(set.system).toContain("{today}");
  });

  it("has a floor for releases that a full run must reach: most of the cases, and no more than there are (step 18)", () => {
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

  it("has a case for every tool of the server, and names no tool the server lacks", async () => {
    const { tools } = await serverTools();
    const names = tools.map((tool) => tool.name).sort();
    expect([...new Set(set.cases.map((testCase) => testCase.expected.tool))].sort()).toEqual(names);
    for (const testCase of set.cases) for (const answer of answersOf(testCase)) expect(names, testCase.id).toContain(answer.tool);
  });

  it("expects of each tool the screen it shows, or none", async () => {
    const { screens } = await serverTools();
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase)) expect(screens.get(answer.tool), `${testCase.id}: ${answer.tool}`).toBe(answer.widget);
    }
  });

  it("marks as asking first exactly the cases whose tool asks the person first", async () => {
    const { tools } = await serverTools();
    // A tool that asks first takes the confirmation back as an argument (step 16).
    const takesConfirmation = (tool: ToolInfo) => (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties?.confirmation !== undefined;
    const asking = new Set(tools.filter(takesConfirmation).map((tool) => tool.name));
    for (const testCase of set.cases) {
      // Taking one product off a draft does not ask; only clearing the whole draft does.
      const asks = asking.has(testCase.expected.tool) && !(testCase.expected.tool === "clear_draft" && testCase.expected.example.product !== undefined);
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

  it("gives example calls that each tool accepts", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const admin = await userWithSampleData("Eval Set Examples");
      const client = mcpClient(admin.accessToken);
      // Sent as a chat app without forms sends them: a tool that asks first answers that it asks, and changes nothing.
      const refusedForArguments = async (tool: string, args: Record<string, unknown>) => {
        const reply = await client.send<{ isError?: boolean; content: { text?: string }[] }>("tools/call", { name: tool, arguments: args });
        return reply.error?.code === -32602 || (reply.result?.isError === true && /Input validation error/.test(reply.result.content[0]?.text ?? ""));
      };
      // The check itself works: arguments a tool does not take are caught.
      expect(await refusedForArguments("get_order", { order_no: "not an order number" })).toBe(true);
      expect(await refusedForArguments("list_orders", { period: "last_decade" })).toBe(true);

      for (const testCase of set.cases) {
        for (const answer of answersOf(testCase)) expect(await refusedForArguments(answer.tool, answer.example), `${testCase.id}: ${answer.tool}`).toBe(false);
      }
      // The report runs the examples started reach their quiet point (waiting for approval) before the test ends.
      for (const run of await reports.get()) await run.waitForStepResult({ name: "save the report" });
    } finally {
      await reports.dispose();
    }
  });
});

describe("the grader", () => {
  const screens = new Map<string, string | null>([
    ["list_orders", "orders-table"],
    ["get_order", null],
    ["remove_member", null],
  ]);
  const listCase: EvalCase = {
    id: "orders",
    persona: "staff",
    prompt: "Show me Lahore Traders' orders.",
    checks: "A test case.",
    expected: { tool: "list_orders", arguments: { customer: { includes: "lahore" } }, example: { customer: "Lahore Traders" }, widget: "orders-table" },
  };
  const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({ name, input });

  it("matches text without case, a part of text, any value, no value, numbers and lists", () => {
    expect(matches("PKR", " pkr ")).toBe(true);
    expect(matches("PKR", "USD")).toBe(false);
    expect(matches({ includes: "lahore" }, "Lahore Traders")).toBe(true);
    expect(matches({ includes: "lahore" }, 7)).toBe(false);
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
    const verdict = grade(listCase, [call("get_order", { order_no: "SO-1001" }), call("list_orders", { customer: "Lahore Traders", limit: 10 })], screens);
    expect(verdict).toMatchObject({ pass: true, firstTool: "get_order", toolOk: true, argumentsOk: true, widgetOk: true, askedFirst: true, reasons: [] });
  });

  it("fails another tool, no tool, or the right tool with other arguments, and says why", () => {
    expect(grade(listCase, [call("get_order", { order_no: "SO-1001" })], screens)).toMatchObject({ pass: false, toolOk: false, reasons: ["called get_order instead of list_orders"] });
    expect(grade(listCase, [], screens)).toMatchObject({ pass: false, firstTool: null, reasons: ["called no tool"] });
    const verdict = grade(listCase, [call("list_orders", { customer: "Karachi Foods" })], screens);
    expect(verdict).toMatchObject({ pass: false, toolOk: true, argumentsOk: false });
    expect(verdict.reasons[0]).toContain('customer: expected {"includes":"lahore"}, sent "Karachi Foods"');
  });

  it("fails the right tool when the server refused its arguments, unless another call of it was accepted", () => {
    const refused: ToolCall = { ...call("list_orders", { customer: "Lahore" }), refusedArguments: true };
    expect(grade(listCase, [refused], screens)).toMatchObject({ pass: false, toolOk: true, argumentsOk: false, reasons: ["the server refused the arguments of list_orders"] });
    expect(grade(listCase, [refused, call("list_orders", { customer: "Lahore Traders" })], screens)).toMatchObject({ pass: true });
  });

  it("accepts an answer that is just as right, and fails a tool whose screen is not the expected one", () => {
    const either: EvalCase = { ...listCase, also_right: [{ tool: "get_order", arguments: {}, example: {}, widget: null }] };
    expect(grade(either, [call("get_order")], screens)).toMatchObject({ pass: true, matched: { tool: "get_order" } });
    const otherScreen = new Map(screens).set("list_orders", "sales-chart");
    expect(grade(listCase, [call("list_orders", { customer: "Lahore" })], otherScreen)).toMatchObject({ pass: false, widgetOk: false, reasons: ["list_orders shows sales-chart, the case expects orders-table"] });
  });

  it("fails a tool that asks first when the model confirmed it in the same turn", () => {
    const removal: EvalCase = { ...listCase, expected: { tool: "remove_member", arguments: { email: "bilal@example.com" }, example: { email: "bilal@example.com" }, widget: null }, asks_first: true };
    const asked = [call("remove_member", { email: "bilal@example.com" })];
    expect(grade(removal, asked, screens)).toMatchObject({ pass: true, askedFirst: true });
    const confirmedItself = [...asked, call("remove_member", { email: "bilal@example.com", confirmation: "sealed" })];
    expect(grade(removal, confirmedItself, screens)).toMatchObject({ pass: false, askedFirst: false, reasons: ["remove_member was confirmed in the same turn, with no person to say yes"] });
  });
});

describe("before a case, and a case started again (step 19)", () => {
  const playbook = { salesTargets: ["Monthly revenue of Rs 800,000", "Sell 500 bags of Basmati Rice 5kg in December 2026"], productTerms: ["Cooking Oil 5L: at least 10 cartons"], signOffSteps: [], version: 4 };

  it("takes out only the target an earlier run left, keeps every other line, and bases the change on the version read", () => {
    expect(withoutSalesTarget(playbook, "500 BAGS of basmati rice 5kg")).toEqual({
      sales_targets: ["Monthly revenue of Rs 800,000"],
      product_terms: ["Cooking Oil 5L: at least 10 cartons"],
      sign_off_steps: [],
      expected_version: 4,
    });
  });

  it("changes nothing when there is no playbook, or the target is not in it", () => {
    expect(withoutSalesTarget(null, "500 bags of Basmati Rice 5kg")).toBeNull();
    expect(withoutSalesTarget({ ...playbook, salesTargets: ["Monthly revenue of Rs 800,000"] }, "500 bags of Basmati Rice 5kg")).toBeNull();
  });

  it("keeps a playbook from going empty, which the tool refuses, with the tool's own example target", () => {
    const onlyIt = { salesTargets: ["Sell 500 bags of Basmati Rice 5kg in December 2026"], productTerms: [], signOffSteps: [], version: 1 };
    expect(withoutSalesTarget(onlyIt, "500 bags of Basmati Rice 5kg")).toMatchObject({ sales_targets: [STANDING_TARGET], expected_version: 1 });
  });

  it("removes exactly what its case adds: the case's example target contains the text it takes out", () => {
    const withBefore = set.cases.filter((testCase) => testCase.before !== undefined);
    expect(withBefore.map((testCase) => testCase.id)).toEqual(["add-a-sales-target"]);
    for (const testCase of withBefore) {
      expect(testCase.expected.tool, testCase.id).toBe("update_company_playbook");
      const added = (testCase.expected.example.sales_targets as string[]).join("\n").toLowerCase();
      expect(added, testCase.id).toContain(testCase.before?.remove_sales_target.toLowerCase());
    }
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
