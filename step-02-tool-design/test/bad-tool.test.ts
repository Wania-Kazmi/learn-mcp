// Puts the deliberately bad tool beside the good one and checks, as facts,
// the differences that TOOL-DESIGN.md describes.

import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { registerBadNoteTool } from "../src/bad-tool";
import { callTool, listTools, mcpClient, textOf } from "./mcp";

// A throwaway server that has only the bad tool. The real server never registers it.
const badHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "bad-design", version: "0.0.0" });
  registerBadNoteTool(server);
  return server;
});
const bad = mcpClient((request) => badHandler(request, env, createExecutionContext()));

describe("a bad tool beside a good one", () => {
  it("the bad tool tells the model almost nothing about itself", async () => {
    const [process] = await bad.listTools();
    expect(process?.name).toBe("process");
    expect(process?.title).toBeUndefined();
    expect(process?.description).toBeUndefined();
    expect(process?.outputSchema).toBeUndefined();
    expect(process?.annotations).toBeUndefined();

    const createNote = (await listTools()).find((tool) => tool.name === "create_note");
    expect(createNote?.description).toContain("Save a new account note");
    expect(createNote?.outputSchema).toBeDefined();
    expect(createNote?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it("the bad tool accepts input that makes no sense, and the good one explains what is wrong", async () => {
    // No account, no note text, a made-up type. All of it is accepted and saved.
    const accepted = await bad.callTool("process", { data: "hello", type: "fax" });
    expect(accepted.result.isError).toBeFalsy();

    const refused = await callTool("create_note", { account: "hello", body: "", kind: "fax" });
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain("kind must be one of");
    expect(textOf(refused)).toContain("body must not be empty");
  });

  it("the bad tool hides what it did, and the good one returns the id for the next call", async () => {
    const vague = await bad.callTool("process", { data: "Karachi Foods: Called Ali." });
    expect(textOf(vague)).toBe("ok");
    expect(vague.result.structuredContent).toBeUndefined();

    const clear = await callTool("create_note", { account: "Karachi Foods", body: "Called Ali." });
    expect(textOf(clear)).toMatch(/^Saved note note_[0-9a-f]+ for Karachi Foods\.$/);
    expect(clear.result.structuredContent).toMatchObject({ account: "Karachi Foods" });
  });
});
