// UserState: one person's own little store, in one company.
//
// It is a DURABLE OBJECT. That is a class of which Cloudflare runs one
// instance for each name, and gives each instance storage of its own. Every
// call for a name reaches that one instance, wherever in the world the call
// arrives. So what it reads is always what it last wrote: two calls can
// never both act on a stale value.
//
// WHY THE SERVER NEEDS ONE. The Worker that answers /mcp keeps nothing
// between two requests (see index.ts), and the next request may be answered
// by another copy of it. Two kinds of state do not fit anywhere else:
//
//   A draft order      a buyer builds a purchase order over several
//                      messages. It is not an order yet, so it does not
//                      belong in the database. It must be exactly what the
//                      buyer last made it, which Workers KV cannot promise:
//                      KV may be a minute behind.
//   A count of calls   "at most 20 calls that change something a minute".
//                      Two calls that arrive together must not both read 19.
//
// WHOSE IT IS. The name of an object is "org:<orgId>:user:<userId>", built
// from the verified ids by tenantObjectName (see tenant.ts) and never from a
// tool's input. Both ids are in it. So a person who belongs to two companies
// has two objects, and a draft made in one company cannot be seen from the
// other. Every method also checks that it was called for its own name.
//
// WHAT IT KEEPS, and for how long:
//
//   draft       the draft purchase order, until a day after its last change
//   writes      the times of the calls that changed something, for a minute
//   lastOrder   the number of the last order this person submitted, for a day
//   confirmed:  the confirmations this person has used, until each would have
//               run out anyway
//
// THE COMPANY'S OWN OBJECT. The same class also runs one object
// for the whole company, named "org:<orgId>": it counts the units of the
// company's plan for the month (see plan-check.ts), one call at a time, so
// calls that arrive together cannot pass the limit. Its methods check that it
// is the company's object, and the person's methods that it is the person's.
//
// ONE TRY AT A TIME. Recording a draft takes a few seconds, and a chat app
// can send submit_po_draft twice: a double press, a retry while the first call
// is slow, or the same person in two chat apps, who share this one object.
// So the object lets one try run at a time. A second call while one is under
// way is told so, and does nothing. Without that, a second try that failed
// could open the draft again while the first was still recording it.
//
// AN ALARM cleans up. An object can ask to be woken at a time of its own
// choosing. This one asks to be woken when the oldest thing it holds stops
// being needed, drops it, and asks again. When nothing is left it deletes all
// of its storage, and nothing of it remains.
//
// EVERY WRITE COUNTS. On the Free plan, all the Durable Objects of one
// Cloudflare account may write 100,000 rows a day between them, and each put,
// each delete and each alarm that is set is a row. So this object writes no
// more than it must: it moves its alarm only when it must ring earlier.
//
// WHEN NO CALLS ARRIVE the object is taken out of memory after about ten
// seconds. Nothing is lost, because nothing is kept in memory: every method
// reads storage and writes storage. The next call, or the alarm, starts the
// class again.
//
// THIS IS NOT ONE OBJECT FOR EACH MCP SESSION. Older servers on Cloudflare
// (the McpAgent class) put the whole MCP session in a Durable Object. Here
// the /mcp handler stays stateless, and the object only holds application
// state behind a verified person.

import { DurableObject } from "cloudflare:workers";
import { tenantObjectName } from "./tenant";

/** How many calls that change something one person may make in a minute. */
export const WRITES_A_MINUTE = 20;
export const MINUTE_MS = 60_000;
/** A draft is kept for a day after its last change. */
export const DRAFT_KEPT_MS = 24 * 60 * 60 * 1000;
/** The most products a draft may hold: as many as one order (see create_purchase_order). */
export const MOST_DRAFT_LINES = 50;
/**
 * How long one try to record a draft may take before it is taken to have
 * stopped. A try is a handful of statements, and the database stops each of
 * them after 5 seconds (see for-tenant.ts). So a try that has not ended
 * after two minutes is not running any more: the Worker that ran it was
 * stopped half-way, and never said how it ended.
 */
export const TRY_GIVEN_UP_MS = 2 * MINUTE_MS;

/** The verified person a call is made for. It must be the person the object belongs to. */
export type Caller = { orgId: string; userId: string };

/** The storage keys of used confirmations: "confirmed:" and the confirmation's random id. */
const CONFIRMED = "confirmed:";

