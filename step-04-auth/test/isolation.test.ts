// Privacy between users and between companies. If any test here fails, one
// customer could see another customer's data, so the step is not done.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type Browser, type Connection, connect, newUser } from "./connect";
import { type RpcReply, dataOf, mcpClient, textOf } from "./mcp";

type Note = { id: string; account: string; body: string };
type NoteList = { notes: { id: string; account: string }[]; nextCursor?: string };
type Resources = { resources: { uri: string }[] };

/** Saves a note as one user and returns it. */
async function saveNote(user: Connection, account: string, body: string): Promise<Note> {
  return dataOf<Note>(await mcpClient(user.accessToken).callTool("create_note", { account, body }));
}

/**
 * Puts a user into another company as a member, the way an invitation or a
 * company sign-in would. The tests write the row themselves because this step
 * has no screen for inviting people yet.
 */
async function addToCompany(userId: string, orgId: string, role = "member"): Promise<void> {
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), orgId, userId, role, new Date().toISOString())
    .run();
}

describe("one user cannot reach another user's notes", () => {
  it("keeps a note out of another user's list", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    const note = await saveNote(ayesha, "Karachi Foods", "Ayesha's private pricing note.");

    const hers = dataOf<NoteList>(await mcpClient(ayesha.accessToken).callTool("list_notes"));
    const his = dataOf<NoteList>(await mcpClient(bilal.accessToken).callTool("list_notes"));

    expect(hers.notes.map((entry) => entry.id)).toEqual([note.id]);
    expect(his.notes).toEqual([]);
  });

  it("answers 'not found' when another user asks for a note by its id", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    const note = await saveNote(ayesha, "Karachi Foods", "Ayesha's private pricing note.");
    const asBilal = mcpClient(bilal.accessToken);

    const stolen = await asBilal.callTool("get_note", { id: note.id });
    const missing = await asBilal.callTool("get_note", { id: "note_1234567890123abcdef" });

    expect(stolen.result.isError).toBe(true);
    expect(textOf(stolen)).not.toContain("pricing");
    // The answer for someone else's note is word for word the answer for a
    // note that never existed, so it does not even reveal that the id is real.
    expect(textOf(stolen).replace(note.id, "ID")).toBe(textOf(missing).replace("note_1234567890123abcdef", "ID"));
  });

  it("does not let another user delete a note", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    const note = await saveNote(ayesha, "Karachi Foods", "Ayesha's private pricing note.");

    const attempt = await mcpClient(bilal.accessToken).callTool("delete_note", { id: note.id });
    expect(attempt.result.isError).toBe(true);

    // The note is still there for its owner.
    const stillThere = await mcpClient(ayesha.accessToken).callTool("get_note", { id: note.id });
    expect(dataOf<Note>(stillThere).body).toBe("Ayesha's private pricing note.");
  });

  it("keeps a note out of another user's resources too", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    const note = await saveNote(ayesha, "Karachi Foods", "Ayesha's private pricing note.");
    const asBilal = mcpClient(bilal.accessToken);

    const listed = await asBilal.ask<Resources>("resources/list");
    expect(listed.resources).toEqual([]);

    const read: RpcReply<unknown> = await asBilal.send("resources/read", { uri: `note://${note.id}` });
    expect(read.result).toBeUndefined();
    expect(read.error?.message).toContain("not found");
    expect(JSON.stringify(read)).not.toContain("pricing");
  });

  it("does not let one user's page cursor reach into another user's notes", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    for (const account of ["One", "Two", "Three"]) await saveNote(ayesha, account, "Ayesha's note.");
    await saveNote(bilal, "Bilal's account", "Bilal's note.");

    const firstPage = dataOf<NoteList>(await mcpClient(ayesha.accessToken).callTool("list_notes", { limit: 1 }));
    expect(firstPage.nextCursor).toBeTruthy();

    // Bilal sends the cursor that belongs to Ayesha's list.
    const reply = await mcpClient(bilal.accessToken).callTool("list_notes", { cursor: firstPage.nextCursor });
    expect(textOf(reply)).not.toContain("Ayesha");
    expect(JSON.stringify(reply.result.structuredContent ?? {})).not.toMatch(/One|Two|Three/);
  });

  it("keeps two colleagues in the same company apart as well", async () => {
    const [ayesha, bilal] = await Promise.all([newUser("Ayesha"), newUser("Bilal")]);
    // Bilal joins Ayesha's company and connects as that company.
    await addToCompany(bilal.userId, ayesha.orgId);
    const colleague = await connect(bilal.browser, { company: "Ayesha's company" });
    expect(colleague.orgId).toBe(ayesha.orgId);

    const note = await saveNote(ayesha, "Karachi Foods", "Ayesha's private pricing note.");
    const asColleague = mcpClient(colleague.accessToken);

    // Same company, different user: still nothing.
    expect(dataOf<NoteList>(await asColleague.callTool("list_notes")).notes).toEqual([]);
    expect((await asColleague.callTool("get_note", { id: note.id })).result.isError).toBe(true);
    expect((await asColleague.callTool("delete_note", { id: note.id })).result.isError).toBe(true);
    expect((await asColleague.ask<Resources>("resources/list")).resources).toEqual([]);
  });

  it("stores every note under its company and its user", async () => {
    const user = await newUser();
    const note = await saveNote(user, "Lahore Traders", "Where is this stored?");

    const stored = await env.NOTES.get(`org:${user.orgId}:user:${user.userId}:note:${note.id}`);
    expect(stored).toContain("Where is this stored?");

    // And nothing in the store sits outside a company and a user.
    const everyKey = await env.NOTES.list();
    for (const key of everyKey.keys) {
      expect(key.name).toMatch(/^org:[A-Za-z0-9_-]+:user:[A-Za-z0-9_-]+:note:note_[0-9]{13}[0-9a-f]{6}$/);
    }
  });
});

