// The Events extension's methods (step 15): events/list, events/poll,
// events/subscribe and events/unsubscribe, on the same /mcp as the tools.
//
//   events/list         the two event types, what a subscription may ask for,
//                       what an event holds, and how it can be delivered
//   events/poll         the events after a cursor: the chat app asks again
//                       every 30 seconds. The server keeps nothing for it.
//   events/subscribe    a webhook: "POST these events to this https address".
//                       Kept in the person's own Durable Object for at most a
//                       day, and made again by asking again (see
//                       webhook-book.ts). The address must first show that it
//                       wants them (webhooks.ts).
//   events/unsubscribe  ends a webhook subscription at once.
//   events/stream       push delivery. Not offered: it keeps one request open
//                       for as long as the chat app listens, which the Free
//                       plan's CPU time for one request does not suit, and no
//                       client listed in the extensions' client matrix uses it
//                       with a remote server. The answer says so (Unsupported).
//
// THE COMPANY AND THE PERSON come from the verified token, as for every tool:
// a chat app names an event and its arguments, never a company. Any member of
// a company may hear of its orders and its monthly sales, as list_orders and
// get_sales_summary show them. A cursor or a subscription is the person's own,
// in the company they connected as: a cursor sent by anybody else does not fit
// (see cursorFor in events.ts), and a subscription is kept in their own object.
//
// ERRORS are the extension's (its Error Handling table), with the reason in
// data.reason. A failure of the server's own is answered in fixed words, never
// with what the database said.

import { type McpServer, ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type AuditOutcome, recordAudit } from "./audit";
import { handOut } from "./event-queue";
import {
  EVENTS_A_POLL,
  type EventArguments,
  type EventName,
  MOST_EVENTS_A_POLL,
  POLL_EVERY_MS,
  argumentsOf,
  canonicalArguments,
  cursorFor,
  eventDescriptors,
  headOf,
  isEventName,
  pollEvents,
  positionOf,
  replayStart,
} from "./events";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { callerOf, companyState, myState } from "./my-state";
import { type TenantContext, envelopeOf, tenantKey } from "./tenant";
import { CHALLENGES_A_HOUR, MOST_WEBHOOKS, grantedTtl } from "./webhook-book";
import { addressProblem, secretBytes, verifyEndpoint } from "./webhooks";
import { checkWriteLimit } from "./write-limit";

/** The extension's error codes (its Error Handling table). */
export const NOT_FOUND = -32023;
export const FORBIDDEN = -32024;
export const RESOURCE_EXHAUSTED = -32025;
export const UNSUPPORTED = -32026;
export const CALLBACK_ENDPOINT_ERROR = -32027;

/** The longest a chat app may look back with maxAgeMs: the 7 days the log keeps. A longer one is taken as 7 days. */
const MOST_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What a failure of the server's own is answered with: an object, the queue
 * or the sales database did not answer. Fixed words, never what any of them
 * said.
 */
export const EVENTS_NOT_ANSWERED = "The server could not answer this events request just now. Try again in a moment.";

