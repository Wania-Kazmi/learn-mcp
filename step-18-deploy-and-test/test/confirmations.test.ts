// Confirmations (step 16, see src/confirmations.ts): a tool that removes,
// replaces or publishes something asks the person first: with a form in a
// chat app that can show one (MCP elicitation, multi round-trip), or else in
// two calls. Each test checks what is refused, and that nothing was done.

import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { type User, memberOf, userWithSampleData } from "./companies";
import { connect } from "./connect";
import { dataOf, mcpClient, textOf, type ToolReply } from "./mcp";
import { slipInBefore, sql } from "./sales-db";

/** How long a confirmation lasts: five minutes, as SECURITY.md says (written here, not read from the code). */
const CONFIRMATION_SECONDS = 300;
const SAME_CALL = "That confirmation was made for another call: other arguments, or something it would change has changed since.";

type Asked = { confirmation_needed: true; confirmation: string; expires_in_seconds: number; what_happens: string };
type Caller = { accessToken: string; orgId: string; userId: string };

/** A chat app that can show a form, and one that cannot, as a person who looks at the first answer first. */
const formApp = (who: Caller) => mcpClient(who.accessToken, { elicitation: true, confirm: "ask" });
const plainApp = (who: Caller) => mcpClient(who.accessToken, { confirm: "ask" });

const emailOf = async (who: { userId: string }) => String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(who.userId).first<{ email: string }>())?.email);
const isMember = async (orgId: string, who: { userId: string }) =>
  Number((await env.DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, who.userId).first<{ n: number }>())?.n) === 1;
const makeAdmin = (orgId: string, who: { userId: string }) => env.DB.prepare("UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?").bind(orgId, who.userId).run();
const makeMember = (orgId: string, who: { userId: string }) => env.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(orgId, who.userId).run();

/** Sends a tool call again with the person's answer to its form and the state it gave, and returns the reply as it is. */
const answerForm = (who: Caller, name: string, args: Record<string, unknown>, first: ToolReply, answer: Record<string, unknown>) =>
  mcpClient(who.accessToken, { elicitation: true }).send<ToolReply["result"]>("tools/call", { name, arguments: args, inputResponses: { confirm: answer }, requestState: first.result.requestState });
const typed = (word: string) => ({ action: "accept", content: { typed: word } });

/** The same sealed value with one character in its middle changed: every bit there counts. */
function changed(sealed: string): string {
  const at = Math.floor(sealed.length / 2);
  return `${sealed.slice(0, at)}${sealed[at] === "A" ? "B" : "A"}${sealed.slice(at + 1)}`;
}

