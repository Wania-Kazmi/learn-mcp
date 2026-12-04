// The queue of bulk imports, in the tests.
//
// On Cloudflare, bulk_import_orders puts messages on a real queue, and
// Cloudflare hands them to the Worker's queue() handler a moment later. In
// the tests nothing is put on a queue: test/setup.ts keeps each message here
// instead, and a test hands them to the real queue() handler itself, when it
// wants and as often as it wants. So a test decides exactly when the
// background work runs, and can deliver a message twice, or stop half way.

import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { vi } from "vitest";
import worker from "../src/index";
import { IMPORT_DEAD_LETTER_QUEUE, IMPORT_QUEUE, type ImportMessage } from "../src/import-queue";

/** Every message the server has put on the queue, in order. */
export const queued: ImportMessage[] = [];
/** Every call that put messages on the queue, each with its messages. */
export const sendCalls: ImportMessage[][] = [];
/** When true, the next sending fails, as if the queue could not be reached. */
export const queueTrouble = { failNext: false };

/** Takes the messages that were queued since the last call. */
export function takeQueued(): ImportMessage[] {
  return queued.splice(0, queued.length);
}

let delivered = 0;
/**
 * Hands messages to the Worker's own queue() handler, as Cloudflare would,
 * and says which were acknowledged and which are to be tried again.
 * `attempts` is how many times each has been delivered, this time included.
 */
export async function deliver(messages: unknown[], { queue = IMPORT_QUEUE, attempts = 1 } = {}): Promise<{ acked: number; retried: number; delays: (number | undefined)[] }> {
  const batch = createMessageBatch(
    queue,
    messages.map((body) => ({ id: `test-message-${++delivered}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  // The test runner records which messages were tried again, but not how long each is to wait. So each
  // message's retry() is watched, and the wait it was given is read from there.
  const retries = batch.messages.map((message) => vi.spyOn(message, "retry"));
  // The handler is the very one Cloudflare calls. It reads its bindings from cloudflare:workers, so the batch is all it is given.
  await worker.queue?.(batch as MessageBatch<never>);
  const outcome = await getQueueResult(batch, ctx);
  const delays = retries.flatMap((retry) => retry.mock.calls.map((call) => call[0]?.delaySeconds));
  // ackAll() and retryAll() act on the whole batch, and the runner records them apart from each message.
  const acked = outcome.ackAll ? messages.length : outcome.explicitAcks.length;
  const retried = outcome.retryBatch.retry ? messages.length - outcome.explicitAcks.length : outcome.retryMessages.length;
  return { acked, retried, delays };
}

/** Hands messages to the dead-letter queue's consumer, as Cloudflare does after the last retry. */
export const deliverDead = (messages: unknown[]) => deliver(messages, { queue: IMPORT_DEAD_LETTER_QUEUE, attempts: 1 });
