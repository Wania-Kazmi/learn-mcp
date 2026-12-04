// The tool that says which companies a person belongs to.
//
// A token speaks for one company for its whole life: the one the person
// chose when they connected. No tool changes that. This tool shows the
// person's companies and says how to work in another one: connect again.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { companiesOf, roleInWords, roleOf } from "./companies";
import { READS_ONLY, result } from "./results";
import type { TenantContext } from "./tenant";
import { runTool } from "./tool-call";
import { onlyTakes } from "./tool-inputs";

/** Registers list_my_companies on a server, for the tenant a request was verified for. */
export function registerCompanyTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, with their role in each, and say which one this connection works in. A connection works in one company for its whole life: no tool can switch. To work in another company the user must disconnect this connector, connect again and choose that company on the sign-in page. It takes no input.",
      inputSchema: z.strictObject({}, { error: onlyTakes("list_my_companies", [], "The user always comes from the sign-in.") }),
      outputSchema: z.object({
        companies: z.array(
          z.object({
            name: z.string(),
            role: z.enum(["admin", "member"]).describe("The user's role in this company: admin is a manager of it, member is one of its staff."),
            connected: z.boolean().describe("True for the one company this connection works in."),
          }),
        ),
        howToSwitch: z.string().describe("What the user must do to work in another company."),
      }),
      annotations: READS_ONLY,
    },
    () =>
      runTool("list_my_companies", tenant, async () => {
        // The person is the one in the verified token. Their companies come from the membership table.
        const companies = (await companiesOf(env.DB, tenant.userId)).map((company) => ({
          name: company.name,
          role: roleOf(company.role),
          connected: company.id === tenant.orgId,
        }));

        const howToSwitch =
          companies.length > 1
            ? "To work in another company, disconnect this connector, connect again, and choose that company on the sign-in page. No tool can switch companies."
            : "You belong to one company. If you are invited to another, you choose between them when you connect.";
        const lines = companies.map((company) => `- ${company.name} | ${roleInWords(company.role)}${company.connected ? " | this connection" : ""}`);

        return result([`You belong to ${companies.length} ${companies.length === 1 ? "company" : "companies"}:`, ...lines, howToSwitch].join("\n"), {
          companies,
          howToSwitch,
        });
      }),
  );
}