describe("a chat app that can show a form", () => {
  it("asks with a form that says what will happen and names the word to type, and does nothing until it is typed", async () => {
    const admin = await userWithSampleData("Confirm Form");
    const member = await memberOf(admin, "Confirm Form");
    const email = await emailOf(member);

    const first = await formApp(admin).callTool("remove_member", { email });
    expect(first.result.resultType).toBe("input_required");
    const form = first.result.inputRequests?.confirm;
    expect(form?.method).toBe("elicitation/create");
    expect(form?.params.message).toContain(`This removes A Colleague (${email}, member) from`);
    expect(form?.params.requestedSchema?.properties?.typed?.title).toBe(`Type ${email} to confirm`);
    // Room in the field for the longest email address there can be.
    expect(form?.params.requestedSchema?.properties?.typed?.maxLength).toBeGreaterThanOrEqual(254);
    expect(typeof first.result.requestState).toBe("string");
    expect(await isMember(admin.orgId, member)).toBe(true);

    // Capitals and spaces at the ends do not matter: the word does.
    const done = await answerForm(admin, "remove_member", { email }, first, typed(`  ${email.toUpperCase()} `));
    expect(done.result?.isError, JSON.stringify(done)).toBeFalsy();
    expect(await isMember(admin.orgId, member)).toBe(false);
  });

  it("does nothing when the person says no, closes the form, or types something else", async () => {
    const admin = await userWithSampleData("Confirm Form No");
    const member = await memberOf(admin, "Confirm Form No");
    const email = await emailOf(member);
    for (const [answer, words] of [
      [{ action: "decline" }, "Nothing was done: the person said no."],
      [{ action: "cancel" }, "Nothing was done: the person closed the form."],
      [typed("yes"), "What was typed was not their email address. Nothing was done."],
    ] as const) {
      const first = await formApp(admin).callTool("remove_member", { email });
      const reply = await answerForm(admin, "remove_member", { email }, first, answer);
      expect(reply.result?.isError, JSON.stringify(answer)).toBe(true);
      expect(reply.result?.content[0]?.text, JSON.stringify(answer)).toContain(words);
    }
    expect(await isMember(admin.orgId, member)).toBe(true);
  });

  it("refuses a state that was changed, that ran out, or that anybody else sends back: in the company or in another", async () => {
    const admin = await userWithSampleData("Confirm Form State");
    const member = await memberOf(admin, "Confirm Form State");
    const email = await emailOf(member);
    const colleague = await memberOf(admin, "Confirm Form State");
    await makeAdmin(admin.orgId, colleague);
    const stranger = await userWithSampleData("Confirm Form Stranger");
    const first = await formApp(admin).callTool("remove_member", { email });

    // Changed: the SDK finds its seal broken before the tool runs.
    const tampered = await mcpClient(admin.accessToken, { elicitation: true }).send("tools/call", { name: "remove_member", arguments: { email }, inputResponses: { confirm: typed(email) }, requestState: changed(String(first.result.requestState)) });
    expect(tampered.error).toMatchObject({ code: -32602 });
    // Sent back by another admin of the same company, or of another company: made for somebody else.
    for (const other of [colleague, stranger]) expect((await answerForm(other, "remove_member", { email }, first, typed(email))).error).toMatchObject({ code: -32602 });
    // Ran out: the same state, five minutes and a second later.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + (CONFIRMATION_SECONDS + 1) * 1000);
      expect((await answerForm(admin, "remove_member", { email }, first, typed(email))).error).toMatchObject({ code: -32602 });
    } finally {
      vi.useRealTimers();
    }
    expect(await isMember(admin.orgId, member)).toBe(true);
  });

  it("refuses a state made for other arguments", async () => {
    const admin = await userWithSampleData("Confirm Form Arguments");
    const [one, two] = [await memberOf(admin, "Confirm Form Arguments"), await memberOf(admin, "Confirm Form Arguments")];
    const first = await formApp(admin).callTool("remove_member", { email: await emailOf(one) });
    const reply = await answerForm(admin, "remove_member", { email: await emailOf(two) }, first, typed(await emailOf(two)));
    expect(reply.result?.content[0]?.text).toContain("That confirmation was made for another call: other arguments, or something it would change has changed since.");
    expect(await isMember(admin.orgId, one)).toBe(true);
    expect(await isMember(admin.orgId, two)).toBe(true);
  });

  it("works once: the same answer sent again is refused, though the change it made was undone meanwhile", async () => {
    const admin = await userWithSampleData("Confirm Form Once");
    const change = { currency: "USD", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    const back = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    // The company's first settings, which replace nothing and ask nothing.
    expect((await plainApp(admin).callTool("update_company_settings", back)).result.isError).toBeFalsy();
    const first = await formApp(admin).callTool("update_company_settings", change);
    expect((await answerForm(admin, "update_company_settings", change, first, typed("change"))).result?.isError).toBeFalsy();
    // Changed back, with a confirmation of its own.
    expect((await mcpClient(admin.accessToken, { elicitation: true }).callTool("update_company_settings", back)).result.isError).toBeFalsy();
    // The first answer again, well within its five minutes.
    const replayed = await answerForm(admin, "update_company_settings", change, first, typed("change"));
    expect(replayed.result?.content[0]?.text).toContain("That confirmation was used already.");
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(admin.accessToken).callTool("get_company_settings")).settings.currency).toBe("PKR");
  });

  it("asks with the form even when a confirmation of the two-call way is sent", async () => {
    const admin = await userWithSampleData("Confirm Form Wins");
    const member = await memberOf(admin, "Confirm Form Wins");
    const email = await emailOf(member);
    const { confirmation } = dataOf<Asked>(await plainApp(admin).callTool("remove_member", { email }));
    const reply = await formApp(admin).callTool("remove_member", { email, confirmation });
    expect(reply.result.resultType).toBe("input_required");
    expect(await isMember(admin.orgId, member)).toBe(true);
  });

  it("does nothing for an admin who was made a member between the question and the answer", async () => {
    const admin = await userWithSampleData("Confirm Form Demoted");
    const second = await memberOf(admin, "Confirm Form Demoted");
    await makeAdmin(admin.orgId, second);
    const member = await memberOf(admin, "Confirm Form Demoted");
    const email = await emailOf(member);
    const first = await formApp(second).callTool("remove_member", { email });
    expect(first.result.resultType).toBe("input_required");
    await makeMember(admin.orgId, second);
    const reply = await answerForm(second, "remove_member", { email }, first, typed(email));
    expect(reply.result?.content[0]?.text).toContain("only an admin of your company can remove people from it");
    expect(await isMember(admin.orgId, member)).toBe(true);
  });
});

