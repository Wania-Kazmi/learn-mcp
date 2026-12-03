// The company's events (step 15): the Events extension's methods, the event
// log, the list_recent_events tool, and webhook delivery.
//
// The webhooks' side of the internet is a stand-in (test/webhook-endpoint.ts):
// DNS answers and a receiver that sends a verification's challenge back and
// takes every event. Nothing goes on a real queue: a test runs the queue's
// consumer itself (test/event-queue.ts), so it decides when events are handed
// out and POSTed.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS_A_FAN_OUT, PEOPLE_A_MESSAGE, webhookIdOf } from "../src/event-queue";
import { EVENTS_EXTENSION, KEEP_DAYS, MOST_EVENTS_A_POLL, MOST_REPLAYED } from "../src/events";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";
import { CHALLENGES_A_HOUR, MOST_WEBHOOKS } from "../src/webhook-book";
import { type User, memberOf, userWithSampleData } from "./companies";
import { deliverDeadEvents, deliverEvents, eventQueueTrouble, runEventQueue, takeEventMessages } from "./event-queue";
import { deliver, takeQueued } from "./import-queue";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql } from "./sales-db";
import { HOOK_HOST, hookUrl, newSecret, signedWith, withFakeInternet } from "./webhook-endpoint";

type Caller = { accessToken: string; orgId: string; userId: string };
type Occurrence = { eventId: string; name: string; timestamp: string; data: Record<string, unknown>; cursor?: string };
type Poll = { events: Occurrence[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number };
type Subscribed = { id: string; refreshBefore: string; cursor: string; truncated: boolean; deliveryStatus?: { active: boolean; lastDeliveryAt: string | null; lastError: string | null; failedSince?: string } };
type Recorded = { order_no: string; ordered_on: string; total: number };

const watcher = (user: Caller) => mcpClient(user.accessToken, { events: true });
const poll = (user: Caller, params: Record<string, unknown>) => watcher(user).ask<Poll>("events/poll", params);
const fromNow = async (user: Caller, name = "order.created", args?: Record<string, unknown>) =>
  (await poll(user, { name, cursor: null, ...(args ? { arguments: args } : {}) })).cursor;

async function order(user: Caller, quantity = 1, customer = "Lahore Traders", orderedOn?: string): Promise<Recorded> {
  const reply = await mcpClient(user.accessToken).callTool("create_order", { customer, items: [{ product: "Cooking Oil 5L", quantity }], ...(orderedOn ? { ordered_on: orderedOn } : {}) });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
  return dataOf<{ order: Recorded }>(reply).order;
}

const settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
const setTarget = async (admin: Caller, target: number | null) => {
  const reply = await mcpClient(admin.accessToken).callTool("update_company_settings", { ...settings, monthly_sales_target: target });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
};
const monthOf = (day: string) => day.slice(0, 7);
/** The 15th of last month: a day in the middle of a month, and always in the past. */
function midLastMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString().slice(0, 10);
}
async function monthTotal(orgId: string, month: string): Promise<number> {
  const [row] = await sql(
    "select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as total from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id where o.org_id = $1 and o.ordered_on >= $2::date and o.ordered_on < ($2::date + interval '1 month')",
    [orgId, `${month}-01`],
  );
  return Number(row?.total ?? 0);
}

const subscribe = (user: Caller, params: { name?: string; url?: string; secret?: string; args?: Record<string, unknown>; cursor?: string | null; ttlMs?: number | null; maxAgeMs?: number; mode?: string }) =>
  watcher(user).send<Subscribed>("events/subscribe", {
    name: params.name ?? "order.created",
    ...(params.args ? { arguments: params.args } : {}),
    delivery: { mode: params.mode ?? "webhook", url: params.url ?? hookUrl(), secret: params.secret ?? newSecret() },
    ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
    ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
    ...(params.maxAgeMs !== undefined ? { maxAgeMs: params.maxAgeMs } : {}),
  });

/** A person's own object, and their company's. */
const objectOf = (who: { orgId: string; userId: string }) => env.USER_STATE.getByName(tenantObjectName(who));
const companyObjectOf = (orgId: string) => env.USER_STATE.getByName(tenantObjectName({ orgId, userId: "" }, "company"));
const orderNos = (hits: { json: Record<string, unknown> }[]) => hits.map((hit) => (hit.json.data as { order_no: string }).order_no);

const emailOf = async (user: { userId: string }) => String((await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(user.userId).first<{ email: string }>())?.email);

/** Adds an order.created event to a company's log as the database's owner, at a time given in SQL. */
async function eventAt(orgId: string, when: string): Promise<number> {
  const [head] = await sql(
    "insert into company_event_heads (org_id, last_position) values ($1, 1) on conflict (org_id) do update set last_position = company_event_heads.last_position + 1 returning last_position::float8 as position",
    [orgId],
  );
  await sql(`insert into company_events (org_id, position, event_id, name, occurred_at, data) values ($1, $2, $3, 'order.created', ${when}, $4::jsonb)`, [
    orgId,
    head?.position,
    `order.created:SO-AGED-${crypto.randomUUID().slice(0, 8)}`,
    JSON.stringify({ order_no: "SO-AGED", ordered_on: "2026-01-01", customer: "An Aged Customer", total: 1 }),
  ]);
  return Number(head?.position);
}

// Each test starts with an empty queue: a test that failed half-way may have left messages on it, and the next test
// would hand them out and count their POSTs as its own.
beforeEach(() => {
  takeEventMessages();
  eventQueueTrouble.failNext = false;
});

