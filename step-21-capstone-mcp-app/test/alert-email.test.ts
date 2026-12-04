// The low-stock email (see src/alert-email.ts): when one is sent, to whom,
// what it says, and what is written down about how it went.
//
// Nothing is sent in the tests: test/setup.ts puts test/emails.ts in the
// place of the one file that touches the email binding, and every message
// the server would have sent is kept there. Everything else is the real
// code: who the managers are is read from the sign-in database, and what
// became of the email is read from the alerts table.
//
// The server sends an email AFTER the tool has answered. So each test that
// expects one waits for it (emailsSettled), and then looks.

import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ADDRESSES_NOT_VERIFIED, EMAIL_NOT_SET_UP, NOT_SENT, NO_ADDRESS_TO_MAIL, SENDER_NOT_READY, SERVICE_LIMIT_REACHED, alertEmail, canBeMailed, escapeHtml, wordsFor } from "../src/alert-email";
import { senderOf } from "../src/alert-sender";
import { MOST_MAILED_CHANGES_A_DAY } from "../src/alerts";
import { recordedMovementSchema } from "../src/widget-contract";
import { type User, memberOf } from "./companies";
import { newUser } from "./connect";
import { emails, emailsSettled, giveAddress, resetEmails } from "./emails";
import { dataOf, mcpClient, textOf } from "./mcp";
import { seedCompany, sql } from "./sales-db";

const OWNER = "owner@grocery.internal";
const SECOND = "second@grocery.internal";
const STAFF = "staff@grocery.internal";
const SETTINGS = { currency: "PKR", approval_threshold: 100_000 };

let owner: User;
/** A second manager of the same company. */
let second: Awaited<ReturnType<typeof memberOf>>;
let staff: Awaited<ReturnType<typeof memberOf>>;

const setRole = (userId: string, role: "admin" | "member") => env.DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, userId, owner.orgId).run();
const lastAlerts = (howMany = 1) => sql("select alert_no, email, email_to, email_note, (emailed_at is not null)::int as emailed from stock_alerts where org_id = $1 order by alert_no desc limit $2", [owner.orgId, howMany]);
const onHand = async (sku: string) => Number((await sql("select coalesce(sum(l.quantity), 0)::int as n from stock_movement_lines l join products p on p.org_id = l.org_id and p.product_id = l.product_id where l.org_id = $1 and p.sku = $2", [owner.orgId, sku]))[0]?.n);

/** Records goods out as one of the staff, and returns the reply with the movement it wrote. */
async function goodsOut(sku: string, units: number) {
  const reply = await mcpClient(staff.accessToken).callTool("record_stock_movement", { kind: "goods_out", lines: [{ product: sku, units }] });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  const { movement } = recordedMovementSchema.parse(reply.result.structuredContent);
  if (movement === null) throw new Error("No movement was recorded.");
  return { reply, movement };
}

beforeAll(async () => {
  owner = await newUser("Email Owner");
  second = await memberOf(owner, "Email Owner");
  staff = await memberOf(owner, "Email Owner");
  await setRole(second.userId, "admin");
  await seedCompany(owner.orgId, { manager: owner.userId, staff: staff.userId });
  await giveAddress(owner.userId, OWNER);
  await giveAddress(second.userId, SECOND);
  await giveAddress(staff.userId, STAFF);
});

beforeEach(() => {
  resetEmails();
});