const notFound = (kind: "event" | "subscription", reason: string) => new ProtocolError(NOT_FOUND, "NotFound", { kind, reason });
const invalid = (reason: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid params", { reason });

/** The event name, which must be one of this server's. */
function eventNamed(name: string): EventName {
  if (!isEventName(name)) throw notFound("event", `There is no event type named ${JSON.stringify(name.slice(0, 100))}. events/list gives the ones there are.`);
  return name;
}

/** The subscription's arguments, checked against its event type. */
function argumentsFor(name: EventName, args: unknown): EventArguments {
  const checked = argumentsOf(name, args);
  if (!checked) throw invalid(`The arguments do not fit the inputSchema of ${name} (events/list).`);
  return checked;
}

/** The position a cursor stands for: null for "start from now". */
async function cursorPosition(tenant: TenantContext, name: EventName, args: EventArguments, cursor: string | null | undefined): Promise<number | null> {
  if (cursor === null || cursor === undefined) return null;
  const position = await positionOf(tenant, name, args, cursor);
  if (position === null) throw invalid("The cursor is not one this server gave you for this event and these arguments. Send null to start from now.");
  return position;
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

/** The methods that start or end a webhook subscription: each one gets a row in the company's audit log (step 16). */
const AUDITED_METHODS = new Set(["events/subscribe", "events/unsubscribe"]);

/**
 * Runs one events/* method for the caller: turns a failure of the server's
 * own into fixed words, and writes one log line, the company first. The
 * address and the secret of a webhook are never logged, nor put in the audit
 * log: its row names the event only.
 */
async function eventMethod<T>(method: string, tenant: TenantContext, name: string | undefined, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  let outcome = "ok";
  let audited: AuditOutcome = "ok";
  let failure: Record<string, unknown> = {};
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProtocolError) {
      outcome = "refused";
      // A limit that was reached is told apart from a refusal, as tool calls are.
      audited = error.code === RESOURCE_EXHAUSTED ? "limited" : "refused";
      failure = { code: error.code };
      throw error;
    }
    outcome = "failed";
    audited = "failed";
    failure = safeToLog(error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, EVENTS_NOT_ANSWERED);
  } finally {
    // The event name is logged only when it is one of the server's: anything else a chat app sent is not written down.
    const known = name !== undefined && isEventName(name) ? { name } : name !== undefined ? { name: "unknown" } : {};
    console.log(JSON.stringify({ event: "event_call", tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, method, ...known, request: tenant.requestId, outcome, ms: Date.now() - started, ...failure }));
    if (AUDITED_METHODS.has(method)) await recordAudit(tenant, { action: method, outcome: audited, target: known.name ?? null });
  }
}

// The params of each method. Fields the extension may add later, and _meta, are let through. A maxAgeMs, maxEvents
// or ttlMs out of range is not refused: it is taken as the nearest value this server gives (the extension has no
// rejection path for a lifetime, and the others are only wishes).
const listParams = z.object({ cursor: z.string().max(200).optional() }).loose().optional();
const subscriptionFields = {
  name: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()).optional(),
};
const pollParams = z
  .object({
    ...subscriptionFields,
    cursor: z.string().max(200).nullable().optional(),
    maxAgeMs: z.number().int().min(0).optional(),
    maxEvents: z.number().int().optional(),
  })
  .loose();
const subscribeParams = z
  .object({
    ...subscriptionFields,
    delivery: z.object({ mode: z.string().max(20), url: z.string().max(2000), secret: z.string().max(200) }).loose(),
    cursor: z.string().max(200).nullable().optional(),
    maxAgeMs: z.number().int().min(0).optional(),
    ttlMs: z.number().int().min(0).nullable().optional(),
  })
  .loose();
const unsubscribeParams = z
  .object({
    ...subscriptionFields,
    delivery: z.object({ url: z.string().max(2000) }).loose(),
  })
  .loose();
const streamParams = z.object({ name: z.string().max(200).optional() }).loose();

/** A webhook subscription's key (what it listens for and where it delivers) and its routing handle. */
export async function subscriptionIds(tenant: TenantContext, url: string, name: EventName, args: EventArguments) {
  const what = `${url}\n${name}\n${canonicalArguments(args)}`;
  return {
    key: await sha256(what),
    // The extension's id: derived from the person and the subscription key, the same across refreshes.
    id: `sub_${(await sha256(`${tenant.orgId}\n${tenant.userId}\n${what}`)).slice(0, 16)}`,
    urlKey: await sha256(url),
  };
}

