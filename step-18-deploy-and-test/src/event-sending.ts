// Puts event messages on the queue (step 15).
//
// A module of its own so that the tests can stand in for it: in the tests
// nothing goes on a real queue. Each message is kept, and a test hands it to
// the real queue() handler when it wants (see test/setup.ts and
// test/event-queue.ts), exactly as for bulk imports.

import { env } from "cloudflare:workers";
import { inSpan } from "./spans";
import type { EventMessage } from "./event-queue";

/**
 * The most messages one call may put on a queue. A call may also carry at most
 * 256 KB: a message is at most about 2.5 KB (an event's data is at most 2,000
 * bytes, see db/migrations/0021_company_events.sql), so 100 stay under it.
 */
const MOST_MESSAGES_IN_A_CALL = 100;

/** Puts messages on the event queue, 100 to a call. */
export async function sendEventMessages(messages: EventMessage[]): Promise<void> {
  for (let at = 0; at < messages.length; at += MOST_MESSAGES_IN_A_CALL) {
    const batch = messages.slice(at, at + MOST_MESSAGES_IN_A_CALL);
    // Cloudflare traces the send itself; this span adds how many messages went (step 17).
    await inSpan("queue send events", { "messaging.batch.message_count": batch.length }, () => env.EVENT_DELIVERIES.sendBatch(batch.map((body) => ({ body }))));
  }
}
