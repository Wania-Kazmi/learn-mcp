// The company's events (step 15), across companies.
//
// Alpha is on the shared tables, Bravo is an enterprise company with a
// database of its own. Each records orders for its own customer, whose name
// marks every event it causes, so that one company's event in the other's
// answer, or at the other's webhook, would show.

import { beforeAll, describe, expect, it } from "vitest";
import { runEventQueue, takeEventMessages } from "../../test/event-queue";
import { mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, sql, withoutRowLevelSecurity } from "../../test/sales-db";
import { hookUrl, newSecret, withFakeInternet } from "../../test/webhook-endpoint";
import { ALPHA_OWN, BRAVO_OWN, type User, WRONG_DATABASE, sharedAndDedicated } from "./two-companies";

// The names only one company has. Not the order numbers: those are each company's own count, so Alpha's next
// order can have the same number as one of Bravo's (SO-9002), and that is no leak.
const ALPHA_NAMES = /Only In Alpha Traders|Alpha Secret|alphaonly|Chitral/i;
const BRAVO_NAMES = /Only In Bravo Stores|Bravo Secret|bravoonly|Turbat/i;

type Poll = { events: { eventId: string; data: Record<string, unknown> }[]; cursor: string };

let alpha: User;
let bravo: User;

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());
});

const watcher = (user: User) => mcpClient(user.accessToken, { events: true });
const fromNow = async (user: User) => (await watcher(user).ask<Poll>("events/poll", { name: "order.created", cursor: null })).cursor;
const pollFrom = (user: User, cursor: string) => watcher(user).ask<Poll>("events/poll", { name: "order.created", cursor });

// Dated 30 days back, not today: the screens suite looks for an order of its own number and day in the other
// database, and order numbers are each company's own count, so ours could match one of its by number.
const ORDERED_ON = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function orderOwn(user: User, own: typeof ALPHA_OWN): Promise<string> {
  const reply = await mcpClient(user.accessToken).callTool("create_order", { customer: own.customer, items: [{ product: own.product, quantity: 1 }], ordered_on: ORDERED_ON });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return (reply.result.structuredContent as { order: { order_no: string } }).order.order_no;
}

const subscribe = (user: User, path: string) =>
  watcher(user).send<{ id: string }>("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hookUrl(path), secret: newSecret() } });

describe("one company's events, as the other company sees them", () => {
  it("are never in the other's events/poll, list_recent_events or webhook deliveries", async () => {
    await withFakeInternet(async (internet) => {
      const [alphaCursor, bravoCursor] = [await fromNow(alpha), await fromNow(bravo)];
      expect((await subscribe(alpha, "alpha")).error).toBeUndefined();
      expect((await subscribe(bravo, "bravo")).error).toBeUndefined();
      takeEventMessages();
      const alphaOrder = await orderOwn(alpha, ALPHA_OWN);
      const bravoOrder = await orderOwn(bravo, BRAVO_OWN);
      await runEventQueue();

      const alphaSees = JSON.stringify([await pollFrom(alpha, alphaCursor), (await mcpClient(alpha.accessToken).callTool("list_recent_events", { limit: 50 })).result]);
      const bravoSees = JSON.stringify([await pollFrom(bravo, bravoCursor), (await mcpClient(bravo.accessToken).callTool("list_recent_events", { limit: 50 })).result]);
      // Each sees its own order, so the checks below could have failed.
      expect(alphaSees).toContain(alphaOrder);
      expect(bravoSees).toContain(bravoOrder);
      expect(alphaSees).toMatch(ALPHA_NAMES);
      expect(bravoSees).toMatch(BRAVO_NAMES);
      expect(alphaSees).not.toMatch(BRAVO_NAMES);
      expect(bravoSees).not.toMatch(ALPHA_NAMES);

      const at = (path: string) => JSON.stringify(internet.events().filter((hit) => hit.url.endsWith(path)).map((hit) => hit.json));
      expect(at("/alpha")).toMatch(ALPHA_NAMES);
      expect(at("/alpha")).not.toMatch(BRAVO_NAMES);
      expect(at("/bravo")).toMatch(BRAVO_NAMES);
      expect(at("/bravo")).not.toMatch(ALPHA_NAMES);
    });
  });

  it("is refused for the other company's cursor, in the same words as for a changed cursor", async () => {
    const alphaCursor = await fromNow(alpha);
    const theirs = await watcher(bravo).send("events/poll", { name: "order.created", cursor: alphaCursor });
    const changed = await watcher(bravo).send("events/poll", { name: "order.created", cursor: `${alphaCursor}x` });
    expect(theirs.error).toMatchObject({ code: -32602 });
    expect(theirs.error).toEqual(changed.error);
  });

  it("are separate subscriptions for the same address: their ids differ, and ending one leaves the other", async () => {
    await withFakeInternet(async (internet) => {
      const alphas = await subscribe(alpha, "both");
      const bravos = await subscribe(bravo, "both");
      expect(alphas.result?.id).toMatch(/^sub_[0-9a-f]{16}$/);
      expect(bravos.result?.id).not.toBe(alphas.result?.id);
      expect((await watcher(alpha).send("events/unsubscribe", { name: "order.created", delivery: { url: hookUrl("both") } })).error).toBeUndefined();
      takeEventMessages();
      await orderOwn(alpha, ALPHA_OWN);
      await orderOwn(bravo, BRAVO_OWN);
      await runEventQueue();
      const delivered = internet.events().filter((hit) => hit.url.endsWith("/both"));
      expect(delivered.map((hit) => hit.headers["x-mcp-subscription-id"])).toEqual([bravos.result?.id]);
      expect(JSON.stringify(delivered.map((hit) => hit.json))).not.toMatch(ALPHA_NAMES);
    });
  });
});

describe("the enterprise company's events", () => {
  it("are written to its own database only, and read from there", async () => {
    const order = await orderOwn(bravo, BRAVO_OWN);
    const eventId = `order.created:${order}`;
    expect(await sql("select count(*)::int as n from company_events where org_id = $1 and event_id = $2", [bravo.orgId, eventId], DEDICATED)).toEqual([{ n: 1 }]);
    expect(await sql("select count(*)::int as n from company_events where event_id = $1", [eventId])).toEqual([{ n: 0 }]);
  });

  it("are not taken from a stale copy in the shared database, and Alpha never reads that copy, even with row-level security out of the way", async () => {
    // A row of Bravo's in the shared database, where Bravo does not live.
    const [head] = await sql(
      "insert into company_event_heads (org_id, last_position) values ($1, 1000) on conflict (org_id) do update set last_position = company_event_heads.last_position + 1000 returning last_position::float8 as position",
      [bravo.orgId],
    );
    await sql("insert into company_events (org_id, position, event_id, name, data) values ($1, $2, $3, 'order.created', $4::jsonb)", [
      bravo.orgId,
      head?.position,
      `order.created:SO-STALE-${crypto.randomUUID().slice(0, 8)}`,
      JSON.stringify({ order_no: "SO-STALE", ordered_on: "2026-11-01", customer: "A stale shared copy (bravo)", total: 1 }),
    ]);
    const recent = (user: User) => mcpClient(user.accessToken).callTool("list_recent_events", { limit: 50 });
    expect(JSON.stringify((await recent(bravo)).result)).not.toMatch(WRONG_DATABASE);
    await withoutRowLevelSecurity(async () => {
      expect(JSON.stringify((await recent(alpha)).result)).not.toMatch(WRONG_DATABASE);
      expect(JSON.stringify(await pollFrom(alpha, await fromNow(alpha)))).not.toMatch(BRAVO_NAMES);
    });
  });
});