/** Registers the Events methods on a server, for the caller a request was verified for. */
export function registerEventMethods(server: McpServer, tenant: TenantContext): void {
  server.server.setRequestHandler("events/list", { params: listParams }, () => eventMethod("events/list", tenant, undefined, async () => ({ events: eventDescriptors() })));

  server.server.setRequestHandler("events/poll", { params: pollParams }, (params) =>
    eventMethod("events/poll", tenant, params.name, async () => {
      const name = eventNamed(params.name);
      const args = argumentsFor(name, params.arguments);
      const after = await cursorPosition(tenant, name, args, params.cursor);
      if (after === null) {
        // Start from now: no events, and a cursor at the head of the log.
        const { lastPosition } = await forTenant(tenant, (db) => headOf(db, tenant.orgId));
        return { events: [], cursor: await cursorFor(tenant, name, args, lastPosition), truncated: false, hasMore: false, nextPollMs: POLL_EVERY_MS };
      }
      const oldest = params.maxAgeMs === undefined ? null : new Date(Date.now() - Math.min(params.maxAgeMs, MOST_AGE_MS)).toISOString();
      const most = Math.min(MOST_EVENTS_A_POLL, Math.max(1, params.maxEvents ?? EVENTS_A_POLL));
      const read = await forTenant(tenant, (db) => pollEvents(db, tenant.orgId, { name, args, after, oldest, most }));
      return {
        events: read.events.map(({ eventId, name: eventName, timestamp, data }) => ({ eventId, name: eventName, timestamp, data })),
        cursor: await cursorFor(tenant, name, args, read.through),
        truncated: read.truncated,
        hasMore: read.hasMore,
        nextPollMs: POLL_EVERY_MS,
      };
    }),
  );

  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, (params) =>
    eventMethod("events/subscribe", tenant, params.name, async () => {
      const name = eventNamed(params.name);
      if (params.delivery.mode !== "webhook") {
        throw invalid('events/subscribe is for webhook delivery: delivery.mode must be "webhook". To poll, call events/poll with no subscribe step.');
      }
      const args = argumentsFor(name, params.arguments);
      const problem = addressProblem(params.delivery.url);
      if (problem) throw invalid(problem);
      if (!secretBytes(params.delivery.secret)) throw invalid('delivery.secret must be "whsec_" followed by the base64 of 24 to 64 random bytes.');
      const refused = await checkWriteLimit(tenant);
      if (refused) throw new ProtocolError(RESOURCE_EXHAUSTED, "ResourceExhausted", { limit: "writes_per_minute", reason: refused });
      const after = await cursorPosition(tenant, name, args, params.cursor);

      // The address in one written form, so that the same address always makes the same subscription.
      const url = new URL(params.delivery.url).href;
      const { key, id, urlKey } = await subscriptionIds(tenant, url, name, args);
      const caller = callerOf(tenant);
      const mine = myState(tenant);
      // Room for it, before any challenge goes out: a person at their limit makes the server POST nothing.
      if (!(await mine.webhookCanSubscribe(caller, key))) {
        throw new ProtocolError(RESOURCE_EXHAUSTED, "ResourceExhausted", { limit: "subscriptions", max: MOST_WEBHOOKS, reason: `You have ${MOST_WEBHOOKS} webhook subscriptions in this company, the most there may be.` });
      }
      // The address shows that it wants deliveries, once a day for this person. A host gets at most CHALLENGES_A_HOUR
      // challenges an hour from the company's people, so that nobody can use this server to flood an address.
      if (!(await mine.webhookIsVerified(caller, urlKey))) {
        if (!(await companyState(tenant).companyChallengeAllowed(tenant.orgId, new URL(url).hostname))) {
          throw new ProtocolError(RESOURCE_EXHAUSTED, "ResourceExhausted", {
            limit: "challenges_per_host",
            max: CHALLENGES_A_HOUR,
            reason: `This host was sent ${CHALLENGES_A_HOUR} challenges in the last hour, the most there may be. Try again later.`,
          });
        }
        const failed = await verifyEndpoint(url, id, params.delivery.secret);
        if (failed) throw new ProtocolError(CALLBACK_ENDPOINT_ERROR, "CallbackEndpointError", { reason: failed });
        await mine.webhookMarkVerified(caller, urlKey);
      }

      const oldest = params.maxAgeMs === undefined || after === null ? null : new Date(Date.now() - Math.min(params.maxAgeMs, MOST_AGE_MS)).toISOString();
      const { start, lastPosition } = await forTenant(tenant, async (db) => ({
        start: await replayStart(db, tenant.orgId, after, oldest),
        lastPosition: (await headOf(db, tenant.orgId)).lastPosition,
      }));
      const answer = await mine.webhookSubscribe(caller, {
        key,
        id,
        url,
        name,
        args,
        secret: params.delivery.secret,
        ttlMs: grantedTtl(params.ttlMs),
        startAfter: start.startAfter,
      });
      if ("refused" in answer) {
        throw new ProtocolError(RESOURCE_EXHAUSTED, "ResourceExhausted", { limit: "subscriptions", max: MOST_WEBHOOKS, reason: `You have ${MOST_WEBHOOKS} webhook subscriptions in this company, the most there may be.` });
      }
      // On the company's list until the subscription runs out: after every subscribe AND every refresh, so that a list
      // that lost the person, for whatever reason, has them again.
      await companyState(tenant).companyNoteSubscriber(tenant.orgId, name, tenant.userId, answer.refreshBefore);
      // A new subscription is always handed out once: an event recorded between the head read above and the list
      // note would otherwise wait for the next order. A refresh only when it is behind the log, or ahead of it: the
      // company's log was replaced (it moved to another database), and the hand-out starts it again from the head.
      if (answer.fresh || answer.queuedThrough !== lastPosition) await handOut(envelopeOf(tenant));
      const ahead = !answer.fresh && answer.watermark > lastPosition;
      return {
        id,
        refreshBefore: new Date(answer.refreshBefore).toISOString(),
        cursor: await cursorFor(tenant, name, args, ahead ? lastPosition : answer.watermark),
        truncated: answer.fresh ? start.truncated : ahead,
        ...(answer.fresh ? {} : { deliveryStatus: answer.deliveryStatus }),
      };
    }),
  );

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, (params) =>
    eventMethod("events/unsubscribe", tenant, params.name, async () => {
      const name = eventNamed(params.name);
      const args = argumentsFor(name, params.arguments);
      const refused = await checkWriteLimit(tenant);
      if (refused) throw new ProtocolError(RESOURCE_EXHAUSTED, "ResourceExhausted", { limit: "writes_per_minute", reason: refused });
      const url = URL.canParse(params.delivery.url) ? new URL(params.delivery.url).href : params.delivery.url;
      const { key } = await subscriptionIds(tenant, url, name, args);
      const { removed, namesLeft } = await myState(tenant).webhookUnsubscribe(callerOf(tenant), key);
      if (!removed) throw notFound("subscription", "You have no webhook subscription to this event, with these arguments, at this address.");
      if (!namesLeft.includes(name)) await companyState(tenant).companyForgetSubscriber(tenant.orgId, [name], tenant.userId);
      return {};
    }),
  );

  server.server.setRequestHandler("events/stream", { params: streamParams }, (params) =>
    eventMethod("events/stream", tenant, params.name, async () => {
      throw new ProtocolError(UNSUPPORTED, "Unsupported", {
        feature: "deliveryMode",
        value: "push",
        reason: "This server delivers events by poll (events/poll) and webhook (events/subscribe), not by push.",
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// The Mcp-Name header of events/* requests
// ---------------------------------------------------------------------------

/** The events/* requests whose Mcp-Name header must be their params.name (the extension's Streamable HTTP routing headers). */
const NAMED_EVENT_METHODS = new Set(["events/poll", "events/stream", "events/subscribe", "events/unsubscribe"]);

/** A header value, decoded from the transport's "=?base64?...?=" form when it is in it. */
function headerValue(raw: string): string | null {
  const sentinel = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/i.exec(raw.trim());
  if (!sentinel) return raw.trim();
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(sentinel[1] ?? ""), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The answer to an events/* request whose Mcp-Name header is missing or does
 * not match its params.name: HTTP 400 and HeaderMismatch (-32020), as the
 * extension requires. Null for every other request. The SDK checks this
 * header for tools/call, prompts/get, resources/read and tasks/*, but does
 * not know the Events methods, so the server checks them itself.
 */
export async function eventHeaderMismatch(request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return null;
  }
  if (!isRecord(body) || typeof body.method !== "string" || !NAMED_EVENT_METHODS.has(body.method)) return null;
  const name = isRecord(body.params) && typeof body.params.name === "string" ? body.params.name : null;
  // A request with no name is answered by the method itself, with InvalidParams.
  if (name === null) return null;
  const raw = request.headers.get("mcp-name");
  if (raw !== null && headerValue(raw) === name) return null;
  const id = typeof body.id === "string" || typeof body.id === "number" ? body.id : null;
  return Response.json(
    { jsonrpc: "2.0", id, error: { code: -32020, message: "HeaderMismatch", data: { header: "Mcp-Name", reason: raw === null ? "The Mcp-Name header is missing." : "The Mcp-Name header does not match params.name." } } },
    { status: 400 },
  );
}
