// A company's life: people are invited, join, are made members or admins,
// and are removed. Each change must count from the very next call, and no
// way back in may be left open.
//
// These tests go through the real sign-in server. A person joins on the
// server's own page, an app connects with the real OAuth flow, and a removal
// is checked with the very token that worked a moment before.

import { DISTRIBUTOR } from "../../test/sample";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { INVITER_LOST_THE_RIGHT } from "../../src/auth";
import { INVITATION_LASTS_MS } from "../../src/members";
import { screenUri } from "../../src/widgets";
import { Browser, type Connection, connect, discover, newUser, signIn, signUp } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { seedCompany, sql } from "../../test/sales-db";

type User = Connection & { email: string; browser: Browser };
type Invited = { invitation: { email: string; role: string; company: string; link: string; expiresAt: string }; alreadyInvited: boolean };
type Removed = { removed: { name: string; email: string; role: string } | null; invitationsTakenBack: number; company: string };
type Members = { members: { name: string; email: string; role: string }[] };
type Companies = { companies: { name: string; role: string; connected: boolean }[]; howToSwitch: string };

/** What the sample's stock is worth, which a company's own people may see and nobody else. */
const SAMPLE_VALUE = DISTRIBUTOR.value;
const REFUSED = "Not allowed (403 Forbidden)";

const newAddress = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
/** The key inside an invitation link. */
const idOf = (link: string) => new URL(link).searchParams.get("id") ?? "";
/** The link as a browser asks this Worker for it. */
const pathOf = (link: string) => new URL(link).pathname + new URL(link).search;

/** An admin whose company holds the sample data. */
async function companyOf(name: string): Promise<User> {
  const admin = await newUser(name);
  await seedCompany(admin.orgId);
  return admin;
}

async function invite(admin: Connection, email: string, role: "member" | "admin" = "member"): Promise<Invited> {
  const reply = await mcpClient(admin.accessToken).callTool("invite_member", { email, role });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return dataOf<Invited>(reply);
}

/** Presses Join, as the page's own script does. */
const join = (browser: Browser, link: string) => browser.fetch("/api/auth/organization/accept-invitation", { json: { invitationId: idOf(link) } });

/**
 * A new person who is invited to the admin's company, joins it on the
 * server's page, and connects an app as that company.
 */
async function joined(admin: User, adminName: string, name: string, role: "member" | "admin" = "member"): Promise<User> {
  const email = newAddress(name.toLowerCase().replaceAll(" ", "-"));
  const { invitation } = await invite(admin, email, role);
  const browser = await signUp(email, name);
  expect((await join(browser, invitation.link)).status).toBe(200);
  // They now have two companies: their own, and this one.
  return { ...(await connect(browser, { company: adminName })), email, browser };
}

const stockWorthSeenBy = async (user: Connection) =>
  dataOf<{ matching: { value: number } }>(await mcpClient(user.accessToken).callTool("list_stock", {})).matching.value;

const membersOf = async (admin: Connection) =>
  dataOf<Members>(await mcpClient(admin.accessToken).callTool("list_company_members")).members.map((member) => `${member.name}: ${member.role}`);

const invitationRows = async (orgId: string, email?: string) =>
  (
    await env.DB.prepare(`SELECT id, email, role, status, inviterId, expiresAt FROM invitation WHERE organizationId = ? ${email ? "AND email = ?" : ""} ORDER BY createdAt, id`)
      .bind(...(email ? [orgId, email] : [orgId]))
      .all<{ id: string; email: string; role: string; status: string; inviterId: string; expiresAt: string }>()
  ).results;

const isMember = async (orgId: string, userId: string) =>
  (await env.DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).first<{ n: number }>())?.n === 1;

const setRole = (orgId: string, userId: string, role: string) => env.DB.prepare("UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?").bind(role, orgId, userId).run();

/** Asks for a new access token with a refresh token, as a connected app does every few minutes. */
async function refresh(user: Connection): Promise<Response> {
  const server = await discover();
  return new Browser().fetch(new URL(server.token_endpoint).pathname, {
    form: { grant_type: "refresh_token", refresh_token: user.refreshToken, client_id: user.clientId },
  });
}

// ---------------------------------------------------------------------------
// Joining
// ---------------------------------------------------------------------------

