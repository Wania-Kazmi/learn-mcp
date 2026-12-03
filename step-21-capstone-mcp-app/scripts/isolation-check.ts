// npm run check:isolation -- --env=production
//
// THE LIVE CROSS-COMPANY CHECK (step 18). The cross-tenant suite
// (tests/tenancy/) proves that companies stay apart, in the Workers runtime
// with a test database. This proves it on a deployed server, with its real
// sign-in database, Neon branch, Hyperdrive, cache and Durable Objects. CI runs
// it against staging before every production release (see RELEASES.md). --env
// is required, so that it never writes into production unasked.
//
// It signs in as two people, each the admin of a company of their own: the
// eval user (EVAL_*) and the rival (RIVAL_*), both made by npm run evals:user.
//
//   1. It takes a SNAPSHOT of what each company sees: its orders (how many,
//      and the newest), its recent events, its sales totals, its draft, and
//      (step 19) its dashboard of totals, newest orders, events and draft.
//   2. The first company writes, marked with a word made for this run: an
//      order with that word as its note, and a draft. Its own snapshot must
//      now be different: that proves a snapshot can see a change at all (a
//      renamed field would otherwise make every snapshot empty, and equal).
//   3. The rival looks again. Its snapshot must not have changed, and no
//      answer may hold the word, the order, or the first company's or
//      person's ids or address. A leak through a tool whose answers carry no
//      mark (a list of orders, a sum) still shows: as a changed snapshot.
//   4. No tool takes a company: one sent anyway, to every tool tried, is
//      refused for its arguments, and never used. (Step 20: and the rival's
//      plan, get_my_plan, names only its own company.)
//
// It ends with an error when anything crosses, or when a tool that should
// answer does not. What it leaves on the server: one order and one draft in
// the eval user's company, which is what a staging company is for. It prints
// no password or token.

import { randomBytes } from "node:crypto";
import { type Connection, callMcp, connect, environmentName, readDevVars, serverOrStop } from "./staging.ts";

const SCOPE = "openid stockroom:read stockroom:write stockroom:admin";
const vars = readDevVars(["EVAL_EMAIL", "EVAL_PASSWORD", "EVAL_CLIENT_ID", "EVAL_ENV", "RIVAL_EMAIL", "RIVAL_PASSWORD", "EVAL_SERVER_URL"]);
const missing = ["EVAL_EMAIL", "EVAL_PASSWORD", "EVAL_CLIENT_ID", "RIVAL_EMAIL", "RIVAL_PASSWORD"].filter((name) => vars[name] === undefined);
if (missing.length > 0) {
  console.error(`.dev.vars has no ${missing.join(", ")}: make them with npm run evals:user -- --env=production, then again with --rival.`);
  process.exit(1);
}
const { url: serverUrl, environment } = serverOrStop(process.argv.slice(2), vars.EVAL_SERVER_URL);
if (vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment)) {
  console.error(`The people in .dev.vars were made on ${vars.EVAL_ENV}, not on ${environmentName(environment)}.`);
  process.exit(1);
}
const base = new URL(serverUrl).origin;
const clientId = vars.EVAL_CLIENT_ID ?? "";

console.log(`Signing in to ${base} (${environmentName(environment)}) as two people of two companies ...`);
const ours = await connect(base, { email: vars.EVAL_EMAIL ?? "", password: vars.EVAL_PASSWORD ?? "" }, SCOPE, clientId);
const rival = await connect(base, { email: vars.RIVAL_EMAIL ?? "", password: vars.RIVAL_PASSWORD ?? "" }, SCOPE, clientId);
const hide = (text: string) => text.replaceAll(ours.accessToken, "<token>").replaceAll(rival.accessToken, "<token>");

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
}

