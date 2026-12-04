// Low-stock alerts, across companies: can a company ever see, hear of, or be
// mailed about, another company's alerts?
//
// Alpha and Bravo hold the same sample, so their alerts have the SAME
// numbers: both have an alert 64, on a product with the same code. Bravo's
// names end in "(bravo)" and its quantities are a thousand times Alpha's, so
// one alert of Bravo's in an answer of Alpha's shows at once.
//
// Four routes are tried: the tool, the event, the email, and the one
// statement that writes what became of an email.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { emails, emailsSettled, giveAddress, resetEmails } from "../../test/emails";
import { type RpcReply, dataOf, mcpClient, textOf } from "../../test/mcp";
import { DISTRIBUTOR } from "../../test/sample";
import { sql } from "../../test/sales-db";
import { ALPHA_ONLY, BRAVO_ONLY, BRAVO_TIMES, type User, alphaAndBravo } from "./two-companies";

type Listed = { alerts: { alert: number; sku: string; name: string; on_hand: number; reorder_level: number; email: string }[] };
type Poll = { events: { eventId: string; data: Record<string, unknown> }[]; cursor: string };

let alpha: User;
let bravo: User;

const list = async (who: User) => mcpClient(who.accessToken).callTool("list_stock_alerts", { days: 90, limit: 50 });
const poll = (who: User, cursor: string | null): Promise<RpcReply<Poll>> => mcpClient(who.accessToken).send<Poll>("events/poll", { name: "stock.low", cursor });
const alertsOf = (who: User) => sql("select alert_no, movement_id, on_hand, reorder_level, email, email_to from stock_alerts where org_id = $1 order by alert_no", [who.orgId]);
/** Records goods out, and returns the low-stock alerts the movement caused. */
async function goodsOut(who: User, sku: string, units: number) {
  const reply = await mcpClient(who.accessToken).callTool("record_stock_movement", { kind: "goods_out", lines: [{ product: sku, units }] });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  const { movement } = dataOf<{ movement: { movement: number; alerts: { email: string; products: { alert: number; name: string; on_hand: number }[] } | null } }>(reply);
  return movement;
}
const turnEmailsOn = async (who: User) => {
  const reply = await mcpClient(who.accessToken).callTool("update_company_settings", { currency: "PKR", approval_threshold: 100_000, low_stock_email: true });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
};

beforeAll(async () => {
  ({ alpha, bravo } = await alphaAndBravo());
  await giveAddress(alpha.userId, "manager@alpha.internal");
  await giveAddress(bravo.userId, "manager@bravo.internal");
});

beforeEach(() => {
  resetEmails();
});

describe("the tool", () => {
  it("lists each company its own alerts, under the same numbers, and nothing of the other's", async () => {
    const [ofAlpha, ofBravo] = [await list(alpha), await list(bravo)];
    const [alphas, bravos] = [dataOf<Listed>(ofAlpha).alerts, dataOf<Listed>(ofBravo).alerts];

    // The same numbers and codes in both, so every check below could have failed.
    expect(alphas.length).toBeGreaterThan(2);
    expect(bravos.map((alert) => [alert.alert, alert.sku])).toEqual(alphas.map((alert) => [alert.alert, alert.sku]));
    expect(alphas[0]).toMatchObject({ alert: DISTRIBUTOR.lastAlert.alert, name: "Biryani Masala x12", on_hand: 27, reorder_level: 30 });
    expect(bravos[0]).toMatchObject({ alert: DISTRIBUTOR.lastAlert.alert, name: "Biryani Masala x12 (bravo)", on_hand: 27 * BRAVO_TIMES, reorder_level: 30 * BRAVO_TIMES });

    expect(JSON.stringify(ofAlpha.result)).not.toMatch(BRAVO_ONLY);
    expect(JSON.stringify(ofBravo.result)).not.toMatch(ALPHA_ONLY);
    for (const alert of bravos) expect(alert.name).toMatch(/\(bravo\)$/);
  });

  it("records a stock change's alert in the company whose stock changed, under that company's own next number", async () => {
    const [alphaBefore, bravoBefore] = [await alertsOf(alpha), await alertsOf(bravo)];

    // Green tea in Alpha: 39 on hand, level 30.
    const ofAlpha = await goodsOut(alpha, "TEA-GRN-100", 10);
    expect(ofAlpha.alerts?.products).toEqual([expect.objectContaining({ alert: alphaBefore.length + 1, name: "Green Tea 100 Bags", on_hand: 29 })]);
    expect(await alertsOf(bravo)).toEqual(bravoBefore);

    // The same product in Bravo, a thousand times as much: its own alert, with the same number.
    const ofBravo = await goodsOut(bravo, "TEA-GRN-100", 10 * BRAVO_TIMES);
    expect(ofBravo.alerts?.products).toEqual([expect.objectContaining({ alert: bravoBefore.length + 1, name: "Green Tea 100 Bags (bravo)", on_hand: 29 * BRAVO_TIMES })]);
    expect(await alertsOf(alpha)).toHaveLength(alphaBefore.length + 1);
    expect(dataOf<Listed>(await list(alpha)).alerts[0]).toMatchObject({ alert: alphaBefore.length + 1, on_hand: 29 });
  });
});

