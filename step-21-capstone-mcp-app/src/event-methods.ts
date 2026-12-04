// The Events extension's methods (release 1.1.0), on the same /mcp as the
// tools.
//
//   events/list         the one event type, what an event holds, and how it
//                       is delivered
//   events/poll         the events after a cursor: the chat app asks again
//                       every minute. The server keeps nothing for it.
//   events/subscribe    webhook delivery. Not offered: it would make the
//   events/unsubscribe  server POST to addresses a chat app names, and keep a
//                       book of who listens, for no chat app that asked for
//                       it. The answer says so (Unsupported).
//   events/stream       push delivery. Not offered either: it keeps one
//                       request open for as long as the chat app listens.
//
// THE COMPANY AND THE PERSON come from the verified token, as for every tool:
// a chat app names an event, never a company. Any member of a company may
// hear that a product became low, as list_stock shows it. A cursor is the
// person's own, in the company they connected as: one sent by anybody else
// does not fit (see cursorFor in events.ts).
//
// ERRORS are the extension's (its Error Handling table), with the reason in
// data.reason. A failure of the server's own is answered in fixed words,
// never with what the database said.

import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { alertsAfter, lastAlertOf } from "./alerts";
import { EVENTS_A_POLL, type EventName, MOST_EVENTS_A_POLL, POLL_EVERY_MS, argumentsFit, cursorFor, eventDescriptors, isEventName, occurrenceOf, positionOf } from "./events";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import { type TenantContext, tenantKey } from "./tenant";

/** The extension's error codes (its Error Handling table). */
export const NOT_FOUND = -32023;
export const UNSUPPORTED = -32026;

/** The longest a chat app may look back with maxAgeMs: ten years, so that the time it stands for is always a real one. */
const MOST_AGE_MS = 10 * 365 * 24 * 60 * 60 * 1000;

/** What a failure of the server's own is answered with: fixed words, never what the database said. */
export const EVENTS_NOT_ANSWERED = "The server could not answer this events request just now. Try again in a moment.";

const notFound = (reason: string) => new ProtocolError(NOT_FOUND, "NotFound", { kind: "event", reason });
const invalid = (reason: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid params", { reason });
const unsupported = (value: "webhook" | "push") =>
  new ProtocolError(UNSUPPORTED, "Unsupported", {
    feature: "deliveryMode",
    value,
    reason: "This server delivers events by poll only: call events/poll, with no subscribe step. list_stock_alerts lists the same alerts as a tool.",
  });

/** The event name, which must be one of this server's. */
function eventNamed(name: string): EventName {
  if (!isEventName(name)) throw notFound(`There is no event type named ${JSON.stringify(name.slice(0, 100))}. events/list gives the ones there are.`);
  return name;
}

/**
 * Runs one events/* method for the caller: turns a failure of the server's
 * own into fixed words, and writes one log line, the company first.
 */
async function eventMethod<T>(method: string, tenant: TenantContext, name: string | undefined, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  let outcome = "ok";
  let failure: Record<string, unknown> = {};
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProtocolError) {
      outcome = "refused";
      failure = { code: error.code };
      throw error;
    }
    outcome = "failed";
    failure = safeToLog(error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, EVENTS_NOT_ANSWERED);
  } finally {
    // The event name is logged only when it is one of the server's: anything else a chat app sent is not written down.
    const known = name !== undefined && isEventName(name) ? { name } : name !== undefined ? { name: "unknown" } : {};
    console.log(JSON.stringify({ event: "event_call", tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, method, ...known, request: tenant.requestId, outcome, ms: Date.now() - started, ...failure }));
  }
}

// The params of each method. Fields the extension may add later, and _meta, are let through. A maxAgeMs or
// maxEvents out of range is not refused: it is taken as the nearest value this server gives (they are only wishes).
const listParams = z.object({ cursor: z.string().max(200).optional() }).loose().optional();
const pollParams = z
  .object({
    name: z.string().min(1).max(200),
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().max(200).nullable().optional(),
    maxAgeMs: z.number().int().min(0).optional(),
    maxEvents: z.number().int().optional(),
  })
  .loose();
const namedParams = z.object({ name: z.string().max(200).optional() }).loose();

/** Registers the Events methods on a server, for the caller a request was verified for. */
export function registerEventMethods(server: McpServer, tenant: TenantContext): void {
  server.server.setRequestHandler("events/list", { params: listParams }, () => eventMethod("events/list", tenant, undefined, async () => ({ events: eventDescriptors() })));

  server.server.setRequestHandler("events/poll", { params: pollParams }, (params) =>
    eventMethod("events/poll", tenant, params.name, async () => {
      const name = eventNamed(params.name);
      if (!argumentsFit(name, params.arguments)) throw invalid(`The arguments do not fit the inputSchema of ${name} (events/list): it takes none.`);

      if (params.cursor === null || params.cursor === undefined) {
        // Start from now: no events, and a cursor at the company's newest alert.
        const last = await forTenant(tenant, (db) => lastAlertOf(db, tenant.orgId));
        return { events: [], cursor: await cursorFor(tenant, name, last), truncated: false, hasMore: false, nextPollMs: POLL_EVERY_MS };
      }
      const after = await positionOf(tenant, name, params.cursor);
      if (after === null) throw invalid("The cursor is not one this server gave you for this event. Send null to start from now.");

      const oldest = params.maxAgeMs === undefined ? null : new Date(Date.now() - Math.min(params.maxAgeMs, MOST_AGE_MS)).toISOString();
      const most = Math.min(MOST_EVENTS_A_POLL, Math.max(1, params.maxEvents ?? EVENTS_A_POLL));
      const read = await forTenant(tenant, (db) => alertsAfter(db, tenant.orgId, { after, oldest, most }));
      return {
        events: read.alerts.map(occurrenceOf),
        cursor: await cursorFor(tenant, name, read.through),
        truncated: read.truncated,
        hasMore: read.hasMore,
        nextPollMs: POLL_EVERY_MS,
      };
    }),
  );

  // The two delivery modes this server does not offer. Each is answered in the extension's own words for that, so
  // that a chat app falls back to polling.
  for (const [method, mode] of [
    ["events/subscribe", "webhook"],
    ["events/unsubscribe", "webhook"],
    ["events/stream", "push"],
  ] as const) {
    server.server.setRequestHandler(method, { params: namedParams }, (params) =>
      eventMethod(method, tenant, params.name, async () => {
        throw unsupported(mode);
      }),
    );
  }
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
 * header for tools/call, prompts/get and resources/read, but does not know
 * the Events methods, so the server checks them itself.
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
