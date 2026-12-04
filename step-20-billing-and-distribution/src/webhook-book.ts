// A person's webhook subscriptions (step 15), as their UserState Durable
// Object keeps them, and the company's list of who subscribes, as the
// company's own object keeps it. UserState's methods call these functions
// with their own storage: the object makes sure it is the right one (see
// user-state.ts), and these functions keep the book.
//
// WHAT A SUBSCRIPTION IS. "POST every order.created over Rs 100,000 to this
// https address, signed with this secret, until this time." It is keyed by
// what it listens for and where it delivers (the event's name, its arguments
// and the address). The person is the object itself. So the same person
// asking again with the same three refreshes it, and anything else is
// another subscription. That is the extension's subscription key: (principal,
// url, name, arguments).
//
// WHAT IT REMEMBERS of its deliveries:
//
//   queuedThrough  the newest position of the company's event log that was
//                  handed to the queue for it
//   pending        the positions handed to the queue and not delivered or
//                  given up yet, each with when, and whether a POST of it is
//                  under way right now
//
// From these comes the WATERMARK: the newest position such that every event
// up to it was delivered or given up. That is the cursor a chat app may keep:
// starting again from it never skips an event.
//
// A REPEATED QUEUE MESSAGE. Queues deliver a message at least once, and now
// and then twice, and two hand-outs can plan the same event. A position is
// noted as pending once only, and only a newly noted one goes on the queue. A
// delivery of a position that is no longer pending was done already: it is
// dropped. One that is being POSTed right now is put back for later. And the
// webhook-id of an event on a subscription is always the same (see
// webhookIdOf in event-queue.ts). So an endpoint gets each event once from a
// subscription, unless a POST went through but its answer was lost: then it
// gets the same message again, with the same webhook-id, which tells it that
// it is a copy.
//
// AN ENDED SUBSCRIPTION (the person was removed from the company) is kept for
// a day as "ending": what is needed to tell its address so, once. Its secret
// stays here, and never travels on a queue.
//
// A LOG THAT WAS REPLACED. The company was moved to another database, whose
// log is newer or older: the subscription is ahead of it. It starts again from
// the log's head, and its address is sent a "gap" message with a cursor from
// there, as the extension asks.

import type { EventArguments, EventName } from "./events";
import type { EndpointProblem } from "./webhooks";

/** The most webhook subscriptions one person may have in one company. */
export const MOST_WEBHOOKS = 10;
/** How long a subscription lasts unless the chat app asks: an hour. */
export const DEFAULT_TTL_MS = 60 * 60 * 1000;
/** The shortest and longest a subscription lasts between refreshes. */
export const SHORTEST_TTL_MS = 5 * 60 * 1000;
export const LONGEST_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a verified address stays verified for one person. */
export const VERIFIED_FOR_MS = 24 * 60 * 60 * 1000;
/** How long the old secret still signs, beside the new one, after the chat app replaces it. */
export const OLD_SECRET_FOR_MS = 10 * 60 * 1000;
/** How long one POST may hold a position before another try may take it. */
export const SENDING_LEASE_MS = 60 * 1000;
/** A position pending this long was lost on the way (its queue message is gone): it no longer holds the watermark back. */
export const PENDING_GIVE_UP_MS = 60 * 60 * 1000;
/** How long an ended subscription waits for its "terminated" message to go out. */
export const ENDING_KEPT_MS = 24 * 60 * 60 * 1000;
/** The most challenges the company's people may have sent to one host in an hour. */
export const CHALLENGES_A_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

export type Pending = { position: number; since: number; sendingUntil: number | null };

export type WebhookSubscription = {
  /** The extension's routing handle, the same for the same subscription key: "sub_" and 16 hex digits. */
  id: string;
  url: string;
  name: EventName;
  args: EventArguments;
  secret: string;
  /** The secret it replaced, still signing beside it until oldSecretUntil. */
  oldSecret: string | null;
  oldSecretUntil: number | null;
  refreshBefore: number;
  createdAt: number;
  queuedThrough: number;
  pending: Pending[];
  lastDeliveryAt: number | null;
  lastError: EndpointProblem | null;
  failedSince: number | null;
};

/** What an ended subscription keeps until its address has been told. */
export type Ending = { url: string; id: string; secrets: string[]; until: number };

