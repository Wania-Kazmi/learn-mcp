// The one tool that is for admins only.
//
// It shows a role check at work. The role comes from the caller, which the
// Worker's front door looked up in the database for this very request. The
// company comes from the caller too: the tool takes no company as input, so
// there is no way to ask about a company you are not connected as.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Caller } from "./caller";
import { safeToLog } from "./failures";
import { READS_ONLY, type ToolResult, errorResult, result } from "./results";

const memberSchema = z.object({
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: z.string().describe("The member's role in this company, for example admin or member."),
  joinedAt: z.string().describe("When they joined the company, in UTC (ISO 8601)."),
});
type Member = z.infer<typeof memberSchema>;

const LIMIT_HELP = "limit must be a whole number from 1 to 100.";

/** One page of the members of the caller's company, oldest first. */
async function membersOf(caller: Caller, limit: number, offset: number) {
  const company = await env.DB.prepare("SELECT name FROM organization WHERE id = ?")
    .bind(caller.orgId)
    .first<{ name: string }>();

  // One row more than the page, to learn whether another page remains.
  const rows = await env.DB.prepare(
    `SELECT user.name, user.email, member.role, member.createdAt AS joinedAt
       FROM member JOIN user ON user.id = member.userId
      WHERE member.organizationId = ?
      ORDER BY member.createdAt, member.id
      LIMIT ? OFFSET ?`,
  )
    .bind(caller.orgId, limit + 1, offset)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();

  const members: Member[] = rows.results.slice(0, limit).map((row) => ({
    name: row.name,
    email: row.email,
    role: row.role,
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));

  return {
    company: company?.name ?? "your company",
    members,
    nextCursor: rows.results.length > limit ? String(offset + limit) : undefined,
  };
}

/** Registers the company tools on a server. The factory calls this for every request. */
export function registerCompanyTools(server: McpServer, caller: Caller): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company: name, email address, role and the day they joined. Only an admin of the company may use it. A member gets an error that says so, and trying again will not change that. It always lists the company the user connected as, and it takes no company as input.",
      inputSchema: z.object({
        limit: z
          .number({ error: LIMIT_HELP })
          .int(LIMIT_HELP)
          .min(1, LIMIT_HELP)
          .max(100, LIMIT_HELP)
          .default(50)
          .describe("How many members to return, from 1 to 100."),
        cursor: z
          .string({ error: "cursor must be the nextCursor text from the previous result." })
          .regex(/^[0-9]{1,6}$/, "That is not a cursor. Leave it out to get the first page.")
          .optional()
          .describe(
            "To get the next page, pass the nextCursor value from the previous result. Leave it out for the first page.",
          ),
      }),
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
    async ({ limit, cursor }): Promise<ToolResult> => {
      // The role check comes first, before anything is read.
      if (caller.role !== "admin") {
        return errorResult(
          "Not allowed (403 Forbidden): only an admin of your company can list its members, and your role is member. Calling this tool again will give the same answer. An admin of your company can run it, or can make you an admin.",
        );
      }

      try {
        const page = await membersOf(caller, limit, cursor ? Number(cursor) : 0);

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
      } catch (error) {
        // The same rule as for the sales tools: the kind of failure is logged, never its message.
        console.error(JSON.stringify({ event: "tool_failed", tool: "list_company_members", company: caller.orgId, ...safeToLog(error) }));
        return errorResult("The members could not be listed right now. Try again in a moment.");
      }
    },
  );
}