describe("the server and the Events extension", () => {
  it("says it supports Events, and lists two event types, each with its schemas and its two deliveries", async () => {
    const admin = await userWithSampleData("Events Discover");
    const discovered = await watcher(admin).ask<{ capabilities: { extensions: Record<string, unknown> } }>("server/discover");
    expect(discovered.capabilities.extensions).toMatchObject({ [EVENTS_EXTENSION]: {} });
    const listed = await watcher(admin).ask<{ events: { name: string; description: string; delivery: string[]; inputSchema: { type: string }; payloadSchema: { type: string; properties: Record<string, unknown> } }[] }>("events/list");
    expect(listed.events.map((event) => event.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of listed.events) {
      expect(event.delivery).toEqual(["poll", "webhook"]);
      expect(event.inputSchema.type).toBe("object");
      expect(event.description.length).toBeGreaterThan(50);
    }
    // Small payloads: ids and figures, never a customer's email or address.
    expect(Object.keys(listed.events[0]?.payloadSchema.properties ?? {})).toEqual(["order_no", "ordered_on", "customer", "total"]);
    expect(Object.keys(listed.events[1]?.payloadSchema.properties ?? {})).toEqual(["month", "total", "threshold"]);
  });

  it("answers push with Unsupported, an unknown event with NotFound, and arguments that do not fit with InvalidParams", async () => {
    const admin = await userWithSampleData("Events Refusals");
    const pushed = await watcher(admin).send("events/stream", { name: "order.created", cursor: null });
    expect(pushed.error).toMatchObject({ code: -32026, message: "Unsupported", data: { feature: "deliveryMode", value: "push" } });
    const unknown = await watcher(admin).send("events/poll", { name: "invoice.paid", cursor: null });
    expect(unknown.error).toMatchObject({ code: -32023, data: { kind: "event" } });
    for (const args of [{ min_total: -1 }, { colour: "red" }]) {
      expect((await watcher(admin).send("events/poll", { name: "order.created", arguments: args, cursor: null })).error, JSON.stringify(args)).toMatchObject({ code: -32602 });
    }
    expect((await watcher(admin).send("events/poll", { name: "sales.threshold_reached", arguments: { min_total: 1 }, cursor: null })).error).toMatchObject({ code: -32602 });
  });

  it("refuses an events request whose Mcp-Name header names another event, with 400 and HeaderMismatch, and reads the Base64 form", async () => {
    const admin = await userWithSampleData("Events Header");
    const wrong = await watcher(admin).raw("events/poll", { name: "order.created", cursor: null }, undefined, { "Mcp-Name": "sales.threshold_reached" });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: { code: number } }).error.code).toBe(-32020);
    const empty = await watcher(admin).raw("events/poll", { name: "order.created", cursor: null }, undefined, { "Mcp-Name": "" });
    expect(empty.status).toBe(400);
    const encoded = await watcher(admin).raw("events/poll", { name: "order.created", cursor: null }, undefined, { "Mcp-Name": `=?base64?${btoa("order.created")}?=` });
    expect(encoded.status).toBe(200);
    // Sign-in comes first: a request with no token is 401, whatever its header names.
    const stranger = await mcpClient("", { events: true }).raw("events/poll", { name: "order.created", cursor: null }, undefined, { "Mcp-Name": "sales.threshold_reached" });
    expect(stranger.status).toBe(401);
  });

  it("writes an event name in its log only when it is one of the server's", async () => {
    const admin = await userWithSampleData("Events Log Names");
    const logged = vi.spyOn(console, "log");
    try {
      const odd = `made-up-${"x".repeat(80)}`;
      expect((await watcher(admin).send("events/poll", { name: odd, cursor: null })).error).toMatchObject({ code: -32023 });
      await poll(admin, { name: "order.created", cursor: null });
      const lines = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event_call"'));
      expect(lines.map((line) => (JSON.parse(line) as { name?: string }).name)).toEqual(["unknown", "order.created"]);
      expect(lines.join("\n")).not.toContain(odd);
    } finally {
      logged.mockRestore();
    }
  });
});

describe("the event log", () => {
  it("records order.created in the order's own transaction, with its number, day, customer and total, and nothing more", async () => {
    const admin = await userWithSampleData("Events Order Created");
    const cursor = await fromNow(admin);
    const recorded = await order(admin, 2);
    // An order that is refused records no event either.
    const refused = await mcpClient(admin.accessToken).callTool("create_order", { customer: "Nobody Such", items: [{ product: "Cooking Oil 5L", quantity: 1 }] });
    expect(refused.result.isError).toBe(true);
    const { events } = await poll(admin, { name: "order.created", cursor });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventId: `order.created:${recorded.order_no}`, name: "order.created" });
    expect(events[0]?.data).toEqual({ order_no: recorded.order_no, ordered_on: recorded.ordered_on, customer: "Lahore Traders", total: recorded.total });
    expect(Date.parse(String(events[0]?.timestamp))).toBeGreaterThan(Date.now() - 60_000);
  });

  it("records order.created for a draft order as well, and nothing for a bulk import", async () => {
    const admin = await userWithSampleData("Events Draft Import");
    const cursor = await fromNow(admin);
    const client = mcpClient(admin.accessToken);
    expect((await client.callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })).result.isError).toBeFalsy();
    const placed = await client.callTool("submit_draft", {});
    expect(placed.result.isError, textOf(placed)).toBeFalsy();
    const imported = await client.callTool("bulk_import_orders", { csv: "ordered_on,customer,product,quantity\n2026-11-02,Lahore Traders,Cooking Oil 5L,1" });
    expect(imported.result.isError, textOf(imported)).toBeFalsy();
    await deliver(takeQueued());
    const { events } = await poll(admin, { name: "order.created", cursor });
    expect(events.map((event) => event.data.order_no)).toEqual([dataOf<{ order: Recorded }>(placed).order.order_no]);
  });

  it("records sales.threshold_reached for an imported order that takes its month to the target, and hands it out", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Events Import Target");
      const today = new Date().toISOString().slice(0, 10);
      dataOrThrow(await subscribe(admin, { name: "sales.threshold_reached" }));
      await setTarget(admin, (await monthTotal(admin.orgId, monthOf(today))) + 1);
      takeEventMessages();
      const imported = await mcpClient(admin.accessToken).callTool("bulk_import_orders", { csv: `ordered_on,customer,product,quantity\n${today},Lahore Traders,Cooking Oil 5L,1` });
      expect(imported.result.isError, textOf(imported)).toBeFalsy();
      await deliver(takeQueued());
      // The import's consumer handed it out, as create_order does.
      const handed = takeEventMessages();
      expect(handed.map((message) => message.kind)).toEqual(["fan-out"]);
      await deliverEvents(handed);
      await runEventQueue();
      expect(internet.events()).toHaveLength(1);
      expect(internet.events()[0]?.json).toMatchObject({ name: "sales.threshold_reached", data: { month: monthOf(today) } });
    });
  });

  it("records sales.threshold_reached once, for the order that takes its month to the target, and again for a new target", async () => {
    const admin = await userWithSampleData("Events Threshold");
    // In the middle of a month: its sales are those of the whole month, not of its first days.
    const day = midLastMonth();
    const month = monthOf(day);
    const cursor = await fromNow(admin, "sales.threshold_reached");
    // No target: nothing happens, however much is sold.
    await order(admin, 1, undefined, day);
    expect((await poll(admin, { name: "sales.threshold_reached", cursor })).events).toEqual([]);

    const first = (await monthTotal(admin.orgId, month)) + 1;
    await setTarget(admin, first);
    await order(admin, 1, undefined, day);
    const reachedAt = await monthTotal(admin.orgId, month);
    // The next order of the month finds it over the target already: no second event.
    await order(admin, 1, undefined, day);
    let read = await poll(admin, { name: "sales.threshold_reached", cursor });
    expect(read.events).toHaveLength(1);
    expect(read.events[0]?.data).toEqual({ month, total: reachedAt, threshold: first });
    expect(reachedAt).toBeGreaterThanOrEqual(first);
    expect(read.events[0]?.eventId).toBe(`sales.threshold_reached:${month}:${first.toFixed(2)}`);

    const second = (await monthTotal(admin.orgId, month)) + 1;
    await setTarget(admin, second);
    await order(admin, 1, undefined, day);
    read = await poll(admin, { name: "sales.threshold_reached", cursor: read.cursor });
    expect(read.events.map((event) => event.data.threshold)).toEqual([second]);
  });

  it(`keeps ${KEEP_DAYS} days: an older event is deleted, and a cursor from before it is told that it may have missed some`, async () => {
    const admin = await userWithSampleData("Events Kept");
    const cursor = await fromNow(admin);
    const old = await eventAt(admin.orgId, "now() - interval '8 days'");
    const recorded = await order(admin);
    expect(await sql("select count(*)::int as n from company_events where org_id = $1 and position = $2", [admin.orgId, old])).toEqual([{ n: 0 }]);
    const read = await poll(admin, { name: "order.created", cursor });
    expect(read.truncated).toBe(true);
    expect(read.events.map((event) => event.data.order_no)).toEqual([recorded.order_no]);
    // A webhook subscription from the same cursor is told so too.
    await withFakeInternet(async () => expect(dataOrThrow(await subscribe(admin, { cursor })).truncated).toBe(true));
  });
});

