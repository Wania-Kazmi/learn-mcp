// The audit log (step 16): who did what in each company, kept in Neon.
//
// WHAT A ROW SAYS. The person and the app (the token's azp), the action (a
// tool's name, or an events method that changes a webhook subscription), what
// it acted on when that is a record's id and not a person's data (an order
// number, a report, an import, a policy document, a member's user id), when,
// and how it ended. Never what the call was sent or what it answered: the log
// must not become a second copy of anybody's data, nor a place where a secret
// could end up.
//
// WHEN. After every tool call (tool-call.ts), after every refusal at the door
// for a missing scope (index.ts), and after events/subscribe and
// events/unsubscribe. A call that was turned away by the limit on all calls is
// not written here, only logged: writing a row for each call of a flood would
// make the flood twice as heavy.
//
// HOW. In a small transaction of its own, after the call, in the company's own
// database and under row-level security like every company table. Reading
// tools run in read-only transactions, so the row cannot share theirs. If the
// row cannot be written, the call's answer is not changed (what was done is
// done), and a log line says the audit row is missing.
//
// WHO MAY READ IT: an admin of the company, with list_audit_log, newest first.

import { env } from "cloudflare:workers";
import type { Database } from "./db";
import { safeToLog } from "./failures";
import { forAudit } from "./for-tenant";
import { seal, unseal } from "./seal";
import { type TenantContext, tenantFromEnvelope, tenantKey } from "./tenant";
import { routerFor } from "./tenant-router";

export type AuditOutcome = "ok" | "refused" | "limited" | "failed" | "asked_to_confirm" | "declined";
/** How the person said yes to a tool that asked first (see confirmations.ts). */
export type ConfirmedWith = "form" | "two_calls";
export type AuditEntry = { action: string; outcome: AuditOutcome; target?: string | null; confirmedWith?: ConfirmedWith | null };

export const INSERT_AUDIT_SQL = `
  insert into audit_log (org_id, user_id, app, action, target, outcome, request_id, confirmed_with)
  values ($1, $2, $3, $4, $5, $6, $7, $8)`;

