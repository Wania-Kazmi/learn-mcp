// The dashboard's eval set (evals/dashboard.json, step 19) still fits the
// server, checked on every push.
//
// The eval itself needs a model and a deployed server (npm run evals --
// --set=dashboard), so CI never runs it. What CI checks without a model:
// that every case names a tool the server has and the screen it shows, that
// every example passes its own case and is accepted by its tool, that a
// dashboard example really fills the views it asks for, that the guards point
// away from the dashboard, that every case follows the set's one rule, and
// that the manual-pass sheet holds the same cases and prompts.
//
// The rule (chosen on 2026-12-03, after the first run on the live server): a
// request to see something, or for several things at once, gets a screen; a
// question with one answer may also be answered in words. Each case's checks
// start with which of these it is, and the tests below hold the set to it.

import { describe, expect, it } from "vitest";
import manualSheet from "../evals/dashboard-manual.md?raw";
import evalSet from "../evals/dashboard.json";
import { type EvalCase, type EvalSet, type Expectation, grade, screenOf } from "../scripts/tool-selection";
import { dashboardSchema } from "../src/widget-contract";
import { userWithSampleData } from "./companies";
import { type ToolInfo, mcpClient, textOf } from "./mcp";

const set = evalSet as EvalSet;
const answersOf = (testCase: EvalCase): Expectation[] => [testCase.expected, ...(testCase.also_right ?? [])];

async function serverTools(): Promise<{ tools: ToolInfo[]; screens: Map<string, string | null> }> {
  const admin = await userWithSampleData("Dashboard Eval Reader");
  const tools = await mcpClient(admin.accessToken).listTools();
  return { tools, screens: new Map(tools.map((tool) => [tool.name, screenOf(tool._meta?.ui?.resourceUri)])) };
}

describe("the dashboard's eval set", () => {
  it("has 20 cases, each with an id of its own: 13 the dashboard answers and 7 guards", () => {
    expect(set.cases).toHaveLength(20);
    expect(new Set(set.cases.map((testCase) => testCase.id)).size).toBe(20);
    expect(set.cases.filter((testCase) => testCase.expected.tool === "show_dashboard")).toHaveLength(13);
    const guards = set.cases.filter((testCase) => testCase.expected.tool !== "show_dashboard");
    expect(guards).toHaveLength(7);
    // A guard is a request that must NOT go to the dashboard: no answer to it is the dashboard.
    for (const guard of guards) for (const answer of answersOf(guard)) expect(answer.tool, guard.id).not.toBe("show_dashboard");
  });

  it("follows its rule: a request to see something, or for several things at once, accepts only answers with a screen", () => {
    const kinds = ["Asks to see", "Several things at once", "A question with one answer", "A question that only the forecast answers", "Asks to act"];
    for (const testCase of set.cases) {
      expect(kinds.some((kind) => testCase.checks.startsWith(kind)), `${testCase.id} says which kind of request it is`).toBe(true);
      if (testCase.checks.startsWith("Asks to see") || testCase.checks.startsWith("Several things at once")) {
        for (const answer of answersOf(testCase)) expect(answer.widget, `${testCase.id}: ${answer.tool} must show a screen`).not.toBeNull();
      }
    }
    // The case the first live run let through in words, though it asks to look through a list.
    expect(answersOf(set.cases.find((testCase) => testCase.id === "slow-sellers-on-screen") as EvalCase).map((answer) => answer.tool)).toEqual(["show_dashboard"]);
  });

  it("tells the model that answer_business_question answers in words, and which tools show a screen instead", async () => {
    const { tools } = await serverTools();
    const about = tools.find((tool) => tool.name === "answer_business_question")?.description ?? "";
    expect(about).toContain("in words: it shows no screen.");
    expect(about).toContain(
      "When the person asks to see something, such as a chart, a table or a list on screen, use show_dashboard instead, or get_sales_summary for one breakdown by month, product or customer.",
    );
  });

  it("has a floor that a full run must reach: nine in ten at least", () => {
    expect(set.mustPass).toBeGreaterThanOrEqual(Math.ceil(set.cases.length * 0.9));
    expect(set.mustPass).toBeLessThanOrEqual(set.cases.length);
  });

  it("names only tools the server has, each with the screen it shows", async () => {
    const { tools, screens } = await serverTools();
    const names = tools.map((tool) => tool.name);
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase)) {
        expect(names, testCase.id).toContain(answer.tool);
        expect(screens.get(answer.tool), `${testCase.id}: ${answer.tool}`).toBe(answer.widget);
      }
    }
  });

  it("gives an example for each right answer that passes its own case", async () => {
    const { screens } = await serverTools();
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase)) {
        const verdict = grade(testCase, [{ name: answer.tool, input: answer.example }], screens);
        expect(verdict.reasons, `${testCase.id}: ${answer.tool}`).toEqual([]);
      }
    }
  });

  it("gives dashboard examples that the tool accepts, and that fill the views they ask for", async () => {
    const admin = await userWithSampleData("Dashboard Eval Examples");
    const client = mcpClient(admin.accessToken);
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase).filter((one) => one.tool === "show_dashboard")) {
        const reply = await client.callTool("show_dashboard", answer.example);
        expect(reply.result.isError, `${testCase.id}: ${textOf(reply)}`).toBeFalsy();
        const dashboard = dashboardSchema.parse(reply.result.structuredContent);
        const asked = (answer.example.panels as { show: string }[]).map((panel) => panel.show);
        expect(dashboard.panels.map((panel) => panel.view), testCase.id).toEqual(asked);
      }
    }
  });

  it("gives examples of the answers in words and on the sales chart that their tool accepts", async () => {
    const admin = await userWithSampleData("Dashboard Eval Words");
    const client = mcpClient(admin.accessToken);
    let tried = 0;
    for (const testCase of set.cases) {
      for (const answer of answersOf(testCase).filter((one) => one.tool === "answer_business_question" || one.tool === "get_sales_summary")) {
        const reply = await client.callTool(answer.tool, answer.example);
        expect(reply.result.isError, `${testCase.id}: ${answer.tool}: ${textOf(reply)}`).toBeFalsy();
        tried += 1;
      }
    }
    expect(tried).toBe(9);
  });

  it("has the same cases, in the same order and with the same prompts, in the manual-pass sheet", () => {
    const rows = [...manualSheet.matchAll(/^\| (\d+) \| ([a-z0-9-]+) \|/gm)];
    expect(rows.map((row) => row[2])).toEqual(set.cases.map((testCase) => testCase.id));
    expect(rows.map((row) => Number(row[1]))).toEqual(set.cases.map((_, index) => index + 1));
    for (const testCase of set.cases) expect(manualSheet, testCase.id).toContain(`\`\`\`text\n${testCase.prompt}\n\`\`\``);
    expect(manualSheet).toMatch(/\| # \| Case \| Expected \| claude\.ai \| Claude Desktop \| ChatGPT \| Notes \|/);
  });
});
