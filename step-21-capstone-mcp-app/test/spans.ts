// A recorder of the spans the server opens (step 17), for tests. It stands in
// for Cloudflare's tracing (see src/spans.ts): each span keeps its name, its
// attributes, its status and the span it was opened in. The span of the
// request itself, which Cloudflare opens and the door describes, is kept as
// "request".

import { AsyncLocalStorage } from "node:async_hooks";
import { type SpanAttributes, type SpanLike, type Tracer, tracer } from "../src/spans";

export type RecordedSpan = { name: string; attributes: Record<string, string | number | boolean>; status?: string; parent?: RecordedSpan; ended: boolean };

/** A span that writes into a recorded one. */
function writerOf(recorded: RecordedSpan): SpanLike {
  const set = (attributes: SpanAttributes) => {
    for (const [key, value] of Object.entries(attributes)) if (value !== undefined) recorded.attributes[key] = value;
  };
  return {
    setAttribute: (key, value) => set({ [key]: value }),
    setAttributes: set,
    setStatus: (status) => void (recorded.status = status.code),
  };
}

/** Records every span until stop() is called. */
export function recordSpans(): { spans: RecordedSpan[]; request: RecordedSpan; stop: () => void } {
  const spans: RecordedSpan[] = [];
  const request: RecordedSpan = { name: "request", attributes: {}, ended: false };
  const open = new AsyncLocalStorage<RecordedSpan>();
  const previous = tracer.current;
  const recorder: Tracer = {
    enterSpan(name, callback) {
      const recorded: RecordedSpan = { name, attributes: {}, parent: open.getStore(), ended: false };
      spans.push(recorded);
      const end = () => void (recorded.ended = true);
      return open.run(recorded, () => {
        try {
          const result = callback(writerOf(recorded));
          if (result instanceof Promise) {
            return result.finally(end) as typeof result;
          }
          end();
          return result;
        } catch (error) {
          end();
          throw error;
        }
      });
    },
    getActiveSpan() {
      const current = open.getStore();
      return writerOf(current ?? request);
    },
  };
  tracer.current = recorder;
  return { spans, request, stop: () => void (tracer.current = previous) };
}

/** Every attribute value of these spans, as text: for looking through them for what must never be there. */
export const everyValue = (spans: RecordedSpan[]) => spans.flatMap((span) => [span.name, ...Object.values(span.attributes).map(String)]).join("\n");
