// A limit on how fast one person may change things.
//
// Every tool that writes asks here first (see runWriteTool in tool-call.ts).
// The count is kept in the person's own Durable Object (see user-state.ts),
// so it is exact: two calls that arrive together cannot both be "number 20".
//
// WHY NOT KV. Workers KV may be up to a minute behind, and a count that is a
// minute behind limits nothing. WHY NOT THE DATABASE. A counter that every
// write of every user must lock would put that load on the sales database.
//
// Cloudflare also has a built-in rate-limiting binding. It is simpler and
// good for "roughly this many". It is counted in each Cloudflare location on
// its own and may lag, so it is not exact, and it knows only the two periods
// of 10 and 60 seconds. This limit is small, per person, and must be exact,
// and the same object holds the person's draft order anyway.

import { callerOf, myState } from "./my-state";
import type { TenantContext } from "./tenant";
import { WRITES_A_MINUTE } from "./user-state";

/**
 * What a person is told when they have made too many calls that change
 * something. It says that nothing happened and when to try again, so the
 * model can simply wait and repeat the call.
 */
export const tooManyWrites = (seconds: number): string =>
  `Too many changes in one minute: one person may make at most ${WRITES_A_MINUTE} calls that change something in a minute. Nothing was recorded or changed. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`;

/**
 * What is said when the count itself could not be asked. The call does not
 * go ahead. It may be a short fault. It may also be that the Cloudflare
 * account's daily allowance for Durable Objects is used up (on the Free plan,
 * 100,000 rows written a day for all of them together), and then it lasts
 * until 00:00 UTC. The words say both, because the server cannot tell which.
 */
export const LIMIT_NOT_CHECKED =
  "The server could not check how many changes you have made in the last minute, so it did not go ahead. Nothing was recorded or changed. Try again in a minute. If it fails again, tell the user that changes cannot be made right now: the server's daily allowance for this may be used up until 00:00 UTC.";

/**
 * Counts this call. Returns null when it may go ahead, and otherwise the
 * words to answer with.
 */
export async function checkWriteLimit(tenant: TenantContext): Promise<string | null> {
  const allowance = await myState(tenant).countWrite(callerOf(tenant));
  return allowance.allowed ? null : tooManyWrites(allowance.retryAfterSeconds);
}
