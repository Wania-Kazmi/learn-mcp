// Cross-tenant attacks on what step 16 added (SECURITY.md, R3): the audit log
// and the confirmations, between a company on the shared tables (Alpha) and
// an enterprise company in a database of its own (Bravo).

import { beforeAll, describe, expect, it } from "vitest";
import { dataOf, mcpClient, textOf, type ToolReply } from "../../test/mcp";
import { DEDICATED, sql, withoutRowLevelSecurity } from "../../test/sales-db";
import { type User, sharedAndDedicated } from "./two-companies";

type Page = { entries: { user_id: string; action: string }[]; nextCursor?: string };
const logOf = async (who: User, args: Record<string, unknown> = {}) => dataOf<Page>(await mcpClient(who.accessToken).callTool("list_audit_log", { limit: 50, ...args }));
const SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
const CHANGE = { ...SETTINGS, currency: "USD" };

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
  // Each company's first settings, which replace nothing and ask nothing: from now on a change asks.
  for (const who of [alpha, bravo]) expect((await mcpClient(who.accessToken).callTool("update_company_settings", SETTINGS)).result.isError).toBeFalsy();
});

describe("the audit log", () => {
  it("shows each company its own people's calls only, each kept in the company's own database", async () => {
    for (const who of [alpha, bravo]) await mcpClient(who.accessToken).callTool("list_orders", {});
    for (const who of [alpha, bravo]) {
      const people = new Set((await logOf(who)).entries.map((entry) => entry.user_id));
      expect([...people]).toEqual([who.userId]);
    }
    // Bravo's rows are in its own database, and not one is in the shared one.
    expect(Number((await sql("select count(*)::int as n from audit_log where org_id = $1", [bravo.orgId], DEDICATED))[0]?.n)).toBeGreaterThan(0);
    expect(await sql("select count(*)::int as n from audit_log where org_id = $1", [bravo.orgId])).toEqual([{ n: 0 }]);
  });

  it("still shows each company its own rows only with row-level security out of the way: the query names the company too", async () => {
    await withoutRowLevelSecurity(async () => {
      for (const who of [alpha, bravo]) {
        const people = new Set((await logOf(who)).entries.map((entry) => entry.user_id));
        expect([...people]).toEqual([who.userId]);
      }
    });
  });

  it("refuses one company's page cursor in the other", async () => {
    for (let call = 0; call < 3; call++) await mcpClient(alpha.accessToken).callTool("list_orders", {});
    const cursor = (await logOf(alpha, { limit: 1 })).nextCursor;
    expect(cursor).toBeTruthy();
    const refused = await mcpClient(bravo.accessToken).callTool("list_audit_log", { cursor });
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain("That is not a cursor this server gave you for this company's audit log.");
  });
});

describe("a confirmation made in one company", () => {
  it("is refused in the other, sent back in two calls, and nothing changes there", async () => {
    const asked = await mcpClient(alpha.accessToken, { confirm: "ask" }).callTool("update_company_settings", CHANGE);
    const { confirmation } = dataOf<{ confirmation: string }>(asked);
    const replayed = await mcpClient(bravo.accessToken, { confirm: "ask" }).callTool("update_company_settings", { ...CHANGE, confirmation });
    expect(replayed.result.isError).toBe(true);
    expect(textOf(replayed)).toContain("That confirmation is not one this server gave you for this call, or it has expired.");
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(bravo.accessToken).callTool("get_company_settings")).settings.currency).toBe("PKR");
  });

  it("is refused in the other as a form's state too, before the tool even runs", async () => {
    const first: ToolReply = await mcpClient(alpha.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", CHANGE);
    expect(first.result.resultType).toBe("input_required");
    const replayed = await mcpClient(bravo.accessToken, { elicitation: true }).send("tools/call", {
      name: "update_company_settings",
      arguments: CHANGE,
      inputResponses: { confirm: { action: "accept", content: { typed: "change" } } },
      requestState: first.result.requestState,
    });
    expect(replayed.error).toMatchObject({ code: -32602 });
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(bravo.accessToken).callTool("get_company_settings")).settings.currency).toBe("PKR");
  });
});
