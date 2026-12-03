// The queue of bulk imports: its names, what a message on it holds, and sending.
//
// A QUEUE holds messages. A tool (the producer) puts them on it and answers
// at once. Cloudflare then hands them, in batches, to this same Worker's
// queue() handler (the consumer), in the background (see import-consumer.ts).
// A message that fails is handed over again. One that keeps failing is moved
// to a second queue, the dead-letter queue, instead of being lost.
//
// THE NAMES. Each step of this bootcamp is its own Worker, and a queue can
// have one consumer only. So each step has queues of its own, named after
// its Worker, as its sign-in database and its Hyperdrive configurations are.
// The names here must be the names in wrangler.jsonc: a test checks that.
//
// WHAT A MESSAGE HOLDS. The rows to import, and the TENANT ENVELOPE: the
// company, the person and the request that started the import (see
// envelopeOf in tenant.ts). It holds no role on purpose. The work runs later,
// perhaps after the person was removed or made a member, so the consumer
// looks the person up again before it writes anything.

import { env } from "cloudflare:workers";
import { inSpan } from "./spans";
import { z } from "zod";
import { type CsvRow, MOST_FIELDS, MOST_FIELD_CHARACTERS, MOST_IMPORT_ROWS, ROWS_IN_A_MESSAGE, jsonBytes } from "./csv";
import { type TenantEnvelope, tenantEnvelopeSchema } from "./tenant";

/** The queue the rows of an import travel on, in production. Staging's is named after its own Worker (see queue-roles.ts). */
export const IMPORT_QUEUE = "learn-mcp-step-21-order-imports";
/** Where Cloudflare puts a message that has failed IMPORT_RETRIES + 1 times. */
export const IMPORT_DEAD_LETTER_QUEUE = "learn-mcp-step-21-order-imports-dlq";
/** How often a failed message is tried again before it goes to the dead-letter queue. The same number is in wrangler.jsonc. */
export const IMPORT_RETRIES = 3;

/**
 * One message: the envelope, the import, and up to 50 rows of its file.
 *
 * It is checked in full when it comes off the queue. A message with anything
 * more in it, or anything missing, is not acted on: nothing outside this
 * server should be able to put a message on the queue, but if anything ever
 * did, it would have to look exactly like one of ours.
 */
export const importMessageSchema = z.strictObject({
  envelope: tenantEnvelopeSchema,
  importId: z.uuid(),
  rows: z
    .array(
      z.strictObject({
        rowNo: z.number().int().min(1).max(MOST_IMPORT_ROWS),
        // A row of the file may have too many or too few fields: it is then reported as a bad row, not refused here.
        // The limits are the ones bulk_import_orders checks the file against, so that every row it sends is read here.
        fields: z.array(z.string().max(MOST_FIELD_CHARACTERS)).max(MOST_FIELDS),
      }),
    )
    .min(1)
    .max(ROWS_IN_A_MESSAGE),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;

/** The messages of an import: one for each group of rows, each with the envelope. */
export function importMessages(envelope: TenantEnvelope, importId: string, groups: CsvRow[][]): ImportMessage[] {
  return groups.map((rows) => ({ envelope, importId, rows }));
}

/** The most messages one call may put on a queue. */
export const MOST_MESSAGES_IN_A_CALL = 100;
/** The most bytes one call may put on a queue is 256 KB. This leaves room to spare. */
export const MOST_BYTES_IN_A_CALL = 200_000;

/**
 * The messages of an import in groups, one group for each call that puts
 * them on the queue. One call takes at most 100 messages and 256 KB. An
 * ordinary file of 500 rows is 50 small messages, so one call; a file whose
 * rows are long can need two or three.
 */
export function inCalls(messages: ImportMessage[]): ImportMessage[][] {
  const calls: ImportMessage[][] = [];
  let call: ImportMessage[] = [];
  let bytes = 0;
  for (const message of messages) {
    const size = jsonBytes(message);
    if (call.length === MOST_MESSAGES_IN_A_CALL || (call.length > 0 && bytes + size > MOST_BYTES_IN_A_CALL)) {
      calls.push(call);
      call = [];
      bytes = 0;
    }
    call.push(message);
    bytes += size;
  }
  if (call.length > 0) calls.push(call);
  return calls;
}

/**
 * Puts messages on the queue, in one call: at most MOST_MESSAGES_IN_A_CALL of them and MOST_BYTES_IN_A_CALL (see
 * inCalls). The queue is this Worker's own; a test may hand in a stand-in for it.
 */
export async function sendImportMessages(messages: ImportMessage[], queue: Pick<Queue<ImportMessage>, "sendBatch"> = env.ORDER_IMPORTS): Promise<void> {
  // Cloudflare traces the send itself; this span adds how many messages went (step 17).
  await inSpan("queue send imports", { "messaging.batch.message_count": messages.length }, () => queue.sendBatch(messages.map((body) => ({ body }))));
}