describe("the company's switch", () => {
  it("is off until a manager turns it on: an alert is recorded, and nobody is mailed", async () => {
    // Green tea: 39 on hand, level 30.
    const { reply, movement } = await goodsOut("TEA-GRN-100", 10);
    expect(movement.alerts?.email).toBe("off");
    expect(textOf(reply)).toContain("No email was sent: the company's low-stock emails are off, and a manager can turn them on with update_company_settings.");
    expect(emails.sent).toEqual([]);
    expect(await lastAlerts()).toEqual([{ alert_no: movement.alerts?.products[0]?.alert, email: "off", email_to: null, email_note: null, emailed: 0 }]);

    const settings = await mcpClient(staff.accessToken).callTool("get_company_settings");
    expect(dataOf<{ settings: { lowStockEmail: boolean } }>(settings).settings.lowStockEmail).toBe(false);
    expect(textOf(settings)).toContain("- Low-stock emails: off (nobody is emailed when a product falls to its reorder level)");
  });

  it("cannot be turned on by one of the staff", async () => {
    const reply = await mcpClient(staff.accessToken).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("only a manager of your company can change its settings");
    expect((await sql("select low_stock_email::int as wanted from company_settings where org_id = $1", [owner.orgId]))[0]?.wanted).toBe(0);
  });

  it("asks the manager first, naming every address that would be mailed, and then turns it on", async () => {
    // In a chat app that shows a form.
    const form = await mcpClient(owner.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(form.result.resultType).toBe("input_required");
    expect(form.result.inputRequests?.confirm?.params.message).toBe(
      `This changes your company's settings, for everybody in it: low-stock emails to the company's managers from off to on. From then on, a purchase order worth 100,000 or more waits for a manager's approval; one worth less is approved at once, without anybody being asked. With low-stock emails on, the server emails the company's managers each time a stock change takes a product to its reorder level or below: ${OWNER}, ${SECOND}, and whoever is a manager when it happens. To go ahead, type the word change: change`,
    );
    // And in one that cannot: the same question, as words, and never the staff's address.
    const plain = await mcpClient(owner.accessToken, { confirm: "ask" }).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(plain.result.isError).toBe(true);
    expect(textOf(plain)).toContain(`${OWNER}, ${SECOND}`);
    expect(textOf(plain)).not.toContain(STAFF);
    // Asking changes nothing.
    expect((await sql("select low_stock_email::int as wanted from company_settings where org_id = $1", [owner.orgId]))[0]?.wanted).toBe(0);

    // The test client says yes for the manager.
    const reply = await mcpClient(owner.accessToken).callTool("update_company_settings", { ...SETTINGS, low_stock_email: true });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<{ settings: { lowStockEmail: boolean } }>(reply).settings.lowStockEmail).toBe(true);
    expect(textOf(reply)).toContain("- Low-stock emails: on (when a product falls to its reorder level, the company's managers are emailed)");
  });

  it("stays as it is when a change of the other settings leaves it out", async () => {
    // The same currency and limit, and no word about emails: nothing changes, so nobody is asked.
    const reply = await mcpClient(owner.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", SETTINGS);
    expect(reply.result.resultType).not.toBe("input_required");
    expect(dataOf<{ settings: { lowStockEmail: boolean } }>(reply).settings.lowStockEmail).toBe(true);
  });
});

describe("with the emails on", () => {
  it("mails each manager, on their own, after the change is saved, and writes down that it went", async () => {
    const lines: string[] = [];
    const logged = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    let movement: Awaited<ReturnType<typeof goodsOut>>["movement"];
    let reply: Awaited<ReturnType<typeof goodsOut>>["reply"];
    try {
      // Mango juice: 28 on hand, level 25.
      ({ reply, movement } = await goodsOut("JUICE-MNG-12", 3));
      await emailsSettled(owner.orgId);
    } finally {
      logged.mockRestore();
    }

    expect(movement.alerts?.email).toBe("due");
    expect(textOf(reply)).toContain("The company's managers are being emailed.");

    // One message each, to the two managers and never to the staff, from the server's own address.
    expect(emails.sent.map((email) => email.to).sort()).toEqual([OWNER, SECOND]);
    for (const email of emails.sent) {
      expect(email.from).toEqual({ email: "alerts@stockroom.internal", name: "Stockroom Inventory" });
      expect(email.subject).toBe("Low stock: Mango Juice 1L x12 (JUICE-MNG-12)");
      expect(email.text).toBe(
        [
          `A product of Email Owner's company fell to its reorder level or below, when A Colleague recorded goods out (stock movement #${movement.movement}, dated ${movement.moved_on}):`,
          "",
          "- Mango Juice 1L x12 (JUICE-MNG-12): 25 carton on hand, reorder level 25",
          "",
          'To see what to order and from whom, ask your assistant: "Show me what to reorder."',
          "",
          "You get this email because you are a manager of Email Owner's company in Stockroom Inventory, and a manager turned low-stock emails on. To stop them, ask your assistant to turn low-stock emails off. Replies to this address are not read.",
        ].join("\n"),
      );
      expect(email.html).toContain("<li>Mango Juice 1L x12 (JUICE-MNG-12): 25 carton on hand, reorder level 25</li>");
      // Nothing of what the product costs or who sells it.
      expect(`${email.text}${email.html}`).not.toMatch(/2,?040|Margalla/);
    }

    expect(await lastAlerts()).toEqual([{ alert_no: movement.alerts?.products[0]?.alert, email: "sent", email_to: 2, email_note: null, emailed: 1 }]);
    const listed = await mcpClient(staff.accessToken).callTool("list_stock_alerts");
    expect(textOf(listed)).toContain("Email: emailed to 2 managers.");
    expect(textOf(listed)).toContain("Low-stock emails to your company's managers are on.");

    // One log line for the email: how it went and to how many, and no address or name of anybody.
    const line = lines.map((text) => JSON.parse(text) as Record<string, unknown>).filter((one) => one.event === "alert_email");
    expect(line).toEqual([expect.objectContaining({ tenant: `org:${owner.orgId}`, user: staff.userId, movement: movement.movement, alerts: 1, outcome: "sent", to: 2, refused: 0, noted: true })]);
    expect(JSON.stringify(line)).not.toMatch(/@|Colleague|Email Owner/);
  });

  it("sends one email for one stock change, however many products it makes low", async () => {
    // Dish soap: 62 on hand, level 40. Black tea: 79, level 45.
    const reply = await mcpClient(staff.accessToken).callTool("record_stock_count", { lines: [{ product: "SOAP-DISH-1", counted: 10 }, { product: "TEA-BLK-950", counted: 45 }] });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    await emailsSettled(owner.orgId);

    expect(emails.sent.map((email) => email.to).sort()).toEqual([OWNER, SECOND]);
    expect(emails.sent[0]?.subject).toBe("Low stock: 2 products at or below their reorder level");
    expect(emails.sent[0]?.text).toContain("2 products of Email Owner's company fell to their reorder level or below, when A Colleague recorded a count");
    expect(emails.sent[0]?.text).toContain("- Dish Soap 1L (SOAP-DISH-1): 10 bottle on hand, reorder level 40\n- Black Tea 950g (TEA-BLK-950): 45 pack on hand, reorder level 45");
    expect((await lastAlerts(2)).map((alert) => [alert.email, alert.email_to])).toEqual([["sent", 2], ["sent", 2]]);
  });

  it("sends none for a change that makes nothing low, or for a product that was low already", async () => {
    await goodsOut("SUGAR-5", 1);
    expect((await goodsOut("JUICE-MNG-12", 1)).movement.alerts).toBeNull();
    await emailsSettled(owner.orgId);
    expect(emails.sent).toEqual([]);
  });

  it("mails the managers of that moment: not one who was made staff, and not one who was removed", async () => {
    // The second manager is made one of the staff. Turmeric: 76 on hand, level 40.
    await setRole(second.userId, "member");
    await goodsOut("TURM-400", 36);
    await emailsSettled(owner.orgId);
    expect(emails.sent.map((email) => email.to)).toEqual([OWNER]);
    expect((await lastAlerts())[0]).toMatchObject({ email: "sent", email_to: 1 });

    // A manager again, and then removed from the company. Detergent: 78 on hand, level 30.
    resetEmails();
    await setRole(second.userId, "admin");
    await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(second.userId, owner.orgId).run();
    await goodsOut("DET-3", 48);
    await emailsSettled(owner.orgId);
    expect(emails.sent.map((email) => email.to)).toEqual([OWNER]);
  });

  it("leaves out an address that can never get mail, and says so when no manager has another", async () => {
    await giveAddress(owner.userId, "owner@example.com");
    try {
      // Ghee: 124 on hand, level 40.
      const { reply } = await goodsOut("GHEE-2-5", 90);
      await emailsSettled(owner.orgId);

      // The stock change is saved and answered as ever.
      expect(textOf(reply)).toContain("Recorded goods out as stock movement");
      expect(emails.sent).toEqual([]);
      expect((await lastAlerts())[0]).toMatchObject({ email: "failed", email_to: null, email_note: NO_ADDRESS_TO_MAIL, emailed: 1 });
      expect(textOf(await mcpClient(owner.accessToken).callTool("list_stock_alerts"))).toContain(`Email: the email to the managers could not be sent (${NO_ADDRESS_TO_MAIL}).`);
    } finally {
      await giveAddress(owner.userId, OWNER);
    }
  });

  it("keeps the stock change when the email service refuses, and writes the reason on the alert in its own words", async () => {
    emails.refuseWith = "E_RECIPIENT_PLAN_RESTRICTED";
    // Cooking oil: 100 on hand, level 60.
    const { reply, movement } = await goodsOut("OIL-5L", 45);
    await emailsSettled(owner.orgId);

    expect(reply.result.isError).toBeFalsy();
    expect(await onHand("OIL-5L")).toBe(55);
    expect(emails.sent).toEqual([]);
    expect(await lastAlerts()).toEqual([{ alert_no: movement.alerts?.products[0]?.alert, email: "failed", email_to: null, email_note: ADDRESSES_NOT_VERIFIED, emailed: 1 }]);
    // The reason names no address, and nothing the service said.
    expect(ADDRESSES_NOT_VERIFIED).not.toMatch(/@|E_/);
  });

  it("stops at the company's emails for one day, and still records the alert", async () => {
    // As if twenty of the company's stock changes had been mailed in the last hours.
    await sql(
      `update stock_alerts set email = 'sent', email_to = 1, email_note = null, emailed_at = now(), happened_at = now()
       where org_id = $1 and movement_id in (select movement_id from stock_alerts where org_id = $1 group by movement_id order by movement_id desc limit $2)`,
      [owner.orgId, MOST_MAILED_CHANGES_A_DAY],
    );

    // Rice: 224 on hand, level 120.
    const { reply, movement } = await goodsOut("RICE-BAS-5", 110);
    await emailsSettled(owner.orgId);
    expect(movement.alerts?.email).toBe("limit");
    expect(textOf(reply)).toContain("No email was sent: the company has had its low-stock emails for one day.");
    expect(emails.sent).toEqual([]);
    expect((await lastAlerts())[0]).toMatchObject({ email: "limit", email_to: null, email_note: null, emailed: 0 });
    expect(textOf(await mcpClient(staff.accessToken).callTool("list_stock_alerts"))).toContain("Email: no email, the company had had its emails for one day.");
  });

  it("stops when a manager turns the emails off again", async () => {
    const off = await mcpClient(owner.accessToken).callTool("update_company_settings", { ...SETTINGS, low_stock_email: false });
    expect(dataOf<{ settings: { lowStockEmail: boolean } }>(off).settings.lowStockEmail).toBe(false);

    // Flour: 144 on hand, level 80.
    const { movement } = await goodsOut("FLOUR-10", 70);
    expect(movement.alerts?.email).toBe("off");
    expect(emails.sent).toEqual([]);
  });
});

describe("what an email says", () => {
  const about = (name: string, company = "Zohan's Grocery") =>
    alertEmail({ company, recordedBy: "Bilal", movement: { movement: 7, kind: "count", moved_on: "2026-12-04" }, alerts: { email: "due", happened_at: "2026-12-04T10:00:00.000Z", products: [{ alert: 1, sku: "TEA-1", name, unit: "box", on_hand: 2, reorder_level: 5 }] } });

  it("writes a name that holds markup as the text it is", () => {
    const email = about('<img src=x onerror="alert(1)"> & <b>Tea</b>');
    expect(email.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &lt;b&gt;Tea&lt;/b&gt; (TEA-1)");
    expect(email.html).not.toMatch(/<img|<b>|onerror="/);
    // The plain text part shows it as typed.
    expect(email.text).toContain('- <img src=x onerror="alert(1)"> & <b>Tea</b> (TEA-1): 2 box on hand, reorder level 5');
    expect(escapeHtml(`<a href='x'>&"`)).toBe("&lt;a href=&#39;x&#39;&gt;&amp;&quot;");
  });

  it("keeps the subject on one line, whatever a name holds", () => {
    const email = about("Green\r\nBcc: somebody@else.example\ttea", "A\nCompany");
    expect(email.subject).toBe("Low stock: Green Bcc: somebody@else.example tea (TEA-1)");
    expect(email.subject).not.toMatch(/[\r\n\t]/);
    expect(email.text.split("\n")[0]).toContain("A product of A Company fell to its reorder level or below, when Bilal recorded a count (stock movement #7, dated 2026-12-04):");
  });
});

describe("the small rules of sending", () => {
  it("never mails an address kept for tests and examples", () => {
    for (const address of ["a@example.com", "a@mail.example.org", "a@EXAMPLE.NET", "a@shop.test", "a@shop.invalid", "a@host.localhost", "a@shop.example"]) expect(canBeMailed(address), address).toBe(false);
    for (const address of ["a@grocery.internal", "zohan@gmail.com", "a@examples.com", "a@contest.pk"]) expect(canBeMailed(address), address).toBe(true);
  });

  it("has a sender only when the server was given one address", () => {
    expect(senderOf("alerts@stockroom.internal")).toBe("alerts@stockroom.internal");
    for (const configured of ["", undefined, null, "alerts", "alerts@", "a@b", "Alerts <alerts@shop.pk>", "a@shop.pk, b@shop.pk", "a b@shop.pk"]) expect(senderOf(configured), String(configured)).toBeNull();
  });

  it("turns each error of the email service into words of its own", () => {
    expect(wordsFor("E_RECIPIENT_PLAN_RESTRICTED")).toBe(ADDRESSES_NOT_VERIFIED);
    expect(wordsFor("E_RECIPIENT_NOT_ALLOWED")).toBe(ADDRESSES_NOT_VERIFIED);
    expect(wordsFor("E_SENDER_DOMAIN_NOT_AVAILABLE")).toBe(SENDER_NOT_READY);
    expect(wordsFor("E_EMAIL_SENDING_NOT_READY")).toBe(SENDER_NOT_READY);
    expect(wordsFor("E_DAILY_LIMIT_EXCEEDED")).toBe(SERVICE_LIMIT_REACHED);
    expect(wordsFor("E_INTERNAL_SERVER_ERROR")).toBe(NOT_SENT);
    expect(wordsFor(undefined)).toBe(NOT_SENT);
    // Each is short enough for the alert's note, and none could be taken for an address.
    for (const words of [ADDRESSES_NOT_VERIFIED, SENDER_NOT_READY, SERVICE_LIMIT_REACHED, NOT_SENT, NO_ADDRESS_TO_MAIL, EMAIL_NOT_SET_UP]) {
      expect(words.length).toBeLessThanOrEqual(200);
      expect(words).not.toContain("@");
    }
  });
});