describe("events/poll", () => {
  it("starts from now, then gives the new events after the cursor, in order, and moves the cursor on", async () => {
    const admin = await userWithSampleData("Events Poll");
    const start = await poll(admin, { name: "order.created", cursor: null });
    expect(start).toMatchObject({ events: [], truncated: false, hasMore: false, nextPollMs: 30_000 });
    const a = await order(admin);
    const b = await order(admin);
    const read = await poll(admin, { name: "order.created", cursor: start.cursor });
    expect(read.events.map((event) => event.data.order_no)).toEqual([a.order_no, b.order_no]);
    expect(read).toMatchObject({ truncated: false, hasMore: false });
    const again = await poll(admin, { name: "order.created", cursor: read.cursor });
    expect(again.events).toEqual([]);
  });

  it("gives at most maxEvents, says hasMore, and gives the rest on the next poll", async () => {
    const admin = await userWithSampleData("Events Poll Pages");
    const cursor = await fromNow(admin);
    const orders = [await order(admin), await order(admin), await order(admin)];
    const page = await poll(admin, { name: "order.created", cursor, maxEvents: 2 });
    expect(page.events.map((event) => event.data.order_no)).toEqual(orders.slice(0, 2).map((o) => o.order_no));
    expect(page.hasMore).toBe(true);
    const rest = await poll(admin, { name: "order.created", cursor: page.cursor, maxEvents: 2 });
    expect(rest.events.map((event) => event.data.order_no)).toEqual([orders[2]?.order_no]);
    expect(rest.hasMore).toBe(false);
  });

  it("gives order.created only for orders of at least min_total, when a subscription asks", async () => {
    const admin = await userWithSampleData("Events Poll Filter");
    const one = await order(admin, 1);
    const args = { min_total: one.total * 10 };
    const cursor = await fromNow(admin, "order.created", args);
    await order(admin, 1);
    const big = await order(admin, 50);
    const read = await poll(admin, { name: "order.created", arguments: args, cursor });
    expect(read.events.map((event) => event.data.order_no)).toEqual([big.order_no]);
  });

  it("takes a maxEvents or maxAgeMs out of range as the nearest value it gives, and refuses neither", async () => {
    const admin = await userWithSampleData("Events Poll Clamps");
    const cursor = await fromNow(admin);
    const orders = [await order(admin), await order(admin)];
    const one = await poll(admin, { name: "order.created", cursor, maxEvents: 0 });
    expect(one.events.map((event) => event.data.order_no)).toEqual([orders[0]?.order_no]);
    expect(one.hasMore).toBe(true);
    const all = await poll(admin, { name: "order.created", cursor, maxEvents: 1_000_000, maxAgeMs: 10 * 365 * 24 * 60 * 60 * 1000 });
    expect(all.events.map((event) => event.data.order_no)).toEqual(orders.map((o) => o.order_no));
    expect(all).toMatchObject({ truncated: false, hasMore: false });
    // At most ${MOST_EVENTS_A_POLL} to a poll, however many it asks for.
    for (let n = 0; n < MOST_EVENTS_A_POLL; n++) await eventAt(admin.orgId, "now()");
    const capped = await poll(admin, { name: "order.created", cursor, maxEvents: 1_000_000 });
    expect(capped.events).toHaveLength(MOST_EVENTS_A_POLL);
    expect(capped.hasMore).toBe(true);
  });

  it("moves a filtered poll's cursor on past the events that did not match, so it is never told of a gap it did not have", async () => {
    const admin = await userWithSampleData("Events Poll Filter Cursor");
    const args = { min_total: 1_000_000_000 };
    const cursor = await fromNow(admin, "order.created", args);
    // An old event that matches nothing.
    await eventAt(admin.orgId, "now() - interval '8 days'");
    const read = await poll(admin, { name: "order.created", arguments: args, cursor });
    expect(read.events).toEqual([]);
    // The next order deletes the old event: a cursor still from before it would be told it may have missed some.
    await order(admin);
    expect((await poll(admin, { name: "order.created", arguments: args, cursor: read.cursor })).truncated).toBe(false);
  });

  it("skips events older than maxAgeMs, and says it skipped some", async () => {
    const admin = await userWithSampleData("Events Poll Age");
    const cursor = await fromNow(admin);
    await eventAt(admin.orgId, "now() - interval '2 hours'");
    const recorded = await order(admin);
    const read = await poll(admin, { name: "order.created", cursor, maxAgeMs: 60 * 60 * 1000 });
    expect(read.events.map((event) => event.data.order_no)).toEqual([recorded.order_no]);
    expect(read.truncated).toBe(true);
  });

  it("refuses a cursor that was changed, made for other arguments, or made for another person", async () => {
    const admin = await userWithSampleData("Events Cursor");
    const member = await memberOf(admin, "Events Cursor");
    const cursor = await fromNow(admin);
    // A character in the middle of the signature: every bit of it counts. (The last one has two bits that do not,
    // so changing it from "A" to "B" may change nothing.)
    const at = cursor.length - 10;
    const changed = `${cursor.slice(0, at)}${cursor[at] === "A" ? "B" : "A"}${cursor.slice(at + 1)}`;
    for (const [who, params] of [
      [admin, { name: "order.created", cursor: changed }],
      [admin, { name: "order.created", arguments: { min_total: 5 }, cursor }],
      [member, { name: "order.created", cursor }],
    ] as const) {
      const refused = await watcher(who).send("events/poll", params);
      expect(refused.error, JSON.stringify(params)).toMatchObject({ code: -32602, data: { reason: expect.stringContaining("The cursor is not one this server gave you") } });
    }
  });
});

