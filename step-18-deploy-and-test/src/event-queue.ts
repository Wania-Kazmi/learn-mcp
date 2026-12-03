// The queue of event deliveries (step 15): handing the company's new events
// to its webhook subscriptions, and POSTing each one.
//
// WHY A QUEUE. create_order records its events in the sales database, in its
// own transaction, and then puts one small message on this queue and
// answers. Everything slow happens here, later: looking up who subscribes,
// and POSTing to their addresses, which may be slow or down. A slow endpoint
// never holds up an order.
//
// FOUR KINDS OF MESSAGE, each handled in an invocation of its own (the
// queue's batch size is 1: the Free plan allows 50 calls out of one
// invocation, and a message must fit in them alone).
//
//   fan-out    "the company's log has something new". The consumer asks the
//              company's own object who subscribes, asks each person's object
//              for their subscriptions, reads the new events from the log,
//              notes in each person's object which events go out (one call
//              per person), and puts one deliver message on the queue for
//              each. At most 5 people and 100 deliveries a message: about 20
//              calls. A group of people with more to do goes again, in a
//              message of its own, and the next group in another.
//   deliver    "POST this event to this subscription". The consumer checks
//              that the subscriber is still a member of the company, signs the
//              event and POSTs it (webhooks.ts). A failure is tried again
//              later, 5 times in all over about 8 minutes, and then given up:
//              the subscription's status says so (lastError, failedSince),
//              and the event stays in the log for 7 days, for
//              list_recent_events and for a poll from an earlier cursor.
//   gap        "tell this subscription's address to start again from here".
//              Sent once when a subscription is found ahead of the company's
//              log, which was replaced (the company moved to another
//              database), with a cursor from the log's head, as the extension
//              asks. Tried again as a delivery is.
//   terminate  "tell this ended subscription's address that it ended". Sent
//              once for each subscription of a person who is no longer a
//              member of the company, as the extension asks.
//
// THE TENANT ENVELOPE. Every message carries the company, a person and the
// request that started it. A fan-out acts for nobody: it is the server's own
// bookkeeping ("event-delivery" in the log), and reads the log of the
// envelope's company only; the person in its envelope is only the one whose
// order caused it, for the log. A deliver, gap or terminate message carries
// the SUBSCRIBER, and a delivery or gap acts for them: their membership is
// looked up in the database right before the POST.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { currentRole } from "./companies";
import { sendEventMessages } from "./event-sending";
import { EVENT_NAMES, type EventArguments, type EventName, type LoggedEvent, type Occurrence, cursorFor, eventsAfter, headOf, wanted } from "./events";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { companyState, stateOf } from "./my-state";
import { type TenantContext, type TenantEnvelope, tenantEnvelopeSchema, tenantKey } from "./tenant";
import { routerFor } from "./tenant-router";
import type { Caller } from "./user-state";
import type { QueuedNote } from "./webhook-book";
import { messageId, postSigned } from "./webhooks";

/** The queue the deliveries travel on, and its dead-letter queue, in production. The names must be the names in wrangler.jsonc. Staging's are named after its own Worker (see queue-roles.ts). */
export const EVENT_QUEUE = "learn-mcp-step-18-events";
export const EVENT_DEAD_LETTER_QUEUE = "learn-mcp-step-18-events-dlq";
/** How often one POST is tried before it is given up. */
export const DELIVERY_TRIES = 5;
/** How many people one fan-out message looks after. */
export const PEOPLE_A_MESSAGE = 5;
/** How many events of the log one fan-out message reads. */
export const EVENTS_A_FAN_OUT = 100;
/** How many deliveries one fan-out message puts on the queue: one call to the queue. */
export const DELIVERIES_A_FAN_OUT = 100;
/** The identity of the work that hands events out: nobody's, and the log says so. */
export const DELIVERY_IDENTITY = "event-delivery";

const occurrenceSchema = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/),
  name: z.enum(EVENT_NAMES),
  timestamp: z.string().max(40),
  data: z.record(z.string(), z.unknown()),
});

const fanOutSchema = z.strictObject({
  kind: z.literal("fan-out"),
  envelope: tenantEnvelopeSchema,
  // People are looked after in the order of their ids, PEOPLE_A_MESSAGE at a time. "after" says where this group starts.
  after: z.string().max(100).optional(),
  // A group that goes again because it had more to do. It does not start the next group: its first pass did.
  again: z.literal(true).optional(),
});

