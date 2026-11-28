// Notes as resources: data at an address that a person or an app chooses to
// attach, instead of a tool that the model chooses to call.

import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server";
import { ask, callTool, dataOf, mcpClient, send, textOf } from "./mcp";

type Note = { id: string; account: string; kind: string; body: string; createdAt: string };
type Resource = { uri: string; name: string; title?: string; description?: string; mimeType?: string };
type Contents = { contents: { uri: string; mimeType?: string; text?: string }[] };

async function create(account: string, body: string, kind = "other"): Promise<Note> {
  return dataOf<Note>(await callTool("create_note", { account, body, kind }));
}

describe("notes as resources", () => {
  it("offers one address pattern that covers every note", async () => {
    const { resourceTemplates } = await ask<{
      resourceTemplates: { uriTemplate: string; name: string; mimeType?: string }[];
    }>("resources/templates/list");

    expect(resourceTemplates).toHaveLength(1);
    expect(resourceTemplates[0]).toMatchObject({
      uriTemplate: "note://{id}",
      mimeType: "text/plain",
    });
  });

  it("lists each note with enough detail for a person to pick the right one", async () => {
    const note = await create("Karachi Foods", "Called Ali. He wants a price list on Friday.", "call");

    const { resources } = await ask<{ resources: Resource[] }>("resources/list");
    const listed = resources.find((resource) => resource.uri === `note://${note.id}`);

    expect(listed).toBeDefined();
    expect(listed?.name).toContain("Karachi Foods, call");
    expect(listed?.description).toBe("Called Ali. He wants a price list on Friday.");
    expect(listed?.mimeType).toBe("text/plain");
  });

  it("returns a note's text when its address is read", async () => {
    const note = await create("Lahore Traders", "They agreed to a trial order of 50 units.", "meeting");
    const uri = `note://${note.id}`;

    const { contents } = await ask<Contents>("resources/read", { uri });

    expect(contents).toHaveLength(1);
    expect(contents[0]?.uri).toBe(uri);
    expect(contents[0]?.mimeType).toBe("text/plain");
    expect(contents[0]?.text).toContain("Account: Lahore Traders");
    expect(contents[0]?.text).toContain("Kind: meeting");
    expect(contents[0]?.text).toContain("Text: They agreed to a trial order of 50 units.");
  });

  it("gives the same text whether the note is read as a resource or fetched with a tool", async () => {
    const note = await create("Multan Mart", "Low on stock. Wants a delivery next week.", "visit");

    const asResource = await ask<Contents>("resources/read", { uri: `note://${note.id}` });
    const asTool = await callTool("get_note", { id: note.id });

    expect(asResource.contents[0]?.text).toBe(textOf(asTool));
  });

  it("answers 'not found' the way the spec requires for an address that does not exist", async () => {
    const missing = [
      "note://note_1234567890123abcdef", // the right shape, but no such note
      "note://not-a-note-id", // not even the right shape
    ];
    for (const uri of missing) {
      const reply = await send("resources/read", { uri });
      expect(reply.result).toBeUndefined();
      expect(reply.error?.code).toBe(-32602);
      expect(reply.error?.data).toEqual({ uri });
    }
  });

  it("stops offering a note as a resource once it is deleted", async () => {
    const note = await create("Quetta Stores", "Remove this one.");
    await callTool("delete_note", { id: note.id });

    const reply = await send("resources/read", { uri: `note://${note.id}` });
    expect(reply.error?.code).toBe(-32602);
  });

  it("tells clients not to keep or share its answers", async () => {
    // From step 4 each user sees only their own notes, so a shared cache must
    // never hand one caller's list to another. "private" with no lifetime says so.
    const note = await create("Sialkot Sports", "Cache check.");

    const list = await ask<{ ttlMs?: number; cacheScope?: string }>("resources/list");
    expect(list).toMatchObject({ ttlMs: 0, cacheScope: "private" });

    const read = await ask<{ ttlMs?: number; cacheScope?: string }>("resources/read", {
      uri: `note://${note.id}`,
    });
    expect(read).toMatchObject({ ttlMs: 0, cacheScope: "private" });
  });

  it("hides the real cause when the store fails or a note is damaged", async () => {
    const outage = new Error("KV failed: 500 Internal Server Error at edge node 42");

    vi.spyOn(env.NOTES, "list").mockRejectedValue(outage);
    const listReply = await send("resources/list");
    vi.restoreAllMocks();
    expect(listReply.error?.code).toBe(-32603);
    expect(listReply.error?.message).toContain("could not be listed");

    vi.spyOn(env.NOTES, "get").mockRejectedValue(outage);
    const readReply = await send("resources/read", { uri: "note://note_1234567890123abcdef" });
    vi.restoreAllMocks();
    expect(readReply.error?.code).toBe(-32603);
    expect(readReply.error?.message).toContain("could not be read right now");

    // A stored value that is not a valid note, as if someone edited KV by hand.
    await env.NOTES.put("note:note_4444444444444dddddd", "this is not JSON");
    const damagedReply = await send("resources/read", { uri: "note://note_4444444444444dddddd" });
    await env.NOTES.delete("note:note_4444444444444dddddd");
    expect(damagedReply.error?.code).toBe(-32603);
    expect(damagedReply.error?.message).toContain("damaged");

    for (const reply of [listReply, readReply, damagedReply]) {
      expect(reply.error?.message).not.toMatch(/edge node|500|JSON|undefined/);
    }
  });

  it("reports a change when a note is saved or deleted, and only then", async () => {
    // A server built for this test, with a stand-in for the notifier, so the
    // test can count how often a change is reported. Whether the notice then
    // reaches a listening client is checked by hand over real connections
    // (see NOTES.md), because the test runner cannot hold a stream open
    // across two requests.
    const notesChanged = vi.fn();
    const handler = createMcpHandler(() => createServer(notesChanged));
    const client = mcpClient((request) => handler(request, env, createExecutionContext()));

    const note = dataOf<Note>(
      await client.callTool("create_note", { account: "Peshawar Supplies", body: "A new note." }),
    );
    expect(notesChanged).toHaveBeenCalledTimes(1);

    // Reading changes nothing, and a refused save changes nothing.
    await client.callTool("list_notes");
    await client.callTool("get_note", { id: note.id });
    await client.callTool("create_note", { account: "", body: "" });
    expect(notesChanged).toHaveBeenCalledTimes(1);

    await client.callTool("delete_note", { id: note.id });
    expect(notesChanged).toHaveBeenCalledTimes(2);

    // Deleting a note that is already gone changes nothing.
    await client.callTool("delete_note", { id: note.id });
    expect(notesChanged).toHaveBeenCalledTimes(2);
  });
});