/** What the extension calls deliveryStatus. This server never suspends delivery, so it is always active. */
export type DeliveryStatus = { active: true; lastDeliveryAt: string | null; lastError: EndpointProblem | null; failedSince?: string };

const HOOK = "hook:";
const VERIFIED = "verified:";
const ENDING = "ending:";
const SUBSCRIBERS = "subscribers:";
const CHALLENGES = "challenges";

type Store = SyncKvStorage;

/** The grant for a requested lifetime: absent means an hour, null (no expiry) and anything longer mean a day, and anything shorter 5 minutes. */
export function grantedTtl(ttlMs: number | null | undefined): number {
  if (ttlMs === undefined) return DEFAULT_TTL_MS;
  if (ttlMs === null) return LONGEST_TTL_MS;
  return Math.min(LONGEST_TTL_MS, Math.max(SHORTEST_TTL_MS, ttlMs));
}

/** The secrets that sign a delivery now: the current one, and the one it replaced while that still signs. */
const secretsOf = (sub: WebhookSubscription, now: number) =>
  sub.oldSecret !== null && sub.oldSecretUntil !== null && sub.oldSecretUntil > now ? [sub.secret, sub.oldSecret] : [sub.secret];

/** The subscriptions, live or not, with their keys. */
function all(store: Store): [string, WebhookSubscription][] {
  return [...store.list<WebhookSubscription>({ prefix: HOOK })].map(([key, sub]) => [key.slice(HOOK.length), sub]);
}

/** Drops subscriptions whose time is up, and returns the live ones with their keys. */
export function liveSubscriptions(store: Store, now: number): [string, WebhookSubscription][] {
  const live: [string, WebhookSubscription][] = [];
  for (const [key, sub] of all(store)) {
    if (sub.refreshBefore <= now) store.delete(HOOK + key);
    else live.push([key, sub]);
  }
  return live;
}

/** The watermark: every event up to this position was delivered or given up. */
export function watermarkOf(sub: WebhookSubscription, now: number): number {
  const held = sub.pending.filter((p) => p.since > now - PENDING_GIVE_UP_MS).map((p) => p.position);
  return held.length > 0 ? Math.min(...held) - 1 : sub.queuedThrough;
}

export function deliveryStatusOf(sub: WebhookSubscription): DeliveryStatus {
  return {
    active: true,
    lastDeliveryAt: sub.lastDeliveryAt === null ? null : new Date(sub.lastDeliveryAt).toISOString(),
    lastError: sub.lastError,
    ...(sub.failedSince === null ? {} : { failedSince: new Date(sub.failedSince).toISOString() }),
  };
}

/** Whether a subscribe with this key could be taken: it refreshes one, or there is room for one more. Asked before any challenge goes out. */
export function canSubscribe(store: Store, key: string, now: number): boolean {
  const live = liveSubscriptions(store, now);
  return live.some(([existing]) => existing === key) || live.length < MOST_WEBHOOKS;
}

export type SubscribeRequest = {
  key: string;
  id: string;
  url: string;
  name: EventName;
  args: EventArguments;
  secret: string;
  ttlMs: number;
  /** For a new subscription: the position after which its deliveries start. */
  startAfter: number;
};

export type SubscribeAnswer =
  | { refused: "too-many" }
  | { fresh: true; refreshBefore: number; watermark: number }
  | { fresh: false; refreshBefore: number; watermark: number; deliveryStatus: DeliveryStatus; queuedThrough: number };

/**
 * Makes a subscription, or refreshes it: a new lifetime, and the secret
 * replaced (the old one keeps signing for ten minutes). A subscription whose
 * time was up is made afresh, from the chat app's cursor.
 */