const deliverSchema = z.strictObject({
  kind: z.literal("deliver"),
  // The SUBSCRIBER's envelope.
  envelope: tenantEnvelopeSchema,
  key: z.string().regex(/^[0-9a-f]{64}$/),
  position: z.number().int().min(1),
  webhookId: z.string().regex(/^msg_[0-9a-f]{32}$/),
  occurrence: occurrenceSchema,
});

const gapSchema = z.strictObject({
  kind: z.literal("gap"),
  // The SUBSCRIBER's envelope.
  envelope: tenantEnvelopeSchema,
  key: z.string().regex(/^[0-9a-f]{64}$/),
  // The log's head, where the subscription starts again.
  position: z.number().int().min(0),
  webhookId: z.string().regex(/^msg_[0-9a-f]{32}$/),
});

const terminateSchema = z.strictObject({
  kind: z.literal("terminate"),
  // The envelope of the person whose subscription ended.
  envelope: tenantEnvelopeSchema,
  key: z.string().regex(/^[0-9a-f]{64}$/),
});

/** A message is checked in full when it comes off the queue: anything that is not exactly one of ours is set aside. */
export const eventMessageSchema = z.discriminatedUnion("kind", [fanOutSchema, deliverSchema, gapSchema, terminateSchema]);
export type FanOutMessage = z.infer<typeof fanOutSchema>;
export type DeliverMessage = z.infer<typeof deliverSchema>;
export type GapMessage = z.infer<typeof gapSchema>;
export type TerminateMessage = z.infer<typeof terminateSchema>;
export type EventMessage = FanOutMessage | DeliverMessage | GapMessage | TerminateMessage;