/** The storage keys of the company's units, in the company's object: "units:" and the month, "units:2026-12". */
const UNITS = "units:";

/** What spending units came to: spent or not, and how many of the month's are used now. */
export type UnitsAnswer = { spent: boolean; used: number; allowance: number };

/** Refuses anything but a month written "2026-12": the key is built from it. */
function mustBeAMonth(month: string): void {
  if (!/^(20\d\d|2100)-(0[1-9]|1[0-2])$/.test(month)) throw new Error("A month is written like 2026-12.");
}

/** The month before a month: "2026-11" for "2026-12", "2025-12" for "2026-01". */
function monthBefore(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

/** The supplier a draft is for. A draft holds one supplier's products, as an order does. */
export type DraftSupplier = { name: string };
/** A product on a draft, by its code, with the name and the unit it had when it was put there. */
export type DraftLine = { sku: string; name: string; unit: string; quantity: number };

export type Draft = {
  /** The supplier of the first products that were put on it. Every other product must be this supplier's too. */
  supplier: DraftSupplier;
  lines: DraftLine[];
  /**
   * "open" while it is being built. "submitting" from the moment it is sent
   * to be recorded until the server knows how that ended. In between, the
   * draft is not changed: what was sent must stay what the draft says.
   */
  state: "open" | "submitting";
  /** The try to record the draft that is under way, if there is one. There is never more than one. */
  attempt: { id: string; startedAt: number } | null;
  /**
   * A random id, made when the draft is started. The order that is recorded
   * from this draft stores it, and the database lets a company have one
   * order for each key (see db/migrations/0002_inventory.sql). So however
   * often submitting is tried, one draft becomes one order.
   */
  key: string;
  /** The day of the order. It is fixed when the draft is sent to be recorded. */
  orderedOn: string | null;
  /** A short note a person wrote for the order: data, never instructions. */
  note?: string;
  /** When the draft was last changed, in milliseconds since 1970. */
  updatedAt: number;
};

/** The last order this person submitted from a draft. */
export type LastOrder = { orderNo: string; at: number };

/** Whether a call that changes something may go ahead. */
export type WriteAllowance =
  | { allowed: true; left: number }
  /** Too many in the last minute. `retryAfterSeconds` is when the oldest of them stops counting. */
  | { allowed: false; retryAfterSeconds: number };

/** Why a change of the draft was refused. Nothing was changed. */
export type DraftRefusal =
  /** It was sent to be recorded, and the server does not know yet how that ended. */
  | "being-submitted"
  /** It changed after the person confirmed clearing it: what they agreed to is not what is there. */
  | "changed-meanwhile"
  /** It would hold more products than one order may. */
  | "full"
  /** The products are another supplier's than the draft's. */
  | "other-supplier"
  /** The product to take off is not on it. */
  | "not-on-it"
  /** There is no draft. */
  | "nothing-there";

/** The answer to a change of the draft. When it was refused, `why` says why, and nothing was changed. */
export type DraftAnswer = { changed: true; draft: Draft | null } | { changed: false; why: DraftRefusal; draft: Draft | null };

/** The answer to "start a try to record the draft". */
export type SubmitStart =
  /** The try may go ahead. `attempt` is its id, and `draft` is what it must record. */
  | { ready: true; attempt: string; draft: Draft & { orderedOn: string } }
  | { ready: false; why: "no-draft" | "no-lines"; draft: Draft | null; lastOrder: LastOrder | null }
  /** Another try is under way, and started this many seconds ago. */
  | { ready: false; why: "under-way"; secondsAgo: number; draft: Draft; lastOrder: LastOrder | null };

/** How a try to record the draft ended, as far as the server knows. */
export type SubmitEnd =
  /** The order is in the database, with this number. */
  | { recordedAs: string }
  /** This try saved nothing. */
  | { nothingSaved: true }
  /** The database did not confirm the save. The order may or may not be there. */
  | { notKnown: true };

/** What settling a draft whose outcome was not known found. */
export type Settled =
  /** It had been recorded, as this order. The draft is done. */
  | { outcome: "recorded"; orderNo: string }
  /** It had not been recorded. The draft is open again, as it was. */
  | { outcome: "open"; draft: Draft }
  /** A try to record it is under way after all, and started this many seconds ago. Nothing was changed. */
  | { outcome: "under-way"; secondsAgo: number }
  /** There was nothing to settle: no draft, another draft, or one that is not waiting for an answer. */
  | { outcome: "nothing-to-settle"; draft: Draft | null };

/**
 * How many seconds ago the try to record this draft started, or null when
 * no try is under way. A try that started more than TRY_GIVEN_UP_MS ago has
 * stopped, and counts as no try.
 */
export function secondsUnderWay(draft: Draft, now = Date.now()): number | null {
  if (draft.state !== "submitting" || draft.attempt === null) return null;
  const ms = now - draft.attempt.startedAt;
  return ms < TRY_GIVEN_UP_MS ? Math.max(0, Math.floor(ms / 1000)) : null;
}

export class UserState extends DurableObject<Env> {
  // -------------------------------------------------------------------------
  // Whose object this is
  // -------------------------------------------------------------------------

  /**
   * Refuses a call that was not made for the person this object belongs to.
   *
   * The Worker picks the object by the caller's own name, so this can only
   * fail if the Worker's code is wrong. It is the second lock: a mistake
   * there then stops here, and does not hand one person's draft to another.
   */
  #mustBelongTo(caller: Caller): void {
    const mine = this.ctx.id.name;
    if (mine === undefined || mine !== tenantObjectName(caller)) {
      throw new Error("UserState was called for somebody it does not belong to.");
    }
  }

  /** Refuses a call meant for the company's own object, unless this is it. */
  #mustBeCompany(orgId: string): void {
    const mine = this.ctx.id.name;
    if (mine === undefined || mine !== tenantObjectName({ orgId, userId: "" }, "company")) {
      throw new Error("UserState was called as a company's object, but it is not that company's.");
    }
  }

  // -------------------------------------------------------------------------
  // The count of calls that change something
  // -------------------------------------------------------------------------

  /**
   * Counts one call that changes something, unless this person has made too
   * many in the last minute.
   *
   * It reads the times, decides and writes them back without waiting for
   * anything in between. An object handles one such piece of work at a time,
   * so two calls that arrive together are counted one after the other, and
   * the second sees the first.
   */
  async countWrite(caller: Caller): Promise<WriteAllowance> {
    this.#mustBelongTo(caller);
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((at) => at > now - MINUTE_MS);

    const oldest = recent[0];
    if (recent.length >= WRITES_A_MINUTE && oldest !== undefined) {
      // A refused call is not counted: hammering on a closed door does not keep it closed.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + MINUTE_MS - now) / 1000)) };
    }
    recent.push(now);
    this.ctx.storage.kv.put("writes", recent);
    await this.#wakeMeWhenSomethingCanGo();
    return { allowed: true, left: WRITES_A_MINUTE - recent.length };
  }

  // -------------------------------------------------------------------------
  // The draft order
  // -------------------------------------------------------------------------

  /** The draft as it is now, and the last order this person submitted. */
  async view(caller: Caller): Promise<{ draft: Draft | null; lastOrder: LastOrder | null }> {
    this.#mustBelongTo(caller);
    return { draft: this.ctx.storage.kv.get<Draft>("draft") ?? null, lastOrder: this.ctx.storage.kv.get<LastOrder>("lastOrder") ?? null };
  }

  /**
   * Puts products on the draft, and starts the draft when there is none. A
   * product that is on it already gets the new quantity: the quantities are
   * not added up. So sending the same thing twice, as an app may do when an
   * answer was slow, changes nothing the second time. The whole change is
   * made, or none of it.
   *
   * A draft is for one supplier: the supplier of the first products put on
   * it. Products of another supplier are refused, here, in the same step as
   * the change, so that two chat apps cannot mix two suppliers on one draft.
   */
  async putOnDraft(caller: Caller, change: { supplier?: DraftSupplier; lines?: DraftLine[]; note?: string }): Promise<DraftAnswer> {
    this.#mustBelongTo(caller);
    const now = Date.now();
    const before = this.ctx.storage.kv.get<Draft>("draft") ?? null;
    if (before?.state === "submitting") return { changed: false, why: "being-submitted", draft: before };
    // A note alone needs a draft to be a note on.
    if (!before && !change.supplier) return { changed: false, why: "nothing-there", draft: null };
    if (before && change.supplier && change.supplier.name !== before.supplier.name) return { changed: false, why: "other-supplier", draft: before };

    const draft: Draft = before
      ? { ...before, lines: [...before.lines] }
      : { supplier: change.supplier ?? { name: "" }, lines: [], state: "open", attempt: null, key: crypto.randomUUID(), orderedOn: null, updatedAt: now };
    if (change.note !== undefined) draft.note = change.note;
    for (const line of change.lines ?? []) {
      // Lines are kept apart by the product's own code.
      const place = draft.lines.findIndex((existing) => existing.sku === line.sku);
      if (place >= 0) draft.lines[place] = line;
      else draft.lines.push(line);
    }
    if (draft.lines.length > MOST_DRAFT_LINES) return { changed: false, why: "full", draft: before };

    draft.updatedAt = now;
    this.ctx.storage.kv.put("draft", draft);
    await this.#wakeMeWhenSomethingCanGo();
    return { changed: true, draft };
  }

  /**
   * Takes one product off the draft, by its code or its name, or the whole
   * draft when no product is named. A draft whose last product is taken off
   * is gone: the next one may be for another supplier.
   */
  async takeOffDraft(caller: Caller, product: string | null, onlyIfUpdatedAt?: number): Promise<DraftAnswer> {
    this.#mustBelongTo(caller);
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    if (!draft) return { changed: false, why: "nothing-there", draft: null };
    if (draft.state === "submitting") return { changed: false, why: "being-submitted", draft };
    // The draft the person confirmed clearing: one that changed since is left as it is, in the same step as the
    // check, so that nothing can come in between.
    if (onlyIfUpdatedAt !== undefined && draft.updatedAt !== onlyIfUpdatedAt) return { changed: false, why: "changed-meanwhile", draft };

    if (product !== null) {
      const line = draft.lines.find((one) => one.sku === product.toUpperCase() || one.name.toLowerCase() === product.toLowerCase());
      if (!line) return { changed: false, why: "not-on-it", draft };
      draft.lines = draft.lines.filter((other) => other !== line);
    }
    if (product === null || draft.lines.length === 0) {
      this.ctx.storage.kv.delete("draft");
      await this.#wakeMeWhenSomethingCanGo();
      return { changed: true, draft: null };
    }
    draft.updatedAt = Date.now();
    this.ctx.storage.kv.put("draft", draft);
    await this.#wakeMeWhenSomethingCanGo();
    return { changed: true, draft };
  }

  // -------------------------------------------------------------------------
  // Recording the draft
  // -------------------------------------------------------------------------

  /**
   * Starts a try to record the draft, unless another try is under way.
   *
   * The day of the order is fixed when an open draft is sent. A draft whose
   * last try ended without an answer keeps that day, so that a new try sends
   * exactly what the last one did, and finds its order if it was saved.
   */
  async beginSubmit(caller: Caller, orderedOn: string): Promise<SubmitStart> {
    this.#mustBelongTo(caller);
    const now = Date.now();
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    const lastOrder = this.ctx.storage.kv.get<LastOrder>("lastOrder") ?? null;
    if (!draft) return { ready: false, why: "no-draft", draft: null, lastOrder };
    const seconds = secondsUnderWay(draft, now);
    if (seconds !== null) return { ready: false, why: "under-way", secondsAgo: seconds, draft, lastOrder };
    if (draft.lines.length === 0) return { ready: false, why: "no-lines", draft, lastOrder };

    if (draft.state === "open") draft.orderedOn = orderedOn;
    draft.state = "submitting";
    draft.attempt = { id: crypto.randomUUID(), startedAt: now };
    draft.updatedAt = now;
    this.ctx.storage.kv.put("draft", draft);
    await this.#wakeMeWhenSomethingCanGo();
    return { ready: true, attempt: draft.attempt.id, draft: { ...draft, orderedOn: draft.orderedOn ?? orderedOn } };
  }

  /**
   * Notes how a try to record the draft ended. `key` must be the draft's own.
   *
   *   recorded        the order is in the database. Whichever try saved it,
   *                   the draft is done: it is deleted, and the order's
   *                   number is kept for a day.
   *   nothing saved   this try saved nothing. Tries run one at a time, so
   *                   no other try can be saving it: the draft is open
   *                   again, as it was, to be changed or sent once more.
   *   not known       the database did not confirm the save. The draft
   *                   stays as it was sent, and waits: the next try, or
   *                   settle (below), finds out from the database.
   *
   * Only the try that is under way may say "nothing saved" or "not known".
   * A late answer of a try that was given up on changes nothing.
   */
  async endSubmit(caller: Caller, key: string, attempt: string, end: SubmitEnd): Promise<void> {
    this.#mustBelongTo(caller);
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    if (!draft || draft.key !== key) return;

    if ("recordedAs" in end) {
      this.ctx.storage.kv.delete("draft");
      this.ctx.storage.kv.put<LastOrder>("lastOrder", { orderNo: end.recordedAs, at: Date.now() });
    } else {
      if (draft.attempt?.id !== attempt) return;
      draft.attempt = null;
      if ("nothingSaved" in end) draft.state = "open";
      this.ctx.storage.kv.put("draft", draft);
    }
    await this.#wakeMeWhenSomethingCanGo();
  }

  /**
   * Settles a draft whose last try ended without an answer, once the Worker
   * has asked the database whether an order with the draft's key is there.
   * `recordedAs` is that order's number, or null when there is none.
   *
   * Then the draft is done, or open again, and the person can go on: they
   * are never forced to record an order only to be able to change a draft.
   */
  async settle(caller: Caller, key: string, recordedAs: string | null): Promise<Settled> {
    this.#mustBelongTo(caller);
    const draft = this.ctx.storage.kv.get<Draft>("draft") ?? null;
    if (!draft || draft.key !== key || draft.state !== "submitting") return { outcome: "nothing-to-settle", draft };
    // A try started after the database was asked. Its answer, not this one, says how the draft ends.
    const seconds = secondsUnderWay(draft);
    if (seconds !== null) return { outcome: "under-way", secondsAgo: seconds };

    if (recordedAs !== null) {
      this.ctx.storage.kv.delete("draft");
      this.ctx.storage.kv.put<LastOrder>("lastOrder", { orderNo: recordedAs, at: Date.now() });
      await this.#wakeMeWhenSomethingCanGo();
      return { outcome: "recorded", orderNo: recordedAs };
    }
    draft.state = "open";
    draft.attempt = null;
    this.ctx.storage.kv.put("draft", draft);
    await this.#wakeMeWhenSomethingCanGo();
    return { outcome: "open", draft };
  }

  // -------------------------------------------------------------------------
  // Confirmations that were used
  // -------------------------------------------------------------------------

  /**
   * Notes that a confirmation of a destructive tool was used (see
   * confirmations.ts), so that it works once. True when it had been used
   * before. The note is kept until the confirmation would have expired anyway.
   */
  async confirmationUsed(caller: Caller, nonce: string, until: number): Promise<boolean> {
    this.#mustBelongTo(caller);
    if (!/^[0-9a-f-]{36}$/.test(nonce)) throw new Error("A confirmation's id must be a random UUID.");
    const key = `${CONFIRMED}${nonce}`;
    if (this.ctx.storage.kv.get(key) !== undefined) return true;
    this.ctx.storage.kv.put(key, until);
    await this.#wakeMeWhenSomethingCanGo();
    return false;
  }

  // -------------------------------------------------------------------------
  // The company's units of the month (see plan-check.ts)
  // -------------------------------------------------------------------------

  /**
   * Spends units of the company's month, unless they would go past what its
   * plan allows for the month. Only in the company's object.
   *
   * It reads the count, decides and writes it back without waiting for
   * anything in between. An object handles one such piece of work at a time,
   * so twenty calls that arrive together are counted one after the other, and
   * none can slip past the limit between another's read and its write.
   *
   * A refused call spends nothing. Months more than one before this one are
   * dropped here, so a company's object keeps at most two counts and needs no
   * alarm.
   */
  async companySpendUnits(orgId: string, month: string, units: number, allowance: number): Promise<UnitsAnswer> {
    this.#mustBeCompany(orgId);
    mustBeAMonth(month);
    if (!Number.isInteger(units) || units < 1 || !Number.isInteger(allowance) || allowance < 0) throw new Error("Units and allowances are whole numbers.");
    const key = `${UNITS}${month}`;
    const used = this.ctx.storage.kv.get<number>(key) ?? 0;
    if (used + units > allowance) return { spent: false, used, allowance };
    this.ctx.storage.kv.put(key, used + units);
    for (const [old] of this.ctx.storage.kv.list({ prefix: UNITS })) if (old.slice(UNITS.length) < monthBefore(month)) this.ctx.storage.kv.delete(old);
    return { spent: true, used: used + units, allowance };
  }

  /** Gives back units a call spent but did not use: it only asked to confirm, was declined, or failed on the server's side. */
  async companyGiveBackUnits(orgId: string, month: string, units: number): Promise<number> {
    this.#mustBeCompany(orgId);
    mustBeAMonth(month);
    const key = `${UNITS}${month}`;
    const used = Math.max(0, (this.ctx.storage.kv.get<number>(key) ?? 0) - Math.max(0, Math.floor(units)));
    if (used === 0) this.ctx.storage.kv.delete(key);
    else this.ctx.storage.kv.put(key, used);
    return used;
  }

  /** The units the company has used in a month. */
  async companyUnitsUsed(orgId: string, month: string): Promise<number> {
    this.#mustBeCompany(orgId);
    mustBeAMonth(month);
    return this.ctx.storage.kv.get<number>(`${UNITS}${month}`) ?? 0;
  }

  // -------------------------------------------------------------------------
  // Cleaning up
  // -------------------------------------------------------------------------

  /**
   * Makes sure the object is woken by the moment the first thing in storage
   * stops being needed. When storage holds nothing, it is deleted altogether
   * instead, so that an object nobody uses leaves nothing behind.
   *
   * An object has one alarm. It is moved only when it must ring EARLIER:
   * setting it is a row written, and an alarm that rings early does no harm,
   * because alarm() looks again and sets the next one.
   */
  async #wakeMeWhenSomethingCanGo(): Promise<void> {
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    const writes = this.ctx.storage.kv.get<number[]>("writes") ?? [];
    const lastOrder = this.ctx.storage.kv.get<LastOrder>("lastOrder");
    const newestWrite = writes[writes.length - 1];

    const times = [
      draft ? draft.updatedAt + DRAFT_KEPT_MS : null,
      newestWrite === undefined ? null : newestWrite + MINUTE_MS,
      lastOrder ? lastOrder.at + DRAFT_KEPT_MS : null,
      // A used confirmation is remembered until it would have expired anyway.
      ...[...this.ctx.storage.kv.list<number>({ prefix: CONFIRMED })].map(([, until]) => until),
    ].filter((time) => time !== null);

    if (times.length === 0) {
      await this.ctx.storage.deleteAll();
      return;
    }
    const wanted = Math.min(...times);
    const set = await this.ctx.storage.getAlarm();
    if (set === null || wanted < set) await this.ctx.storage.setAlarm(wanted);
  }

  /**
   * Called by Cloudflare at the time this object asked for. It drops what is
   * no longer needed, and then asks again or deletes everything.
   *
   * An alarm can run twice in rare cases. Running this twice changes nothing
   * more: it only looks at what is old enough to go.
   */
  async alarm(): Promise<void> {
    const now = Date.now();

    const draft = this.ctx.storage.kv.get<Draft>("draft");
    if (draft && draft.updatedAt + DRAFT_KEPT_MS <= now) {
      this.ctx.storage.kv.delete("draft");
      // The object's own name is the company's key, then ":user:", then the person. The log gets
      // the company first, as every log line does, and nothing of what was on the draft.
      const [tenant, user] = (this.ctx.id.name ?? "").split(":user:");
      console.log(JSON.stringify({ event: "draft_expired", tenant, user, lines: draft.lines.length, state: draft.state }));
    }

    // Each put and each delete is a row written, so a list that has not changed is left alone.
    const before = this.ctx.storage.kv.get<number[]>("writes") ?? [];
    const writes = before.filter((at) => at > now - MINUTE_MS);
    if (writes.length === 0 && before.length > 0) this.ctx.storage.kv.delete("writes");
    else if (writes.length !== before.length) this.ctx.storage.kv.put("writes", writes);

    const lastOrder = this.ctx.storage.kv.get<LastOrder>("lastOrder");
    if (lastOrder && lastOrder.at + DRAFT_KEPT_MS <= now) this.ctx.storage.kv.delete("lastOrder");

    // Used confirmations that would have expired by now.
    for (const [key, until] of [...this.ctx.storage.kv.list<number>({ prefix: CONFIRMED })]) if (until <= now) this.ctx.storage.kv.delete(key);

    await this.#wakeMeWhenSomethingCanGo();
  }
}
