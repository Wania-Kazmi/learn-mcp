import { describe, expect, it } from "vitest";
import { callTool, dataOf, listTools, textOf } from "./mcp";

type Note = { id: string; account: string; kind: string; body: string; createdAt: string };
type Summary = Omit<Note, "body"> & { preview: string };
type Page = { notes: Summary[]; nextCursor?: string };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function create(account: string, body: string, kind?: string): Promise<Note> {
  return dataOf<Note>(await callTool("create_note", { account, body, ...(kind ? { kind } : {}) }));
}

/** Follows the cursor through every page of list_notes. */
async function listAll(limit = 50): Promise<Summary[]> {
  const all: Summary[] = [];
  let cursor: string | undefined;
  do {
    const page = dataOf<Page>(await callTool("list_notes", { limit, ...(cursor ? { cursor } : {}) }));
    all.push(...page.notes);
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

describe("notes tools", () => {
  it("saves a note and reads it back in a later request", async () => {
    const created = await create("Karachi Foods", "Called Ali. He wants a price list on Friday.", "call");
    expect(created.id).toMatch(/^note_[0-9]{13}[0-9a-f]{6}$/);
    expect(created.kind).toBe("call");

    // A separate request, answered by a brand-new server: the note must come from KV.
    const fetched = dataOf<Note>(await callTool("get_note", { id: created.id }));
    expect(fetched).toEqual(created);
  });

  it('uses the kind "other" when none is given', async () => {
    const created = await create("Quetta Stores", "Left a message.");
    expect(created.kind).toBe("other");
  });

  it("lists summaries, newest first, without the full text", async () => {
    const longBody = "Visited the warehouse. ".repeat(10);
    const older = await create("Lahore Traders", "Sent the catalogue.", "email");
    await pause(5);
    const newer = await create("Lahore Traders", longBody, "visit");

    const all = await listAll();
    const ids = all.map((note) => note.id);
    expect(ids).toContain(older.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));

    const summary = all.find((note) => note.id === newer.id);
    expect(summary).not.toHaveProperty("body");
    expect(summary?.preview).toHaveLength(80);
    expect(summary?.preview.endsWith("…")).toBe(true);
  });

  it("pages through the notes with a cursor", async () => {
    const created = [
      await create("Multan Mart", "First note."),
      await create("Multan Mart", "Second note."),
      await create("Multan Mart", "Third note."),
    ];

    const firstPage = dataOf<Page>(await callTool("list_notes", { limit: 2 }));
    expect(firstPage.notes).toHaveLength(2);
    expect(firstPage.nextCursor).toBeTruthy();

    // Across all pages, every note appears exactly once.
    const ids = (await listAll(2)).map((note) => note.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const note of created) expect(ids).toContain(note.id);
  });

  it("deletes a note, then says clearly that it is gone", async () => {
    const created = await create("Peshawar Supplies", "Wrong account, remove this.");

    const deleted = dataOf<{ deleted: boolean; id: string }>(
      await callTool("delete_note", { id: created.id }),
    );
    expect(deleted).toEqual({ deleted: true, id: created.id });

    for (const tool of ["get_note", "delete_note"]) {
      const reply = await callTool(tool, { id: created.id });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toContain("was not found");
      expect(textOf(reply)).toContain("list_notes");
    }
  });

  it("refuses input that breaks a schema, with a message the model can act on", async () => {
    const emptyAccount = await callTool("create_note", { account: "   ", body: "Hello" });
    expect(emptyAccount.result.isError).toBe(true);
    expect(textOf(emptyAccount)).toContain("account must not be empty");

    const unknownKind = await callTool("create_note", { account: "A", body: "B", kind: "fax" });
    expect(unknownKind.result.isError).toBe(true);

    const badId = await callTool("get_note", { id: "42" });
    expect(badId.result.isError).toBe(true);
    expect(textOf(badId)).toContain("A note id looks like");

    const tooMany = await callTool("list_notes", { limit: 500 });
    expect(tooMany.result.isError).toBe(true);
  });

  it("returns a short text beside the structured data", async () => {
    const createReply = await callTool("create_note", {
      account: "Sialkot Sports",
      kind: "meeting",
      body: "Agreed a 5% discount on orders over 100 units.",
    });
    const note = dataOf<Note>(createReply);
    expect(textOf(createReply)).toBe(`Saved note ${note.id} for Sialkot Sports.`);

    // A client that shows only text still gets what it needs: the id and the note.
    const listText = textOf(await callTool("list_notes", { limit: 50 }));
    expect(listText).toContain("newest first");
    expect(listText).toContain(`${note.id} | Sialkot Sports | meeting`);

    const getText = textOf(await callTool("get_note", { id: note.id }));
    expect(getText).toContain("Account: Sialkot Sports");
    expect(getText).toContain("Text: Agreed a 5% discount on orders over 100 units.");

    expect(textOf(await callTool("delete_note", { id: note.id }))).toBe(`Deleted note ${note.id}.`);
  });

  it("tells the client which tools are safe and which one destroys data", async () => {
    const tools = await listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(Object.keys(byName).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);

    // The three read tools change nothing.
    for (const name of ["list_notes", "get_note", "list_company_members"]) {
      expect(byName[name]?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    // create_note writes but removes nothing. delete_note removes data for good.
    expect(byName.create_note?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(byName.delete_note?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });

    // Every tool is fully described.
    for (const tool of tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema).toBeTruthy();
      expect(tool.outputSchema).toBeTruthy();
    }
  });

  it("answers 20 simultaneous create_note calls, each with its own account", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Concurrent Customer ${i + 1}`);

    // Promise.all starts every request before any of them has finished.
    const notes = await Promise.all(accounts.map((account) => create(account, `Note for ${account}`)));

    notes.forEach((note, i) => {
      expect(note.account).toBe(accounts[i]);
      expect(note.body).toBe(`Note for ${accounts[i]}`);
    });
    // Every note got its own id.
    expect(new Set(notes.map((note) => note.id)).size).toBe(20);
  });
});
