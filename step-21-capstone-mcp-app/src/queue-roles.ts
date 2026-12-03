// What a queue is for, from its name (step 18).
//
// Each environment has queues of its own, named after its Worker: production's
// imports travel on "learn-mcp-step-18-order-imports", staging's on
// "learn-mcp-step-18-staging-order-imports" (step 18's wrangler.jsonc; this
// step has production only, on "learn-mcp-step-21-order-imports"). So the
// Worker's queue() handler cannot compare a batch's queue with one fixed
// name: it reads the END of the name, which is the same in every environment.
// Only the queues wrangler.jsonc names as this Worker's consumers ever reach
// it, so no other queue can end up here.

/** The four jobs this Worker's queues do. */
export const QUEUE_ROLES = ["order-imports", "order-imports-dlq", "events", "events-dlq"] as const;
export type QueueRole = (typeof QUEUE_ROLES)[number];

/** What a queue is for, or null when its name ends in none of the four. */
export function queueRole(queue: string): QueueRole | null {
  // "-order-imports-dlq" does not end with "-order-imports", so no name fits two roles.
  return QUEUE_ROLES.find((role) => queue.endsWith(`-${role}`)) ?? null;
}
