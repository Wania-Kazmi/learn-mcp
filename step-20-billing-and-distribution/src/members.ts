// The three member tools, for admins only: list the members of the company,
// invite somebody, and remove somebody.
//
// Like every tool here, they take no company as input. The company is the
// one in the tenant context, so there is no way to list, invite into or
// remove from a company you are not connected as.
//
// Members live in the tables of Better Auth's organization plugin in D1
// ("member" and "invitation", see migrations/0001_auth_tables.sql).
//
// WHY THE TOOLS WRITE THOSE TABLES THEMSELVES. The plugin has routes for
// inviting and removing, but each of them needs a browser session: a person
// signed in on this Worker's own pages. A tool call has no session. It has an
// access token, which says who the person is and which company they
// connected as. So the tools write the plugin's tables in the plugin's own
// shape, with the company and the person taken from the tenant context.
//
// JOINING stays with the plugin. An invitation is accepted through Better
// Auth's own route, on this Worker's own page, by a signed-in person. That
// route checks the invitation again: still pending, not expired, addressed
// to the person who is signed in. And this server adds one more check there:
// the admin who made the invitation must still be an admin of the company
// (see beforeAcceptInvitation in auth.ts).
//
// THERE IS NO EMAIL. This bootcamp has no email service, so the server
// cannot send an invitation or prove that an address belongs to somebody.
// invite_member returns a link, and the admin sends it to the person
// themselves. The link is the key: it holds a long random id that nobody can
// guess, it works once, and only for somebody signed in with that address.

