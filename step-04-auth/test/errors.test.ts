// Every failure must come back as a message the model can act on:
// what went wrong, and what to try next. Never a raw JavaScript error.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newUser } from "./connect";
import { callTool, dataOf, keyOf, mcpClient, textOf } from "./mcp";

/** Calls a tool that is expected to fail, and returns the message the model would read. */
async function errorFrom(name: string, args: Record<string, unknown>): Promise<string> {
  const reply = await callTool(name, args);
  expect(reply.result.isError).toBe(true);
  return textOf(reply);
}

describe("errors the model can act on", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says which field is missing and what it should hold", async () => {
    expect(await errorFrom("create_note", { body: "Hello" })).toContain("account is required");
    expect(await errorFrom("create_note", { account: "A" })).toContain("body is required");

    const noId = await errorFrom("get_note", {});
    expect(noId).toContain("id is required");
    expect(noId).toContain("list_notes");
  });

  it("explains a broken rule in plain words", async () => {
    expect(await errorFrom("create_note", { account: "A", body: "B", kind: "fax" })).toContain(
      "kind must be one of: call, meeting, email, visit, other.",
    );
    for (const limit of [500, 0, 2.5, "ten"]) {
      expect(await errorFrom("list_notes", { limit })).toContain(
        "limit must be a whole number from 1 to 50.",
      );
    }
    expect(await errorFrom("delete_note", { id: "42" })).toContain("That is not a note id.");
  });

  it("says when a note does not exist, and what to do next", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const message = await errorFrom(tool, { id: "note_1234567890123abcdef" });
      expect(message).toContain("note_1234567890123abcdef was not found");
      expect(message).toContain("list_notes");
    }
  });

  it("reports a damaged stored note without leaking a JavaScript error", async () => {
    // Stored values that are not valid notes, as if someone edited KV by hand.
    const damaged = {
      note_1111111111111aaaaaa: "this is not JSON",
      note_2222222222222bbbbbb: JSON.stringify({ hello: "world" }),
    };
    for (const [id, value] of Object.entries(damaged)) {
      await env.NOTES.put(await keyOf(id), value);

      const message = await errorFrom("get_note", { id });
      expect(message).toContain(`Note ${id} exists, but its stored data is damaged`);
      expect(message).toContain("delete_note");
      expect(message).not.toMatch(/JSON|undefined|properties/);

      // The advice in the message works: delete_note removes the damaged note.
      const deleted = dataOf<{ deleted: boolean }>(await callTool("delete_note", { id }));
      expect(deleted.deleted).toBe(true);
    }
  });

  it("leaves a damaged entry out of the list instead of failing", async () => {
    // No metadata, so there is no summary to show for this key.
    await env.NOTES.put(await keyOf("note_3333333333333cccccc"), "{}");

    const reply = await callTool("list_notes", { limit: 50 });
    expect(reply.result.isError).toBeFalsy();
    const page = dataOf<{ notes: { id: string }[] }>(reply);
    expect(page.notes.map((note) => note.id)).not.toContain("note_3333333333333cccccc");

    await env.NOTES.delete(await keyOf("note_3333333333333cccccc"));
  });

  it("hides the real cause when the store fails, and says what to do", async () => {
    const outage = new Error("KV failed: 500 Internal Server Error at edge node 42");

    vi.spyOn(env.NOTES, "put").mockRejectedValueOnce(outage);
    const saveMessage = await errorFrom("create_note", { account: "A", body: "B" });
    expect(saveMessage).toContain("could not be saved");
    expect(saveMessage).toContain("list_notes");

    vi.spyOn(env.NOTES, "list").mockRejectedValue(outage);
    const listMessage = await errorFrom("list_notes", {});
    expect(listMessage).toContain("could not be listed");
    const pageMessage = await errorFrom("list_notes", { cursor: "some-cursor" });
    expect(pageMessage).toContain("without a cursor");
    vi.restoreAllMocks();

    vi.spyOn(env.NOTES, "get").mockRejectedValue(outage);
    const readMessage = await errorFrom("get_note", { id: "note_1234567890123abcdef" });
    expect(readMessage).toContain("could not be read");
    const deleteMessage = await errorFrom("delete_note", { id: "note_1234567890123abcdef" });
    expect(deleteMessage).toContain("could not be deleted");

    // None of the messages carries the internal error text.
    for (const message of [saveMessage, listMessage, pageMessage, readMessage, deleteMessage]) {
      expect(message).not.toContain("500");
      expect(message).not.toContain("edge node");
    }
  });

  it("says what to do when a cursor leads nowhere", async () => {
    // A new user has no notes, so a made-up cursor can only give an empty
    // page or a failure. Either way the answer must say how to start again.
    const user = await newUser();
    const reply = await mcpClient(user.accessToken).callTool("list_notes", { cursor: "not-a-real-cursor" });

    expect(textOf(reply)).toContain("without a cursor");
  });
});