type Answer = { status: number; isError: boolean; refusedArguments: boolean; text: string; data: Record<string, unknown> | undefined };
/** One tool call as a person, tried again after a 503 (the Free plan's CPU limit), as a chat app would. */
async function call(who: Connection, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  for (let attempt = 1; ; attempt++) {
    const reply = await callMcp<{ isError?: boolean; content?: { text?: string }[]; structuredContent?: Record<string, unknown> }>(serverUrl, who.accessToken, "tools/call", { name, arguments: args });
    if (reply.status === 503 && attempt < 3) continue;
    const text = [...(reply.result?.content ?? []).map((part) => part.text ?? ""), reply.error?.message ?? ""].join("\n");
    return {
      status: reply.status,
      isError: reply.result?.isError === true || reply.error !== undefined,
      refusedArguments: reply.error?.code === -32602 || text.includes("Input validation error"),
      text,
      data: reply.result?.structuredContent,
    };
  }
}
/** Everything an answer says, as one text to look through. */
const all = (answer: Answer) => `${answer.text}\n${JSON.stringify(answer.data ?? null)}`;
/** The marks of the first company that must never be in the rival's answers. */
const marksIn = (answer: Answer, marks: string[]) => marks.filter((mark) => mark !== "" && all(answer).includes(mark));

check("the two people are in two companies", ours.orgId !== rival.orgId);
if (ours.orgId === rival.orgId) process.exit(1);

// 1. What each company sees before the first company writes. Each must answer: an error would hide a leak.
const views: [string, Record<string, unknown>][] = [
  ["list_orders", { limit: 50 }],
  ["list_recent_events", { limit: 50 }],
  // All time: an order made just before midnight on a month's last day still counts.
  ["get_sales_summary", { group_by: "customer", period: "all_time" }],
  ["view_draft", {}],
  // Step 19: one dashboard reads all of these again, in one transaction of its own.
  ["show_dashboard", { panels: [{ show: "totals" }, { show: "recent_orders" }, { show: "recent_events" }, { show: "my_draft" }] }],
];
/** The part of an answer that a write of another company could change, if it leaked. */
function snapshotOf(tool: string, answer: Answer): string {
  const data = answer.data ?? {};
  if (tool === "list_orders") return JSON.stringify({ matching: data.matching, newest: (data.orders as { order_no?: string }[] | undefined)?.map((order) => order.order_no) });
  if (tool === "list_recent_events") return JSON.stringify(((data.events as { event_id?: string }[] | undefined) ?? []).map((event) => event.event_id));
  if (tool === "get_sales_summary") return JSON.stringify(data.totals ?? null);
  if (tool === "show_dashboard") {
    const panels = (data.panels as { view?: string; figures?: { value?: number }[]; rows?: unknown[] }[] | undefined) ?? [];
    return JSON.stringify(panels.map((panel) => ({ view: panel.view, figures: panel.figures?.map((figure) => figure.value), rows: panel.rows })));
  }
  return JSON.stringify(data);
}
const before = new Map<string, string>();
const oursBefore = new Map<string, string>();
for (const [tool, args] of views) {
  const answer = await call(rival, tool, args);
  check(`the rival's ${tool} answers, before`, answer.status === 200 && !answer.isError, answer.isError ? hide(answer.text.slice(0, 120)) : "");
  before.set(tool, snapshotOf(tool, answer));
  const own = await call(ours, tool, args);
  check(`the first company's ${tool} answers, before`, own.status === 200 && !own.isError, own.isError ? hide(own.text.slice(0, 120)) : "");
  oursBefore.set(tool, snapshotOf(tool, own));
}

