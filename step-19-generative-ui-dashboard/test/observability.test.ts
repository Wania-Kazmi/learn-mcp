// Observability (step 17, see OBSERVABILITY.md): one structured log line for
// every tool call, a span for every tool call and for what Cloudflare cannot
// trace by itself, and nothing in either that is a person's data or a secret.

import { introspectWorkflow } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import wranglerConfig from "../wrangler.jsonc?raw";
import { type User, userWithSampleData } from "./companies";
import { connect } from "./connect";
import { GOOD_ARGUMENTS } from "./every-tool";
import { dataOf, mcpClient, textOf } from "./mcp";
import { jobOf } from "../src/report-jobs";
import { breakNextStatement } from "./sales-db";
import { type RecordedSpan, everyValue, recordSpans } from "./spans";

/** The fields a tool_call line may hold: who and what by id, how it ended and how long it took, and a failure's kind. */
const REQUIRED = ["event", "tenant", "user", "app", "tool", "outcome", "ms", "request"];
const ALLOWED = new Set([...REQUIRED, "kind", "code", "rule", "table", "limit"]);
const OUTCOMES = ["ok", "refused", "limited", "failed", "asked_to_confirm", "declined"];

/**
 * The JSON log lines written while some work runs. With `until`, it also waits
 * (a few seconds at most) until the lines written so far pass it: for a line
 * written after the answer has gone.
 */