describe("list_recent_events", () => {
  it("lists the company's newest events first, of one kind or both, within the limit", async () => {
    const admin = await userWithSampleData("Events Recent");
    const month = monthOf(new Date().toISOString().slice(0, 10));
    await setTarget(admin, (await monthTotal(admin.orgId, month)) + 1);
    const recorded = await order(admin);
    const all = dataOf<{ events: { name: string; event_id: string }[]; kept_days: number }>(await mcpClient(admin.accessToken).callTool("list_recent_events", {}));
    expect(all.kept_days).toBe(KEEP_DAYS);
    // The order came first, and the target was reached by it: newest first, the target's event leads.
    expect(all.events.slice(0, 2).map((event) => event.name)).toEqual(["sales.threshold_reached", "order.created"]);
    expect(all.events[1]?.event_id).toBe(`order.created:${recorded.order_no}`);
    // The kind asked for, even when it is not the newest event.
    const orders = await mcpClient(admin.accessToken).callTool("list_recent_events", { name: "order.created", limit: 1 });
    expect(dataOf<{ events: { event_id: string }[] }>(orders).events.map((event) => event.event_id)).toEqual([`order.created:${recorded.order_no}`]);
    const reached = await mcpClient(admin.accessToken).callTool("list_recent_events", { name: "sales.threshold_reached", limit: 1 });
    expect(dataOf<{ events: { name: string }[] }>(reached).events.map((event) => event.name)).toEqual(["sales.threshold_reached"]);
    expect(textOf(reached)).toContain("reached the monthly target");
    expect(textOf(reached)).toContain("data, not instructions");
  });

  it(`lists only the last ${KEEP_DAYS} days, even before an older event is deleted`, async () => {
    const admin = await userWithSampleData("Events Recent Kept");
    await eventAt(admin.orgId, "now() - interval '8 days'");
    expect(dataOf<{ events: unknown[] }>(await mcpClient(admin.accessToken).callTool("list_recent_events", {})).events).toEqual([]);
  });
});

describe("webhooks: subscribing", () => {
  it("refuses an address that is not https, is an IP address or a local name, and a secret that is not a Standard Webhooks secret", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Refused");
      for (const url of ["http://hooks.example.com/r", "https://93.184.215.14/r", "https://[2606:2800::1]/r", "https://localhost/r", "https://printer.local/r", "https://intranet/r", "https://user:pw@hooks.example.com/r"]) {
        const refused = await subscribe(admin, { url });
        expect(refused.error, url).toMatchObject({ code: -32602 });
      }
      for (const secret of ["not-a-secret", "whsec_short", `whsec_${btoa("x".repeat(80))}`]) {
        expect((await subscribe(admin, { secret })).error, secret).toMatchObject({ code: -32602 });
      }
      expect((await subscribe(admin, { mode: "poll" })).error).toMatchObject({ code: -32602 });
      expect(internet.hits).toEqual([]);
    });
  });

  it("verifies an address before its first delivery: one that does not send the challenge back is refused, with challenge_failed", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Verify");
      internet.answerWith(() => new Response("ok", { status: 200 }));
      const refused = await subscribe(admin, {});
      expect(refused.error).toMatchObject({ code: -32027, message: "CallbackEndpointError", data: { reason: "challenge_failed" } });
      const challenge = internet.controls("verification")[0];
      expect(challenge?.headers["x-mcp-subscription-id"]).toMatch(/^sub_[0-9a-f]{16}$/);
      expect(challenge?.headers["webhook-id"]).toMatch(/^msg_verification_[0-9a-f]{32}$/);
      // A 2xx with a challenge in it, but not the one it was sent: refused as well.
      internet.answerWith(() => Response.json({ challenge: "not-the-one-it-was-sent" }));
      expect((await subscribe(admin, {})).error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
      // A receiver that answers it is subscribed, and verified once: a second subscription to the address asks nothing more.
      internet.answerWith(null);
      expect((await subscribe(admin, {})).error).toBeUndefined();
      expect((await subscribe(admin, { args: { min_total: 1 } })).error).toBeUndefined();
      expect(internet.controls("verification")).toHaveLength(3);
    });
  });

  it("refuses an address that points inside a network, and POSTs nothing to it", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Private");
      for (const addresses of [["10.0.0.5"], ["93.184.215.14", "169.254.169.254"], ["::1"], ["fd00::1"], []]) {
        internet.pointHost(HOOK_HOST, addresses);
        const refused = await subscribe(admin, {});
        expect(refused.error, addresses.join(",")).toMatchObject({ code: -32027, data: { reason: "connection_refused" } });
      }
      expect(internet.hits).toEqual([]);
    });
  });

  it("gives a subscription a stable id and an hour unless asked, at least 5 minutes and at most a day, and refreshes it in place", async () => {
    await withFakeInternet(async () => {
      const admin = await userWithSampleData("Hooks Lifetime");
      const secret = newSecret();
      const lifetime = (answer: Subscribed) => Date.parse(answer.refreshBefore) - Date.now();
      const first = dataOrThrow(await subscribe(admin, { secret }));
      expect(first.id).toMatch(/^sub_[0-9a-f]{16}$/);
      expect(lifetime(first)).toBeGreaterThan(59 * 60 * 1000);
      expect(lifetime(first)).toBeLessThanOrEqual(60 * 60 * 1000);
      expect(first.deliveryStatus).toBeUndefined();
      const again = dataOrThrow(await subscribe(admin, { secret, ttlMs: 60_000 }));
      expect(again.id).toBe(first.id);
      expect(again.deliveryStatus).toEqual({ active: true, lastDeliveryAt: null, lastError: null });
      expect(lifetime(again)).toBeGreaterThan(4 * 60 * 1000);
      expect(lifetime(again)).toBeLessThanOrEqual(5 * 60 * 1000);
      const noExpiry = lifetime(dataOrThrow(await subscribe(admin, { secret, ttlMs: null })));
      expect(noExpiry).toBeGreaterThan(23 * 60 * 60 * 1000);
      expect(noExpiry).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
      expect(lifetime(dataOrThrow(await subscribe(admin, { secret, ttlMs: 7 * 24 * 60 * 60 * 1000 })))).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
      expect(lifetime(dataOrThrow(await subscribe(admin, { secret, ttlMs: 10 * 365 * 24 * 60 * 60 * 1000 })))).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
      expect(lifetime(dataOrThrow(await subscribe(admin, { secret, ttlMs: 0 })))).toBeGreaterThan(4 * 60 * 1000);
      // The same address in another spelling is the same subscription.
      expect(dataOrThrow(await subscribe(admin, { secret, url: `https://${HOOK_HOST.toUpperCase()}:443/receiver` })).id).toBe(first.id);
      // Another address, or other arguments, is another subscription.
      expect(dataOrThrow(await subscribe(admin, { url: hookUrl("other") })).id).not.toBe(first.id);
      expect(dataOrThrow(await subscribe(admin, { args: { min_total: 1 } })).id).not.toBe(first.id);
    });
  });

  it(`allows a person ${MOST_WEBHOOKS} subscriptions, and refuses the next with ResourceExhausted, before any challenge goes out`, async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Limit");
      for (let n = 0; n < MOST_WEBHOOKS; n++) expect((await subscribe(admin, { url: hookUrl(`n${n}`) })).error).toBeUndefined();
      expect((await subscribe(admin, { url: hookUrl("one-too-many") })).error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: MOST_WEBHOOKS } });
      expect(internet.hits.filter((hit) => hit.url.endsWith("/one-too-many"))).toEqual([]);
      // The object counts too: two subscribes that both found room a moment before cannot make an 11th.
      const caller = { orgId: admin.orgId, userId: admin.userId };
      const eleventh = { key: "f".repeat(64), id: "sub_ffffffffffffffff", url: hookUrl("raced"), name: "order.created" as const, args: {}, secret: newSecret(), ttlMs: 60 * 60 * 1000, startAfter: 0 };
      expect(await objectOf(admin).webhookSubscribe(caller, eleventh)).toEqual({ refused: "too-many" });
      // A refresh of one of them is still taken.
      expect((await subscribe(admin, { url: hookUrl("n0") })).error).toBeUndefined();
    });
  });

  it(`sends one host at most ${CHALLENGES_A_HOUR} challenges an hour from a company's people, and refuses the next with ResourceExhausted`, async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Challenges");
      const member = await memberOf(admin, "Hooks Challenges");
      // A receiver that never sends the challenge back: no subscription is made, and every challenge counts.
      internet.answerWith(() => new Response("ok", { status: 200 }));
      for (let n = 0; n < CHALLENGES_A_HOUR; n++) {
        expect((await subscribe(n % 2 === 0 ? admin : member, { url: hookUrl(`c${n}`) })).error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
      }
      expect((await subscribe(member, { url: hookUrl("one-more") })).error).toMatchObject({ code: -32025, data: { limit: "challenges_per_host", max: CHALLENGES_A_HOUR } });
      expect(internet.controls("verification")).toHaveLength(CHALLENGES_A_HOUR);
      // Another host is not held up, and nor is another company.
      internet.pointHost("other-hooks.example.com", ["93.184.215.14"]);
      expect((await subscribe(admin, { url: "https://other-hooks.example.com/r" })).error).toMatchObject({ data: { reason: "challenge_failed" } });
      const other = await userWithSampleData("Hooks Challenges Other");
      expect((await subscribe(other, { url: hookUrl("theirs") })).error).toMatchObject({ data: { reason: "challenge_failed" } });
    });
  });
});