function logLine(fields: Record<string, unknown>, failed = false): void {
  const line = JSON.stringify(fields);
  if (failed) console.error(line);
  else console.log(line);
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * The webhook-id of one event (or one gap) on one subscription: always the
 * same, however often it is planned or tried, so that an endpoint can tell a
 * copy from a new message. Not the event's own id, which is shared by every
 * subscription.
 */
export async function webhookIdOf(subscriptionId: string, position: number, kind: "event" | "gap" = "event"): Promise<string> {
  return `msg_${hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${subscriptionId}:${kind}:${position}`))).slice(0, 32)}`;
}

/**
 * Asks for the company's new events to be handed out. Called after an order
 * was recorded, and after a new subscription. Never throws: the events are
 * in the log either way, and a failure here is logged.
 */
export async function handOut(envelope: TenantEnvelope): Promise<boolean> {
  try {
    await sendEventMessages([{ kind: "fan-out", envelope }]);
    return true;
  } catch (error) {
    logLine({ event: "events_not_handed_out", tenant: tenantKey({ orgId: envelope.orgId }), user: envelope.userId, request: envelope.requestId, ...safeToLog(error) }, true);
    return false;
  }
}

/**
 * The context the fan-out reads the log with: the envelope's company and its
 * database. A TenantContext must name a person and a role, so it carries the
 * envelope's and "member", but nothing reads them: the log is the company's,
 * and row-level security keeps the reads to it (forTenant sets only the
 * company). No person's authority is used, and the log line says
 * "event-delivery".
 */
async function deliveryContext(envelope: TenantEnvelope): Promise<TenantContext> {
  const route = await routerFor(env)(envelope.orgId);
  return { ...envelope, ...route, role: "member", app: DELIVERY_IDENTITY };
}

/**
 * Ends every subscription of a person who is no longer a member of the
 * company: off the company's lists, and a "terminate" message on the queue for
 * each, to tell its address once. Used by the queue, which finds such a person
 * at a hand-out or a delivery, and by remove_member, at once. Returns how many
 * subscriptions ended.
 */
export async function endSubscriptionsOf(caller: Caller, requestId: string): Promise<number> {
  const { keys } = await stateOf(caller).webhookEndAll(caller);
  await companyState(caller).companyForgetSubscriber(caller.orgId, [...EVENT_NAMES], caller.userId);
  if (keys.length > 0) await sendEventMessages(keys.map((key) => ({ kind: "terminate", envelope: { orgId: caller.orgId, userId: caller.userId, requestId }, key })));
  logLine({ event: "event_subscriptions_ended", tenant: tenantKey(caller), user: caller.userId, request: requestId, actor: DELIVERY_IDENTITY, why: "not-a-member", ended: keys.length });
  return keys.length;
}

// ---------------------------------------------------------------------------
// fan-out
// ---------------------------------------------------------------------------

type Subscription = { key: string; id: string; name: EventName; args: EventArguments; queuedThrough: number };
type Plan = { caller: Caller; events: Map<string, { id: string; events: LoggedEvent[]; throughBefore: number }> };

async function fanOut(message: FanOutMessage): Promise<{ people: number; deliveries: number; gaps: number; ended: number; more: boolean }> {
  const { envelope } = message;
  const lists = await companyState(envelope).companySubscribers(envelope.orgId, [...EVENT_NAMES]);
  const everybody = [...new Set(lists.flatMap((list) => list.people))].sort();
  const people = everybody.filter((userId) => message.after === undefined || userId > message.after).slice(0, PEOPLE_A_MESSAGE);
  if (people.length === 0) return { people: 0, deliveries: 0, gaps: 0, ended: 0, more: false };

  // Who still subscribes, and to what. Somebody who is no longer a member is ended here.
  const feeds: { caller: Caller; subs: Subscription[] }[] = [];
  let ended = 0;
  for (const userId of people) {
    const caller = { orgId: envelope.orgId, userId };
    if ((await currentRole(env.DB, envelope.orgId, userId)) === null) {
      ended += await endSubscriptionsOf(caller, envelope.requestId);
      continue;
    }
    const subs = await stateOf(caller).webhookFeed(caller);
    if (subs.length > 0) feeds.push({ caller, subs });
  }

  const next: FanOutMessage[] = [];
  // The next group of people, started once, by this group's first pass.
  if (!message.again && everybody.some((userId) => userId > (people.at(-1) ?? ""))) next.push({ kind: "fan-out", envelope, after: people.at(-1) });

  const plans: Plan[] = [];
  const deliveries: (DeliverMessage | GapMessage)[] = [];
  if (feeds.length > 0) {
    // One read of the log for everybody in this message: from the oldest position any of them still needs.
    const from = Math.min(...feeds.flatMap((feed) => feed.subs.map((sub) => sub.queuedThrough)));
    const tenant = await deliveryContext(envelope);
    const { events, lastPosition, full } = await forTenant(tenant, async (db) => {
      // The head FIRST: every event up to it is committed, and is read below. An event committed after it waits
      // for the next fan-out, instead of being stepped over.
      const head = await headOf(db, tenant.orgId);
      const read = await eventsAfter(db, tenant.orgId, from, EVENTS_A_FAN_OUT);
      return { events: read.filter((event) => event.position <= head.lastPosition), lastPosition: head.lastPosition, full: read.length === EVENTS_A_FAN_OUT };
    });
    // Every subscription has now been looked at up to the newest event read, or up to the head when there were fewer.
    const lookedAt = full ? (events.at(-1)?.position ?? from) : lastPosition;
    let room = DELIVERIES_A_FAN_OUT;
    let more = full;

    for (const feed of feeds) {
      const notes: QueuedNote[] = [];
      const plan: Plan = { caller: feed.caller, events: new Map() };
      const ids = new Map(feed.subs.map((sub) => [sub.key, sub.id]));
      for (const sub of feed.subs) {
        // Ahead of the log: the company was moved to another database, whose log is newer or older. Start again from its head.
        if (sub.queuedThrough > lastPosition) {
          notes.push({ key: sub.key, through: lastPosition, positions: [], reset: true });
          continue;
        }
        if (lookedAt <= sub.queuedThrough) continue;
        const theirs = events.filter((event) => event.position > sub.queuedThrough && wanted(sub.name, sub.args, event));
        const taken = theirs.slice(0, room);
        room -= taken.length;
        // Out of room: this subscription has been looked at only up to its last event that fits. The rest go next time.
        const cut = taken.length < theirs.length;
        if (cut) more = true;
        notes.push({ key: sub.key, through: cut ? (taken.at(-1)?.position ?? sub.queuedThrough) : lookedAt, positions: taken.map((event) => event.position) });
        plan.events.set(sub.key, { id: sub.id, events: taken, throughBefore: sub.queuedThrough });
      }
      if (notes.length === 0) continue;
      // Noted as on their way FIRST, then put on the queue: a deliver message that arrives before its note would be
      // taken for one already done. Only the positions noted now go: another hand-out may have sent the others.
      const added = await stateOf(feed.caller).webhookQueued(feed.caller, notes);
      const subscriber = { orgId: feed.caller.orgId, userId: feed.caller.userId, requestId: envelope.requestId };
      for (const { key, reset } of added) {
        // Reset now, by this hand-out: its address is told to start again from the head, once.
        const id = ids.get(key);
        if (reset && id) deliveries.push({ kind: "gap", envelope: subscriber, key, position: lastPosition, webhookId: await webhookIdOf(id, lastPosition, "gap") });
      }
      for (const { key, added: positions } of added) {
        const planned = plan.events.get(key);
        if (!planned) continue;
        const going = planned.events.filter((event) => positions.includes(event.position));
        for (const event of going) {
          deliveries.push({
            kind: "deliver",
            envelope: subscriber,
            key,
            position: event.position,
            webhookId: await webhookIdOf(planned.id, event.position),
            occurrence: { eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data },
          });
        }
        plan.events.set(key, { ...planned, events: going });
      }
      plans.push(plan);
    }
    // This group goes again for the rest, in a message of its own.
    if (more) next.push({ kind: "fan-out", envelope, ...(message.after === undefined ? {} : { after: message.after }), again: true });
  }

  try {
    await sendEventMessages([...deliveries, ...next]);
  } catch (error) {
    // The queue refused them: the notes are taken back, so that the next hand-out sends them again.
    for (const plan of plans) {
      const back = [...plan.events].map(([key, planned]) => ({ key, positions: planned.events.map((event) => event.position), throughBefore: planned.throughBefore }));
      await stateOf(plan.caller).webhookUnqueued(plan.caller, back);
    }
    throw error;
  }
  return { people: people.length, deliveries: deliveries.filter((message) => message.kind === "deliver").length, gaps: deliveries.filter((message) => message.kind === "gap").length, ended, more: next.length > 0 };
}

// ---------------------------------------------------------------------------
// deliver
// ---------------------------------------------------------------------------

type Delivered = { outcome: "delivered" | "dropped" | "given-up" | "ended"; problem?: string } | { outcome: "retry"; problem: string; inSeconds: number };

/** How long to wait before the next try of a POST: 30 seconds, then 1, 2 and 4 minutes. */
export const retryDelay = (attempts: number) => Math.min(240, 30 * 2 ** Math.max(0, attempts - 1));

async function deliver(message: DeliverMessage, attempts: number): Promise<Delivered> {
  const caller = { orgId: message.envelope.orgId, userId: message.envelope.userId };
  // Right before the POST: is the subscriber still a member of the company?
  if ((await currentRole(env.DB, caller.orgId, caller.userId)) === null) {
    await endSubscriptionsOf(caller, message.envelope.requestId);
    return { outcome: "ended" };
  }
  const theirs = stateOf(caller);
  const start = await theirs.webhookBeginDelivery(caller, message.key, message.position);
  // Gone: the subscription was removed or ran out. Done: this message came twice, and the first was delivered.
  if (start.state === "gone" || start.state === "done") return { outcome: "dropped", problem: start.state };
  if (start.state === "busy") return { outcome: "retry", problem: "busy", inSeconds: 60 };

  const occurrence: Occurrence & { cursor: string } = { ...message.occurrence, cursor: await cursorFor(caller, start.name, start.args, start.cursorPosition) };
  const posted = await postSigned(start.url, start.id, start.secrets, message.webhookId, JSON.stringify(occurrence));
  if (posted.ok) {
    await theirs.webhookEndDelivery(caller, message.key, message.position, { outcome: "delivered" });
    return { outcome: "delivered" };
  }
  if (posted.retry && attempts < DELIVERY_TRIES) {
    await theirs.webhookEndDelivery(caller, message.key, message.position, { outcome: "failed", problem: posted.problem });
    return { outcome: "retry", problem: posted.problem, inSeconds: retryDelay(attempts) };
  }
  await theirs.webhookEndDelivery(caller, message.key, message.position, { outcome: "given-up", problem: posted.problem });
  return { outcome: "given-up", problem: posted.problem };
}

// ---------------------------------------------------------------------------
// gap
// ---------------------------------------------------------------------------

/** Tells a subscription's address to start again from the log's head: {"type":"gap","cursor":...}, as the extension asks. */
async function sendGap(message: GapMessage, attempts: number): Promise<Delivered> {
  const caller = { orgId: message.envelope.orgId, userId: message.envelope.userId };
  if ((await currentRole(env.DB, caller.orgId, caller.userId)) === null) {
    await endSubscriptionsOf(caller, message.envelope.requestId);
    return { outcome: "ended" };
  }
  const target = await stateOf(caller).webhookTarget(caller, message.key);
  if (!target) return { outcome: "dropped", problem: "gone" };
  const body = JSON.stringify({ type: "gap", cursor: await cursorFor(caller, target.name, target.args, message.position) });
  const posted = await postSigned(target.url, target.id, target.secrets, message.webhookId, body);
  if (posted.ok) return { outcome: "delivered" };
  if (posted.retry && attempts < DELIVERY_TRIES) return { outcome: "retry", problem: posted.problem, inSeconds: retryDelay(attempts) };
  return { outcome: "given-up", problem: posted.problem };
}

// ---------------------------------------------------------------------------
// terminate
// ---------------------------------------------------------------------------

/** The "terminated" message the extension asks for when a subscription ends because its person lost access. */
const TERMINATED = JSON.stringify({ type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } } });

/** Tells an ended subscription's address that it ended: once, with no second try, as the subscription is gone either way. */
async function terminate(message: TerminateMessage): Promise<{ outcome: "told" | "not-told" | "gone"; problem?: string }> {
  const caller = { orgId: message.envelope.orgId, userId: message.envelope.userId };
  const ending = await stateOf(caller).webhookTakeEnding(caller, message.key);
  if (!ending) return { outcome: "gone" };
  const told = await postSigned(ending.url, ending.id, ending.secrets, messageId("terminated"), TERMINATED);
  return told.ok ? { outcome: "told" } : { outcome: "not-told", problem: told.problem };
}

// ---------------------------------------------------------------------------
// The consumers
// ---------------------------------------------------------------------------

const whoOf = (message: { envelope: TenantEnvelope }) => ({ tenant: tenantKey({ orgId: message.envelope.orgId }), request: message.envelope.requestId });

/** The queue's consumer. Each message is handled on its own: one that fails does not hold up the others. */
export async function consumeEvents(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const started = Date.now();
    const parsed = eventMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      logLine({ event: "event_message", tenant: "unknown", outcome: "not-ours", attempt: message.attempts }, true);
      continue;
    }
    const body = parsed.data;
    try {
      if (body.kind === "fan-out") {
        const done = await fanOut(body);
        message.ack();
        logLine({ event: "event_fan_out", ...whoOf(body), actor: DELIVERY_IDENTITY, ...done, attempt: message.attempts, ms: Date.now() - started });
      } else if (body.kind === "terminate") {
        const done = await terminate(body);
        message.ack();
        logLine({ event: "event_terminated", ...whoOf(body), user: body.envelope.userId, actor: DELIVERY_IDENTITY, ...done, ms: Date.now() - started });
      } else {
        const done = body.kind === "gap" ? await sendGap(body, message.attempts) : await deliver(body, message.attempts);
        if (done.outcome === "retry") message.retry({ delaySeconds: done.inSeconds });
        else message.ack();
        logLine(
          {
            event: body.kind === "gap" ? "event_gap" : "event_delivery",
            ...whoOf(body),
            user: body.envelope.userId,
            ...(body.kind === "deliver" ? { name: body.occurrence.name } : {}),
            position: body.position,
            outcome: done.outcome,
            ...(done.problem ? { problem: done.problem } : {}),
            attempt: message.attempts,
            ms: Date.now() - started,
          },
          done.outcome === "given-up",
        );
      }
    } catch (error) {
      // An object, the sales database or the queue did not answer. Tried again later; after that, the dead-letter queue.
      message.retry({ delaySeconds: 60 });
      logLine({ event: `event_${body.kind.replace("-", "_")}`, ...whoOf(body), outcome: "retry", attempt: message.attempts, ...safeToLog(error) }, true);
    }
  }
}

/** The dead-letter queue's consumer: a delivery that kept failing is given up, so that it no longer holds the cursor back. */
export async function consumeDeadEvents(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const parsed = eventMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      logLine({ event: "event_dead_letter", tenant: "unknown", outcome: "not-ours" }, true);
      continue;
    }
    const body = parsed.data;
    try {
      if (body.kind === "deliver") {
        const caller = { orgId: body.envelope.orgId, userId: body.envelope.userId };
        await stateOf(caller).webhookEndDelivery(caller, body.key, body.position, { outcome: "given-up", problem: null });
      }
      message.ack();
      logLine({ event: "event_dead_letter", ...whoOf(body), kind: body.kind, outcome: "given-up" }, true);
    } catch (error) {
      message.retry({ delaySeconds: 60 });
      logLine({ event: "event_dead_letter", ...whoOf(body), kind: body.kind, outcome: "retry", ...safeToLog(error) }, true);
    }
  }
}
