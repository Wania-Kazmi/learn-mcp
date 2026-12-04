// Recognising the tool calls the MCP SDK answers by itself (see
// src/unrun-calls.ts), from the answer alone: as plain JSON, and as one
// server-sent event, the way the SDK answers chat apps of the older protocol.
// No server is needed for this.

import { describe, expect, it } from "vitest";
import { lineFor, messageOf, unrunCall } from "../src/unrun-calls";

const json = (message: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id: 1, ...message });
const streamed = (message: Record<string, unknown>) => `event: message\ndata: ${json(message)}\n\n`;
const toolAnswer = (text: string, isError: boolean) => ({ result: { content: [{ type: "text", text }], isError } });

describe("unrunCall", () => {
  for (const [form, write] of [["as JSON", json], ["as one server-sent event", streamed]] as const) {
    it(`finds each kind of call the SDK answered by itself, ${form}`, () => {
      expect(unrunCall(write(toolAnswer("Input validation error: Invalid arguments for tool get_order: order_no: ...", true)))).toBe("InvalidArguments");
      expect(unrunCall(write(toolAnswer("Output validation error: Invalid structured content for tool get_order: ...", true)))).toBe("InvalidOutput");
      expect(unrunCall(write({ error: { code: -32602, message: "Tool send_money not found" } }))).toBe("UnknownTool");
      expect(unrunCall(write({ error: { code: -32602, message: "Invalid or expired requestState", data: { reason: "invalid_request_state" } } }))).toBe("InvalidRequestState");
    });

    it(`leaves alone every answer the tool gave, ${form}`, () => {
      expect(unrunCall(write(toolAnswer("Order SO-1042 for Peshawar Supplies, dated 2026-03-28.", false)))).toBeNull();
      // The tool's own refusal, and a tool's answer that only quotes the SDK's words (an order's note, say).
      expect(unrunCall(write(toolAnswer("There is no order SO-9999 in your company.", true)))).toBeNull();
      expect(unrunCall(write(toolAnswer('Recorded SO-1124. Note on the order: "Input validation error: deliver before Eid"', false)))).toBeNull();
      // Other protocol errors are not about a tool.
      expect(unrunCall(write({ error: { code: -32602, message: "Invalid cursor" } }))).toBeNull();
      expect(unrunCall(write({ error: { code: -32603, message: "Tool x not found" } }))).toBeNull();
    });
  }

  it("leaves alone what is not one JSON-RPC message", () => {
    for (const body of ["", "not json", "data: not json either", '{"error": ', "event: message\n\n"]) expect(unrunCall(body), body).toBeNull();
  });
});

describe("messageOf", () => {
  it("reads the message of a plain answer and of a streamed one alike", () => {
    expect(messageOf(json({ result: {} }))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(messageOf(streamed({ result: {} }))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(messageOf("event: message\n\n")).toBeUndefined();
  });
});

describe("lineFor", () => {
  const facts = { tenant: "org:Company1", user: "User1", app: "App1", request: "Request1", tool: "get_order", ms: 3 };

  it("writes a refused call as its tool_call line, with the kind of refusal", () => {
    expect(lineFor("InvalidArguments", facts)).toEqual({ level: "log", line: { event: "tool_call", tenant: "org:Company1", user: "User1", app: "App1", tool: "get_order", outcome: "refused", ms: 3, request: "Request1", kind: "InvalidArguments" } });
    // A tool the server does not have is written as unknown, whatever name came with the call.
    expect(lineFor("UnknownTool", { ...facts, tool: "tools/call" }).line).toMatchObject({ event: "tool_call", tool: "unknown", outcome: "refused", kind: "UnknownTool" });
    // A confirmation's answer whose state did not fit: the tool's own line, as a refusal.
    expect(lineFor("InvalidRequestState", facts).line).toMatchObject({ event: "tool_call", tool: "get_order", outcome: "refused", kind: "InvalidRequestState" });
  });

  it("writes an answer the SDK refused as an error line of its own, since the tool's line is written already", () => {
    expect(lineFor("InvalidOutput", facts)).toEqual({ level: "error", line: { event: "tool_answer_refused", tenant: "org:Company1", user: "User1", app: "App1", tool: "get_order", request: "Request1", kind: "InvalidOutput" } });
  });
});
