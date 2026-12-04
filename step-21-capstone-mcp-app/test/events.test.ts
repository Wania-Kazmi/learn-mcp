// The Events extension (see src/events.ts and src/event-methods.ts): the one
// event type, stock.low, read by poll.
//
// An event is a low-stock alert, read back. A chat app that supports the
// extension asks events/poll for everything after its cursor. These tests
// are that chat app: they say what the stock was, change it, and look at
// what the poll gives.

import { beforeAll, describe, expect, it } from "vitest";
import { EVENTS_EXTENSION, POLL_EVERY_MS } from "../src/events";
import { type User, memberOf, userWithSampleData } from "./companies";
import { type RpcReply, mcpClient, textOf } from "./mcp";
import { DISTRIBUTOR } from "./sample";

type Occurrence = { eventId: string; name: string; timestamp: string; data: Record<string, unknown> };
type Poll = { events: Occurrence[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number };

let manager: User;
let staff: Awaited<ReturnType<typeof memberOf>>;
let other: User;

const poll = (who: { accessToken: string }, params: Record<string, unknown> = {}): Promise<RpcReply<Poll>> => mcpClient(who.accessToken).send<Poll>("events/poll", { name: "stock.low", ...params });
async function polled(who: { accessToken: string }, params: Record<string, unknown> = {}): Promise<Poll> {
  const reply = await poll(who, params);
  if (!reply.result) throw new Error(`events/poll was refused: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
/** Records goods out as one of the staff. */
async function goodsOut(sku: string, units: number): Promise<void> {
  const reply = await mcpClient(staff.accessToken).callTool("record_stock_movement", { kind: "goods_out", lines: [{ product: sku, units }] });
  expect(reply.result.isError, textOf(reply)).toBeFalsy();
}

beforeAll(async () => {
  manager = await userWithSampleData("Event Manager");
  staff = await memberOf(manager, "Event Manager");
  other = await userWithSampleData("Another Company");
});

describe("what the server says it has", () => {
  it("names the Events extension among its capabilities, beside MCP Apps", async () => {
    const discovered = await mcpClient(manager.accessToken).ask<{ capabilities?: { extensions?: Record<string, unknown> } }>("server/discover");
    expect(Object.keys(discovered.capabilities?.extensions ?? {})).toEqual(expect.arrayContaining([EVENTS_EXTENSION, "io.modelcontextprotocol/ui"]));
  });

  it("lists one event type, stock.low, delivered by poll, with no arguments and a small payload", async () => {
    const { events } = await mcpClient(staff.accessToken).ask<{ events: { name: string; description: string; delivery: string[]; inputSchema: Record<string, unknown>; payloadSchema: { properties?: Record<string, unknown> } }[] }>("events/list");
    expect(events.map((event) => event.name)).toEqual(["stock.low"]);
    const [event] = events;
    expect(event?.delivery).toEqual(["poll"]);
    expect(event?.description).toContain("became low");
    // A subscription asks for nothing: no field at all, and none may be added.
    expect(event?.inputSchema).toMatchObject({ type: "object", properties: {}, additionalProperties: false });
    expect(Object.keys(event?.payloadSchema.properties ?? {})).toEqual(["alert", "sku", "name", "unit", "on_hand", "reorder_level", "movement", "kind"]);
    // Nothing in the payload is a cost, a supplier, a note or a person.
    for (const field of Object.keys(event?.payloadSchema.properties ?? {})) expect(field).not.toMatch(/cost|supplier|note|email|user|by/i);
  });
});

describe("events/poll", () => {
  it("starts from now when no cursor is sent: no events, and a cursor to come back with", async () => {
    const first = await polled(staff);
    expect(first).toMatchObject({ events: [], cursor: expect.stringMatching(/^v2\.\d+\.[A-Za-z0-9_-]+$/), truncated: false, hasMore: false, nextPollMs: POLL_EVERY_MS });
    // The sample's past alerts are not events for somebody who starts listening today.
    expect((await polled(staff, { cursor: first.cursor })).events).toEqual([]);
  });

  it("gives each product that became low since the cursor, once, oldest first", async () => {
    const start = (await polled(staff)).cursor;
    // Green tea: 39 on hand, level 30. Mango juice: 28, level 25.
    await goodsOut("TEA-GRN-100", 10);
    await goodsOut("JUICE-MNG-12", 3);
    // Sugar is far above its level: no event.
    await goodsOut("SUGAR-5", 1);

    const read = await polled(staff, { cursor: start });
    expect(read).toMatchObject({ truncated: false, hasMore: false, nextPollMs: POLL_EVERY_MS });
    expect(read.events).toEqual([
      {
        eventId: `stock.low:${DISTRIBUTOR.alerts + 1}`,
        name: "stock.low",
        timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
        data: { alert: DISTRIBUTOR.alerts + 1, sku: "TEA-GRN-100", name: "Green Tea 100 Bags", unit: "box", on_hand: 29, reorder_level: 30, movement: DISTRIBUTOR.movements + 1, kind: "goods_out" },
      },
      {
        eventId: `stock.low:${DISTRIBUTOR.alerts + 2}`,
        name: "stock.low",
        timestamp: expect.any(String),
        data: { alert: DISTRIBUTOR.alerts + 2, sku: "JUICE-MNG-12", name: "Mango Juice 1L x12", unit: "carton", on_hand: 25, reorder_level: 25, movement: DISTRIBUTOR.movements + 2, kind: "goods_out" },
      },
    ]);

    // From the new cursor there is nothing more, and the same old cursor gives the same two again: the server keeps nothing.
    expect((await polled(staff, { cursor: read.cursor })).events).toEqual([]);
    expect((await polled(staff, { cursor: start })).events.map((event) => event.eventId)).toEqual(read.events.map((event) => event.eventId));
  });

  it("gives no more than is asked for at once, and says that more is to come", async () => {
    const start = (await polled(manager)).cursor;
    // Ghee: 124 on hand, level 40. Turmeric: 76, level 40. Black tea: 79, level 45.
    await goodsOut("GHEE-2-5", 90);
    await goodsOut("TURM-400", 40);
    await goodsOut("TEA-BLK-950", 40);

    const first = await polled(manager, { cursor: start, maxEvents: 2 });
    expect(first.events.map((event) => event.data.sku)).toEqual(["GHEE-2-5", "TURM-400"]);
    expect(first.hasMore).toBe(true);
    const rest = await polled(manager, { cursor: first.cursor, maxEvents: 2 });
    expect(rest.events.map((event) => event.data.sku)).toEqual(["TEA-BLK-950"]);
    expect(rest.hasMore).toBe(false);
    // A wish out of range is taken as the nearest this server gives, not refused.
    expect((await polled(manager, { cursor: start, maxEvents: 0 })).events).toHaveLength(1);
    expect((await polled(manager, { cursor: start, maxEvents: 5000 })).events).toHaveLength(3);
  });

  it("leaves out what is older than the chat app wants, and says that it did", async () => {
    const start = (await polled(staff)).cursor;
    // Dish soap: 62 on hand, level 40.
    await goodsOut("SOAP-DISH-1", 30);

    const none = await polled(staff, { cursor: start, maxAgeMs: 0 });
    expect(none.events).toEqual([]);
    expect(none.truncated).toBe(true);
    const all = await polled(staff, { cursor: start, maxAgeMs: 60_000 });
    expect(all.events.map((event) => event.data.sku)).toEqual(["SOAP-DISH-1"]);
    expect(all.truncated).toBe(false);
  });

  it("refuses a cursor that was made for somebody else, for another company, or changed", async () => {
    const mine = (await polled(staff)).cursor;
    const managers = (await polled(manager)).cursor;
    const theirs = (await polled(other)).cursor;
    const [version, note, seal] = mine.split(".");

    for (const [who, cursor] of [
      [staff, managers],
      [staff, theirs],
      [other, mine],
      [staff, `${version}.${Number(note) - 60}.${seal}`],
      [staff, "not-a-cursor"],
      [staff, "x".repeat(150)],
    ] as const) {
      const reply = await poll(who, { cursor });
      expect(reply.result, cursor).toBeUndefined();
      expect(reply.error, cursor).toMatchObject({ code: -32602, data: { reason: "The cursor is not one this server gave you for this event. Send null to start from now." } });
    }
  });

  it("refuses an event it does not have, and arguments the event does not take", async () => {
    const unknown = await mcpClient(staff.accessToken).send("events/poll", { name: "order.created" });
    expect(unknown.error).toMatchObject({ code: -32023, message: "NotFound", data: { kind: "event" } });

    for (const args of [{ min_units: 5 }, { company_id: other.orgId }, { org_id: other.orgId }]) {
      const reply = await poll(staff, { arguments: args });
      expect(reply.error, JSON.stringify(args)).toMatchObject({ code: -32602, data: { reason: "The arguments do not fit the inputSchema of stock.low (events/list): it takes none." } });
    }
    // No arguments, said either way, are fine.
    expect((await poll(staff, { arguments: {} })).error).toBeUndefined();
  });

  it("wants the event named in the Mcp-Name header too, as the extension requires", async () => {
    const client = mcpClient(staff.accessToken);
    const wrong = await client.raw("events/poll", { name: "stock.low" }, 9001, { "Mcp-Name": "tools.other" });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ id: 9001, error: { code: -32020, message: "HeaderMismatch", data: { header: "Mcp-Name" } } });
    // The header in the transport's base64 form is read as what it stands for.
    const encoded = await client.raw("events/poll", { name: "stock.low" }, 9002, { "Mcp-Name": `=?base64?${btoa("stock.low")}?=` });
    expect(encoded.status).toBe(200);
  });
});

describe("the delivery modes this server does not offer", () => {
  it("answers a webhook subscription, its ending and a push stream in the extension's words for that", async () => {
    const client = mcpClient(manager.accessToken);
    for (const [method, value, params] of [
      ["events/subscribe", "webhook", { name: "stock.low", delivery: { mode: "webhook", url: "https://hooks.example/stockroom", secret: "whsec_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0" } }],
      ["events/unsubscribe", "webhook", { name: "stock.low", delivery: { url: "https://hooks.example/stockroom" } }],
      ["events/stream", "push", { name: "stock.low" }],
    ] as const) {
      const reply = await client.send(method, params);
      expect(reply.result, method).toBeUndefined();
      expect(reply.error, method).toMatchObject({ code: -32026, message: "Unsupported", data: { feature: "deliveryMode", value } });
      expect(JSON.stringify(reply.error), method).toContain("events/poll");
    }
  });
});
