// The low-stock email on a server that has no sender address yet.
//
// A server sends no email until a sending domain is onboarded and its address
// is set (ALERT_EMAIL_FROM in wrangler.jsonc). Until then a company can still
// turn its emails on, and its alerts are still recorded. What must not happen
// is that anybody is told "the managers are being emailed" by a server that
// cannot send. So every place that speaks of the emails says so: the question
// before they are turned on, the settings, the answer to a stock change, and
// the list of alerts.
//
// In this file the server has no sender address: test/setup.ts makes the one
// function that reads it answer "none" while emails.noSender is set.
// Everything else is the real code.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EMAIL_NOT_SET_UP } from "../src/alert-email";
import { NO_SENDER_YET } from "../src/alert-sender";
import { type User, memberOf, userWithSampleData } from "./companies";
import { emails, emailsSettled, giveAddress, resetEmails } from "./emails";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";

const SETTINGS = { currency: "PKR", approval_threshold: 100_000 };
let owner: User;
let staff: Awaited<ReturnType<typeof memberOf>>;

beforeAll(async () => {
  owner = await userWithSampleData("No Sender Owner");
  staff = await memberOf(owner, "No Sender Owner");
  // The manager's address is one that could be mailed: it is the server that cannot send.
  await giveAddress(owner.userId, "owner@no-sender.internal");
});

beforeEach(() => {
  resetEmails();
  emails.noSender = true;
});

afterAll(() => {
  resetEmails();
});

describe("a server with no sender address", () => {
  it("says so in the question before the emails are turned on, and in the settings afterwards", async () => {
    const asked = await mcpClient(owner.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(asked.result.resultType).toBe("input_required");
    expect(asked.result.inputRequests?.confirm?.params.message).toContain(`owner@no-sender.internal, and whoever is a manager when it happens. Not yet, though: ${NO_SENDER_YET}.`);

    const reply = await mcpClient(owner.accessToken).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    // The company's switch is on: it is the company's own choice, and holds once the server can send.
    expect(dataOf<{ settings: { lowStockEmail: boolean } }>(reply).settings.lowStockEmail).toBe(true);
    expect(textOf(reply)).toContain(`- Low-stock emails: on, but ${NO_SENDER_YET}`);
    expect(textOf(await mcpClient(staff.accessToken).callTool("get_company_settings"))).toContain(`- Low-stock emails: on, but ${NO_SENDER_YET}`);
  });

  it("records the alert with the stock change, sends nothing, and never says that anybody is being emailed", async () => {
    // Green tea: 39 on hand, level 30.
    const reply = await mcpClient(staff.accessToken).callTool("record_stock_movement", { kind: "goods_out", lines: [{ product: "TEA-GRN-100", units: 10 }] });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(textOf(reply)).toContain(`A low-stock alert was recorded`);
    expect(textOf(reply)).toContain(`No email was sent: the company's low-stock emails are on, but ${NO_SENDER_YET}.`);
    expect(textOf(reply)).not.toContain("being emailed");

    await emailsSettled(owner.orgId);
    expect(emails.sent).toEqual([]);
    const [alert] = await sql("select email, email_to, email_note from stock_alerts where org_id = $1 order by alert_no desc limit 1", [owner.orgId]);
    expect(alert).toEqual({ email: "failed", email_to: null, email_note: EMAIL_NOT_SET_UP });

    const listed = textOf(await mcpClient(staff.accessToken).callTool("list_stock_alerts"));
    expect(listed).toContain(`Email: the email to the managers could not be sent (${EMAIL_NOT_SET_UP}).`);
    expect(listed).toContain(`Low-stock emails to your company's managers are on, but ${NO_SENDER_YET}.`);
  });
});
