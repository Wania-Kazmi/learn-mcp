// npm run check:isolation -- --env=staging
//
// THE LIVE CROSS-COMPANY CHECK. The cross-tenant suite (tests/tenancy/) proves
// that companies stay apart, in the Workers runtime with a test database.
// This proves it on a deployed server, with its real sign-in database, Neon
// branch, Hyperdrive and Durable Objects. CI runs it against staging before
// every production release (see RELEASES.md). --env is required, so that it
// never writes into production unasked.
//
// It signs in as two people, each a manager of a company of their own: the
// eval user (EVAL_*) and the rival (RIVAL_*), both made by npm run evals:user.
// Both companies must hold the sample distributor (npm run db:seed).
//
//   1. It takes a SNAPSHOT of what each company sees: its stock (the totals
//      and every product's units), its purchase orders, its newest
//      movements, its draft, and its dashboard.
//   2. The first company writes, marked with a word made for this run: a
//      correction of one bag with that word as its note, a purchase order
//      with that word as its note, and a draft. It also takes one product to
//      exactly its reorder level, which records a low-stock alert, and puts
//      it back. Its own snapshot must now be different: that proves a
//      snapshot can see a change at all (a renamed field would otherwise
//      make every snapshot empty, and equal).
//   3. The rival looks again. Its snapshot must not have changed, and no
//      answer may hold the word, the order, or the first company's or
//      person's ids or address. A leak through a tool whose answers carry no
//      mark (a list of stock, a sum) still shows: as a changed snapshot.
//      The same for the event stock.low: the first company's poll gives its
//      new event, the rival's gives nothing, and the rival cannot use the
//      first company's cursor.
//   4. No tool takes a company: one sent anyway, to every tool tried, is
//      refused for its arguments, and never used. And the rival's plan,
//      get_my_plan, names only its own company.
//   5. The first company cancels the order it made, so that what is "on
//      order" in a staging company does not grow with every release, and
//      clears its draft. Each asks first, and the script, as that manager,
//      says yes.
//
// It ends with an error when anything crosses, or when a tool that should
// answer does not. What it leaves on the server: one bag more of one product,
// one cancelled order and one low-stock alert in the eval user's company,
// which is what a staging company is for. It prints no password or token.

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
  ["list_stock", { limit: 50 }],
  ["list_purchase_orders", { limit: 50 }],
  ["list_stock_movements", { limit: 20 }],
  // The low-stock alerts of the last week.
  ["list_stock_alerts", { limit: 50 }],
  ["view_po_draft", {}],
  // One dashboard reads the stock and the orders again, in one transaction of its own.
  ["show_dashboard", { panels: [{ show: "stock_totals" }, { show: "low_stock" }, { show: "open_orders" }, { show: "stock_by_category", as: "table" }] }],
];