describe("a chat app that cannot show a form: two calls", () => {
  it("first does nothing and answers what would happen with a sealed confirmation; the second, with it, goes ahead", async () => {
    const admin = await userWithSampleData("Confirm Two Calls");
    const member = await memberOf(admin, "Confirm Two Calls");
    const email = await emailOf(member);
    const first = await plainApp(admin).callTool("remove_member", { email });
    expect(first.result.isError).toBe(true);
    expect(textOf(first)).toContain("Nothing has been done yet. This needs the user's confirmation first.");
    expect(textOf(first)).toContain("Never send it without asking: the user, not you, decides.");
    const asked = dataOf<Asked>(first);
    expect(asked).toMatchObject({ confirmation_needed: true, expires_in_seconds: CONFIRMATION_SECONDS });
    expect(await isMember(admin.orgId, member)).toBe(true);

    const done = await plainApp(admin).callTool("remove_member", { email, confirmation: asked.confirmation });
    expect(done.result.isError, textOf(done)).toBeFalsy();
    expect(await isMember(admin.orgId, member)).toBe(false);
  });

  it("refuses a confirmation that was changed, ran out, was made for other arguments or somebody else, or was used already", async () => {
    const admin = await userWithSampleData("Confirm Two Calls Refused");
    // The company's first settings, which replace nothing and ask nothing.
    expect((await plainApp(admin).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 })).result.isError).toBeFalsy();
    const colleague = await memberOf(admin, "Confirm Two Calls Refused");
    await makeAdmin(admin.orgId, colleague);
    const stranger = await userWithSampleData("Confirm Two Calls Stranger");
    // The stranger's company has settings of its own, so that a change there needs a confirmation too.
    expect((await plainApp(stranger).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 })).result.isError).toBeFalsy();
    const change = { currency: "USD", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    const ask = async () => dataOf<Asked>(await plainApp(admin).callTool("update_company_settings", change)).confirmation;
    const refused = async (who: Caller, args: Record<string, unknown>, words: string) => {
      const reply = await plainApp(who).callTool("update_company_settings", args);
      expect(reply.result.isError, words).toBe(true);
      expect(textOf(reply), words).toContain(words);
    };
    const NOT_OURS = "That confirmation is not one this server gave you for this call, or it has expired.";

    await refused(admin, { ...change, confirmation: changed(await ask()) }, NOT_OURS);
    const confirmation = await ask();
    await refused(colleague, { ...change, confirmation }, NOT_OURS);
    await refused(stranger, { ...change, confirmation }, NOT_OURS);
    await refused(admin, { ...change, sales_threshold: 1, confirmation }, "That confirmation was made for another call: other arguments, or something it would change has changed since.");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + (CONFIRMATION_SECONDS + 1) * 1000);
      await refused(admin, { ...change, confirmation }, NOT_OURS);
    } finally {
      vi.useRealTimers();
    }
    // Still good, once.
    expect((await plainApp(admin).callTool("update_company_settings", { ...change, confirmation })).result.isError).toBeFalsy();
    // Changed back, with a confirmation of its own; then the used one again, well within its five minutes.
    expect((await mcpClient(admin.accessToken).callTool("update_company_settings", { ...change, currency: "PKR" })).result.isError).toBeFalsy();
    await refused(admin, { ...change, confirmation }, "That confirmation was used already.");
  });
  it("refuses a confirmation when what it would replace has changed since: a draft with more on it, settings another admin changed", async () => {
    const admin = await userWithSampleData("Confirm Changed Since");
    const colleague = await memberOf(admin, "Confirm Changed Since");
    await makeAdmin(admin.orgId, colleague);

    // A draft with one product; the yes is asked for; then a second product goes on it.
    expect((await mcpClient(admin.accessToken).callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })).result.isError).toBeFalsy();
    const clear = dataOf<Asked>(await plainApp(admin).callTool("clear_draft", {})).confirmation;
    expect((await mcpClient(admin.accessToken).callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Basmati Rice 5kg", quantity: 2 }] })).result.isError).toBeFalsy();
    const cleared = await plainApp(admin).callTool("clear_draft", { confirmation: clear });
    expect(textOf(cleared)).toContain(SAME_CALL);
    expect(dataOf<{ draft: { lines: unknown[] } }>(await mcpClient(admin.accessToken).callTool("view_draft")).draft.lines).toHaveLength(2);

    // Settings: the yes to "from PKR to USD" is asked for; then another admin changes the settings.
    const SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    expect((await plainApp(admin).callTool("update_company_settings", SETTINGS)).result.isError).toBeFalsy();
    const toUsd = dataOf<Asked>(await plainApp(admin).callTool("update_company_settings", { ...SETTINGS, currency: "USD" })).confirmation;
    expect((await mcpClient(colleague.accessToken).callTool("update_company_settings", { ...SETTINGS, currency: "EUR" })).result.isError).toBeFalsy();
    const changed = await plainApp(admin).callTool("update_company_settings", { ...SETTINGS, currency: "USD", confirmation: toUsd });
    expect(textOf(changed)).toContain(SAME_CALL);
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(admin.accessToken).callTool("get_company_settings")).settings.currency).toBe("EUR");
  });
});