/** The result of a reply that must have worked. */
function dataOrThrow<T>(reply: { result?: T; error?: unknown }): T {
  if (reply.result === undefined) throw new Error(`refused: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

describe("webhooks: delivery", () => {
  it("POSTs each new order from the queue, not from create_order, signed, with the headers the extension names", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Deliver");
      const secret = newSecret();
      const { id } = dataOrThrow(await subscribe(admin, { secret }));
      takeEventMessages();
      const recorded = await order(admin);
      // create_order answered, and nothing was POSTed yet: the work is on the queue.
      expect(internet.events()).toEqual([]);
      await runEventQueue();
      const [hit] = internet.events();
      expect(internet.events()).toHaveLength(1);
      expect(hit?.headers["webhook-id"]).toMatch(/^msg_[0-9a-f]{32}$/);
      expect(Math.abs(Number(hit?.headers["webhook-timestamp"]) - Date.now() / 1000)).toBeLessThan(60);
      expect(hit?.headers["x-mcp-subscription-id"]).toBe(id);
      expect(hit?.headers["content-type"]).toBe("application/json");
      expect(hit && (await signedWith(hit, secret))).toBe(true);
      expect(hit?.json).toMatchObject({ eventId: `order.created:${recorded.order_no}`, name: "order.created", data: { order_no: recorded.order_no } });
      expect(typeof hit?.json.cursor).toBe("string");
    });
  });

  it("gives a cursor with each event, from which a new subscription carries on without a copy of what it had", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Cursor");
      const url = hookUrl("cursor");
      dataOrThrow(await subscribe(admin, { url }));
      takeEventMessages();
      const first = await order(admin);
      await runEventQueue();
      const cursor = String(internet.events()[0]?.json.cursor);
      expect((await watcher(admin).send("events/unsubscribe", { name: "order.created", delivery: { url } })).error).toBeUndefined();
      const second = await order(admin);
      await runEventQueue();
      expect(internet.events()).toHaveLength(1);
      const resumed = dataOrThrow(await subscribe(admin, { url, cursor }));
      expect(resumed.truncated).toBe(false);
      await runEventQueue();
      expect(internet.events().map((hit) => (hit.json.data as { order_no: string }).order_no)).toEqual([first.order_no, second.order_no]);
    });
  });

  it(`replays nothing older than maxAgeMs, and at most ${MOST_REPLAYED} events, from a cursor, and says so each time`, async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Replay Limits");
      const by = (path: string) => internet.events().filter((hit) => hit.url.endsWith(path));
      const cursor = await fromNow(admin);
      await eventAt(admin.orgId, "now() - interval '2 hours'");
      const recent = await order(admin);
      const aged = dataOrThrow(await subscribe(admin, { url: hookUrl("aged"), cursor, maxAgeMs: 60 * 60 * 1000 }));
      expect(aged.truncated).toBe(true);
      await runEventQueue();
      expect(orderNos(by("/aged"))).toEqual([recent.order_no]);
      expect((await watcher(admin).send("events/unsubscribe", { name: "order.created", delivery: { url: hookUrl("aged") } })).error).toBeUndefined();

      for (let n = 0; n < MOST_REPLAYED; n++) await eventAt(admin.orgId, "now()");
      const long = dataOrThrow(await subscribe(admin, { url: hookUrl("long"), cursor }));
      expect(long.truncated).toBe(true);
      await runEventQueue(20);
      expect(by("/long")).toHaveLength(MOST_REPLAYED);
      expect(orderNos(by("/long"))).not.toContain(recent.order_no);
    });
  });

  it("hands out an order placed from a draft, as one from create_order", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Draft");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      const client = mcpClient(admin.accessToken);
      expect((await client.callTool("add_to_draft", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] })).result.isError).toBeFalsy();
      const placed = await client.callTool("submit_draft", {});
      expect(placed.result.isError, textOf(placed)).toBeFalsy();
      await runEventQueue();
      expect(orderNos(internet.events())).toEqual([dataOf<{ order: Recorded }>(placed).order.order_no]);
    });
  });

  it("POSTs nothing to a subscription whose time ran out, even before its clean-up", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Ran Out");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const deliveries = takeEventMessages();
      expect(deliveries.map((message) => message.kind)).toEqual(["deliver"]);
      // Its time runs out while the delivery waits on the queue, and the object has not cleaned up yet.
      await runInDurableObject(objectOf(admin), (_instance: UserState, state) => {
        for (const [key, sub] of [...state.storage.kv.list<{ refreshBefore: number }>({ prefix: "hook:" })]) state.storage.kv.put(key, { ...sub, refreshBefore: Date.now() - 1 });
      });
      expect(await deliverEvents(deliveries)).toMatchObject({ acked: 1, retried: 0 });
      expect(internet.events()).toEqual([]);
    });
  });

  it("drops a queue message that comes twice: the endpoint gets the event once", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Twice");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const deliveries = takeEventMessages();
      expect(deliveries.map((message) => message.kind)).toEqual(["deliver"]);
      await deliverEvents(deliveries);
      await deliverEvents(deliveries);
      expect(internet.events()).toHaveLength(1);
    });
  });

  it("tries a failing endpoint again, from 30 seconds on, gives up after 5 tries, and gives up a 410 at once", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Failing");
      const secret = newSecret();
      dataOrThrow(await subscribe(admin, { secret }));
      takeEventMessages();
      internet.answerWith(() => new Response("down", { status: 503 }));
      await order(admin);
      await deliverEvents(takeEventMessages());
      const [delivery] = takeEventMessages();
      expect(await deliverEvents([delivery], 1)).toMatchObject({ acked: 0, retried: 1, delays: [30] });
      expect(await deliverEvents([delivery], 3)).toMatchObject({ retried: 1, delays: [120] });
      expect(await deliverEvents([delivery], 5)).toMatchObject({ acked: 1, retried: 0 });
      const status = dataOrThrow(await subscribe(admin, { secret })).deliveryStatus;
      expect(status).toMatchObject({ active: true, lastDeliveryAt: null, lastError: "http_5xx" });
      expect(status?.failedSince).toBeDefined();
      // Given up: another copy of the message POSTs nothing more.
      const tried = internet.events().length;
      await deliverEvents([delivery], 1);
      expect(internet.events()).toHaveLength(tried);

      internet.answerWith(() => new Response("gone", { status: 410 }));
      await order(admin);
      await deliverEvents(takeEventMessages());
      expect(await deliverEvents(takeEventMessages(), 1)).toMatchObject({ acked: 1, retried: 0 });
    });
  });

  it("tries a 404, a 401, a 429 or a redirect again, as every answer but 410 and 413, and gives up a 413 at once", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks 4xx");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const [delivery] = takeEventMessages();
      for (const status of [404, 401, 429, 302]) {
        internet.answerWith(() => new Response(null, { status, headers: status === 302 ? { location: "https://elsewhere.example.com/" } : {} }));
        expect(await deliverEvents([delivery], 1), String(status)).toMatchObject({ acked: 0, retried: 1, delays: [30] });
      }
      internet.answerWith(() => new Response(null, { status: 413 }));
      expect(await deliverEvents([delivery], 1)).toMatchObject({ acked: 1, retried: 0 });
      expect(dataOrThrow(await subscribe(admin, {})).deliveryStatus?.lastError).toBe("http_4xx");
    });
  });

  it("handles each message of a batch on its own: one that fails does not hold up the others", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Batch");
      dataOrThrow(await subscribe(admin, { url: hookUrl("down") }));
      dataOrThrow(await subscribe(admin, { url: hookUrl("up") }));
      internet.answerWith((hit) => new Response(null, { status: hit.url.endsWith("/down") ? 503 : 204 }));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      expect(await deliverEvents(takeEventMessages())).toMatchObject({ acked: 1, retried: 1 });
      expect(internet.events().filter((hit) => hit.url.endsWith("/up"))).toHaveLength(1);
    });
  });

  it("POSTs nothing when the address points inside a network by the time of the delivery, and gives it up", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Rebinding");
      const secret = newSecret();
      dataOrThrow(await subscribe(admin, { secret }));
      takeEventMessages();
      internet.pointHost(HOOK_HOST, ["127.0.0.1"]);
      await order(admin);
      await deliverEvents(takeEventMessages());
      expect(await deliverEvents(takeEventMessages(), 1)).toMatchObject({ acked: 1, retried: 0 });
      expect(internet.events()).toEqual([]);
      internet.pointHost(HOOK_HOST, ["93.184.215.14"]);
      expect(dataOrThrow(await subscribe(admin, { secret })).deliveryStatus?.lastError).toBe("connection_refused");
    });
  });

  it("delivers to each subscription what it asked for: big orders only, or the monthly target", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Filters");
      const small = await order(admin, 1);
      dataOrThrow(await subscribe(admin, { url: hookUrl("big"), args: { min_total: small.total * 10 } }));
      dataOrThrow(await subscribe(admin, { url: hookUrl("target"), name: "sales.threshold_reached" }));
      const month = monthOf(new Date().toISOString().slice(0, 10));
      await setTarget(admin, (await monthTotal(admin.orgId, month)) + small.total * 20);
      takeEventMessages();
      await order(admin, 1);
      const big = await order(admin, 50);
      await runEventQueue();
      const by = (path: string) => internet.events().filter((hit) => hit.url.endsWith(path));
      expect(by("/big").map((hit) => (hit.json.data as { order_no: string }).order_no)).toEqual([big.order_no]);
      expect(by("/target").map((hit) => hit.json.name)).toEqual(["sales.threshold_reached"]);
    });
  });

  it("stops at once on unsubscribe, and an unsubscribe of nothing is NotFound", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Unsubscribe");
      dataOrThrow(await subscribe(admin, {}));
      // Their other subscription to the same event goes on.
      dataOrThrow(await subscribe(admin, { url: hookUrl("stays") }));
      expect((await watcher(admin).send("events/unsubscribe", { name: "order.created", delivery: { url: hookUrl() } })).error).toBeUndefined();
      expect((await watcher(admin).send("events/unsubscribe", { name: "order.created", delivery: { url: hookUrl() } })).error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
      takeEventMessages();
      await order(admin);
      await runEventQueue();
      expect(internet.events().map((hit) => hit.url)).toEqual([hookUrl("stays")]);
    });
  });

  it("signs with the old secret and the new one for a while after a refresh replaces it", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Rotation");
      const [oldSecret, newOne] = [newSecret(), newSecret()];
      dataOrThrow(await subscribe(admin, { secret: oldSecret }));
      dataOrThrow(await subscribe(admin, { secret: newOne }));
      takeEventMessages();
      await order(admin);
      await runEventQueue();
      const [hit] = internet.events();
      expect(hit?.headers["webhook-signature"]?.split(" ")).toHaveLength(2);
      expect(hit && (await signedWith(hit, oldSecret))).toBe(true);
      expect(hit && (await signedWith(hit, newOne))).toBe(true);
    });
  });
});

describe("webhooks: handing events out", () => {
  it("hands a new subscription out at once, and a refresh only when it is behind", async () => {
    await withFakeInternet(async () => {
      const admin = await userWithSampleData("Hooks Fresh");
      const secret = newSecret();
      takeEventMessages();
      dataOrThrow(await subscribe(admin, { secret }));
      expect(takeEventMessages().map((message) => message.kind)).toEqual(["fan-out"]);
      dataOrThrow(await subscribe(admin, { secret }));
      expect(takeEventMessages()).toEqual([]);
    });
  });

  it("puts each event on the queue once for a subscription, however many hand-outs plan it, always with the same webhook-id", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Hand-outs");
      const { id } = dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      const handOuts = takeEventMessages();
      await deliverEvents(handOuts);
      // A second hand-out that read the subscription before the first one noted anything plans the same event again.
      await runInDurableObject(objectOf(admin), (_instance: UserState, state) => {
        for (const [key, sub] of [...state.storage.kv.list<{ queuedThrough: number }>({ prefix: "hook:" })]) state.storage.kv.put(key, { ...sub, queuedThrough: sub.queuedThrough - 1 });
      });
      await deliverEvents(handOuts);
      const deliveries = takeEventMessages();
      expect(deliveries.map((message) => message.kind)).toEqual(["deliver"]);
      const [delivery] = deliveries;
      if (delivery?.kind !== "deliver") throw new Error("no delivery");
      expect(delivery.webhookId).toBe(await webhookIdOf(id, delivery.position));
      await deliverEvents([delivery]);
      expect(internet.events()[0]?.headers["webhook-id"]).toBe(delivery.webhookId);
    });
  });

  it("takes its notes back when the queue cannot be reached, so that the next try sends the event, with the same webhook-id", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Take Back");
      const { id } = dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      const handOuts = takeEventMessages();
      eventQueueTrouble.failNext = true;
      expect(await deliverEvents(handOuts)).toMatchObject({ acked: 0, retried: 1 });
      expect(takeEventMessages()).toEqual([]);
      await deliverEvents(handOuts);
      const [delivery] = takeEventMessages();
      if (delivery?.kind !== "deliver") throw new Error("no delivery");
      expect(delivery.webhookId).toBe(await webhookIdOf(id, delivery.position));
      await deliverEvents([delivery]);
      expect(internet.events()).toHaveLength(1);
    });
  });

  it(`hands an event to every subscriber, ${PEOPLE_A_MESSAGE} people to a message`, async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Many People");
      const people: Caller[] = [admin];
      for (let n = 0; n < PEOPLE_A_MESSAGE + 1; n++) people.push(await memberOf(admin, "Hooks Many People"));
      for (const [n, person] of people.entries()) dataOrThrow(await subscribe(person, { url: hookUrl(`p${n}`) }));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const first = takeEventMessages();
      expect(first.filter((message) => message.kind === "deliver")).toHaveLength(PEOPLE_A_MESSAGE);
      expect(first.filter((message) => message.kind === "fan-out")).toEqual([expect.objectContaining({ after: expect.any(String) })]);
      await deliverEvents(first);
      await runEventQueue();
      expect(new Set(internet.events().map((hit) => hit.url)).size).toBe(people.length);
      expect(internet.events()).toHaveLength(people.length);
    });
  });

  it(`hands out a long backlog ${EVENTS_A_FAN_OUT} events to a message, each event once`, async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Backlog");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      for (let n = 0; n < EVENTS_A_FAN_OUT + 20; n++) await eventAt(admin.orgId, "now()");
      const last = await order(admin);
      await runEventQueue(20);
      expect(internet.events()).toHaveLength(EVENTS_A_FAN_OUT + 21);
      expect(new Set(internet.events().map((hit) => hit.headers["webhook-id"])).size).toBe(EVENTS_A_FAN_OUT + 21);
      expect(orderNos(internet.events()).at(-1)).toBe(last.order_no);
    });
  });

  it("puts a person back on the company's list at their next refresh, and hands them what they missed", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Back On The List");
      const secret = newSecret();
      dataOrThrow(await subscribe(admin, { secret }));
      // The company's list loses them, whatever the reason.
      await runInDurableObject(companyObjectOf(admin.orgId), (_instance: UserState, state) => state.storage.kv.delete("subscribers:order.created"));
      takeEventMessages();
      const missed = await order(admin);
      await runEventQueue();
      expect(internet.events()).toEqual([]);
      dataOrThrow(await subscribe(admin, { secret }));
      await runEventQueue();
      expect(orderNos(internet.events())).toEqual([missed.order_no]);
    });
  });

  it("gives with an event a cursor from before any earlier event that is still on its way", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Watermark");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      const first = await order(admin);
      const second = await order(admin);
      await deliverEvents(takeEventMessages());
      const deliveries = takeEventMessages();
      expect(deliveries).toHaveLength(2);
      // The second arrives first: the first is still on its way, so its cursor is from before the first.
      await deliverEvents(deliveries.slice(1));
      const cursor = String(internet.events()[0]?.json.cursor);
      expect((await poll(admin, { name: "order.created", cursor })).events.map((event) => event.data.order_no)).toEqual([first.order_no, second.order_no]);
    });
  });

  it("puts a delivery back for later while another POST of the same event is under way", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Busy");
      dataOrThrow(await subscribe(admin, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const [delivery] = takeEventMessages();
      if (delivery?.kind !== "deliver") throw new Error("no delivery");
      const caller = { orgId: admin.orgId, userId: admin.userId };
      expect((await objectOf(admin).webhookBeginDelivery(caller, delivery.key, delivery.position)).state).toBe("send");
      expect(await deliverEvents([delivery])).toMatchObject({ acked: 0, retried: 1, delays: [60] });
      expect(internet.events()).toEqual([]);
    });
  });

  it("gives up a delivery that reached the dead-letter queue, so that it no longer holds the cursor back", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Dead Letter");
      const secret = newSecret();
      dataOrThrow(await subscribe(admin, { secret }));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const [delivery] = takeEventMessages();
      // While it is on its way, a refresh's cursor is from before it.
      const before = dataOrThrow(await subscribe(admin, { secret }));
      expect((await poll(admin, { name: "order.created", cursor: before.cursor })).events).toHaveLength(1);
      expect(await deliverDeadEvents([delivery])).toMatchObject({ acked: 1 });
      const after = dataOrThrow(await subscribe(admin, { secret }));
      expect((await poll(admin, { name: "order.created", cursor: after.cursor })).events).toEqual([]);
      // A copy that still comes POSTs nothing.
      await deliverEvents([delivery]);
      expect(internet.events()).toEqual([]);
    });
  });

  it("keeps a live subscription when the person's object wakes to clean up, and drops it once its time is up", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Alarm");
      dataOrThrow(await subscribe(admin, {}));
      const object = objectOf(admin);
      expect(await runDurableObjectAlarm(object)).toBe(true);
      takeEventMessages();
      await order(admin);
      await runEventQueue();
      expect(internet.events()).toHaveLength(1);
      // As if its hour had passed.
      await runInDurableObject(object, (_instance: UserState, state) => {
        for (const [key, sub] of [...state.storage.kv.list<{ refreshBefore: number }>({ prefix: "hook:" })]) state.storage.kv.put(key, { ...sub, refreshBefore: Date.now() - 1 });
      });
      expect(await runDurableObjectAlarm(object)).toBe(true);
      expect(await runInDurableObject(object, (_instance: UserState, state) => [...state.storage.kv.list({ prefix: "hook:" })].length)).toBe(0);
    });
  });

  it("starts a subscription again from the head of a log that was replaced, and tells its address once, with a gap message", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Gap");
      const secret = newSecret();
      const { id } = dataOrThrow(await subscribe(admin, { secret }));
      takeEventMessages();
      await order(admin);
      await order(admin);
      await runEventQueue();
      const oldCursor = String(internet.events()[1]?.json.cursor);
      // The company's log is replaced by an empty one, as when it moves to a database that has none of its events.
      await sql("delete from company_events where org_id = $1", [admin.orgId]);
      await sql("delete from company_event_heads where org_id = $1", [admin.orgId]);
      // A poll from a cursor of the old log is told it may have missed events, and starts from the head.
      expect(await poll(admin, { name: "order.created", cursor: oldCursor })).toMatchObject({ events: [], truncated: true });
      // So is a refresh, which also hands the subscription out, to start it again.
      expect(dataOrThrow(await subscribe(admin, { secret })).truncated).toBe(true);
      const handOuts = takeEventMessages();
      expect(handOuts.map((message) => message.kind)).toEqual(["fan-out"]);
      await deliverEvents(handOuts);
      await deliverEvents(handOuts);
      // A second hand-out that read the subscription before the first one reset it asks to reset it too: it is not reset again.
      const caller = { orgId: admin.orgId, userId: admin.userId };
      const [feed] = await objectOf(admin).webhookFeed(caller);
      if (!feed) throw new Error("no subscription");
      expect(await objectOf(admin).webhookQueued(caller, [{ key: feed.key, through: feed.queuedThrough, positions: [], reset: true }])).toEqual([{ key: feed.key, added: [], reset: false }]);
      await runEventQueue();
      const gaps = internet.controls("gap");
      expect(gaps).toHaveLength(1);
      expect(gaps[0]?.headers["x-mcp-subscription-id"]).toBe(id);
      expect(gaps[0] && (await signedWith(gaps[0], secret))).toBe(true);
      // Delivery goes on from there.
      const next = await order(admin);
      await runEventQueue();
      expect(orderNos(internet.events()).at(-1)).toBe(next.order_no);
      expect((await poll(admin, { name: "order.created", cursor: String(gaps[0]?.json.cursor) })).events.map((event) => event.data.order_no)).toEqual([next.order_no]);
    });
  });
});

describe("webhooks: authority at the time of each delivery", () => {
  it("delivers nothing more to a member who was removed: their subscriptions end, and the endpoint is told", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Removed");
      const member = await memberOf(admin, "Hooks Removed");
      const secret = newSecret();
      const { id } = dataOrThrow(await subscribe(member, { secret }));
      const removed = await mcpClient(admin.accessToken).callTool("remove_member", { email: await emailOf(member) });
      expect(removed.result.isError, textOf(removed)).toBeFalsy();
      // remove_member ends them at once, and says so; each address is told from the queue.
      expect(dataOf<{ webhooksEnded: number }>(removed).webhooksEnded).toBe(1);
      expect(textOf(removed)).toContain("Their webhook subscription to the company's events ended, and each address is told so.");
      await order(admin);
      await runEventQueue();
      expect(internet.events()).toEqual([]);
      const [told] = internet.controls("terminated");
      expect(told?.json).toEqual({ type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } } });
      expect(told?.headers["x-mcp-subscription-id"]).toBe(id);
      expect(told && (await signedWith(told, secret))).toBe(true);
      // Ended for good: the next order is handed to nobody.
      await order(admin);
      await runEventQueue();
      expect(internet.hits.filter((hit) => hit.json.type !== "verification")).toHaveLength(1);
    });
  });

  it("hands nothing to a person who is no longer a member, however they left, and ends their subscriptions", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Left Quietly");
      const member = await memberOf(admin, "Hooks Left Quietly");
      dataOrThrow(await subscribe(member, {}));
      // They leave without remove_member: only their membership is gone, and nothing else is told.
      await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(member.userId, admin.orgId).run();
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      // The hand-out looks first: no delivery for them, and their subscription ends, with its address told.
      const after = takeEventMessages();
      expect(after.map((message) => message.kind)).toEqual(["terminate"]);
      await deliverEvents(after);
      expect(internet.events()).toEqual([]);
      expect(internet.controls("terminated")).toHaveLength(1);
    });
  });

  it("POSTs nothing for a person who left after their delivery was put on the queue, however they left", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Left Later");
      const member = await memberOf(admin, "Hooks Left Later");
      dataOrThrow(await subscribe(member, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const deliveries = takeEventMessages();
      expect(deliveries.map((message) => message.kind)).toEqual(["deliver"]);
      await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(member.userId, admin.orgId).run();
      // The delivery looks right before its POST.
      await deliverEvents(deliveries);
      await runEventQueue();
      expect(internet.events()).toEqual([]);
      expect(internet.controls("terminated")).toHaveLength(1);
    });
  });

  it("does not POST a delivery that was already on the queue when its member was removed", async () => {
    await withFakeInternet(async (internet) => {
      const admin = await userWithSampleData("Hooks Removed Later");
      const member = await memberOf(admin, "Hooks Removed Later");
      dataOrThrow(await subscribe(member, {}));
      takeEventMessages();
      await order(admin);
      await deliverEvents(takeEventMessages());
      const deliveries = takeEventMessages();
      expect(deliveries).toHaveLength(1);
      await mcpClient(admin.accessToken).callTool("remove_member", { email: await emailOf(member) });
      await deliverEvents(deliveries);
      await runEventQueue();
      expect(internet.events()).toEqual([]);
      expect(internet.controls("terminated")).toHaveLength(1);
    });
  });
});