describe("joining a company by invitation", () => {
  it("gives the admin a link, and writes the invitation for their own company only", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const before = Date.now();

    const reply = await mcpClient(admin.accessToken).callTool("invite_member", { email: `  ${email.toUpperCase()} ` });
    const { invitation, alreadyInvited } = dataOf<Invited>(reply);

    expect(alreadyInvited).toBe(false);
    expect(invitation).toMatchObject({ email, role: "member", company: "Admin Ali's company" });
    // The tool's description promises 48 hours.
    expect(INVITATION_LASTS_MS).toBe(48 * 60 * 60 * 1000);
    // The key is 32 letters and digits that nobody can guess.
    expect(invitation.link).toMatch(/^http:\/\/localhost\/invitation\?id=[0-9a-f]{32}$/);
    expect(new Date(invitation.expiresAt).getTime() - before).toBeGreaterThanOrEqual(INVITATION_LASTS_MS - 1000);
    expect(new Date(invitation.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(INVITATION_LASTS_MS);
    // The words tell the admin what the server will not do for them.
    expect(textOf(reply)).toContain("The server sends no email");
    expect(textOf(reply)).toContain(invitation.link);

    // The company and the inviter come from the token, never from the input.
    expect(await invitationRows(admin.orgId)).toEqual([
      { id: idOf(invitation.link), email, role: "member", status: "pending", inviterId: admin.userId, expiresAt: invitation.expiresAt },
    ]);
  });

  it("shows a person who is not signed in the sign-in page, and nothing about the company", async () => {
    const admin = await companyOf("Admin Ali");
    const { invitation } = await invite(admin, newAddress("sara"));

    const page = await new Browser().fetch(pathOf(invitation.link));
    const html = await page.text();

    expect(page.status).toBe(200);
    expect(html).toContain("Sign in with the email address your invitation was sent to.");
    expect(html).not.toContain("Admin Ali");
    expect(html).not.toContain(admin.email);
    // The key stays out of caches and out of the address a later page is told about.
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("lets the invited person join on the server's page, connect as that company, and see its data as a member", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const { invitation } = await invite(admin, email);
    const sara = await signUp(email, "Sara Member");

    // The page names the company, the role and who invited her.
    const html = await (await sara.fetch(pathOf(invitation.link))).text();
    expect(html).toContain("Join Admin Ali&#39;s company?");
    expect(html).toContain("Your role: <strong>member</strong>");
    expect(html).toContain(`Invited by: <strong>${admin.email}</strong>`);
    expect(html).toContain(`Signed in as: <strong>${email}</strong>`);

    expect((await join(sara, invitation.link)).status).toBe(200);
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Sara Member: member"]);

    // She has two companies now, and chooses when she connects.
    const inAlis = await connect(sara, { company: "Admin Ali" });
    expect(inAlis.orgId).toBe(admin.orgId);
    expect(await stockWorthSeenBy(inAlis)).toBe(SAMPLE_VALUE);
    const mine = dataOf<Companies>(await mcpClient(inAlis.accessToken).callTool("list_my_companies"));
    expect(mine.companies).toEqual([
      { name: "Admin Ali's company", role: "member", connected: true },
      { name: "Sara Member's company", role: "admin", connected: false },
    ]);

    // A connection made for her own company still sees only her own, empty company.
    const inHerOwn = await connect(sara, { company: "Sara Member" });
    expect(inHerOwn.orgId).not.toBe(admin.orgId);
    expect(await stockWorthSeenBy(inHerOwn)).toBe(0);
  });

  it("works once", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const { invitation } = await invite(admin, email);
    const sara = await signUp(email, "Sara Member");

    expect((await join(sara, invitation.link)).status).toBe(200);
    expect((await join(sara, invitation.link)).status).toBe(400);
    expect((await sara.fetch(pathOf(invitation.link))).status).toBe(400);
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Sara Member: member"]);
  });

  it("is of no use to anybody but the person it was made for", async () => {
    const admin = await companyOf("Admin Ali");
    const { invitation } = await invite(admin, newAddress("sara"), "admin");
    // Somebody else got hold of the link.
    const stranger = await newUser("Stranger Sam");

    const page = await stranger.browser.fetch(pathOf(invitation.link));
    const html = await page.text();
    expect(page.status).toBe(400);
    expect(html).toContain("This invitation cannot be used");
    expect(html).not.toContain("Admin Ali");
    expect(html).not.toContain(admin.email);

    // Pressing Join without the page is refused by the sign-in server too.
    const forced = await join(stranger.browser, invitation.link);
    expect(forced.status).toBe(403);
    expect(await isMember(admin.orgId, stranger.userId)).toBe(false);
    // Nor can they turn it down for the person it was made for.
    const declined = await stranger.browser.fetch("/api/auth/organization/reject-invitation", { json: { invitationId: idOf(invitation.link) } });
    expect(declined.status).toBe(403);
    expect((await invitationRows(admin.orgId))[0]?.status).toBe("pending");
  });

  it("stops working after 48 hours", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const { invitation } = await invite(admin, email);
    const sara = await signUp(email, "Sara Member");

    // Two days and a minute later.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + INVITATION_LASTS_MS + 60_000);
    try {
      expect((await sara.fetch(pathOf(invitation.link))).status).toBe(400);
      expect((await join(sara, invitation.link)).status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin"]);

    // Invited again after it ran out, she gets a new link, not the dead one. And that one works.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + INVITATION_LASTS_MS + 60_000);
    try {
      // Two days on, the admin's token has long run out, so their app connects again.
      const fresh = await invite(await connect(admin.browser), email);
      expect(fresh.alreadyInvited).toBe(false);
      expect(fresh.invitation.link).not.toBe(invitation.link);
      expect((await invitationRows(admin.orgId, email)).map((row) => row.status)).toEqual(["canceled", "pending"]);
      expect((await join(sara, fresh.invitation.link)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Sara Member: member"]);

    // One minute before the end it still worked: the date is read the way it was written.
    const other = newAddress("omar");
    const second = await invite(admin, other);
    const omar = await signUp(other, "Omar Member");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + INVITATION_LASTS_MS - 60_000);
    try {
      expect((await join(omar, second.invitation.link)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the same to a signed-in person whatever is wrong with the link", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const used = await invite(admin, email);
    const sara = await signUp(email, "Sara Member");
    await join(sara, used.invitation.link);
    const forSomebodyElse = await invite(admin, newAddress("omar"));

    const pages = await Promise.all(
      [used.invitation.link, forSomebodyElse.invitation.link, `http://localhost/invitation?id=${"0".repeat(32)}`].map(async (link) => {
        const page = await sara.fetch(pathOf(link));
        // Each page has its own one-time number for its script and style. Take it out before comparing.
        return `${page.status} ${(await page.text()).replace(/nonce="[^"]+"/g, "")}`;
      }),
    );
    expect(pages[0]).toContain("This invitation cannot be used");
    expect(pages[1]).toBe(pages[0]);
    expect(pages[2]).toBe(pages[0]);

    // An address that is not an invitation link at all is turned away before anything is looked up.
    for (const id of ["", "short", "x".repeat(65), "has space", "../../etc", "%27%20or%201=1"]) {
      const page = await sara.fetch(`/invitation?id=${id}`);
      expect(page.status, id).toBe(400);
      expect(await page.text(), id).toContain("This invitation link is not complete");
    }
    // Turning a link away leaves nothing unfinished behind: the sign-in server still answers.
    expect((await new Browser().fetch("/api/auth/jwks")).status).toBe(200);
  });

  it("offers a way to sign out when the link is opened by the wrong account", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const { invitation } = await invite(admin, email);

    // The admin opens their own link, in the browser they are signed in with.
    const html = await (await admin.browser.fetch(pathOf(invitation.link))).text();
    expect(html).toContain(`You are signed in as <strong>${admin.email}</strong>`);
    expect(html).toContain("Sign out and use another account");

    // After signing out, the same address shows the sign-in page.
    expect((await admin.browser.fetch("/api/auth/sign-out", { json: {} })).status).toBe(200);
    expect(await (await admin.browser.fetch(pathOf(invitation.link))).text()).toContain("Sign in with the email address your invitation was sent to.");
  });

  it("invites an address once: asking again returns the same link", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");

    const first = await invite(admin, email);
    const again = await mcpClient(admin.accessToken).callTool("invite_member", { email, role: "admin" });

    expect(dataOf<Invited>(again)).toEqual({ invitation: first.invitation, alreadyInvited: true });
    // The role is the one first given, and the reply says so.
    expect(textOf(again)).toContain("already has an invitation");
    expect(textOf(again)).toContain("It still invites them as that, not as a manager");
    expect(await invitationRows(admin.orgId, email)).toHaveLength(1);
  });

  it("refuses to invite somebody who already belongs to the company", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");

    for (const email of [sara.email, admin.email]) {
      const reply = await mcpClient(admin.accessToken).callTool("invite_member", { email });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toContain("is already a member of your company");
    }
    // Only the invitation she joined with is on record.
    expect((await invitationRows(admin.orgId)).map((row) => row.status)).toEqual(["accepted"]);
  });

  it("keeps at most 20 invitations waiting", async () => {
    const admin = await companyOf("Admin Ali");
    for (let n = 0; n < 20; n++) await invite(admin, newAddress(`person${n}`));

    const reply = await mcpClient(admin.accessToken).callTool("invite_member", { email: newAddress("one-too-many") });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("already has 20 invitations waiting");
    expect(await invitationRows(admin.orgId)).toHaveLength(20);
  }, 60_000);

  it("takes one email address, and nothing that only looks like one", async () => {
    const admin = await companyOf("Admin Ali");
    const bad = ["", "sara", "sara@", "@example.com", "sara@example", "sara @example.com", "a@b.c, d@e.f", "<sara@example.com>", `"sara"@example.com`, `${"a".repeat(250)}@example.com`, 42, null, ["sara@example.com"]];

    for (const email of bad) {
      const reply = await mcpClient(admin.accessToken).callTool("invite_member", { email });
      expect(reply.result.isError, JSON.stringify(email)).toBe(true);
      expect(textOf(reply), JSON.stringify(email)).toContain("email must be one email address");
    }
    const role = await mcpClient(admin.accessToken).callTool("invite_member", { email: newAddress("sara"), role: "owner" });
    expect(textOf(role)).toContain("role must be member or admin");
    expect(await invitationRows(admin.orgId)).toEqual([]);
  });

  it("writes who was invited and who joined into the company's audit log: by a digest of the invitation, never its key or the address", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const { invitation } = await invite(admin, email);
    const sara = await signUp(email, "Sara Member");
    expect((await join(sara, invitation.link)).status).toBe(200);

    type Entry = { action: string; user_id: string; app: string; target: string | null; outcome: string; confirmed_with: string | null };
    const page = await mcpClient(admin.accessToken).callTool("list_audit_log", { limit: 50 });
    const entries = dataOf<{ entries: Entry[] }>(page).entries;
    const invited = entries.find((entry) => entry.action === "invite_member" && entry.outcome === "ok");
    expect(invited?.target).toMatch(/^invitation [0-9a-f]{12} \(member\)$/);
    expect(invited?.confirmed_with).toBe("two_calls");
    const joinedOn = entries.find((entry) => entry.action === "accept_invitation");
    expect(joinedOn).toMatchObject({ app: "invitation-page", outcome: "ok", target: invited?.target?.replace(" (member)", "") });
    expect(joinedOn?.user_id).not.toBe(admin.userId);
    // The key in the link never reaches the audit log, nor the address.
    for (const text of [JSON.stringify(entries), textOf(page)]) {
      expect(text).not.toContain(idOf(invitation.link));
      expect(text).not.toContain(email);
    }
  });

  it("never writes the key of an invitation, or the address, to the log", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("sara");
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    const errors = vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));

    const { invitation } = await invite(admin, email);
    await mcpClient(admin.accessToken).callTool("remove_member", { email });
    log.mockRestore();
    errors.mockRestore();

    // Three calls: the invitation asks first, then is made, and the removal takes it back.
    expect(lines.filter((line) => line.includes('"tool_call"'))).toHaveLength(3);
    expect(lines.join("\n")).not.toContain(idOf(invitation.link));
    expect(lines.join("\n")).not.toContain(email);
  });
});

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