describe("a confirmation holds to what the person was asked about", () => {
  it("is refused to the same person's other app: it belongs to one app, as well as to one person in one company", async () => {
    const admin = await userWithSampleData("Confirm Other App");
    expect((await plainApp(admin).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 })).result.isError).toBeFalsy();
    const change = { currency: "USD", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    const { confirmation } = dataOf<Asked>(await plainApp(admin).callTool("update_company_settings", change));
    const otherApp = await connect(admin.browser);
    const replayed = await plainApp({ ...admin, accessToken: otherApp.accessToken }).callTool("update_company_settings", { ...change, confirmation });
    expect(textOf(replayed)).toContain("That confirmation is not one this server gave you for this call, or it has expired.");
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(admin.accessToken).callTool("get_company_settings")).settings.currency).toBe("PKR");
  });

  it("does not remove a member made an admin after the question: the question named them as a member", async () => {
    const admin = await userWithSampleData("Confirm Role Changed");
    const member = await memberOf(admin, "Confirm Role Changed");
    const email = await emailOf(member);
    const { confirmation } = dataOf<Asked>(await plainApp(admin).callTool("remove_member", { email }));
    await makeAdmin(admin.orgId, member);
    const reply = await plainApp(admin).callTool("remove_member", { email, confirmation });
    expect(textOf(reply)).toContain(SAME_CALL);
    expect(await isMember(admin.orgId, member)).toBe(true);
  });

  it("does not replace a policy document that was replaced again after the question", async () => {
    const admin = await userWithSampleData("Confirm Document Changed");
    expect((await mcpClient(admin.accessToken).callTool("add_policy_document", { document_id: "returns", title: "Returns", text: "1. Returns within a week." })).result.isError).toBeFalsy();
    const mine = { document_id: "returns", title: "Returns", text: "1. No returns at all." };
    const { confirmation } = dataOf<Asked>(await plainApp(admin).callTool("add_policy_document", mine));
    // Somebody replaces it meanwhile, with their own yes.
    expect((await mcpClient(admin.accessToken).callTool("add_policy_document", { document_id: "returns", title: "Returns", text: "1. Returns within a month." })).result.isError).toBeFalsy();
    const reply = await plainApp(admin).callTool("add_policy_document", { ...mine, confirmation });
    expect(textOf(reply)).toContain(SAME_CALL);
    expect(await sql("select content from policy_passages where org_id = $1 and document_id = 'returns'", [admin.orgId])).toEqual([{ content: "Returns within a month." }]);
  });

  it("writes settings only while they are as they were read: a change that lands in between is kept, and the caller is told", async () => {
    const admin = await userWithSampleData("Confirm Settings Meanwhile");
    const settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    expect((await plainApp(admin).callTool("update_company_settings", settings)).result.isError).toBeFalsy();
    // The same values again ask nothing; another admin's change lands just before the write locks the row.
    slipInBefore(/for update/, "update company_settings set currency = 'USD' where org_id = $1", [admin.orgId]);
    const reply = await plainApp(admin).callTool("update_company_settings", settings);
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("Your company's settings were changed meanwhile");
    expect(dataOf<{ settings: { currency: string } }>(await mcpClient(admin.accessToken).callTool("get_company_settings")).settings.currency).toBe("USD");
  });
});