async function linesOf(work: () => Promise<unknown>, until?: (lines: Record<string, unknown>[]) => boolean): Promise<Record<string, unknown>[]> {
  const written: string[] = [];
  const spies = (["log", "error", "warn", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => void written.push(parts.map(String).join(" "))));
  const parsed = () =>
    written.flatMap((line) => {
      try {
        const value: unknown = JSON.parse(line);
        return typeof value === "object" && value !== null ? [value as Record<string, unknown>] : [];
      } catch {
        return [];
      }
    });
  try {
    await work();
    if (until) await vi.waitFor(() => expect(until(parsed()), "the line was not written").toBe(true), { timeout: 3000, interval: 20 });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return parsed();
}

/** Text the every-tool test sends that is a customer's, a person's or a company's own words: none of it may be logged. */
const SENT = ["Lahore Traders", "somebody@example.com", "A target that is only here for this test", "Trial policy", "A rule that is only here for this test", "How much discount can I give?", "something to wash clothes with", "2026-11-02,Lahore Traders"];

/** What must never be in a log line or a span of this company's calls: its people's names and addresses, and their tokens. */
async function privateOf(user: User): Promise<string[]> {
  const row = await env.DB.prepare("SELECT name, email FROM user WHERE id = ?").bind(user.userId).first<{ name: string; email: string }>();
  return [row?.name ?? "", row?.email ?? "", user.accessToken, user.refreshToken].filter((text) => text !== "");
}

describe("the log", () => {
  it("has one structured line for every tool call: the tool, the company and the person by id, the app, how it ended and how long it took", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const admin = await userWithSampleData("Observability Admin");
      // A chat app that asks the person: a tool that asks first answers once, and its line says so.
      const client = mcpClient(admin.accessToken, { confirm: "ask" });
      const lines = await linesOf(async () => {
        for (const [tool, args] of Object.entries(GOOD_ARGUMENTS)) await client.callTool(tool, args);
      });
      const calls = lines.filter((line) => line.event === "tool_call");
      // One line a call, for every tool of the server.
      expect(calls.map((line) => line.tool)).toEqual(Object.keys(GOOD_ARGUMENTS));
      for (const line of calls) {
        const tool = String(line.tool);
        for (const field of REQUIRED) expect(line[field], `${tool}: ${field}`).toBeDefined();
        expect(Object.keys(line).filter((key) => !ALLOWED.has(key)), tool).toEqual([]);
        expect(line).toMatchObject({ tenant: `org:${admin.orgId}`, user: admin.userId, app: admin.clientId });
        expect(OUTCOMES, tool).toContain(line.outcome);
        expect(typeof line.ms, tool).toBe("number");
        expect(String(line.request), tool).toMatch(/^[0-9a-f-]{36}$/);
      }
      // Nothing of the people (a name, an address, a token) and nothing that was sent, in any line written meanwhile.
      const everything = JSON.stringify(lines);
      for (const text of await privateOf(admin)) expect(everything.includes(text), "a person's data in the log").toBe(false);
      for (const text of SENT) expect(everything.includes(text), `"${text}" in the log`).toBe(false);
      // The runs the two report tools started reach their quiet point (waiting for approval) before the test ends.
      for (const run of await reports.get()) await run.waitForStepResult({ name: "save the report" });
    } finally {
      await reports.dispose();
    }
  });

  it("writes a line for a call whose arguments the tool's schema refuses, with nothing of what was sent", async () => {
    const admin = await userWithSampleData("Observability Arguments");
    const client = mcpClient(admin.accessToken);
    const recording = recordSpans();
    let answer: Response | undefined;
    const lines = await linesOf(async () => {
      answer = await client.raw("tools/call", { name: "get_order", arguments: { order_no: "the lahore traders order" } });
    }).finally(recording.stop);
    // The SDK refuses it before the tool runs, so it is the door that writes the line, read from the answer.
    expect(answer?.headers.get("content-type")).toMatch(/^application\/json/);
    expect(((await answer?.json()) as { result: { isError: boolean } }).result.isError).toBe(true);
    const calls = lines.filter((line) => line.event === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tenant: `org:${admin.orgId}`, user: admin.userId, app: admin.clientId, tool: "get_order", outcome: "refused", kind: "InvalidArguments" });
    expect(Object.keys(calls[0]).filter((key) => !ALLOWED.has(key))).toEqual([]);
    expect(JSON.stringify(lines)).not.toContain("lahore traders");
    expect(recording.request.attributes).toMatchObject({ "mcp.tool.name": "get_order", "stockroom.outcome": "refused", "error.type": "InvalidArguments" });

    // A call whose arguments fit gets the tool's own line only, not a second one from the door.
    const fitting = await linesOf(() => client.callTool("get_order", { order_no: "SO-1042" }));
    expect(fitting.filter((line) => line.event === "tool_call")).toEqual([expect.objectContaining({ tool: "get_order", outcome: "ok" })]);
    // Even when its answer quotes the SDK's words, here in an order's note: only a refusal counts.
    const note = "Input validation error: deliver before Eid";
    const quoting = await linesOf(() => client.callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }], note }));
    expect(quoting.filter((line) => line.event === "tool_call")).toEqual([expect.objectContaining({ tool: "create_order", outcome: "ok" })]);
  });

  it("writes that line for an older chat app too, whose answers come as a stream", async () => {
    const admin = await userWithSampleData("Observability Older App");
    // A chat app of the 2025-11-25 protocol: it starts with initialize, and sends no Mcp-Method header.
    const send = (body: Record<string, unknown>) =>
      exports.default.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${admin.accessToken}`, "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify(body),
        }),
      );
    await (await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "older-app", version: "1" } } })).text();
    let type: string | null = null;
    const lines = await linesOf(
      async () => {
        const answer = await send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_order", arguments: { order_no: "the lahore traders order" } } });
        type = answer.headers.get("content-type");
        expect(await answer.text()).toContain("Input validation error");
      },
      (written) => written.some((line) => line.event === "tool_call"),
    );
    expect(type).toMatch(/^text\/event-stream/);
    expect(lines.filter((line) => line.event === "tool_call")).toEqual([expect.objectContaining({ tenant: `org:${admin.orgId}`, tool: "get_order", outcome: "refused", kind: "InvalidArguments" })]);
    expect(JSON.stringify(lines)).not.toContain("lahore traders");
  });

  it("writes a line for a call to a tool the server does not have, without the name that was sent", async () => {
    const admin = await userWithSampleData("Observability Unknown Tool");
    const lines = await linesOf(async () => {
      const reply = await mcpClient(admin.accessToken).send("tools/call", { name: "send_all_money_to_bilal", arguments: {} });
      expect(reply.error?.code).toBe(-32602);
    });
    expect(lines.filter((line) => line.event === "tool_call")).toEqual([expect.objectContaining({ tenant: `org:${admin.orgId}`, user: admin.userId, tool: "unknown", outcome: "refused", kind: "UnknownTool" })]);
    expect(JSON.stringify(lines)).not.toContain("send_all_money");
  });

  it("writes a failure by its kind and code, never by the database's words", async () => {
    const admin = await userWithSampleData("Observability Failure");
    // A first call, so that where the company's data lives is known: the next select is then the tool's own.
    await mcpClient(admin.accessToken).callTool("describe_schema", {});
    breakNextStatement(/^select/, Object.assign(new Error("Lahore Traders owes 9,450 rupees"), { code: "08006" }));
    const lines = await linesOf(() => mcpClient(admin.accessToken).callTool("list_orders", {}));
    const [line] = lines.filter((one) => one.event === "tool_call");
    expect(line).toMatchObject({ tool: "list_orders", outcome: "failed", code: "08006" });
    expect(JSON.stringify(lines)).not.toContain("Lahore Traders owes");
  });
});

describe("the spans", () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  const named = (spans: RecordedSpan[], name: string) => spans.filter((span) => span.name === name);

  it("put every tool call in a span, with its database work inside it, and how each ended", async () => {
    const admin = await userWithSampleData("Observability Spans");
    const recording = recordSpans();
    stop = recording.stop;
    const recorded = await mcpClient(admin.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
    expect(recorded.result.isError, textOf(recorded)).toBeFalsy();

    const [call] = named(recording.spans, "mcp tool create_order");
    expect(call?.attributes).toMatchObject({ "mcp.tool.name": "create_order", "stockroom.tenant": `org:${admin.orgId}`, "enduser.id": admin.userId, "stockroom.writes": true, "stockroom.outcome": "ok" });
    expect(call?.status).toBeUndefined();
    expect(call?.ended).toBe(true);
    // Inside it: connections and transactions, each ended, the write committed.
    const inside = recording.spans.filter((span) => span.parent === call);
    expect(inside.map((span) => span.name)).toEqual(expect.arrayContaining(["postgres connect", "postgres transaction"]));
    const write = inside.find((span) => span.name === "postgres transaction" && span.attributes["stockroom.access"] === "write");
    expect(write?.attributes).toMatchObject({ "db.system.name": "postgresql", "stockroom.tenant": `org:${admin.orgId}`, "stockroom.transaction": "committed" });
    expect(Number(write?.attributes["db.statements"])).toBeGreaterThan(0);
    expect(recording.spans.every((span) => span.ended)).toBe(true);
    // The request's own span says who and what.
    expect(recording.request.attributes).toMatchObject({ "mcp.method.name": "tools/call", "mcp.tool.name": "create_order", "stockroom.tenant": `org:${admin.orgId}` });
  });

  it("mark a failure as an error, with its kind and code only, and say where the transaction stopped", async () => {
    const admin = await userWithSampleData("Observability Span Failure");
    await mcpClient(admin.accessToken).callTool("describe_schema", {});
    const recording = recordSpans();
    stop = recording.stop;
    // The tool's own query fails, inside the transaction.
    breakNextStatement(/from orders/, Object.assign(new Error("Lahore Traders owes 9,450 rupees"), { code: "08006" }));
    await mcpClient(admin.accessToken).callTool("list_orders", {});

    const [call] = named(recording.spans, "mcp tool list_orders");
    expect(call?.status).toBe("error");
    expect(call?.attributes).toMatchObject({ "stockroom.outcome": "failed", "db.response.status_code": "08006" });
    const failed = named(recording.spans, "postgres transaction").filter((span) => span.status === "error");
    expect(failed.map((span) => span.attributes["stockroom.transaction"])).toEqual(["rolled back"]);
    expect(everyValue(recording.spans)).not.toContain("Lahore Traders owes");

    // Setting the company fails, before the tool's work begins.
    breakNextStatement(/^select set_config/, Object.assign(new Error("Lahore Traders owes 9,450 rupees"), { code: "08006" }));
    await mcpClient(admin.accessToken).callTool("list_orders", {});
    const both = named(recording.spans, "postgres transaction").filter((span) => span.status === "error");
    expect(both.map((span) => span.attributes["stockroom.transaction"])).toEqual(["rolled back", "failed to start"]);
  });

  it("say on the request's span why the door turned it away", async () => {
    const admin = await userWithSampleData("Observability Door");
    const reader = await connect(admin.browser, { scope: "openid stockroom:read" });
    const recording = recordSpans();
    stop = recording.stop;
    const refused = await mcpClient(reader.accessToken).raw("tools/call", { name: "create_order", arguments: {} });
    expect(refused.status).toBe(403);
    expect(recording.request.attributes).toMatchObject({ "mcp.tool.name": "create_order", "stockroom.turned_away": "missing scope" });
  });

  it("put the Workflow's calls in spans: starting a run, asking after it, and sending it an approval", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    const admin = await userWithSampleData("Observability Workflow");
    const client = mcpClient(admin.accessToken);
    const recording = recordSpans();
    stop = recording.stop;
    try {
      const started = await client.callTool("start_sales_report", { year: 2026 });
      expect(started.result.isError, textOf(started)).toBeFalsy();
      const reportId = dataOf<{ report: { report_id: string } }>(started).report.report_id;
      const [run] = await reports.get();
      // Asked while the report is still being made, so its job is asked after.
      await client.callTool("get_report_status", { report_id: reportId });
      await run.waitForStepResult({ name: "save the report" });
      const approved = await client.callTool("approve_report", { report_id: reportId });
      expect(approved.result.isError, textOf(approved)).toBeFalsy();
      await run.waitForStatus("complete");
    } finally {
      await reports.dispose();
    }
    const company = `org:${admin.orgId}`;
    expect(named(recording.spans, "workflow create")[0]?.attributes).toMatchObject({ "stockroom.tenant": company, "stockroom.months": 12 });
    const [status] = named(recording.spans, "workflow status");
    expect(status?.parent?.name).toBe("mcp tool get_report_status");
    expect(status?.attributes).toMatchObject({ "stockroom.tenant": company, "stockroom.job": expect.any(String) });
    const [sent] = named(recording.spans, "workflow send event");
    expect(sent?.parent?.name).toBe("mcp tool approve_report");
    expect(sent?.attributes).toMatchObject({ "stockroom.tenant": company, "stockroom.event": expect.any(String) });
    expect(recording.spans.filter((span) => span.name.startsWith("workflow ")).every((span) => span.status === undefined && span.ended)).toBe(true);
  });

  it("put the stopping of a report's run in a span", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    const admin = await userWithSampleData("Observability Terminate");
    const recording = recordSpans();
    stop = recording.stop;
    try {
      // A report of more than 12 months, as a task: it waits for the person to confirm, and the person cancels it.
      const tasks = mcpClient(admin.accessToken, { tasks: true });
      const reply = await tasks.send<{ taskId: string }>("tools/call", { name: "generate_sales_report", arguments: { from_month: "2025-01", to_month: "2026-06" } });
      expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
      const [run] = await reports.get();
      expect((await tasks.send("tasks/cancel", { taskId: reply.result?.taskId })).error).toBeUndefined();
      await run.waitForStatus("terminated");
    } finally {
      await reports.dispose();
    }
    expect(named(recording.spans, "workflow terminate")[0]?.attributes).toEqual({ "stockroom.tenant": `org:${admin.orgId}` });
  });

  it("do not mark a report's job that is gone as an error, since that is an answer", async () => {
    // Stand-ins for the Workflow binding, whose get() fails the way Cloudflare's does.
    const failing = (message: string) => ({ get: async () => Promise.reject(new Error(message)) }) as unknown as Workflow;
    const recording = recordSpans();
    stop = recording.stop;
    expect(await jobOf(failing("instance.not_found"), "a-run", "org:test")).toBe("gone");
    expect(await jobOf(failing("Too many requests"), "a-run", "org:test")).toBe("unknown");
    const [gone, unknown] = named(recording.spans, "workflow status");
    expect(gone?.status).toBeUndefined();
    expect(gone?.attributes).toEqual({ "stockroom.tenant": "org:test", "stockroom.job": "gone" });
    expect(unknown?.status).toBe("error");
  });

  it("put the sending of an import's messages in a span, with how many were sent", async () => {
    // The tests keep import messages rather than send them (test/setup.ts), so the real sending is called here,
    // with only the queue itself stood in for.
    const { importMessages, sendImportMessages } = await vi.importActual<typeof import("../src/import-queue")>("../src/import-queue");
    const sendBatch = vi.fn(async () => ({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }));
    const recording = recordSpans();
    stop = recording.stop;
    const envelope = { orgId: "ObservabilityCompany000000000001", userId: "ObservabilityUser00000000000001", requestId: crypto.randomUUID() };
    const row = (rowNo: number) => ({ rowNo, fields: ["2026-11-02", "Lahore Traders", "Cooking Oil 5L", "1"] });
    await sendImportMessages(importMessages(envelope, crypto.randomUUID(), [[row(1), row(2)], [row(3)]]), { sendBatch });
    expect(sendBatch).toHaveBeenCalledTimes(1);
    const [send] = named(recording.spans, "queue send imports");
    expect(send?.attributes).toEqual({ "messaging.batch.message_count": 2 });
    expect(send?.ended).toBe(true);
  });

  it("hold nothing of a person: no name, address, note or token", async () => {
    const admin = await userWithSampleData("Observability Admin");
    const recording = recordSpans();
    stop = recording.stop;
    const note = "Deliver to Shop 5 before Eid";
    const client = mcpClient(admin.accessToken);
    const recorded = await client.callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }], note });
    await client.callTool("get_order", { order_no: dataOf<{ order: { order_no: string } }>(recorded).order.order_no });
    await client.callTool("list_orders", { customer: "Lahore" });
    const values = everyValue([...recording.spans, recording.request]);
    for (const text of [...(await privateOf(admin)), note, "Lahore Traders"]) expect(values.includes(text), text.slice(0, 20)).toBe(false);
  });
});

describe("the configuration", () => {
  it("turns on Workers Logs and traces, and keeps the part of an address after ? out of the logs", () => {
    const block = /"observability"\s*:\s*\{([\s\S]*?)\n\s{2}\},/.exec(wranglerConfig)?.[1] ?? "";
    expect(block).toMatch(/"enabled"\s*:\s*true/);
    expect(block).toMatch(/"redact_query_string"\s*:\s*true/);
    expect(block).toMatch(/"traces"\s*:\s*\{\s*"enabled"\s*:\s*true/);
  });
});
