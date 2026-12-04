// Custom spans (step 17): what Cloudflare's traces cannot see by themselves.
//
// WHY. With tracing on (observability.traces in wrangler.jsonc), Cloudflare
// traces each request and, on its own, every fetch, D1 query, KV read or
// write, Durable Object call, queue send and rate limit check. It does not
// see Postgres through Hyperdrive (a TCP socket), the Workflow, or Workers AI.
// A span is put around each of those here, and one around every tool call,
// so that one trace shows where a slow or failed call spent its time.
//
// WHAT A SPAN HOLDS. Names and ids only, the same as a log line (see
// tool-call.ts): the tool, the company key, the user id, the outcome, counts.
// Never a value from the database, an argument, a name or an email. A failure
// is recorded by its kind and its database error code: its message, which can
// quote a row, is never put on a span (so span.recordException, which keeps
// the message and the stack, is not used).

import { tracing } from "cloudflare:workers";
import { safeToLog } from "./failures";

/** What a span here can carry. Undefined is left out. */
export type SpanAttributes = Record<string, string | number | boolean | undefined>;

/** The part of a span this file uses. */
export type SpanLike = {
  setAttribute(key: string, value: string | number | boolean | undefined): void;
  setAttributes(attributes: SpanAttributes): void;
  setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): void;
};

/** The part of Cloudflare's tracing this file uses. */
export type Tracer = {
  enterSpan<T>(name: string, callback: (span: SpanLike) => T): T;
  getActiveSpan(): SpanLike | undefined;
};

/** What the server traces with: Cloudflare's tracing. A test swaps in a recorder (see test/spans.ts). */
export const tracer: { current: Tracer } = { current: tracing as unknown as Tracer };

/**
 * Runs some work inside a span. The span ends when the work ends, whether it
 * succeeds or fails. A failure marks the span as an error, with the kind of
 * failure and its code, and is thrown on unchanged.
 */
export async function inSpan<T>(name: string, attributes: SpanAttributes, work: (span: SpanLike) => Promise<T>): Promise<T> {
  return tracer.current.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work(span);
    } catch (error) {
      const { kind, code } = safeToLog(error);
      span.setAttributes({ "error.type": kind ?? "unknown", "db.response.status_code": code });
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}

/** Adds attributes to the span of the request itself (the one Cloudflare opens), when there is one. */
export function describeRequest(attributes: SpanAttributes): void {
  tracer.current.getActiveSpan()?.setAttributes(attributes);
}