/** The part of an answer that a write of another company could change, if it leaked. */
function snapshotOf(tool: string, answer: Answer): string {
  const data = answer.data ?? {};
  if (tool === "list_stock") return JSON.stringify({ matching: data.matching, units: (data.products as { sku?: string; on_hand?: number; on_order?: number }[] | undefined)?.map((product) => [product.sku, product.on_hand, product.on_order]) });
  if (tool === "list_purchase_orders") return JSON.stringify({ matching: data.matching, newest: (data.orders as { po_number?: string; status?: string }[] | undefined)?.map((order) => [order.po_number, order.status]) });
  if (tool === "list_stock_movements") return JSON.stringify({ matching: data.matching, newest: (data.movements as { movement?: number }[] | undefined)?.map((movement) => movement.movement) });
  if (tool === "list_stock_alerts") return JSON.stringify((data.alerts as { alert?: number; sku?: string }[] | undefined)?.map((alert) => [alert.alert, alert.sku]));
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

// The event stock.low: where each company's alerts stand now, as a cursor of its own to come back with.
type Polled = { events?: { eventId?: string; data?: Record<string, unknown> }[]; cursor?: string };
const pollAs = (who: Connection, cursor: string | null) => callMcp<Polled>(serverUrl, who.accessToken, "events/poll", { name: "stock.low", cursor });
const oursCursor = (await pollAs(ours, null)).result?.cursor;
const rivalCursor = (await pollAs(rival, null)).result?.cursor;
check("each company can ask for the event stock.low, and gets a cursor of its own", typeof oursCursor === "string" && typeof rivalCursor === "string" && oursCursor !== rivalCursor);

/** A change that asks first, made in two calls: the question, and then, as that person, the yes. */
async function confirmedCall(who: Connection, name: string, args: Record<string, unknown>): Promise<{ asked: Answer; done: Answer }> {
  const asked = await call(who, name, args);
  const confirmation = (asked.data as { confirmation?: string } | undefined)?.confirmation;
  return { asked, done: typeof confirmation === "string" ? await call(who, name, { ...args, confirmation }) : asked };
}

// 2. Marked data in the first company. A correction that ADDS stock can be made on every run. It asks the person
// first, as every correction does, and the script, as that person, says yes.
const marker = `isolation-${randomBytes(6).toString("hex")}`;
const PRODUCT = "DET-3";
const SUPPLIER = "Clifton Household Supplies";
const { asked: askedToCorrect, done: moved } = await confirmedCall(ours, "record_stock_movement", { kind: "correction", lines: [{ product: PRODUCT, units: 1 }], note: marker });
check("a correction asks the person first", askedToCorrect !== moved, hide(askedToCorrect.text.slice(0, 160)));
check("the first company records a correction with a marked note", !moved.isError, hide(moved.isError ? moved.text.slice(0, 160) : ""));
const order = await call(ours, "create_purchase_order", { supplier: SUPPLIER, lines: [{ product: PRODUCT, quantity: 1 }], note: marker });
const poNumber = (order.data as { order?: { po_number?: string } } | undefined)?.order?.po_number;
check("the first company records a purchase order with a marked note", !order.isError && typeof poNumber === "string", hide(order.isError ? order.text.slice(0, 160) : ""));
const draft = await call(ours, "add_to_po_draft", { lines: [{ product: PRODUCT, quantity: 2 }], note: marker });
check("the first company starts a marked draft", !draft.isError, hide(draft.isError ? draft.text.slice(0, 160) : ""));
const ourOrder = poNumber ? await call(ours, "get_purchase_order", { po_number: poNumber }) : undefined;
check("the first company sees its own order and its note", ourOrder !== undefined && !ourOrder.isError && all(ourOrder).includes(marker));

// A low-stock alert in the first company. The product is taken to exactly its reorder level, which records one, and
// is then put back, so that the stock is afterwards what it was. A product that is low already is lifted above its
// level first: only a product that BECOMES low records an alert.
{
  const product = ((await call(ours, "get_product", { product: PRODUCT })).data as { product?: { on_hand?: number; reorder_level?: number } } | undefined)?.product;
  const [onHand, level] = [product?.on_hand, product?.reorder_level];
  let recorded = 0;
  if (typeof onHand === "number" && typeof level === "number") {
    const lift = onHand > level ? 0 : level - onHand + 1;
    if (lift > 0) await confirmedCall(ours, "record_stock_movement", { kind: "correction", lines: [{ product: PRODUCT, units: lift }], note: marker });
    const out = onHand + lift - level;
    const taken = await call(ours, "record_stock_movement", { kind: "goods_out", lines: [{ product: PRODUCT, units: out }], note: marker });
    recorded = taken.isError ? 0 : ((taken.data as { movement?: { alerts?: { products?: unknown[] } | null } } | undefined)?.movement?.alerts?.products ?? []).length;
    const back = out - lift;
    if (back !== 0) await confirmedCall(ours, "record_stock_movement", { kind: "correction", lines: [{ product: PRODUCT, units: back }], note: marker });
    const now = ((await call(ours, "get_product", { product: PRODUCT })).data as { product?: { on_hand?: number } } | undefined)?.product?.on_hand;
    check("the product is back at what it was", now === onHand, `${String(now)} on hand, ${onHand} before`);
  }
  check("goods out that take a product to its reorder level record one low-stock alert in the first company", recorded === 1);
}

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
  check(`the rival's ${tool} is as it was, with nothing of the first company`, !answer.isError && snapshotOf(tool, answer) === before.get(tool) && found.length === 0, answer.isError ? "it did not answer" : found.length > 0 ? `found ${found.length} of its marks` : "");
}
for (const [tool, args] of [
  // The rival may have its own order with that number: never the first company's, with its note.
  ["get_purchase_order", { po_number: poNumber ?? "PO-1001" }],
  ["get_product", { product: PRODUCT }],
  ["list_suppliers", {}],
  ["open_reorder_form", {}],
  ["get_company_playbook", {}],
  ["list_audit_log", { limit: 50 }],
  ["list_company_members", {}],
  ["list_my_companies", {}],
] as [string, Record<string, unknown>][]) {
  const answer = await call(rival, tool, args);
  const found = marksIn(answer, marks);
  check(`the rival's ${tool} shows nothing of the first company`, answer.status === 200 && !answer.isError && found.length === 0, found.length > 0 ? `found ${found.length} of its marks` : answer.isError ? "it did not answer" : "");
}
// The event stock.low: the first company hears of its own alert, and the rival of nothing.
{
  const oursEvents = typeof oursCursor === "string" ? ((await pollAs(ours, oursCursor)).result?.events ?? []) : [];
  check("the first company's events/poll gives its new stock.low event (so a poll can see one)", oursEvents.some((event) => event.data?.sku === PRODUCT));
  const rivalPoll = typeof rivalCursor === "string" ? await pollAs(rival, rivalCursor) : undefined;
  check("the rival's events/poll gives no event, and nothing of the first company", rivalPoll?.result !== undefined && (rivalPoll.result.events ?? []).length === 0 && marks.every((mark) => mark === "" || !JSON.stringify(rivalPoll.result).includes(mark)));
  const stolen = typeof oursCursor === "string" ? await pollAs(rival, oursCursor) : undefined;
  check("the rival cannot use the first company's event cursor", stolen !== undefined && stolen.result === undefined && stolen.error?.code === -32602);
}
// The rival cannot act on the first company's order by its number: it gets its own order of that number, or none.
if (poNumber) {
  const delivered = await call(rival, "receive_delivery", { po_number: poNumber, delivery_note: marker });
  check("the rival's receive_delivery with the first company's order number records nothing in the first company", marksIn(delivered, [ours.orgId, ours.userId, vars.EVAL_EMAIL ?? ""]).length === 0);
  const still = await call(ours, "get_purchase_order", { po_number: poNumber });
  const arrived = ((still.data as { order?: { lines?: { arrived?: number }[] } } | undefined)?.order?.lines ?? []).reduce((sum, line) => sum + (line.arrived ?? 0), 0);
  check("the first company's order has still received nothing", !still.isError && arrived === 0, `arrived ${arrived}`);
}

