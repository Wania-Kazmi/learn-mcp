// Roles: what an admin may do that a member may not, and how fast a change of
// role takes effect.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connect, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";

type Members = { company: string; members: { name: string; email: string; role: string }[] };

async function setRole(userId: string, orgId: string, role: "admin" | "member"): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?")
    .bind(role, userId, orgId)
    .run();
}

async function addToCompany(userId: string, orgId: string, role: "admin" | "member"): Promise<void> {
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID().replace(/-/g, ""), orgId, userId, role, new Date().toISOString())
    .run();
}

describe("the admin-only tool", () => {
  it("lists the company's members for an admin", async () => {
    const [admin, colleague] = await Promise.all([newUser("Admin Ali"), newUser("Member Mona")]);
    await addToCompany(colleague.userId, admin.orgId, "member");

    const reply = await mcpClient(admin.accessToken).callTool("list_company_members");
    const { company, members } = dataOf<Members>(reply);

    expect(company).toBe("Admin Ali's company");
    expect(members.map((member) => `${member.name}: ${member.role}`)).toEqual([
      "Admin Ali: admin",
      "Member Mona: member",
    ]);
    expect(textOf(reply)).toContain("2 members of Admin Ali's company");
  });

  it("refuses a member with a clear 403-style error, and shows them nothing", async () => {
    const [admin, colleague] = await Promise.all([newUser("Admin Ali"), newUser("Member Mona")]);
    await addToCompany(colleague.userId, admin.orgId, "member");
    // Mona connects as a member of Ali's company.
    const mona = await connect(colleague.browser, { company: "Admin Ali's company" });

    const reply = await mcpClient(mona.accessToken).callTool("list_company_members");

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("403");
    expect(textOf(reply)).toContain("only an admin");
    // The error says what to do next, so the model does not just try again.
    expect(textOf(reply)).toContain("will give the same answer");
    // No member data comes back with the refusal.
    expect(reply.result.structuredContent).toBeUndefined();
    expect(textOf(reply)).not.toContain(admin.email);
  });

  it("still lets that member use their own notes", async () => {
    const [admin, colleague] = await Promise.all([newUser("Admin Ali"), newUser("Member Mona")]);
    await addToCompany(colleague.userId, admin.orgId, "member");
    const mona = await connect(colleague.browser, { company: "Admin Ali's company" });

    const saved = await mcpClient(mona.accessToken).callTool("create_note", {
      account: "Quetta Stores",
      body: "A member's own note.",
    });
    expect(saved.result.isError).toBeUndefined();
  });

  it("applies a change of role on the very next call, with the same token", async () => {
    const admin = await newUser("Admin Ali");
    const client = mcpClient(admin.accessToken);
    expect((await client.callTool("list_company_members")).result.isError).toBeUndefined();

    // Demoted: the token is unchanged, but the database now says member.
    await setRole(admin.userId, admin.orgId, "member");
    const refused = await client.callTool("list_company_members");
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain("403");

    // Promoted again: allowed again, still with the same token.
    await setRole(admin.userId, admin.orgId, "admin");
    expect((await client.callTool("list_company_members")).result.isError).toBeUndefined();
  });

  it("never shows an admin the members of another company", async () => {
    const [ali, zara] = await Promise.all([newUser("Admin Ali"), newUser("Admin Zara")]);

    const { members } = dataOf<Members>(await mcpClient(ali.accessToken).callTool("list_company_members"));

    expect(members.map((member) => member.email)).toEqual([ali.email]);
    expect(JSON.stringify(members)).not.toContain(zara.email);
  });

  it("pages through a long member list", async () => {
    const admin = await newUser("Admin Ali");
    const others = await Promise.all([newUser("Second"), newUser("Third")]);
    for (const other of others) await addToCompany(other.userId, admin.orgId, "member");
    const client = mcpClient(admin.accessToken);

    const first = dataOf<Members & { nextCursor?: string }>(
      await client.callTool("list_company_members", { limit: 2 }),
    );
    expect(first.members).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();

    const second = dataOf<Members & { nextCursor?: string }>(
      await client.callTool("list_company_members", { limit: 2, cursor: first.nextCursor }),
    );
    expect(second.members).toHaveLength(1);
    expect(second.nextCursor).toBeUndefined();
  });
});