import type { InputRequiredResult, McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { refusalUnlessAdmin } from "./admin-only";
import { roleOf } from "./companies";
import { safeToLog } from "./failures";
import { endSubscriptionsOf } from "./event-queue";
import { cancelReportsOfRemoved } from "./report-jobs";
import { ADDS_A_RECORD, CHANGES_WHAT_WAS_THERE, READS_ONLY, type ToolResult, errorResult, result } from "./results";
import { seal, unseal } from "./seal";
import { type TenantContext, tenantKey } from "./tenant";
import { runTool, runWriteTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";
import { invitationTarget, withAudit } from "./audit";
import { confirmFirst, confirmationInput } from "./confirmations";

const memberSchema = z.object({
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: z.string().describe("The member's role in this company, for example admin or member."),
  joinedAt: z.string().describe("When they joined the company, in UTC (ISO 8601)."),
});
type Member = z.infer<typeof memberSchema>;

const LIMIT_HELP = "limit must be a whole number from 1 to 100.";

/** What the cursor of list_company_members is sealed for. A seal made for another tool's cursor does not fit. */
const CURSOR_PURPOSE = "list_company_members cursor";

/** How long an invitation can be accepted: two days, as in Better Auth. */
export const INVITATION_LASTS_MS = 48 * 60 * 60 * 1000;
/** How many invitations of one company may be waiting at once. */
const MOST_WAITING_INVITATIONS = 20;

const EMAIL_HELP = "email must be one email address, such as sara@example.com.";
/** An email address, in small letters, as Better Auth stores and compares them. */
const emailInput = z
  .string({ error: EMAIL_HELP })
  .trim()
  .toLowerCase()
  .max(254, EMAIL_HELP)
  .regex(/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/, EMAIL_HELP);

/** The name of the tenant's company, for a sentence. */
async function companyName(tenant: TenantContext): Promise<string> {
  const company = await env.DB.prepare("SELECT name FROM organization WHERE id = ?").bind(tenant.orgId).first<{ name: string }>();
  return company?.name ?? "your company";
}

/** One page of the members of the tenant's company, oldest first. */
async function membersOf(tenant: TenantContext, limit: number, offset: number) {
  // One row more than the page, to learn whether another page remains.
  const rows = await env.DB.prepare(
    `SELECT user.name, user.email, member.role, member.createdAt AS joinedAt
       FROM member JOIN user ON user.id = member.userId
      WHERE member.organizationId = ?
      ORDER BY member.createdAt, member.id
      LIMIT ? OFFSET ?`,
  )
    .bind(tenant.orgId, limit + 1, offset)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();

  const members: Member[] = rows.results.slice(0, limit).map((row) => ({
    name: row.name,
    email: row.email,
    role: row.role,
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));

  return {
    company: await companyName(tenant),
    members,
    nextCursor: rows.results.length > limit ? await seal(tenant, CURSOR_PURPOSE, String(offset + limit)) : undefined,
  };
}

/** The member of the tenant's company with this email address, if there is one. */
async function memberByEmail(tenant: TenantContext, email: string) {
  return env.DB.prepare(
    `SELECT member.id, member.userId, member.role, user.name, user.email
       FROM member JOIN user ON user.id = member.userId
      WHERE member.organizationId = ? AND lower(user.email) = ?`,
  )
    .bind(tenant.orgId, email)
    .first<{ id: string; userId: string; role: string; name: string; email: string }>();
}

/** The address a person opens to accept an invitation. The id in it is the key. */
const invitationLink = (id: string): string => `${env.BETTER_AUTH_URL}/invitation?id=${id}`;

/** Registers the member tools on a server. The factory calls this for every request. */
export function registerMemberTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company: name, email address, role and the day they joined. Only an admin of the company may use it. A member gets an error that says so, and trying again will not change that. It always lists the company the user connected as, and it takes no company as input.",
      inputSchema: z.strictObject(
        {
          limit: z
            .number({ error: LIMIT_HELP })
            .int(LIMIT_HELP)
            .min(1, LIMIT_HELP)
            .max(100, LIMIT_HELP)
            .default(50)
            .describe("How many members to return, from 1 to 100."),
          cursor: z
            .string({ error: "cursor must be the nextCursor text from the previous result." })
            .max(200, "That is not a cursor. Leave it out to get the first page.")
            .optional()
            .describe(
              "To get the next page, pass the nextCursor value from the previous result. Leave it out for the first page.",
            ),
        },
        { error: onlyTakes("list_company_members", ["limit", "cursor"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: z.object({
        company: z.string().describe("The name of the company these people belong to."),
        members: z.array(memberSchema).describe("The members on this page, longest-standing first."),
        nextCursor: z
          .string()
          .optional()
          .describe("Present only when more members remain. Pass it as cursor to get the next page."),
      }),
      annotations: READS_ONLY,
    },
    ({ limit, cursor }): Promise<ToolResult> =>
      runTool(
        "list_company_members",
        tenant,
        async () => {
          // The role check comes first, before anything is read.
          const refusal = refusalUnlessAdmin(tenant, "list its members");
          if (refusal) return refusal;

          // The cursor is sealed for this person in this company (see seal.ts).
          // Inside it is how many members the pages before have shown.
          const shownBefore = cursor === undefined ? "0" : await unseal(tenant, CURSOR_PURPOSE, cursor);
          if (shownBefore === null || !/^[0-9]{1,6}$/.test(shownBefore)) {
            return errorResult("That is not a cursor this server gave you for this company. Leave it out to get the first page.");
          }

          const page = await membersOf(tenant, limit, Number(shownBefore));

          const count = page.members.length;
          const lines = page.members.map(
            (member) =>
              `- ${member.name} | ${member.email} | ${member.role} | joined ${member.joinedAt.slice(0, 10)}`,
          );
          const more = page.nextCursor
            ? [`More members remain. Next page: call list_company_members with cursor "${page.nextCursor}".`]
            : [];

          return result(
            [`${count} ${count === 1 ? "member" : "members"} of ${page.company}:`, ...lines, ...more].join("\n"),
            page,
          );
        },
        () => "The members could not be listed right now. Try again in a moment.",
      ),
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite one person, by email address, to join the signed-in user's company, as a member or as an admin. Only an admin of the company may use it. A new invitation lets whoever has that address see the company's data, so the user is asked first to confirm by typing the address: never type or send it for them. The server sends no email: the tool returns a link, and the user must send that link to the person themselves. The link works once, for 48 hours, and only for somebody who signs in with that email address. Inviting an address that is already invited returns the same link again, with the role it was first given. To take an invitation back, call remove_member with the same address. It always invites into the company the user connected as.",
      inputSchema: z.strictObject(
        {
          email: emailInput.describe("The email address of the person to invite."),
          role: z
            .enum(["member", "admin"], { error: "role must be member or admin." })
            .default("member")
            .describe("What they may do once they join. A member uses the sales tools. An admin can also change settings and invite or remove people."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("invite_member", ["email", "role", "confirmation"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: z.object({
        invitation: z.object({
          email: z.string(),
          role: z.string(),
          company: z.string().describe("The company they are invited to."),
          link: z.string().describe("The address the invited person opens to accept. Send it to them: the server sends no email."),
          expiresAt: z.string().describe("When the link stops working, in UTC (ISO 8601)."),
        }),
        alreadyInvited: z.boolean().describe("True when this address had an invitation waiting, and this is that one again."),
      }),
      annotations: ADDS_A_RECORD,
    },
    ({ email, role, confirmation }, ctx) =>
      runWriteTool<ToolResult | InputRequiredResult>(
        "invite_member",
        tenant,
        async () => {
          const refusal = refusalUnlessAdmin(tenant, "invite people to it");
          if (refusal) return refusal;

          if (await memberByEmail(tenant, email)) {
            return errorResult(`${email} is already a member of your company. list_company_members shows everyone who belongs to it. Nobody was invited.`);
          }

          const company = await companyName(tenant);
          const now = new Date();
          const reply = (invitation: { id: string; role: string; expiresAt: string }, alreadyInvited: boolean) =>
            result(
              [
                alreadyInvited
                  ? `${email} already has an invitation to ${company}, as ${invitation.role}. Here is its link again.${
                      invitation.role === role ? "" : ` It was not changed to ${role}: to change the role, take the invitation back with remove_member and invite again.`
                    }`
                  : `Invited ${email} to join ${company} as ${invitation.role}.`,
                "The server sends no email. Send them this link yourself:",
                invitationLink(invitation.id),
                `It works once, until ${invitation.expiresAt.slice(0, 16).replace("T", " ")} UTC, and only for somebody who signs in to Stockroom with that email address.`,
              ].join("\n"),
              { invitation: { email, role: invitation.role, company, link: invitationLink(invitation.id), expiresAt: invitation.expiresAt }, alreadyInvited },
            );

          // An address is invited once. Asking again hands out the same link, not a second one.
          //
          // An invitation only counts while the admin who made it is still an
          // admin of the company. The sign-in server refuses the others, so
          // handing out their link again would hand out a dead link.
          const waiting = await env.DB.prepare(
            `SELECT invitation.id, invitation.role, invitation.expiresAt, member.role AS inviterRole
               FROM invitation
               LEFT JOIN member ON member.organizationId = invitation.organizationId AND member.userId = invitation.inviterId
              WHERE invitation.organizationId = ? AND lower(invitation.email) = ? AND invitation.status = 'pending' AND invitation.expiresAt > ?
              ORDER BY invitation.expiresAt DESC`,
          )
            .bind(tenant.orgId, email, now.toISOString())
            .all<{ id: string; role: string; expiresAt: string | number; inviterRole: string | null }>();
          const stillGood = waiting.results.find((row) => row.inviterRole !== null && roleOf(row.inviterRole) === "admin");
          // The same link again, which the person confirmed when it was made: it grants nothing new.
          if (stillGood) {
            return withAudit(reply({ id: stillGood.id, role: stillGood.role, expiresAt: new Date(stillGood.expiresAt).toISOString() }, true), {
              target: await invitationTarget(stillGood.id, stillGood.role),
            });
          }

          const count = await env.DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ? AND status = 'pending' AND expiresAt > ?")
            .bind(tenant.orgId, now.toISOString())
            .first<{ n: number }>();
          if ((count?.n ?? 0) >= MOST_WAITING_INVITATIONS) {
            return errorResult(
              `Your company already has ${MOST_WAITING_INVITATIONS} invitations waiting, which is the most allowed. Take one back with remove_member, or wait until some are accepted or run out, then invite again. Nobody was invited.`,
            );
          }

          // The person confirms first (step 16): an invitation lets whoever has the address read the company's data,
          // and an admin's manage it too. A model led on by text it read could otherwise invite an outsider. Asked
          // after every check that can refuse without asking anybody, and before anything is written.
          const decision = await confirmFirst(
            ctx,
            tenant,
            {
              tool: "invite_member",
              args: { email, role },
              whatHappens: `This invites ${email} to ${company} as ${role}. Whoever signs in with that address and opens the link can see the company's sales data${
                role === "admin" ? ", and manage the company: invite and remove people, change its settings, playbook and policies, and publish reports" : ""
              }. The link works once, for 48 hours.`,
              word: email,
              wordIs: "their email address",
            },
            confirmation,
          );
          if (!decision.go) return decision.answer;

          // A long random id: 32 letters and digits that nobody can guess. It is the key in the link.
          const id = crypto.randomUUID().replaceAll("-", "");
          const expiresAt = new Date(now.getTime() + INVITATION_LASTS_MS).toISOString();
          await env.DB.batch([
            // Whatever is still marked as waiting for this address has run out,
            // or was made by somebody who may no longer invite. Close it, so
            // that one address never has two links.
            env.DB.prepare("UPDATE invitation SET status = 'canceled' WHERE organizationId = ? AND lower(email) = ? AND status = 'pending'").bind(tenant.orgId, email),
            env.DB.prepare(
              "INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
            ).bind(id, tenant.orgId, email, role, expiresAt, now.toISOString(), tenant.userId),
          ]);

          return withAudit(reply({ id, role, expiresAt }, false), { target: await invitationTarget(id, role), confirmedWith: decision.confirmedWith });
        },
        () => "The invitation could not be made right now. Nobody was invited. Try again in a moment.",
      ),
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove one person, by email address, from the signed-in user's company. Only an admin of the company may use it. Before a member is removed, the user is asked to confirm by typing the member's email address: in a form, in a chat app that can show one, or else by calling again with the confirmation the first answer gives, once the user has agreed. It takes effect at once: the removed person's very next call for this company is refused, and their app can get no new token for it. Their account and their other companies are not touched. An admin cannot remove themselves. If the address is not a member but has an invitation waiting, that invitation is taken back and its link stops working. It always removes from the company the user connected as.",
      inputSchema: z.strictObject(
        {
          email: emailInput.describe("The email address of the member to remove, as list_company_members shows it."),
          confirmation: confirmationInput(),
        },
        { error: onlyTakes("remove_member", ["email", "confirmation"], "The company always comes from the signed-in user.") },
      ),
      outputSchema: z.object({
        removed: z
          .object({ name: z.string(), email: z.string(), role: z.string() })
          .nullable()
          .describe("The member who was removed, and the role they had. Null when the address was not a member and only an invitation was taken back."),
        invitationsTakenBack: z
          .number()
          .describe("How many waiting invitations were taken back: one for this address, and any that the removed person had made. Their links no longer work."),
        reportsCancelled: z
          .number()
          .nullable()
          .describe("How many sales reports that waited for the removed person to confirm them were cancelled. Null when they could not be cancelled just now."),
        webhooksEnded: z
          .number()
          .nullable()
          .describe("How many of the removed person's webhook subscriptions to the company's events ended. Null when they could not be ended just now."),
        company: z.string(),
      }),
      annotations: CHANGES_WHAT_WAS_THERE,
    },
    ({ email, confirmation }, ctx) =>
      runWriteTool(
        "remove_member",
        tenant,
        async () => {
          const refusal = refusalUnlessAdmin(tenant, "remove people from it");
          if (refusal) return refusal;

          // The same words whether nobody has this address or somebody in
          // another company does: every query here only looks inside the tenant's company.
          const member = await memberByEmail(tenant, email);
          if (member?.userId === tenant.userId) {
            return errorResult("You cannot remove yourself. Another admin of your company can remove you. Nobody was removed.");
          }

          // Read before anything is removed: if this failed afterwards, the
          // reply would say nobody was removed when somebody was.
          const company = await companyName(tenant);

          // An invitation still waiting for this address is taken back in
          // both cases below. A removed person must not hold a way back in.
          const takeBackTheirs = env.DB.prepare("UPDATE invitation SET status = 'canceled' WHERE organizationId = ? AND lower(email) = ? AND status = 'pending'").bind(tenant.orgId, email);

          if (!member) {
            const takenBack = (await takeBackTheirs.run()).meta.changes;
            if (takenBack === 0) {
              return errorResult(
                `No member of your company has the email address ${email}, and no invitation is waiting for it. list_company_members shows who belongs to the company. Nobody was removed.`,
              );
            }
            return result(
              `Took back the invitation for ${email} to ${company}. Its link no longer works. Nobody with that address was a member, so nobody was removed.`,
              { removed: null, invitationsTakenBack: takenBack, reportsCancelled: 0, webhooksEnded: 0, company },
            );
          }

          // The person confirms first (step 16): a removal is not simply undone. Asked only now, after every check
          // that can refuse the call without asking anybody, and before anything is changed.
          const decision = await confirmFirst(
            ctx,
            tenant,
            {
              tool: "remove_member",
              // Bound to the member's role too, as the form names it: a member made an admin meanwhile asks again.
              args: { email, role: member.role },
              whatHappens: `This removes ${member.name} (${member.email}, ${member.role}) from ${company} at once: their next call is refused, their app can get no new token, their webhook subscriptions end, and reports that wait for their answer are cancelled. Their account and their other companies stay.`,
              word: member.email,
              wordIs: "their email address",
            },
            confirmation,
          );
          if (!decision.go) return decision.answer;

          // All of it or none of it: the membership, everything that would
          // let this person's app get a new token for this company, and every
          // invitation that could bring them, or somebody they chose, back in.
          const done = await env.DB.batch([
            env.DB.prepare("DELETE FROM member WHERE id = ? AND organizationId = ?").bind(member.id, tenant.orgId),
            env.DB.prepare("DELETE FROM oauthRefreshToken WHERE userId = ? AND referenceId = ?").bind(member.userId, tenant.orgId),
            env.DB.prepare("DELETE FROM oauthAccessToken WHERE userId = ? AND referenceId = ?").bind(member.userId, tenant.orgId),
            env.DB.prepare("DELETE FROM oauthConsent WHERE userId = ? AND referenceId = ?").bind(member.userId, tenant.orgId),
            // The company picker must not offer it as "the one you used last".
            env.DB.prepare("UPDATE session SET activeOrganizationId = NULL WHERE userId = ? AND activeOrganizationId = ?").bind(member.userId, tenant.orgId),
            takeBackTheirs,
            // Invitations this person made as an admin. The sign-in server
            // would refuse them anyway, now that the person is gone.
            env.DB.prepare("UPDATE invitation SET status = 'canceled' WHERE organizationId = ? AND inviterId = ? AND status = 'pending'").bind(tenant.orgId, member.userId),
          ]);
          const takenBack = (done[5]?.meta.changes ?? 0) + (done[6]?.meta.changes ?? 0);

          // A sales report that waits for this person to confirm it (step 14) can never be answered now: it is
          // cancelled at once, with the reason, and its run stopped. The removal stands either way. If the sales
          // database does not answer, such a report is cancelled when somebody asks for the same months, or after a day.
          let reportsCancelled: number | null;
          try {
            reportsCancelled = await cancelReportsOfRemoved(tenant, member.userId);
          } catch (error) {
            console.error(JSON.stringify({ event: "reports_not_cancelled", tenant: tenantKey(tenant), user: tenant.userId, request: tenant.requestId, ...safeToLog(error) }));
            reportsCancelled = null;
          }

          // Their webhook subscriptions to the company's events (step 15) end at once, and each address is told. If
          // that fails now, each ends at its next delivery, which checks their membership first.
          let webhooksEnded: number | null;
          try {
            webhooksEnded = await endSubscriptionsOf({ orgId: tenant.orgId, userId: member.userId }, tenant.requestId);
          } catch (error) {
            console.error(JSON.stringify({ event: "webhooks_not_ended", tenant: tenantKey(tenant), user: tenant.userId, request: tenant.requestId, ...safeToLog(error) }));
            webhooksEnded = null;
          }

          const answer = result(
            [
              `Removed ${member.name} (${member.email}) from ${company}. Their next call for this company is refused, and their app can get no new token for it. Their account and their other companies are untouched.`,
              ...(takenBack > 0 ? [`${takenBack} waiting ${takenBack === 1 ? "invitation was" : "invitations were"} taken back as well: ${takenBack === 1 ? "its link no longer works" : "their links no longer work"}.`] : []),
              ...(reportsCancelled === null
                ? ["Their sales reports that waited for their answer could not be cancelled just now: each is cancelled when somebody asks for the same months, or after a day."]
                : reportsCancelled > 0
                  ? [`${reportsCancelled} sales ${reportsCancelled === 1 ? "report that waited for them to confirm it was" : "reports that waited for them to confirm them were"} cancelled.`]
                  : []),
              ...(webhooksEnded === null
                ? ["Their webhook subscriptions could not be ended just now: each ends at its next delivery."]
                : webhooksEnded > 0
                  ? [`${webhooksEnded === 1 ? "Their webhook subscription" : `Their ${webhooksEnded} webhook subscriptions`} to the company's events ended, and each address is told so.`]
                  : []),
            ].join("\n"),
            { removed: { name: member.name, email: member.email, role: member.role }, invitationsTakenBack: takenBack, reportsCancelled, webhooksEnded, company },
          );
          // The audit row names whom: their user id, not their email address.
          return withAudit(answer, { target: member.userId, confirmedWith: decision.confirmedWith });
        },
        () => "The member could not be removed right now. Nobody was removed. Try again in a moment.",
      ),
  );
}
