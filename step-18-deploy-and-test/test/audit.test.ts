// The audit log (step 16, see src/audit.ts and src/audit-tools.ts): one row
// for each tool call, in the company's own database, that only an admin reads.

import { describe, expect, it, vi } from "vitest";
import { type User, memberOf, userWithSampleData } from "./companies";
import { dataOf, mcpClient, textOf } from "./mcp";
import { breakNextAuditRow, sql, sqlAsServer } from "./sales-db";
import { HOOK_HOST, hookUrl, newSecret, withFakeInternet } from "./webhook-endpoint";

type Entry = { at: string; person: string; user_id: string; app: string; action: string; target: string | null; outcome: string; confirmed_with: string | null };

/** The most rows on one page, as the tool's description says (written here, not read from the code). */
const MOST_AUDIT_ROWS = 50;
type Page = { entries: Entry[]; nextCursor?: string };

const ORDER = { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] };
const logOf = async (admin: User, args: Record<string, unknown> = {}) => dataOf<Page>(await mcpClient(admin.accessToken).callTool("list_audit_log", args));
const rowsOf = (orgId: string) => sql("select * from audit_log where org_id = $1 order by at, entry_id", [orgId]);

describe("a row for each tool call", () => {
  it("says who, with which app, which tool, what it acted on and how it ended: and nothing of what was sent or answered", async () => {
    const admin = await userWithSampleData("Audit Rows");
    const recorded = await mcpClient(admin.accessToken).callTool("create_order", { ...ORDER, note: "A note that must not reach the audit log" });
    expect(recorded.result.isError, textOf(recorded)).toBeFalsy();
    const orderNo = dataOf<{ order: { order_no: string } }>(recorded).order.order_no;

    const [entry] = (await logOf(admin, { action: "create_order" })).entries;
    expect(entry).toMatchObject({ person: "Audit Rows", user_id: admin.userId, app: admin.clientId, action: "create_order", target: orderNo, outcome: "ok" });

    // The rows themselves hold no argument and no answer: not the note, not the customer, not a line of the order.
    const stored = JSON.stringify(await rowsOf(admin.orgId));
    for (const text of ["A note that must not reach the audit log", "Lahore Traders", "Cooking Oil 5L"]) expect(stored).not.toContain(text);
  });

  it("records a refusal as refused, and a call that asked the person to confirm as such", async () => {
    const admin = await userWithSampleData("Audit Outcomes");
    const member = await memberOf(admin, "Audit Outcomes");
    // The company's first settings replace nothing, so they ask nothing.
    await mcpClient(admin.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1 });
    await mcpClient(member.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 2 });
    // The admin's change: the first call asks, the second, with the confirmation, changes.
    await mcpClient(admin.accessToken).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 2 });

    const rows = (await logOf(admin, { action: "update_company_settings" })).entries.reverse();
    expect(rows.map((row) => [row.user_id === member.userId ? "member" : "admin", row.outcome])).toEqual([
      ["admin", "ok"],
      ["member", "refused"],
      ["admin", "asked_to_confirm"],
      ["admin", "ok"],
    ]);
    expect(rows[3]?.target).toBe("settings");
  });

  it("records starting and ending a webhook subscription, by the event's name, and never the address or its secret", async () => {
    const admin = await userWithSampleData("Audit Webhooks");
    const secret = newSecret();
    const events = mcpClient(admin.accessToken, { events: true });
    await withFakeInternet(async () => {
      const subscribed = await events.send("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hookUrl(), secret } });
      expect(subscribed.error, JSON.stringify(subscribed.error)).toBeUndefined();
      // An address that is not a public https one is refused, and that is written down too.
      expect((await events.send("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "http://10.0.0.1/hook", secret } })).error).toBeDefined();
      expect((await events.send("events/unsubscribe", { name: "order.created", delivery: { url: hookUrl() } })).error).toBeUndefined();
    });

    const rows = (await logOf(admin, { limit: MOST_AUDIT_ROWS })).entries.filter((entry) => entry.action.startsWith("events/")).reverse();
    expect(rows.map((row) => [row.action, row.target, row.outcome])).toEqual([
      ["events/subscribe", "order.created", "ok"],
      ["events/subscribe", "order.created", "refused"],
      ["events/unsubscribe", "order.created", "ok"],
    ]);
    const stored = JSON.stringify(await rowsOf(admin.orgId));
    for (const text of [HOOK_HOST, "10.0.0.1", secret]) expect(stored).not.toContain(text);
  });

  it("records how the person said yes: in a form, or in two calls, where the server cannot see their answer", async () => {
    const admin = await userWithSampleData("Audit Confirmed With");
    const settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    await mcpClient(admin.accessToken).callTool("update_company_settings", settings);
    // The test client answers each question yes: in the form when it says it can show one, otherwise in two calls.
    expect((await mcpClient(admin.accessToken, { elicitation: true }).callTool("update_company_settings", { ...settings, currency: "USD" })).result.isError).toBeFalsy();
    expect((await mcpClient(admin.accessToken).callTool("update_company_settings", settings)).result.isError).toBeFalsy();

    const page = await mcpClient(admin.accessToken).callTool("list_audit_log", { action: "update_company_settings" });
    const done = dataOf<Page>(page).entries.filter((entry) => entry.outcome === "ok").reverse();
    expect(done.map((entry) => entry.confirmed_with)).toEqual([null, "form", "two_calls"]);
    expect(textOf(page)).toContain("(the person confirmed in a form)");
    expect(textOf(page)).toContain("(confirmed in two calls)");
  });

  it("names the order a submitted draft became", async () => {
    const admin = await userWithSampleData("Audit Draft");
    await mcpClient(admin.accessToken).callTool("add_to_draft", ORDER);
    const submitted = await mcpClient(admin.accessToken).callTool("submit_draft", {});
    expect(submitted.result.isError, textOf(submitted)).toBeFalsy();
    const [entry] = (await logOf(admin, { action: "submit_draft" })).entries;
    expect(entry?.target).toBe(dataOf<{ order: { order_no: string } }>(submitted).order.order_no);
  });

  it("writes a row for answering or cancelling a report task, even one it refuses", async () => {
    const admin = await userWithSampleData("Audit Tasks");
    for (const method of ["tasks/cancel", "tasks/update"]) {
      const reply = await mcpClient(admin.accessToken, { tasks: true }).send(method, { taskId: "no-such-task", ...(method === "tasks/update" ? { inputResponses: {} } : {}) });
      expect(reply.error, method).toBeDefined();
    }
    const rows = await sql("select action, outcome from audit_log where org_id = $1 and action like 'tasks/%' order by at", [admin.orgId]);
    expect(rows).toEqual([
      { action: "tasks/cancel", outcome: "refused" },
      { action: "tasks/update", outcome: "refused" },
    ]);
    // Looking at a task is reading, and leaves no row.
    await mcpClient(admin.accessToken, { tasks: true }).send("tasks/get", { taskId: "no-such-task" });
    expect(await sql("select count(*)::int as n from audit_log where org_id = $1 and action = 'tasks/get'", [admin.orgId])).toEqual([{ n: 0 }]);
  });

  it("can only be added to: the server's own database user can neither change nor delete a row", async () => {
    const admin = await userWithSampleData("Audit Append Only");
    await mcpClient(admin.accessToken).callTool("list_orders", {});
    for (const statement of ["update audit_log set outcome = 'ok' where org_id = $1", "delete from audit_log where org_id = $1"]) {
      await expect(sqlAsServer(admin.orgId, statement, [admin.orgId]), statement).rejects.toThrow(/permission denied/);
    }
    expect((await rowsOf(admin.orgId)).length).toBeGreaterThan(0);
  });

  it("leaves a call's answer as it was when its audit row cannot be written, and logs that the row is missing", async () => {
    const admin = await userWithSampleData("Audit Missing Row");
    const errors = vi.spyOn(console, "error");
    try {
      breakNextAuditRow();
      const recorded = await mcpClient(admin.accessToken).callTool("create_order", ORDER);
      expect(recorded.result.isError, textOf(recorded)).toBeFalsy();
      const line = errors.mock.calls.map((call) => String(call[0])).find((text) => text.includes('"event":"audit_not_written"')) ?? "";
      expect(line).toContain(`"tenant":"org:${admin.orgId}"`);
      expect(line).toContain('"action":"create_order"');
      // Its kind and code only: never the database's own words.
      expect(line).not.toContain("broke this audit row on purpose");
    } finally {
      errors.mockRestore();
    }
  });
});

describe("list_audit_log", () => {
  it("is for admins only", async () => {
    const admin = await userWithSampleData("Audit Admins Only");
    const member = await memberOf(admin, "Audit Admins Only");
    const refused = await mcpClient(member.accessToken).callTool("list_audit_log", {});
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain("only an admin of your company can read its audit log");
  });

  it("shows the newest first, a page at a time, without a row twice or a row left out, and the calls of one tool when asked", async () => {
    const admin = await userWithSampleData("Audit Pages");
    const client = mcpClient(admin.accessToken);
    for (const tool of ["list_orders", "get_company_settings", "list_orders", "describe_schema", "list_orders"]) await client.callTool(tool, {});
    const everything = (await logOf(admin, { limit: MOST_AUDIT_ROWS })).entries;
    const times = everything.map((entry) => entry.at);
    expect(times).toEqual([...times].sort().reverse());

    // Two rows a page, page after page, until there are no more.
    const paged: Entry[] = [];
    let cursor: string | undefined;
    do {
      const page = await logOf(admin, { limit: 2, ...(cursor ? { cursor } : {}) });
      paged.push(...page.entries);
      cursor = page.nextCursor;
    } while (cursor);
    // Each page call is itself a tool call, and adds a newer row of its own. What matters: no row comes twice, the
    // pages run newest first, and every row that was there before the paging began is on one of them.
    const pagedTimes = paged.map((entry) => entry.at);
    expect(new Set(pagedTimes).size).toBe(pagedTimes.length);
    expect(pagedTimes).toEqual([...pagedTimes].sort().reverse());
    for (const at of times) expect(pagedTimes).toContain(at);

    const orders = (await logOf(admin, { action: "list_orders" })).entries;
    expect(orders.map((entry) => entry.action)).toEqual(["list_orders", "list_orders", "list_orders"]);
  });

  it("refuses more than 50 rows a page", async () => {
    const admin = await userWithSampleData("Audit Page Size");
    const refused = await mcpClient(admin.accessToken).callTool("list_audit_log", { limit: MOST_AUDIT_ROWS + 1 });
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain(`limit must be a whole number from 1 to ${MOST_AUDIT_ROWS}`);
  });

  it("quotes each person's name in its text, so that a name cannot end its quotes or start a line of its own", async () => {
    const admin = await userWithSampleData('Audit "The Boss" Admin');
    await mcpClient(admin.accessToken).callTool("list_orders", {});
    const page = await mcpClient(admin.accessToken).callTool("list_audit_log", { action: "list_orders" });
    expect(textOf(page)).toContain('UTC: "Audit \\"The Boss\\" Admin" used list_orders');
  });

  it("refuses a cursor that another person was given, or that was changed", async () => {
    const admin = await userWithSampleData("Audit Cursors");
    for (let call = 0; call < 3; call++) await mcpClient(admin.accessToken).callTool("list_orders", {});
    const cursor = (await logOf(admin, { limit: 1 })).nextCursor ?? "";
    expect(cursor).not.toBe("");

    const otherAdmin = await userWithSampleData("Audit Cursors Elsewhere");
    for (const [who, sent] of [
      [otherAdmin, cursor],
      [admin, `${cursor.slice(0, 10)}${cursor[10] === "A" ? "B" : "A"}${cursor.slice(11)}`],
    ] as const) {
      const refused = await mcpClient(who.accessToken).callTool("list_audit_log", { cursor: sent });
      expect(refused.result.isError).toBe(true);
      expect(textOf(refused)).toContain("That is not a cursor this server gave you");
    }
  });
});