export function subscribe(store: Store, request: SubscribeRequest, now: number): SubscribeAnswer {
  const live = liveSubscriptions(store, now);
  const existing = live.find(([key]) => key === request.key)?.[1];
  const refreshBefore = now + request.ttlMs;
  if (existing) {
    const replaced = existing.secret !== request.secret;
    const oldStillSigns = existing.oldSecretUntil !== null && existing.oldSecretUntil > now;
    const sub: WebhookSubscription = {
      ...existing,
      secret: request.secret,
      oldSecret: replaced ? existing.secret : oldStillSigns ? existing.oldSecret : null,
      oldSecretUntil: replaced ? now + OLD_SECRET_FOR_MS : oldStillSigns ? existing.oldSecretUntil : null,
      refreshBefore,
    };
    store.put(HOOK + request.key, sub);
    return { fresh: false, refreshBefore, watermark: watermarkOf(sub, now), deliveryStatus: deliveryStatusOf(sub), queuedThrough: sub.queuedThrough };
  }
  if (live.length >= MOST_WEBHOOKS) return { refused: "too-many" };
  const sub: WebhookSubscription = {
    id: request.id,
    url: request.url,
    name: request.name,
    args: request.args,
    secret: request.secret,
    oldSecret: null,
    oldSecretUntil: null,
    refreshBefore,
    createdAt: now,
    queuedThrough: request.startAfter,
    pending: [],
    lastDeliveryAt: null,
    lastError: null,
    failedSince: null,
  };
  store.put(HOOK + request.key, sub);
  return { fresh: true, refreshBefore, watermark: request.startAfter };
}

/** Removes one subscription. Says whether there was one, and which event names the person still subscribes to. */
export function unsubscribe(store: Store, key: string, now: number): { removed: boolean; namesLeft: EventName[] } {
  const sub = store.get<WebhookSubscription>(HOOK + key) ?? null;
  if (sub) store.delete(HOOK + key);
  return { removed: sub !== null && sub.refreshBefore > now, namesLeft: namesOf(store, now) };
}

/** The event names the person still has live subscriptions for. */
export function namesOf(store: Store, now: number): EventName[] {
  return [...new Set(liveSubscriptions(store, now).map(([, sub]) => sub.name))];
}

/**
 * Ends every subscription: the person is no longer a member of the company.
 * Each one is kept for a day as "ending", for its "terminated" message, and
 * its key is returned. Verified addresses are forgotten.
 */
export function endAll(store: Store, now: number): { keys: string[]; names: EventName[] } {
  const keys: string[] = [];
  const names = new Set<EventName>();
  for (const [key, sub] of all(store)) {
    store.delete(HOOK + key);
    if (sub.refreshBefore <= now) continue;
    store.put(ENDING + key, { url: sub.url, id: sub.id, secrets: secretsOf(sub, now), until: now + ENDING_KEPT_MS } satisfies Ending);
    keys.push(key);
    names.add(sub.name);
  }
  for (const [key] of [...store.list({ prefix: VERIFIED })]) store.delete(key);
  return { keys, names: [...names] };
}

/** Takes an ended subscription's address and secrets, once: its "terminated" message is about to go out. */
export function takeEnding(store: Store, key: string, now: number): Omit<Ending, "until"> | null {
  const ending = store.get<Ending>(ENDING + key);
  if (!ending) return null;
  store.delete(ENDING + key);
  if (ending.until <= now) return null;
  return { url: ending.url, id: ending.id, secrets: ending.secrets };
}

export type QueuedNote = {
  key: string;
  /** Every event up to here was looked at for the subscription. */
  through: number;
  /** The positions of those it wants, which go on the queue. */
  positions: number[];
  /** The log's head is behind the subscription (its company moved to another database): start again from it. */
  reset?: boolean;
};

/**
 * Notes, for several of the person's subscriptions at once, that events were
 * looked at and which of them go on the queue. Returns, for each, the
 * positions that are newly pending: only those go on the queue, so that two
 * hand-outs of the same events send each one once. And whether it was reset
 * to the log's head now: only then does its "gap" message go out.
 */
export function queued(store: Store, notes: QueuedNote[], now: number): { key: string; added: number[]; reset: boolean }[] {
  return notes.map((note) => {
    const sub = store.get<WebhookSubscription>(HOOK + note.key);
    if (!sub || sub.refreshBefore <= now) return { key: note.key, added: [], reset: false };
    if (note.reset) {
      // Two hand-outs may both find it ahead of the log: the first resets it, and the second finds nothing to do.
      if (note.through >= sub.queuedThrough) return { key: note.key, added: [], reset: false };
      store.put(HOOK + note.key, { ...sub, queuedThrough: note.through, pending: [] });
      return { key: note.key, added: [], reset: true };
    }
    const known = new Set(sub.pending.map((p) => p.position));
    const added = note.positions.filter((position) => position > sub.queuedThrough && !known.has(position));
    const pending = [...sub.pending, ...added.map((position) => ({ position, since: now, sendingUntil: null }))];
    // Lost ones (see PENDING_GIVE_UP_MS) are let go here, so that the list cannot grow without end.
    store.put(HOOK + note.key, { ...sub, queuedThrough: Math.max(sub.queuedThrough, note.through), pending: pending.filter((p) => p.since > now - PENDING_GIVE_UP_MS) });
    return { key: note.key, added, reset: false };
  });
}