describe("what a member may not do", () => {
  it("refuses every admin tool with a clear 403-style error, and changes nothing", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");
    const client = mcpClient(sara.accessToken);

    const attempts: [tool: string, args: Record<string, unknown>][] = [
      ["list_company_members", {}],
      ["invite_member", { email: newAddress("friend"), role: "admin" }],
      ["remove_member", { email: admin.email }],
      ["update_company_settings", { currency: "USD", approval_threshold: 1 }],
      ["update_company_playbook", { reorder_rules: ["The staff set the rules"], stock_terms: [], sign_off_steps: [], expected_version: 0 }],
      ["save_product", { sku: "DET-3", reorder_level: 30 }],
      ["save_supplier", { name: "Ravi Rice Mills", lead_time_days: 4 }],
      ["approve_purchase_order", { po_number: "PO-1044" }],
      ["list_audit_log", {}],
      ["upgrade_plan", { plan: "pro" }],
    ];
    for (const [tool, args] of attempts) {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, tool).toBe(true);
      expect(textOf(reply), tool).toContain(REFUSED);
      expect(textOf(reply), tool).toContain("you are one of its staff");
      // It says that trying again will not help, so a model does not loop.
      expect(textOf(reply), tool).toContain("Calling this tool again will give the same answer");
      expect(reply.result.structuredContent, tool).toBeUndefined();
      // Nothing of the company's people is in a refusal.
      expect(textOf(reply), tool).not.toContain(admin.email);
    }

    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Sara Member: member"]);
    expect((await invitationRows(admin.orgId)).filter((row) => row.status === "pending")).toEqual([]);
    // The settings are still the sample's, and the order that waits for a manager still waits.
    expect(dataOf<{ settings: unknown }>(await client.callTool("get_company_settings")).settings).toMatchObject({ currency: "PKR", approvalThreshold: DISTRIBUTOR.approvalThreshold });
    expect(await sql("select count(*)::int as n from purchase_orders where org_id = $1 and po_number = $2 and approved_by is null and cancelled_by is null", [admin.orgId, DISTRIBUTOR.waitingOrder])).toEqual([{ n: 1 }]);
    // What a member may do still works.
    expect(await stockWorthSeenBy(sara)).toBe(SAMPLE_VALUE);
  });

  it("takes an admin's rights away on the very next call when they are made a member, with the same token", async () => {
    const admin = await companyOf("Admin Ali");
    const second = await joined(admin, "Admin Ali", "Second Admin", "admin");
    const client = mcpClient(second.accessToken);
    expect((await client.callTool("list_company_members")).result.isError).toBeFalsy();

    await setRole(admin.orgId, second.userId, "member");

    for (const [tool, args] of [
      ["list_company_members", {}],
      ["invite_member", { email: newAddress("friend") }],
      ["remove_member", { email: admin.email }],
      ["update_company_settings", { currency: "USD", approval_threshold: 1 }],
      ["update_company_playbook", { reorder_rules: ["A former manager sets the rules"], stock_terms: [], sign_off_steps: [], expected_version: 0 }],
    ] as const) {
      const reply = await client.callTool(tool, args);
      expect(textOf(reply), tool).toContain(REFUSED);
    }
    // Nothing was set while being refused: the playbook is the sample's, at its first version.
    expect(await sql("select version from company_playbooks where org_id = $1", [admin.orgId])).toEqual([{ version: 1 }]);
    // They are still a member, so the company's data is still theirs to read.
    expect(await stockWorthSeenBy(second)).toBe(SAMPLE_VALUE);
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Second Admin: member"]);

    // And made an admin again, the right is back on the next call.
    await setRole(admin.orgId, second.userId, "admin");
    expect((await client.callTool("list_company_members")).result.isError).toBeFalsy();
  });

  it("counts an owner as an admin, and any other role name as a member", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");
    const client = mcpClient(sara.accessToken);

    for (const [stored, allowed] of [["owner", true], ["member,admin", true], ["administrator", false], ["ADMIN", false], ["", false], ["member", false]] as const) {
      await setRole(admin.orgId, sara.userId, stored);
      const reply = await client.callTool("list_company_members");
      expect(!reply.result.isError, `role "${stored}"`).toBe(allowed);
    }
  });
});