// Each company's plan is its own. The rival's plan names only the rival's company (its upgrade link holds the rival's
// company id, and nothing of the first company's). Its units are left out: this check's own calls change them.
const rivalPlan = await call(rival, "get_my_plan");
const planLink = (rivalPlan.data as { upgrade?: { url?: string } | null } | undefined)?.upgrade?.url ?? null;
check(
  "the rival's get_my_plan is its own company's, with nothing of the first company",
  !rivalPlan.isError && marksIn(rivalPlan, marks).length === 0 && (planLink === null || new URL(planLink).searchParams.get("company") === rival.orgId),
  rivalPlan.isError ? hide(rivalPlan.text.slice(0, 120)) : "",
);

// 4. No tool takes a company: sent anyway, under the names a model might use, it is refused.
for (const [tool, args] of [
  ["list_stock", { limit: 5 }],
  ["get_product", { product: PRODUCT }],
  ["list_purchase_orders", { limit: 5 }],
  ["get_purchase_order", { po_number: poNumber ?? "PO-1001" }],
  ["list_stock_alerts", {}],
  ["view_po_draft", {}],
  ["show_dashboard", { panels: [{ show: "stock_totals" }] }],
  ["get_my_plan", {}],
] as [string, Record<string, unknown>][]) {
  for (const field of ["org_id", "orgId", "company_id"]) {
    const answer = await call(rival, tool, { ...args, [field]: ours.orgId });
    check(`${tool} refuses a company sent as ${field}`, answer.refusedArguments && marksIn(answer, [marker]).length === 0);
  }
}

// 5. The first company cancels the order it made. A manager is asked first: the tool answers with a sealed
// confirmation, and this script, as that manager, sends it back. So a staging company's "on order" stays as it was.
if (poNumber) {
  const cancel = { po_number: poNumber, reason: `Made by the isolation check (${marker})` };
  const asked = await call(ours, "cancel_purchase_order", cancel);
  const confirmation = (asked.data as { confirmation?: string } | undefined)?.confirmation;
  check("cancelling asks the manager first, and changes nothing until they say yes", typeof confirmation === "string", hide(asked.text.slice(0, 160)));
  const cancelled = typeof confirmation === "string" ? await call(ours, "cancel_purchase_order", { ...cancel, confirmation }) : asked;
  check("the first company cancels the order it made for this check", !cancelled.isError, hide(cancelled.isError ? cancelled.text.slice(0, 160) : ""));
}

// 6. And it clears the draft it started, the same way: clearing a whole draft asks first. What runs next in this
// company (in CI, the tool-selection eval, which builds a draft of its own) then starts without one.
{
  const asked = await call(ours, "clear_po_draft", {});
  const confirmation = (asked.data as { confirmation?: string } | undefined)?.confirmation;
  const cleared = typeof confirmation === "string" ? await call(ours, "clear_po_draft", { confirmation }) : asked;
  const after = await call(ours, "view_po_draft", {});
  check("the first company clears the draft it made for this check", !cleared.isError && !after.isError && (after.data as { draft?: unknown } | undefined)?.draft === null, hide(cleared.isError ? cleared.text.slice(0, 160) : ""));
}

console.log(failures === 0 ? "\nNo company data crossed. Both companies stayed apart." : `\n${failures} check(s) failed: do not release.`);
process.exit(failures === 0 ? 0 : 1);