/** Where a live subscription delivers, and with which secrets: for a message that is not an event, such as "gap". */
export function targetOf(store: Store, key: string, now: number): { url: string; id: string; name: EventName; args: EventArguments; secrets: string[] } | null {
  const sub = store.get<WebhookSubscription>(HOOK + key);
  if (!sub || sub.refreshBefore <= now) return null;
  return { url: sub.url, id: sub.id, name: sub.name, args: sub.args, secrets: secretsOf(sub, now) };
}

/** Takes back notes of positions that went to no queue after all: sending them failed. */
export function unqueued(store: Store, notes: { key: string; positions: number[]; throughBefore: number }[]): void {
  for (const note of notes) {
    const sub = store.get<WebhookSubscription>(HOOK + note.key);
    if (!sub) continue;
    const back = new Set(note.positions);
    store.put(HOOK + note.key, { ...sub, queuedThrough: Math.min(sub.queuedThrough, note.throughBefore), pending: sub.pending.filter((p) => !back.has(p.position)) });
  }
}

export type DeliveryStart =
  | { state: "gone" }
  | { state: "done" }
  | { state: "busy" }
  | { state: "send"; url: string; id: string; name: EventName; args: EventArguments; secrets: string[]; cursorPosition: number };

/**
 * Starts one POST of one event to one subscription: what to send it with, or
 * why not. The cursor that goes with the event is the newest position that
 * is safe to keep once the endpoint has this event: this one, unless an
 * earlier one is still on its way.
 */
export function beginDelivery(store: Store, key: string, position: number, now: number): DeliveryStart {
  const sub = store.get<WebhookSubscription>(HOOK + key);
  if (!sub || sub.refreshBefore <= now) return { state: "gone" };
  const entry = sub.pending.find((p) => p.position === position);
  if (!entry) return { state: "done" };
  if (entry.sendingUntil !== null && entry.sendingUntil > now) return { state: "busy" };
  const earlier = sub.pending.filter((p) => p.position < position && p.since > now - PENDING_GIVE_UP_MS).map((p) => p.position);
  store.put(HOOK + key, { ...sub, pending: sub.pending.map((p) => (p.position === position ? { ...p, sendingUntil: now + SENDING_LEASE_MS } : p)) });
  return { state: "send", url: sub.url, id: sub.id, name: sub.name, args: sub.args, secrets: secretsOf(sub, now), cursorPosition: earlier.length > 0 ? Math.min(...earlier) - 1 : position };
}

export type DeliveryEnd = { outcome: "delivered" } | { outcome: "failed"; problem: EndpointProblem } | { outcome: "given-up"; problem: EndpointProblem | null };

/** Records how one POST went. A delivered or given-up position is no longer pending; a failed one waits for its next try. */
export function endDelivery(store: Store, key: string, position: number, end: DeliveryEnd, now: number): void {
  const sub = store.get<WebhookSubscription>(HOOK + key);
  if (!sub) return;
  const pending =
    end.outcome === "failed" ? sub.pending.map((p) => (p.position === position ? { ...p, sendingUntil: null } : p)) : sub.pending.filter((p) => p.position !== position);
  const failed = end.outcome !== "delivered" && end.problem !== null;
  store.put(HOOK + key, {
    ...sub,
    pending,
    lastDeliveryAt: end.outcome === "delivered" ? now : sub.lastDeliveryAt,
    lastError: end.outcome === "delivered" ? null : (end.problem ?? sub.lastError),
    failedSince: end.outcome === "delivered" ? null : failed ? (sub.failedSince ?? now) : sub.failedSince,
  });
}

/** Whether a person showed, at this address, that it wants deliveries, and still counts as having done so. */
export function isVerified(store: Store, urlKey: string, now: number): boolean {
  return (store.get<number>(VERIFIED + urlKey) ?? 0) > now;
}