/** The time of a row as text, to the microsecond, so that a page cursor can name an exact row. */
const AT_AS_TEXT = `to_char(at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** A page of the company's audit log, newest first, of one action or of all, after a cursor or from the newest. */
export const AUDIT_PAGE_SQL = `
  select ${AT_AS_TEXT} as at, entry_id::text as entry_id, user_id, app, action, target, outcome, confirmed_with
  from audit_log
  where org_id = $1
    and ($2::text is null or action = $2)
    and ($3::timestamptz is null or (at, entry_id) < ($3::timestamptz, $4::uuid))
  order by at desc, entry_id desc
  limit $5`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const AUDIT_QUERIES = { INSERT_AUDIT_SQL, AUDIT_PAGE_SQL };

/** The longest target a row keeps. */
const MOST_TARGET_CHARACTERS = 120;
/** The longest app id a row keeps. An app named by the address of its metadata document can have a longer one. */
const MOST_APP_CHARACTERS = 200;

/**
 * Writes one row of the audit log for the tenant's company. Never throws: a
 * missing audit row is logged, and the call it is about keeps its answer.
 */
export async function recordAudit(tenant: TenantContext, entry: AuditEntry): Promise<void> {
  const target = entry.target ? entry.target.slice(0, MOST_TARGET_CHARACTERS) : null;
  // Cut to fit, rather than lose the row: a row that does not fit the table would not be written at all.
  const app = tenant.app.slice(0, MOST_APP_CHARACTERS);
  try {
    await forAudit(tenant, (db) => db(INSERT_AUDIT_SQL, [tenant.orgId, tenant.userId, app, entry.action, target, entry.outcome, tenant.requestId, entry.confirmedWith ?? null]));
  } catch (error) {
    console.error(
      JSON.stringify({ event: "audit_not_written", tenant: tenantKey(tenant), user: tenant.userId, action: entry.action, outcome: entry.outcome, request: tenant.requestId, ...safeToLog(error) }),
    );
  }
}

/**
 * How an audit row names an invitation: by a short digest of its id, never the
 * id itself, which is the key in the invitation's link. The invitation's row
 * and the row of the person who joined on it carry the same digest.
 */
export async function invitationTarget(id: string, role?: string): Promise<string> {
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `invitation ${digest.slice(0, 12)}${role ? ` (${role})` : ""}`;
}

/**
 * The row for somebody who joined a company through an invitation (step 16).
 * The sign-in server makes them a member, outside any tool call, so this is
 * called from its hook (see auth.ts). The context is built as background work
 * builds it, from the company and the person, with their role as it is now.
 */
export async function recordJoin(orgId: string, userId: string, invitationId: string): Promise<void> {
  const tenant = await tenantFromEnvelope(env.DB, { orgId, userId, requestId: crypto.randomUUID() }, routerFor(env)).catch(() => null);
  if (!tenant) {
    console.error(JSON.stringify({ event: "audit_not_written", tenant: tenantKey({ orgId }), user: userId, action: "accept_invitation" }));
    return;
  }
  await recordAudit({ ...tenant, app: "invitation-page" }, { action: "accept_invitation", outcome: "ok", target: await invitationTarget(invitationId) });
}

// ---------------------------------------------------------------------------
// What a tool says about its call
// ---------------------------------------------------------------------------

/**
 * A tool's result can tell its audit row what the call acted on, and how it
 * ended when that is more than ok or refused (a confirmation was asked for, or
 * declined), without the model or the chat app ever seeing it: in a symbol,
 * which no answer that is sent as JSON carries.
 */
const AUDIT = Symbol("audit");

type AuditNote = { target?: string | null; outcome?: AuditOutcome; confirmedWith?: ConfirmedWith };

/** Notes on a tool's result what its audit row should say. */
export function withAudit<R extends object>(result: R, note: AuditNote): R {
  const earlier = auditOf(result);
  Object.defineProperty(result, AUDIT, { value: { ...earlier, ...note }, enumerable: false, configurable: true });
  return result;
}

/** What a tool's result says its audit row should say. */
export function auditOf(result: unknown): AuditNote {
  if (typeof result !== "object" || result === null) return {};
  const note = (result as { [AUDIT]?: unknown })[AUDIT];
  return typeof note === "object" && note !== null ? (note as AuditNote) : {};
}

// ---------------------------------------------------------------------------
// Reading it
// ---------------------------------------------------------------------------

export type AuditRow = {
  at: string;
  entry_id: string;
  user_id: string;
  app: string;
  action: string;
  target: string | null;
  outcome: AuditOutcome;
  confirmed_with: ConfirmedWith | null;
};

/** The purpose a page cursor is sealed for (see seal.ts): it fits nothing else. */
const PAGE_PURPOSE = "audit page";

const toBase64Url = (text: string) => btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) => atob(text.replace(/-/g, "+").replace(/_/g, "/"));

/** A cursor that names the last row of a page, for this person only. */
export function pageCursor(tenant: TenantContext, last: AuditRow): Promise<string> {
  // The note of a seal may not contain a dot, and a time does: it is sealed in base64url.
  return seal(tenant, PAGE_PURPOSE, toBase64Url(`${last.at}|${last.entry_id}`));
}

/** The row a cursor names, or null when the cursor is not one this server gave this person. */
export async function readPageCursor(tenant: TenantContext, cursor: string): Promise<{ at: string; entryId: string } | null> {
  const note = await unseal(tenant, PAGE_PURPOSE, cursor);
  if (note === null) return null;
  let text: string;
  try {
    text = fromBase64Url(note);
  } catch {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f-]{36})$/.exec(text);
  return match?.[1] && match[2] ? { at: match[1], entryId: match[2] } : null;
}

/** A page of the company's audit log, newest first. */
export async function auditPage(db: Database, orgId: string, query: { action: string | null; after: { at: string; entryId: string } | null; most: number }): Promise<AuditRow[]> {
  const { rows } = await db(AUDIT_PAGE_SQL, [orgId, query.action, query.after?.at ?? null, query.after?.entryId ?? null, query.most]);
  return rows.map((row) => ({
    at: String(row.at),
    entry_id: String(row.entry_id),
    user_id: String(row.user_id),
    app: String(row.app),
    action: String(row.action),
    target: row.target === null ? null : String(row.target),
    outcome: String(row.outcome) as AuditOutcome,
    confirmed_with: row.confirmed_with === "form" || row.confirmed_with === "two_calls" ? row.confirmed_with : null,
  }));
}
