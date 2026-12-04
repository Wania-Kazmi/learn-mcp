// The email about low stock (release 1.1.0): what it says, who gets it, and
// what is written down about how it went.
//
// WHEN. After a stock change that made a product low was saved, and only
// when the alerts say an email is due (see recordAlerts in alerts.ts: the
// company turned low-stock emails on, and has not had its emails for one
// day). The tool has answered already: the email is sent after the answer,
// outside every transaction, so a slow mail server never holds up a stock
// change or the company's lock (ARCHITECTURE.md, rule 6).
//
// TO WHOM. The company's managers AT THIS MOMENT, read from the sign-in
// database right before sending: a person who was removed or made staff a
// second ago gets nothing. Never an address from a tool's input: nobody can
// make this server mail a stranger. One email for one stock change, to each
// manager on their own, so no manager's address is shown to another.
//
// ONCE. An email is tried once. What became of it is written on the alerts
// (sent, to how many; or failed, and why in fixed words), and
// list_stock_alerts shows it. The alert itself was saved with the stock
// change, so it is never lost with the email.
//
// WHAT IT NEVER HOLDS: a cost, a supplier, a note or anything a person typed
// except the products' names, the company's name and the name of whoever
// recorded the change, each as plain text. In the HTML part every one of them
// is escaped.

import { env } from "cloudflare:workers";
import { type Email, sendEmail } from "./alert-sending";
import { type EmailOutcome, type RecordedAlerts, noteEmail } from "./alerts";
import { safeToLog } from "./failures";
import { forTenant } from "./for-tenant";
import type { MovementKind, RecordedMovement } from "./movements";
import { MOST_MANAGERS_MAILED, companyNameOf, managersOf, namesOfPeople } from "./people";
import { type TenantContext, tenantKey } from "./tenant";

/** The name the email comes from. */
const SENDER_NAME = "Stockroom Inventory";

// Why an email could not be sent, in the server's own fixed words. They are kept on the alert and shown by
// list_stock_alerts, so they never hold an address or what the email service said.
export const EMAIL_NOT_SET_UP = "Email is not set up on this server.";
export const NO_ADDRESS_TO_MAIL = "No manager of the company has an address that can be mailed.";
export const ADDRESSES_NOT_VERIFIED = "The managers' addresses are not verified with the email service yet.";
export const SENDER_NOT_READY = "The server's sender address is not set up with the email service.";
export const SERVICE_LIMIT_REACHED = "The email service's sending limit was reached.";
export const ADDRESSES_SUPPRESSED = "The managers' addresses are on the email service's do-not-send list.";
export const NOT_SENT = "The email service could not send it.";

/** The fixed words for an error of the email service, by its code. */
export function wordsFor(code: string | undefined): string {
  switch (code) {
    case "E_RECIPIENT_PLAN_RESTRICTED":
    case "E_RECIPIENT_NOT_ALLOWED":
      return ADDRESSES_NOT_VERIFIED;
    case "E_SENDER_NOT_VERIFIED":
    case "E_SENDER_DOMAIN_NOT_AVAILABLE":
    case "E_SENDER_DOMAIN_NOT_CONFIGURED":
    case "E_EMAIL_SENDING_NOT_READY":
      return SENDER_NOT_READY;
    case "E_RATE_LIMIT_EXCEEDED":
    case "E_DAILY_LIMIT_EXCEEDED":
      return SERVICE_LIMIT_REACHED;
    case "E_RECIPIENT_SUPPRESSED":
      return ADDRESSES_SUPPRESSED;
    default:
      return NOT_SENT;
  }
}

/** The code of an error the email binding threw, when it is one of the service's own. */
const codeOf = (error: unknown): string | undefined => {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^E_[A-Z_]{1,60}$/.test(code) ? code : undefined;
};

/** The address the emails come from, or null when the server has none (ALERT_EMAIL_FROM in wrangler.jsonc). */
export function senderOf(configured: unknown): string | null {
  return typeof configured === "string" && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(configured) && configured.length <= 254 ? configured : null;
}

/**
 * Whether an address can ever get mail. The names kept for tests and
 * examples (RFC 2606: example.com, and anything ending in .test, .example,
 * .invalid or .localhost) never can: mail to them only comes back, and every
 * bounce costs the sender's standing. The test people of this server have
 * such addresses.
 */
export function canBeMailed(address: string): boolean {
  return !/@(?:[^@\s]+\.)?(?:example\.(?:com|net|org)|test|example|invalid|localhost)$/i.test(address.trim());
}

// ---------------------------------------------------------------------------
// What the email says
// ---------------------------------------------------------------------------

const count = (value: number) => value.toLocaleString("en-US");

/** A text a person typed, on one line and no longer than it may be: for a subject or a sentence. */
const oneLine = (text: string, most: number) => text.replace(/\s+/g, " ").trim().slice(0, most);

/** A text as it stands in HTML: every character that could start markup is written out. */
export const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const KIND_WORDS: Record<MovementKind, string> = { delivery: "a delivery", goods_out: "goods out", correction: "a correction", count: "a count" };

