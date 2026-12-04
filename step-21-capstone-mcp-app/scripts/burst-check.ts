// npm run check:burst -- --env=staging
//
// THE LIVE CHECK OF CHANGES THAT ARRIVE TOGETHER. The tests prove the two
// rules below in the Workers runtime, with a test database that has a single
// connection. This proves them on a deployed server, where the Worker has
// many connections to a real database, and 24 changes really do arrive at
// the same moment.
//
//   1. THE LIMIT IS EXACT. One person may make 20 changes in a minute. Of 24
//      sent at once, exactly 20 pass the limit and 4 are refused by it. The
//      count is kept in the person's own Durable Object, which is why it is
//      exact (see src/write-limit.ts).
//   2. NO CHANGE IS LOST, AND NONE IS WRITTEN TWICE. Every change to a
//      company's stock first takes that company's lock in the database, so
//      they run one at a time. Afterwards the stock is exactly what it was,
//      plus what was added, minus one unit for each change that was written.
//
// A change that waits longer for the lock than the database's time limit is
// refused in words that say nothing was saved (see src/failures.ts). That is
// counted here, never treated as a fault: on a slow link (a Worker on a
// laptop, far from the database) it happens, and it must leave nothing
// behind either.
//
// It signs in as the rival (RIVAL_*, made by npm run evals:user -- --rival),
// whose company must hold the sample distributor. The rival, not the eval
// user: the tool-selection eval runs right after this in CI, as the eval
// user, and must find that person's minute unused. First it waits a minute,
// so that the one change the cross-company check made as the rival just
// before is out of the limit's window. What it leaves on the server: 24
// packs of one product added as a correction, and up to 18 taken out again.
// It prints no password or token. --env is required, so that it never writes
// into production unasked.

import { type Connection, callMcp, connect, environmentName, readDevVars, serverOrStop } from "./staging.ts";

const SCOPE = "openid stockroom:read stockroom:write";
const PRODUCT = "MATCH-10";
/** How many changes are sent at once. */
const TOGETHER = 24;
/** How many changes one person may make in a minute (WRITES_A_MINUTE in src/user-state.ts). */
const A_MINUTE_ALLOWS = 20;

const vars = readDevVars(["RIVAL_EMAIL", "RIVAL_PASSWORD", "EVAL_CLIENT_ID", "EVAL_ENV", "EVAL_SERVER_URL"]);
const missing = ["RIVAL_EMAIL", "RIVAL_PASSWORD", "EVAL_CLIENT_ID"].filter((name) => vars[name] === undefined);
if (missing.length > 0) {
  console.error(`.dev.vars has no ${missing.join(", ")}: make them with npm run evals:user, then again with --rival, with the same --env.`);
  process.exit(1);
}
const { url: serverUrl, environment } = serverOrStop(process.argv.slice(2), vars.EVAL_SERVER_URL);
if (vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment)) {
  console.error(`The people in .dev.vars were made on ${vars.EVAL_ENV}, not on ${environmentName(environment)}.`);
  process.exit(1);
}
const base = new URL(serverUrl).origin;

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
}

type Answer = { isError: boolean; text: string; data: Record<string, unknown> | undefined };
async function call(who: Connection, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const reply = await callMcp<{ isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> }>(serverUrl, who.accessToken, "tools/call", { name, arguments: args });
  const text = [...(reply.result?.content ?? []).map((part) => part.text ?? ""), reply.error?.message ?? "", reply.result === undefined && reply.error === undefined ? `HTTP ${reply.status}` : ""].join("\n");
  return { isError: reply.result?.isError === true || reply.result === undefined, text, data: reply.result?.structuredContent };
}

console.log(`Waiting a minute, so that changes made just before are out of the limit's window ...`);
await new Promise((done) => setTimeout(done, 61_000));

// Signed in after the wait: a token lasts ten minutes.
console.log(`Signing in to ${base} (${environmentName(environment)}) as the rival ...`);
const who = await connect(base, { email: vars.RIVAL_EMAIL ?? "", password: vars.RIVAL_PASSWORD ?? "" }, SCOPE, vars.EVAL_CLIENT_ID ?? "");
const hide = (text: string) => text.replaceAll(who.accessToken, "<token>");

const onHand = async (): Promise<number | undefined> => ((await call(who, "get_product", { product: PRODUCT })).data?.product as { on_hand?: number } | undefined)?.on_hand;

const before = await onHand();
check(`the rival's company has the sample's ${PRODUCT}`, typeof before === "number", typeof before === "number" ? "" : "give the company the sample distributor first: npm run db:seed");
if (typeof before !== "number") process.exit(1);

// Room for the changes: a correction that adds stock. A correction asks first, and the script, as that person, says
// yes: the question and the yes are this minute's first two counted changes.
const room = { kind: "correction", lines: [{ product: PRODUCT, units: TOGETHER }], note: "Added by the burst check, to take out again" };
const asked = await call(who, "record_stock_movement", room);
const confirmation = (asked.data as { confirmation?: string } | undefined)?.confirmation;
const added = typeof confirmation === "string" ? await call(who, "record_stock_movement", { ...room, confirmation }) : asked;
check(`a correction, confirmed, adds ${TOGETHER} units to take out again`, typeof confirmation === "string" && !added.isError, hide(added.isError ? added.text.slice(0, 200) : ""));
if (added.isError) process.exit(1);
/** The changes this minute has counted already: the correction's question and its yes. */
const COUNTED_ALREADY = 2;

// The changes, all at once.
const started = Date.now();
const answers = await Promise.all(Array.from({ length: TOGETHER }, () => call(who, "record_stock_movement", { kind: "goods_out", lines: [{ product: PRODUCT, units: 1 }], note: "Burst check" })));
const seconds = ((Date.now() - started) / 1000).toFixed(1);

const written = answers.filter((answer) => !answer.isError).length;
const overTheLimit = answers.filter((answer) => answer.isError && answer.text.includes("Too many changes in one minute")).length;
const waitedTooLong = answers.filter((answer) => answer.isError && answer.text.includes("did not answer in time") && /Nothing was (recorded|saved)/.test(answer.text)).length;
const other = answers.filter((answer) => answer.isError && !answer.text.includes("Too many changes in one minute") && !answer.text.includes("did not answer in time"));
console.log(`  ${TOGETHER} changes sent together, answered in ${seconds} s: ${written} written, ${overTheLimit} over the limit, ${waitedTooLong} waited too long for the company's lock, ${other.length} other.`);

// The correction above took the minute's first two places, so 18 more pass the limit.
check(
  `the limit is exact: with the correction's two calls, exactly ${A_MINUTE_ALLOWS} changes pass it, and ${TOGETHER + COUNTED_ALREADY - A_MINUTE_ALLOWS} are refused by it in words`,
  overTheLimit === TOGETHER + COUNTED_ALREADY - A_MINUTE_ALLOWS && written + waitedTooLong === A_MINUTE_ALLOWS - COUNTED_ALREADY,
);
check("every refusal is one of the two the server explains, and none is a fault", other.length === 0, hide(other[0]?.text.slice(0, 200) ?? ""));

const after = await onHand();
check(
  `no change was lost or written twice: ${before} + ${TOGETHER} added - ${written} written = ${before + TOGETHER - written} on hand`,
  after === before + TOGETHER - written,
  `${String(after)} on hand`,
);

console.log(failures === 0 ? "\nChanges that arrive together are counted exactly and written exactly once." : `\n${failures} check(s) failed: do not release.`);
process.exit(failures === 0 ? 0 : 1);