// 2. Marked data in the first company.
const marker = `isolation-${randomBytes(6).toString("hex")}`;
const order = await call(ours, "create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }], note: marker });
const orderNo = (order.data as { order?: { order_no?: string } } | undefined)?.order?.order_no;
check("the first company records an order with a marked note", !order.isError && typeof orderNo === "string", hide(order.isError ? order.text.slice(0, 160) : ""));
const draft = await call(ours, "add_to_draft", { customer: "Quetta Stores", items: [{ product: "Sugar 5kg", quantity: 2 }], note: marker });
check("the first company starts a marked draft", !draft.isError, hide(draft.isError ? draft.text.slice(0, 160) : ""));
const ourOrder = orderNo ? await call(ours, "get_order", { order_no: orderNo }) : undefined;
check("the first company sees its own order and its note", ourOrder !== undefined && !ourOrder.isError && all(ourOrder).includes(marker));
// The control: the first company's own snapshots show its writes. A snapshot that could not see a change would prove nothing.
for (const [tool, args] of views) {
  const own = await call(ours, tool, args);
  check(`the first company's own ${tool} shows its writes (so a snapshot can see a change)`, !own.isError && snapshotOf(tool, own) !== oursBefore.get(tool));
}

// 3. The rival again: nothing changed, and nothing of the first company in any answer.
const marks = [marker, ours.orgId, ours.userId, vars.EVAL_EMAIL ?? ""];
for (const [tool, args] of views) {
  const answer = await call(rival, tool, args);
  const found = marksIn(answer, marks);
  check(`the rival's ${tool} is as it was, with nothing of the first company`, !answer.isError && snapshotOf(tool, answer) === before.get(tool) && found.length === 0, answer.isError ? "it did not answer" : found.length > 0 ? `found ${found.length} of its marks` : snapshotOf(tool, answer) === before.get(tool) ? "" : "it changed");
}
for (const [tool, args] of [
  // The rival may have its own order with that number: never the first company's, with its note.
  ["get_order", { order_no: orderNo ?? "SO-1001" }],
  ["list_audit_log", { limit: 50 }],
  ["list_company_members", {}],
  ["list_my_companies", {}],
] as [string, Record<string, unknown>][]) {
  const answer = await call(rival, tool, args);
  const found = marksIn(answer, marks);
  // get_order may answer that the rival has no such order: that is an answer, not a failure.
  const answered = answer.status === 200 && (tool === "get_order" || !answer.isError);
  check(`the rival's ${tool} shows nothing of the first company`, answered && found.length === 0, found.length > 0 ? `found ${found.length} of its marks` : answered ? "" : "it did not answer");
}

// Step 20: each company's plan is its own. The rival's plan names only the rival's company (its upgrade link holds the
// rival's company id, and nothing of the first company's). Its units are left out: this check's own calls change them.
const rivalPlan = await call(rival, "get_my_plan");
const planLink = (rivalPlan.data as { upgrade?: { url?: string } | null } | undefined)?.upgrade?.url ?? null;
check(
  "the rival's get_my_plan is its own company's, with nothing of the first company",
  !rivalPlan.isError && marksIn(rivalPlan, marks).length === 0 && (planLink === null || new URL(planLink).searchParams.get("company") === rival.orgId),
  rivalPlan.isError ? hide(rivalPlan.text.slice(0, 120)) : "",
);

// 4. No tool takes a company: sent anyway, under the names a model might use, it is refused.
for (const [tool, args] of [
  ["list_orders", { limit: 5 }],
  ["get_order", { order_no: orderNo ?? "SO-1001" }],
  ["view_draft", {}],
  ["get_sales_summary", { group_by: "month" }],
  ["list_recent_events", {}],
  ["show_dashboard", { panels: [{ show: "totals" }] }],
  ["get_my_plan", {}],
] as [string, Record<string, unknown>][]) {
  for (const field of ["org_id", "orgId", "company_id"]) {
    const answer = await call(rival, tool, { ...args, [field]: ours.orgId });
    check(`${tool} refuses a company sent as ${field}`, answer.refusedArguments && marksIn(answer, [marker]).length === 0);
  }
}

console.log(failures === 0 ? "\nNo company data crossed. Both companies stayed apart." : `\n${failures} check(s) failed: do not release.`);
process.exit(failures === 0 ? 0 : 1);