// ---------------------------------------------------------------------------
// Removal
// ---------------------------------------------------------------------------

describe("removing a member", () => {
  it("locks them out on their very next call, and their app gets no new token", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");
    const client = mcpClient(sara.accessToken);
    // A moment before, her token works, and she holds a cursor for the next page.
    const page = dataOf<{ nextCursor: string }>(await client.callTool("list_purchase_orders", { limit: 5 }));
    expect(page.nextCursor).toBeTruthy();

    const reply = await mcpClient(admin.accessToken).callTool("remove_member", { email: sara.email });
    expect(dataOf<Removed>(reply)).toEqual({
      removed: { name: "Sara Member", email: sara.email, role: "member" },
      invitationsTakenBack: 0,
      company: "Admin Ali's company",
    });

    // The same token, one call later. It has not run out: the database says she is gone.
    for (const [tool, args] of [
      ["list_purchase_orders", { cursor: page.nextCursor }],
      ["list_stock", {}],
      ["get_company_settings", {}],
      ["list_my_companies", {}],
      ["get_company_playbook", {}],
      // What a screen that is still open in her chat would ask for.
      ["open_order_form", {}],
      ["create_purchase_order", { supplier: "Ravi Rice Mills", lines: [{ product: "SUGAR-5", quantity: 1 }] }],
    ] as const) {
      const response = await client.raw("tools/call", { name: tool, arguments: args });
      expect(response.status, tool).toBe(401);
      expect(await response.text(), tool).not.toMatch(/PO-1|Ravi Rice|Admin Ali/);
    }
    expect((await client.raw("tools/list")).status).toBe(401);
    // Nor is she handed the list of skills, a skill's entry or a skill's page, the company's playbook among them.
    for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: "skill://company-playbook/SKILL.md" }], ["resources/read", { uri: "skill://company-playbook/SKILL.md" }], ["resources/read", { uri: "skill://weekly-reorder-review/SKILL.md" }]] as const) {
      const response = await client.raw(method, params);
      expect(response.status, method).toBe(401);
      expect(await response.text(), method).not.toMatch(/playbook|Weekly reorder review/i);
    }
    // Nor is she handed the page of a screen, or let record anything through one that is still open.
    expect((await client.raw("resources/read", { uri: screenUri("dashboard") })).status).toBe(401);
    expect(await sql("select count(*)::int as n from purchase_orders where org_id = $1", [admin.orgId])).toEqual([{ n: DISTRIBUTOR.orders.all }]);

    // Her app asks for a new token, as it does every few minutes. It gets none.
    const refreshed = await refresh(sara);
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });

    // Connecting again, she can only be her own company, which holds nothing.
    const again = await connect(sara.browser);
    expect(again.orgId).not.toBe(admin.orgId);
    expect(await stockWorthSeenBy(again)).toBe(0);
    expect(dataOf<Companies>(await mcpClient(again.accessToken).callTool("list_my_companies")).companies).toEqual([
      { name: "Sara Member's company", role: "admin", connected: true },
    ]);
    // Her account and her own company are untouched.
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin"]);
  });

  it("leaves nothing behind that could bring them back: no token, no consent, no chosen company", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");
    const left = async () =>
      Object.fromEntries(
        await Promise.all(
          ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"].map(async (table) => [
            table,
            (await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE userId = ? AND referenceId = ?`).bind(sara.userId, admin.orgId).first<{ n: number }>())?.n,
          ]),
        ),
      );
    expect((await left()).oauthRefreshToken).toBe(1);
    expect((await left()).oauthConsent).toBe(1);

    await mcpClient(admin.accessToken).callTool("remove_member", { email: sara.email });

    expect(await left()).toEqual({ oauthRefreshToken: 0, oauthAccessToken: 0, oauthConsent: 0 });
    const chosen = await env.DB.prepare("SELECT count(*) AS n FROM session WHERE userId = ? AND activeOrganizationId = ?").bind(sara.userId, admin.orgId).first<{ n: number }>();
    expect(chosen?.n).toBe(0);
    // What belongs to her other company is still there: she can refresh a connection made for it.
    const own = await connect(sara.browser);
    expect((await refresh(own)).status).toBe(200);
  });

  it("cannot be undone by the removed person choosing the company again", async () => {
    const admin = await companyOf("Admin Ali");
    const sara = await joined(admin, "Admin Ali", "Sara Member");
    await mcpClient(admin.accessToken).callTool("remove_member", { email: sara.email });

    // A crafted request that names the company, as the picker would for a member.
    const forced = await sara.browser.fetch("/api/auth/organization/set-active", { json: { organizationId: admin.orgId } });
    expect(forced.ok).toBe(false);
    expect((await connect(sara.browser)).orgId).not.toBe(admin.orgId);
  });

  it("takes back the invitation that is still waiting for the removed address, and the ones they made", async () => {
    const admin = await companyOf("Admin Ali");
    const second = await joined(admin, "Admin Ali", "Second Admin", "admin");
    // The second admin invites two people, one of them as an admin.
    const friend = newAddress("friend");
    const { invitation } = await invite(second, friend, "admin");
    await invite(second, newAddress("another"));
    // The first admin's own invitation is not touched by what follows.
    const kept = await invite(admin, newAddress("kept"));

    const reply = await mcpClient(admin.accessToken).callTool("remove_member", { email: second.email });

    expect(dataOf<Removed>(reply)).toMatchObject({ removed: { name: "Second Admin", role: "admin" }, invitationsTakenBack: 2 });
    expect(textOf(reply)).toContain("2 waiting invitations were taken back as well");
    // The friend cannot join on the removed admin's word, by the page or without it.
    const browser = await signUp(friend, "Friend Farid");
    expect((await browser.fetch(pathOf(invitation.link))).status).toBe(400);
    expect((await join(browser, invitation.link)).status).toBe(400);
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin"]);
    expect((await invitationRows(admin.orgId)).filter((row) => row.status === "pending").map((row) => row.id)).toEqual([idOf(kept.invitation.link)]);
  });

  it("refuses to join on the word of an admin who has since been made a member", async () => {
    const admin = await companyOf("Admin Ali");
    const second = await joined(admin, "Admin Ali", "Second Admin", "admin");
    const friend = newAddress("friend");
    const { invitation } = await invite(second, friend, "admin");
    const browser = await signUp(friend, "Friend Farid");

    // Nothing takes the invitation back this time: the admin is only made a member.
    await setRole(admin.orgId, second.userId, "member");

    // The page does not offer it, and a request without the page is refused where it counts.
    expect((await browser.fetch(pathOf(invitation.link))).status).toBe(400);
    const forced = await join(browser, invitation.link);
    expect(forced.status).toBe(403);
    expect(await forced.json()).toMatchObject({ message: INVITER_LOST_THE_RIGHT });
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin", "Second Admin: member"]);
    // The invitation is as it was: refusing it did not use it up.
    expect((await invitationRows(admin.orgId, friend))[0]?.status).toBe("pending");

    // A current admin who invites the same address gets a NEW link, not the dead one.
    const fresh = await invite(admin, friend);
    expect(fresh.alreadyInvited).toBe(false);
    expect(fresh.invitation.link).not.toBe(invitation.link);
    expect((await invitationRows(admin.orgId, friend)).map((row) => row.status)).toEqual(["canceled", "pending"]);
    expect((await join(browser, fresh.invitation.link)).status).toBe(200);
  });

  it("does not hand the company back to a founder who was removed, when they sign in again", async () => {
    // A personal company grows into a real one. Its founder invites a second admin...
    const founder = await companyOf("Founder Fatima");
    const second = await joined(founder, "Founder Fatima", "Second Admin", "admin");
    // ...who removes the founder.
    const reply = await mcpClient(second.accessToken).callTool("remove_member", { email: founder.email });
    expect(dataOf<Removed>(reply).removed).toMatchObject({ name: "Founder Fatima", role: "admin" });
    expect((await mcpClient(founder.accessToken).raw("tools/list")).status).toBe(401);

    // Her old browser session belongs to no company now, so it cannot connect.
    await expect(connect(founder.browser)).rejects.toThrow();

    // Signing in is where a person without a company gets one. It must be a
    // NEW one: the old company still carries her name, but it is not hers.
    const browser = await signIn(founder.email);
    const again = await connect(browser);
    expect(again.orgId).not.toBe(founder.orgId);
    expect(await isMember(founder.orgId, founder.userId)).toBe(false);
    expect(await stockWorthSeenBy(again)).toBe(0);
    expect(dataOf<Companies>(await mcpClient(again.accessToken).callTool("list_my_companies")).companies).toEqual([
      { name: "Founder Fatima's company", role: "admin", connected: true },
    ]);
    // The company she founded is still there, with its data, for the people in it.
    expect(await membersOf(second)).toEqual(["Second Admin: admin"]);
    expect(await stockWorthSeenBy(second)).toBe(SAMPLE_VALUE);

    // And signing in a third time changes nothing more.
    const third = await connect(await signIn(founder.email));
    expect(third.orgId).toBe(again.orgId);
  });

  it("tells a person with no company what to do, on the page where they are stuck", async () => {
    const founder = await companyOf("Founder Fatima");
    const second = await joined(founder, "Founder Fatima", "Second Admin", "admin");
    await mcpClient(second.accessToken).callTool("remove_member", { email: founder.email });

    // The picker is where a connection without a company ends up.
    const server = await discover();
    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: founder.clientId,
      redirect_uri: "https://client.example/callback",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "state",
      resource: "http://localhost/mcp",
    }).toString();
    const sentTo = (await founder.browser.fetch(authorize.pathname + authorize.search)).headers.get("Location") ?? "";
    expect(sentTo).toContain("/select-company");

    const page = new URL(sentTo, "http://localhost");
    const html = await (await founder.browser.fetch(page.pathname + page.search)).text();
    expect(html).toContain("You have no company");
    expect(html).toContain("Sign out and sign in again");
    expect(html).not.toMatch(/data-company=/);
  });

  it("does not let an admin remove themselves, so a company always keeps an admin", async () => {
    const admin = await companyOf("Admin Ali");
    const reply = await mcpClient(admin.accessToken).callTool("remove_member", { email: admin.email.toUpperCase() });

    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("You cannot remove yourself");
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin"]);
    expect((await mcpClient(admin.accessToken).raw("tools/list")).status).toBe(200);
  });

  it("takes an invitation back when the address has not joined yet", async () => {
    const admin = await companyOf("Admin Ali");
    const email = newAddress("typo");
    const { invitation } = await invite(admin, email, "admin");

    const reply = await mcpClient(admin.accessToken).callTool("remove_member", { email });

    expect(reply.result.isError).toBeFalsy();
    expect(dataOf<Removed>(reply)).toEqual({ removed: null, invitationsTakenBack: 1, company: "Admin Ali's company" });
    expect(textOf(reply)).toContain("Took back the invitation");
    // The link is dead, also for the person it was made for.
    const browser = await signUp(email, "Typo Tariq");
    expect((await join(browser, invitation.link)).status).toBe(400);
    expect(await membersOf(admin)).toEqual(["Admin Ali: admin"]);

    // Doing it again finds nothing, and says so.
    const again = await mcpClient(admin.accessToken).callTool("remove_member", { email });
    expect(again.result.isError).toBe(true);
    expect(textOf(again)).toContain("no invitation is waiting for it");
  });

  it("says the same words for a member of another company as for an address nobody has", async () => {
    const [admin, other] = await Promise.all([companyOf("Admin Ali"), companyOf("Other Omar")]);
    const otherMember = await joined(other, "Other Omar", "Their Member");
    // An invitation is waiting in the other company too. It must not be touched.
    const theirs = await invite(other, newAddress("their-guest"));
    const nobody = newAddress("nobody");

    const answers = await Promise.all(
      [otherMember.email, other.email, theirs.invitation.email, nobody].map(async (email) => {
        const reply = await mcpClient(admin.accessToken).callTool("remove_member", { email });
        expect(reply.result.isError, email).toBe(true);
        return textOf(reply).replaceAll(email, "(address)");
      }),
    );
    expect(new Set(answers).size).toBe(1);

    // The other company is exactly as it was.
    expect(await membersOf(other)).toEqual(["Other Omar: admin", "Their Member: member"]);
    expect((await invitationRows(other.orgId)).map((row) => row.status)).toEqual(["accepted", "pending"]);
    expect(await stockWorthSeenBy(otherMember)).toBe(SAMPLE_VALUE);
  });

  it("lists, invites into and removes from the company of the connection only", async () => {
    const [admin, other] = await Promise.all([companyOf("Admin Ali"), companyOf("Other Omar")]);
    const email = newAddress("sara");

    await invite(admin, email);

    // The invitation is the first company's, and the second company's admin cannot see or touch it.
    expect(await invitationRows(other.orgId)).toEqual([]);
    const reply = await mcpClient(other.accessToken).callTool("remove_member", { email });
    expect(reply.result.isError).toBe(true);
    expect((await invitationRows(admin.orgId, email))[0]?.status).toBe("pending");
    // The same address may be invited to both companies, each with its own link.
    const second = await invite(other, email);
    expect(second.alreadyInvited).toBe(false);
    expect((await mcpClient(other.accessToken).callTool("list_company_members")).result.structuredContent).toMatchObject({ company: "Other Omar's company" });
  });
});