describe("every tool that removes, replaces or publishes asks first", () => {
  it("asks before it changes settings, replaces the playbook or a policy document, clears a draft or imports, and does none of it meanwhile", async () => {
    const admin = await userWithSampleData("Confirm Every Tool");
    const client = mcpClient(admin.accessToken);
    // What is there to replace: settings, a playbook, a policy document and a draft. A first one of each replaces
    // nothing, and asks nothing.
    expect((await plainApp(admin).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 })).result.isError).toBeFalsy();
    expect((await plainApp(admin).callTool("update_company_playbook", { sales_targets: ["The first target"], product_terms: [], sign_off_steps: [], expected_version: 0 })).result.isError).toBeFalsy();
    expect((await client.callTool("add_policy_document", { document_id: "returns", title: "Returns", text: "1. Returns within a week." })).result.isError).toBeFalsy();
    expect((await client.callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })).result.isError).toBeFalsy();
    const today = new Date().toISOString().slice(0, 10);

    const asks: [string, Record<string, unknown>, string][] = [
      ["update_company_settings", { currency: "USD", fiscal_year_start_month: 7, sales_threshold: 50_000 }, "the currency from PKR to USD"],
      ["update_company_playbook", { sales_targets: ["A new target"], product_terms: [], sign_off_steps: [], expected_version: 1 }, "This replaces your company's playbook (version 1)"],
      ["add_policy_document", { document_id: "returns", title: "Returns", text: "1. No returns." }, 'This replaces the policy document "Returns" (returns) and its 1 rule'],
      ["clear_draft", {}, "This deletes your draft order for Lahore Traders"],
      ["bulk_import_orders", { csv: `ordered_on,customer,product,quantity\n${today},Lahore Traders,Cooking Oil 5L,1` }, "This imports the 1 row of the file as new orders"],
      ["invite_member", { email: "newcomer@example.com", role: "admin" }, "This invites newcomer@example.com to"],
    ];
    for (const [tool, args, what] of asks) {
      const first = await plainApp(admin).callTool(tool, args);
      expect(first.result.isError, tool).toBe(true);
      expect(dataOf<Asked>(first).what_happens, tool).toContain(what);
    }
    // None of it happened.
    expect(dataOf<{ settings: { currency: string } }>(await client.callTool("get_company_settings")).settings.currency).toBe("PKR");
    expect(dataOf<{ playbook: { salesTargets: string[] } }>(await client.callTool("get_company_playbook")).playbook.salesTargets).toEqual(["The first target"]);
    expect(await sql("select count(*)::int as n from policy_passages where org_id = $1 and document_id = 'returns'", [admin.orgId])).toEqual([{ n: 1 }]);
    expect(dataOf<{ draft: unknown }>(await client.callTool("view_draft")).draft).not.toBeNull();
    expect(await sql("select count(*)::int as n from imports where org_id = $1", [admin.orgId])).toEqual([{ n: 0 }]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?").bind(admin.orgId).first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("asks nothing when nothing would change, and nothing for a new policy document or for taking one product off a draft", async () => {
    const admin = await userWithSampleData("Confirm Nothing To Ask");
    const client = plainApp(admin);
    for (const [tool, args] of [
      ["update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 }],
      ["add_policy_document", { document_id: "fresh", title: "Fresh", text: "1. A new rule." }],
      ["add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] }],
      ["clear_draft", { product: "Cooking Oil 5L" }],
    ] as const) {
      const reply = await client.callTool(tool, args);
      expect(reply.result.isError, `${tool}: ${textOf(reply)}`).toBeFalsy();
    }
  });

  it("asks before it publishes a report, and the report waits for approval meanwhile", async () => {
    const reports = await introspectWorkflow(env.SALES_REPORTS);
    try {
      const admin = await userWithSampleData("Confirm Publish");
      const started = await mcpClient(admin.accessToken).callTool("start_sales_report", { year: 2026 });
      const reportId = dataOf<{ report: { report_id: string } }>(started).report.report_id;
      const [run] = await reports.get();
      await run?.waitForStepResult({ name: "save the report" });

      const first = await plainApp(admin).callTool("approve_report", { report_id: reportId });
      expect(dataOf<Asked>(first).what_happens).toContain("This publishes the sales report of 2026");
      expect(await sql("select stage from sales_reports where org_id = $1 and report_id = $2::uuid", [admin.orgId, reportId])).toEqual([{ stage: "waiting-approval" }]);
      // With the person's yes, it is published, and the run ends.
      expect((await mcpClient(admin.accessToken).callTool("approve_report", { report_id: reportId })).result.isError).toBeFalsy();
      await run?.waitForStatus("complete");
    } finally {
      await reports.dispose();
    }
  });
});