describe("the event", () => {
  it("gives each company its own events only, and refuses a cursor of the other company", async () => {
    const [alphaStart, bravoStart] = [(await poll(alpha, null)).result?.cursor ?? "", (await poll(bravo, null)).result?.cursor ?? ""];

    // Mango juice: 28 on hand in Alpha, level 25, and a thousand times that in Bravo.
    await goodsOut(alpha, "JUICE-MNG-12", 3);
    await goodsOut(bravo, "JUICE-MNG-12", 3 * BRAVO_TIMES);

    const ofAlpha = await poll(alpha, alphaStart);
    expect(ofAlpha.result?.events.map((event) => event.data)).toEqual([expect.objectContaining({ sku: "JUICE-MNG-12", name: "Mango Juice 1L x12", on_hand: 25 })]);
    expect(JSON.stringify(ofAlpha)).not.toMatch(BRAVO_ONLY);
    const ofBravo = await poll(bravo, bravoStart);
    expect(ofBravo.result?.events.map((event) => event.data)).toEqual([expect.objectContaining({ sku: "JUICE-MNG-12", name: "Mango Juice 1L x12 (bravo)", on_hand: 25 * BRAVO_TIMES })]);
    expect(JSON.stringify(ofBravo)).not.toMatch(ALPHA_ONLY);

    // Both cursors stand for the same position. Each is sealed for its own company and person.
    for (const [who, cursor] of [[alpha, bravoStart], [bravo, alphaStart]] as const) {
      const reply = await poll(who, cursor);
      expect(reply.result).toBeUndefined();
      expect(reply.error).toMatchObject({ code: -32602 });
    }
  });
});

describe("the email", () => {
  it("goes to the managers of the company whose stock changed, and holds nothing of the other's", async () => {
    // Only Alpha turns its emails on. Bravo's change records an alert, and mails nobody.
    await turnEmailsOn(alpha);
    // Turmeric: 76 on hand, level 40.
    expect((await goodsOut(bravo, "TURM-400", 36 * BRAVO_TIMES)).alerts?.email).toBe("off");
    await emailsSettled(bravo.orgId);
    expect(emails.sent).toEqual([]);

    expect((await goodsOut(alpha, "TURM-400", 36)).alerts?.email).toBe("due");
    await emailsSettled(alpha.orgId);
    expect(emails.sent.map((email) => email.to)).toEqual(["manager@alpha.internal"]);
    expect(emails.sent[0]?.text).toContain("- Turmeric Powder 400g (TURM-400): 40 pack on hand, reorder level 40");
    expect(JSON.stringify(emails.sent)).not.toMatch(BRAVO_ONLY);

    // Now Bravo too. Its email goes to its own manager, about its own product.
    resetEmails();
    await turnEmailsOn(bravo);
    // Ghee: 124,000 on hand in Bravo, level 40,000.
    await goodsOut(bravo, "GHEE-2-5", 90 * BRAVO_TIMES);
    await emailsSettled(bravo.orgId);
    expect(emails.sent.map((email) => email.to)).toEqual(["manager@bravo.internal"]);
    expect(emails.sent[0]?.text).toContain("- Banaspati Ghee 2.5kg (bravo) (GHEE-2-5): 34,000 tin on hand, reorder level 40,000");
    expect(JSON.stringify(emails.sent)).not.toMatch(ALPHA_ONLY);
    expect(emails.sent[0]?.text).not.toContain("manager@alpha.internal");
  });

  it("writes what became of it on its own company's alerts only, also when the other company has a movement with the same number", async () => {
    // Alpha's next stock movement will have this number.
    const next = Number((await sql("select max(movement_id)::int + 1 as n from stock_movements where org_id = $1", [alpha.orgId]))[0]?.n);
    // Bravo gets a movement with that very number, written by the owner of the database, whose alert still waits for its email.
    const bravoAlert = (await alertsOf(bravo)).length + 1;
    await sql("insert into stock_movements (org_id, movement_id, kind, moved_on, created_by) values ($1, $2, 'goods_out', current_date, 'the-test')", [bravo.orgId, next]);
    await sql("insert into stock_movement_lines (org_id, movement_id, product_id, quantity) values ($1, $2, 1, -1)", [bravo.orgId, next]);
    await sql("insert into stock_alerts (org_id, alert_no, movement_id, product_id, on_hand, reorder_level, email) values ($1, $2, $3, 1, 1, 120000, 'due')", [bravo.orgId, bravoAlert, next]);

    // Dish soap in Alpha: 62 on hand, level 40.
    const movement = await goodsOut(alpha, "SOAP-DISH-1", 30);
    expect(movement.movement).toBe(next);
    await emailsSettled(alpha.orgId);

    expect((await alertsOf(alpha)).at(-1)).toMatchObject({ movement_id: next, email: "sent", email_to: 1 });
    // Bravo's alert on its movement of the same number is as it was.
    expect((await alertsOf(bravo)).at(-1)).toMatchObject({ alert_no: bravoAlert, movement_id: next, email: "due", email_to: null });
    expect(emails.sent.map((email) => email.to)).toEqual(["manager@alpha.internal"]);
  });
});