/** What one email says, without who it goes to or comes from. */
export function alertEmail(about: { company: string; recordedBy: string; movement: Pick<RecordedMovement, "movement" | "kind" | "moved_on">; alerts: RecordedAlerts }): Pick<Email, "subject" | "text" | "html"> {
  const company = oneLine(about.company, 100);
  const recordedBy = oneLine(about.recordedBy, 100);
  const products = about.alerts.products.map((product) => ({ ...product, name: oneLine(product.name, 80), unit: oneLine(product.unit, 20) }));
  const one = products.length === 1;
  const first = products[0];

  const subject = oneLine(one && first ? `Low stock: ${first.name} (${first.sku})` : `Low stock: ${count(products.length)} products at or below their reorder level`, 180);
  const opening = `${one ? "A product" : `${count(products.length)} products`} of ${company} fell to ${one ? "its" : "their"} reorder level or below, when ${recordedBy} recorded ${KIND_WORDS[about.movement.kind]} (stock movement #${about.movement.movement}, dated ${about.movement.moved_on}):`;
  const lineOf = (product: (typeof products)[number]) => `${product.name} (${product.sku}): ${count(product.on_hand)} ${product.unit} on hand, reorder level ${count(product.reorder_level)}`;
  const next = 'To see what to order and from whom, ask your assistant: "Show me what to reorder."';
  const why = `You get this email because you are a manager of ${company} in Stockroom Inventory, and a manager turned low-stock emails on. To stop them, ask your assistant to turn low-stock emails off. Replies to this address are not read.`;

  const text = [opening, "", ...products.map((product) => `- ${lineOf(product)}`), "", next, "", why].join("\n");
  const html = [
    `<p>${escapeHtml(opening)}</p>`,
    `<ul>${products.map((product) => `<li>${escapeHtml(lineOf(product))}</li>`).join("")}</ul>`,
    `<p>${escapeHtml(next)}</p>`,
    `<p style="color:#666;font-size:12px">${escapeHtml(why)}</p>`,
  ].join("\n");
  return { subject, text, html };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** Sends the email of a movement's alerts to each manager, and says how it went. */
async function send(tenant: TenantContext, movement: RecordedMovement, alerts: RecordedAlerts): Promise<{ outcome: EmailOutcome; refused: number }> {
  const from = senderOf(env.ALERT_EMAIL_FROM);
  if (from === null) return { outcome: { state: "failed", note: EMAIL_NOT_SET_UP }, refused: 0 };

  // The managers right now, not when the stock change began.
  const managers = (await managersOf(tenant)).filter((manager) => canBeMailed(manager.email)).slice(0, MOST_MANAGERS_MAILED);
  if (managers.length === 0) return { outcome: { state: "failed", note: NO_ADDRESS_TO_MAIL }, refused: 0 };

  const [company, nameOf] = await Promise.all([companyNameOf(tenant), namesOfPeople(tenant)]);
  const message = alertEmail({ company, recordedBy: nameOf(tenant.userId), movement, alerts });
  const tries = await Promise.allSettled(managers.map((manager) => sendEmail({ ...message, to: manager.email, from: { email: from, name: SENDER_NAME } })));

  const sent = tries.filter((one) => one.status === "fulfilled").length;
  const refusals = tries.filter((one): one is PromiseRejectedResult => one.status === "rejected");
  if (sent > 0) return { outcome: { state: "sent", to: sent }, refused: refusals.length };
  return { outcome: { state: "failed", note: wordsFor(codeOf(refusals[0]?.reason)) }, refused: refusals.length };
}

/**
 * Mails the managers about the alerts of a movement that was just saved, when
 * an email is due, and writes down how it went. It never throws: the stock
 * change is saved and answered already, and nothing that happens here may be
 * reported as a failure of it.
 */
export async function mailAlerts(tenant: TenantContext, movement: RecordedMovement): Promise<void> {
  const alerts = movement.alerts;
  if (alerts === null || alerts.email !== "due") return;
  const started = Date.now();

  let outcome: EmailOutcome;
  let refused = 0;
  let failure: Record<string, string> = {};
  try {
    ({ outcome, refused } = await send(tenant, movement, alerts));
  } catch (error) {
    outcome = { state: "failed", note: NOT_SENT };
    failure = safeToLog(error);
  }

  let noted = true;
  try {
    await forTenant(tenant, (db) => noteEmail(db, tenant.orgId, movement.movement, outcome), "write");
  } catch (error) {
    noted = false;
    failure = { ...failure, ...safeToLog(error) };
  }

  // One line for one email, the company first, with no address and no name in it.
  const line = {
    event: "alert_email",
    tenant: tenantKey(tenant),
    user: tenant.userId,
    request: tenant.requestId,
    movement: movement.movement,
    alerts: alerts.products.length,
    outcome: outcome.state,
    to: outcome.state === "sent" ? outcome.to : 0,
    refused,
    ...(outcome.state === "failed" ? { why: outcome.note } : {}),
    noted,
    ms: Date.now() - started,
    ...failure,
  };
  console[outcome.state === "sent" && noted ? "log" : "warn"](JSON.stringify(line));
}
