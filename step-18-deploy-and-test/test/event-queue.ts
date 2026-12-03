// The queue of event deliveries (step 15), in the tests.
//
// As for bulk imports (see test/import-queue.ts), nothing goes on a real
// queue: test/setup.ts keeps each message here, and a test hands them to the
// real queue() handler itself. So a test decides when events are handed out
// and POSTed, and can deliver a message twice, or with its fifth attempt.

import { EVENT_DEAD_LETTER_QUEUE, EVENT_QUEUE, type EventMessage } from "../src/event-queue";
import { deliver } from "./import-queue";

/** Every message the server has put on the event queue and no test has taken yet, in order. */
export const eventMessages: EventMessage[] = [];
/** When true, the next sending fails, as if the queue could not be reached. */
export const eventQueueTrouble = { failNext: false };

/** Takes the messages that were queued since the last call. */
export function takeEventMessages(): EventMessage[] {
  return eventMessages.splice(0, eventMessages.length);
}

/** Hands messages to the event queue's consumer, as Cloudflare would. */
export const deliverEvents = (messages: unknown[], attempts = 1) => deliver(messages, { queue: EVENT_QUEUE, attempts });

/** Hands messages to the dead-letter queue's consumer. */
export const deliverDeadEvents = (messages: unknown[]) => deliver(messages, { queue: EVENT_DEAD_LETTER_QUEUE, attempts: 1 });

/**
 * Runs the queue until it is empty: every waiting message is handed to the
 * consumer, then the ones those put on the queue, and so on. A message that
 * asks to be tried again is not tried again here. Returns how many were
 * handed over, acknowledged and put back.
 */
export async function runEventQueue(rounds = 10): Promise<{ handed: number; acked: number; retried: number; delays: (number | undefined)[] }> {
  const totals = { handed: 0, acked: 0, retried: 0, delays: [] as (number | undefined)[] };
  for (let round = 0; round < rounds; round++) {
    const messages = takeEventMessages();
    if (messages.length === 0) break;
    // One at a time, as the queue hands them over (its batch size is 1), in the order they were sent.
    for (const message of messages) {
      const outcome = await deliverEvents([message]);
      totals.handed += 1;
      totals.acked += outcome.acked;
      totals.retried += outcome.retried;
      totals.delays.push(...outcome.delays);
    }
  }
  return totals;
}