describe("one company cannot reach another company's data", () => {
  /** Connects a user who belongs to two companies, as the one with this name. */
  async function connectAs(browser: Browser, company: string): Promise<Connection> {
    return connect(browser, { company });
  }

  it("makes a user with two companies choose one, and puts only that one in the token", async () => {
    const [owner, guest] = await Promise.all([newUser("Owner"), newUser("Guest")]);
    await addToCompany(guest.userId, owner.orgId);

    const inOwn = await connectAs(guest.browser, "Guest's company");
    const inOther = await connectAs(guest.browser, "Owner's company");

    expect(inOwn.orgId).toBe(guest.orgId);
    expect(inOther.orgId).toBe(owner.orgId);
    expect(inOwn.userId).toBe(inOther.userId);
  });

  it("keeps the same user's notes apart, company by company", async () => {
    const [owner, guest] = await Promise.all([newUser("Owner"), newUser("Guest")]);
    await addToCompany(guest.userId, owner.orgId);
    const inOwn = await connectAs(guest.browser, "Guest's company");
    const inOther = await connectAs(guest.browser, "Owner's company");

    const note = await saveNote(inOther, "Multan Mart", "Saved while working for Owner's company.");

    // Connected as their own company, the same person does not see that note.
    const ownList = dataOf<NoteList>(await mcpClient(inOwn.accessToken).callTool("list_notes"));
    expect(ownList.notes).toEqual([]);
    const fetched = await mcpClient(inOwn.accessToken).callTool("get_note", { id: note.id });
    expect(fetched.result.isError).toBe(true);

    // Connected as Owner's company, they do.
    const otherList = dataOf<NoteList>(await mcpClient(inOther.accessToken).callTool("list_notes"));
    expect(otherList.notes.map((entry) => entry.id)).toEqual([note.id]);
  });

  it("does not let a person choose a company they do not belong to", async () => {
    const [owner, outsider] = await Promise.all([newUser("Owner"), newUser("Outsider")]);

    // The outsider tells the sign-in server to use the owner's company.
    const response = await outsider.browser.fetch("/api/auth/organization/set-active", {
      json: { organizationId: owner.orgId },
    });
    expect(response.ok).toBe(false);

    // Their next connection is still for their own company.
    const again = await connect(outsider.browser);
    expect(again.orgId).toBe(outsider.orgId);
  });

  it("takes no company or user as input in any tool", async () => {
    const user = await newUser();
    const tools = await mcpClient(user.accessToken).listTools();

    for (const tool of tools) {
      const inputs = Object.keys((tool.inputSchema as { properties?: object }).properties ?? {});
      for (const input of inputs) {
        expect(input, `${tool.name} takes "${input}"`).not.toMatch(/org|company|tenant|user|owner|member/i);
      }
    }
  });
});