export function markVerified(store: Store, urlKey: string, now: number): void {
  store.put(VERIFIED + urlKey, now + VERIFIED_FOR_MS);
}

/** When the next thing in the book stops being needed: a subscription, a verification or an ending. Null when the book is empty. */
export function nextExpiry(store: Store): number | null {
  const times = [
    ...all(store).map(([, sub]) => sub.refreshBefore),
    ...[...store.list<number>({ prefix: VERIFIED })].map(([, until]) => until),
    ...[...store.list<Ending>({ prefix: ENDING })].map(([, ending]) => ending.until),
  ];
  return times.length > 0 ? Math.min(...times) : null;
}

/** Drops verifications and endings that ran out. Subscriptions are dropped by liveSubscriptions. */
export function dropOld(store: Store, now: number): void {
  for (const [key, until] of [...store.list<number>({ prefix: VERIFIED })]) if (until <= now) store.delete(key);
  for (const [key, ending] of [...store.list<Ending>({ prefix: ENDING })]) if (ending.until <= now) store.delete(key);
}

// ---------------------------------------------------------------------------
// The company's own object: who subscribes, and the challenges sent
// ---------------------------------------------------------------------------

/** A person on the company's list for an event, until their last subscription to it would run out. */
type Subscriber = { userId: string; until: number };

/** The list for an event, without the people whose time is up. */
const listOf = (store: Store, name: EventName, now: number) => (store.get<Subscriber[]>(SUBSCRIBERS + name) ?? []).filter((entry) => entry.until > now);

/** The people of the company who have a webhook subscription for an event. */
export function subscribersOf(store: Store, name: EventName, now: number): string[] {
  return listOf(store, name, now).map((entry) => entry.userId);
}

/**
 * Puts a person on the company's list for an event until `until`, the time
 * their subscription runs out, or later if another of theirs runs longer.
 * Done after every subscribe AND every refresh: a list that lost them, for
 * whatever reason, has them again at the next refresh. A hand-out never
 * takes anybody off: an entry simply runs out with its subscription, so a
 * hand-out that read an old list can never undo a subscribe made meanwhile.
 */
export function noteSubscriber(store: Store, name: EventName, userId: string, until: number, now: number): void {
  const stored = store.get<Subscriber[]>(SUBSCRIBERS + name) ?? [];
  const list = listOf(store, name, now);
  const theirs = list.find((entry) => entry.userId === userId);
  // On it already, for as long, and nobody ran out: nothing is written (each write is a row of the day's allowance).
  if (theirs && theirs.until >= until && list.length === stored.length) return;
  store.put(SUBSCRIBERS + name, [...list.filter((entry) => entry.userId !== userId), { userId, until: Math.max(until, theirs?.until ?? 0) }]);
}

/** Takes a person off the company's lists for some events: they unsubscribed from their last one, or were removed. */
export function forgetSubscriber(store: Store, names: EventName[], userId: string, now: number): void {
  for (const name of names) {
    const stored = store.get<Subscriber[]>(SUBSCRIBERS + name) ?? [];
    const kept = listOf(store, name, now).filter((entry) => entry.userId !== userId);
    if (kept.length === stored.length) continue;
    if (kept.length > 0) store.put(SUBSCRIBERS + name, kept);
    else store.delete(SUBSCRIBERS + name);
  }
}

/**
 * Counts one challenge to a host, unless the company's people sent
 * CHALLENGES_A_HOUR there in the last hour: so that nobody can use this server
 * to flood an address with challenges.
 */
export function challengeAllowed(store: Store, host: string, now: number): boolean {
  // One record for every host, with only the last hour in it: hosts nobody uses any more fall out of it.
  const all = store.get<Record<string, number[]>>(CHALLENGES) ?? {};
  const recent = Object.fromEntries(
    Object.entries(all)
      .map(([name, times]) => [name, times.filter((at) => at > now - HOUR_MS)] as const)
      .filter(([, times]) => times.length > 0),
  );
  const forHost = recent[host] ?? [];
  if (forHost.length >= CHALLENGES_A_HOUR) return false;
  store.put(CHALLENGES, { ...recent, [host]: [...forHost, now] });
  return true;
}
