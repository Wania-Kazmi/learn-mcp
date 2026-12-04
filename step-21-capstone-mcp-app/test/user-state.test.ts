// The UserState Durable Object itself: one person's own store in one company.
//
// These tests call the object the way the server does, through a stub that
// is found by name. They do not go through /mcp: the tools that use the
// object are tested in po-draft.test.ts and write-limit.test.ts.
//
// TIME. A count lasts a minute, a try two minutes and a draft a day. A test
// cannot wait that long, so it makes what is in storage older instead, and
// then runs the object's alarm by hand. The object's own code is what runs.

import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { tenantObjectName } from "../src/tenant";
import {
  type Caller,
  DRAFT_KEPT_MS,
  type Draft,
  type LastOrder,
  MINUTE_MS,
  MOST_DRAFT_LINES,
  TRY_GIVEN_UP_MS,
  type UserState,
  WRITES_A_MINUTE,
  secondsUnderWay,
} from "../src/user-state";

let count = 0;
/** A person nobody else in these tests is, in a company of their own. The ids have the shape of real ones. */
function somebody(): Caller {
  count += 1;
  const id = String(count).padStart(4, "0");
  return { orgId: `orgUserStateTest${id}aaaaaaaaaaaa`, userId: `userUserStateTest${id}aaaaaaaaaaa` };
}
const stateOf = (caller: Caller) => env.USER_STATE.getByName(tenantObjectName(caller));

/** Makes everything in an object's storage older by this much, as if that much time had passed. */
async function age(caller: Caller, ms: number): Promise<void> {
  await runInDurableObject(stateOf(caller), async (_instance: UserState, state) => {
    const writes = state.storage.kv.get<number[]>("writes");
    if (writes) state.storage.kv.put("writes", writes.map((at) => at - ms));
    const draft = state.storage.kv.get<Draft>("draft");
    if (draft) state.storage.kv.put("draft", { ...draft, updatedAt: draft.updatedAt - ms, attempt: draft.attempt ? { ...draft.attempt, startedAt: draft.attempt.startedAt - ms } : null });
    const lastOrder = state.storage.kv.get<LastOrder>("lastOrder");
    if (lastOrder) state.storage.kv.put("lastOrder", { ...lastOrder, at: lastOrder.at - ms });
  });
}
/** Makes it as if the try that is under way had started this long ago, and nothing else. */
const ageTheTry = (caller: Caller, ms: number) =>
  runInDurableObject(stateOf(caller), (_instance: UserState, state) => {
    const draft = state.storage.kv.get<Draft>("draft");
    if (draft?.attempt) state.storage.kv.put("draft", { ...draft, attempt: { ...draft.attempt, startedAt: draft.attempt.startedAt - ms } });
  });
/** What an object holds, and when it has asked to be woken. */
const stored = (caller: Caller) =>
  runInDurableObject(stateOf(caller), async (_instance: UserState, state) => ({
    keys: [...state.storage.kv.list()].map(([key]) => key).sort(),
    alarm: await state.storage.getAlarm(),
  }));
/** The draft exactly as the object holds it. */
const draftIn = (caller: Caller) => runInDurableObject(stateOf(caller), (_instance: UserState, state) => state.storage.kv.get<Draft>("draft") ?? null);

/** The supplier a draft is for, and a product on it, as the tools put them there: read from the company's own records. */
const RAVI = { name: "Ravi Rice Mills" };
const line = (sku: string, quantity: number, name = `Product ${sku}`, unit = "bag") => ({ sku, name, unit, quantity });
const RICE = line("RICE-BAS-5", 6, "Basmati Rice 5kg");

/**
 * The message of what a call to the object threw, or a note that it threw nothing.
 *
 * A stub's answer is a promise of a special kind: looking at one of its
 * properties starts another call to the object. So it is awaited plainly
 * here, and never handed to expect(...).rejects, which looks at it more
 * closely and leaves such calls behind, unanswered.
 */
async function refusal(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "it was not refused";
}
const DAY = "2026-11-30";

// ---------------------------------------------------------------------------
// Whose object it is
// ---------------------------------------------------------------------------

describe("whose object it is", () => {
  it("has a name made of the company and the person, in that order", () => {
    expect(tenantObjectName({ orgId: "orgAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", userId: "userBBBBBBBBBBBBBBBBBBBBBBBBBBBB" })).toBe(
      "org:orgAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:user:userBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    );
  });

  it("gives the same person two different objects in two companies", async () => {
    const here = somebody();
    const there = { orgId: somebody().orgId, userId: here.userId };

    await stateOf(here).putOnDraft(here, { supplier: RAVI, lines: [line("RICE-BAS-5", 3)] });
    for (let call = 0; call < WRITES_A_MINUTE; call += 1) await stateOf(here).countWrite(here);

    // The same person, in the other company: no draft, and a count that starts at nothing.
    expect(await stateOf(there).view(there)).toEqual({ draft: null, lastOrder: null });
    expect(await stateOf(there).countWrite(there)).toEqual({ allowed: true, left: WRITES_A_MINUTE - 1 });
    // And where they came from, both are as they were left.
    expect((await stateOf(here).view(here)).draft?.lines).toEqual([line("RICE-BAS-5", 3)]);
    expect((await stateOf(here).countWrite(here)).allowed).toBe(false);
  });

  it("gives two people in one company two different objects", async () => {
    const one = somebody();
    const other = { orgId: one.orgId, userId: somebody().userId };

    await stateOf(one).putOnDraft(one, { supplier: RAVI, lines: [line("SUGAR-5", 1)] });
    expect((await stateOf(other).view(other)).draft).toBeNull();
  });

  it("refuses every call that is made for somebody it does not belong to", async () => {
    const owner = somebody();
    const stranger = somebody();
    const sameCompany = { orgId: owner.orgId, userId: stranger.userId };
    const samePerson = { orgId: stranger.orgId, userId: owner.userId };
    await stateOf(owner).putOnDraft(owner, { supplier: RAVI, lines: [line("SUGAR-5", 2)] });
    const state = stateOf(owner);
    const key = (await draftIn(owner))?.key ?? "";

    for (const caller of [stranger, sameCompany, samePerson]) {
      const calls = [
        () => state.view(caller),
        () => state.countWrite(caller),
        () => state.putOnDraft(caller, { supplier: RAVI, lines: [line("SUGAR-5", 99)] }),
        () => state.takeOffDraft(caller, null),
        () => state.beginSubmit(caller, DAY),
        () => state.endSubmit(caller, key, "any-try", { nothingSaved: true }),
        () => state.settle(caller, key, null),
      ];
      for (const call of calls) expect(await refusal(call)).toMatch(/does not belong/);
    }
    // Nothing of it was touched.
    expect((await state.view(owner)).draft).toMatchObject({ state: "open", lines: [line("SUGAR-5", 2)] });
  });
});

// ---------------------------------------------------------------------------
// The count of calls that change something
// ---------------------------------------------------------------------------

describe("the count of calls that change something", () => {
  it("lets twenty through in a minute, counts them down, and turns the next one away", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    expect(WRITES_A_MINUTE).toBe(20);

    for (let call = 1; call <= WRITES_A_MINUTE; call += 1) {
      expect(await state.countWrite(caller), `call ${call}`).toEqual({ allowed: true, left: WRITES_A_MINUTE - call });
    }
    const refused = await state.countWrite(caller);
    expect(refused.allowed).toBe(false);
    // It says when: once the oldest of the twenty is a minute old.
    if (refused.allowed) throw new Error("the twenty-first call must be turned away");
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(58);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("does not count a call it turned away, so the wait does not grow by asking again", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    for (let call = 0; call < WRITES_A_MINUTE; call += 1) await state.countWrite(caller);
    // The twenty are 45 seconds old. Fifteen seconds are left, however often the door is knocked on.
    await age(caller, 45_000);

    for (let knock = 0; knock < 30; knock += 1) {
      const refused = await state.countWrite(caller);
      if (refused.allowed) throw new Error("it must still be turned away");
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(13);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(15);
    }
    // A minute after the twenty, they no longer count.
    await age(caller, 16_000);
    expect(await state.countWrite(caller)).toEqual({ allowed: true, left: WRITES_A_MINUTE - 1 });
  });

  it("frees one place at a time, and names the wait until the OLDEST counted call is a minute old", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    // Ten calls, then half a minute, then ten more.
    for (let call = 0; call < 10; call += 1) await state.countWrite(caller);
    await age(caller, 30_000);
    for (let call = 0; call < 10; call += 1) await state.countWrite(caller);

    // The first ten are 30 seconds old: a place is free in 30 seconds, not in 60 when the newest turns a minute old.
    const refused = await state.countWrite(caller);
    if (refused.allowed) throw new Error("the twenty-first call must be turned away");
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(29);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(30);

    // Half a minute later the first ten are over a minute old. The second ten still count.
    await age(caller, 31_000);
    expect(await state.countWrite(caller)).toEqual({ allowed: true, left: 9 });
  });

  it("counts calls that arrive together one after the other: exactly twenty of thirty get through", async () => {
    const caller = somebody();
    const state = stateOf(caller);

    const answers = await Promise.all(Array.from({ length: 30 }, () => state.countWrite(caller)));
    expect(answers.filter((answer) => answer.allowed)).toHaveLength(WRITES_A_MINUTE);
    expect(answers.filter((answer) => !answer.allowed)).toHaveLength(10);
    // No two of them were given the same place.
    expect(answers.flatMap((answer) => (answer.allowed ? [answer.left] : [])).sort((a, b) => a - b)).toEqual(Array.from({ length: WRITES_A_MINUTE }, (_, left) => left));
  });
});

// ---------------------------------------------------------------------------
// The draft
// ---------------------------------------------------------------------------

describe("the draft purchase order", () => {
  it("starts with its supplier and the first products, with a key of its own", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    expect(await state.view(caller)).toEqual({ draft: null, lastOrder: null });

    // A draft starts with its supplier: products or a note alone have no draft to go on.
    expect(await state.putOnDraft(caller, { lines: [RICE] })).toEqual({ changed: false, why: "nothing-there", draft: null });
    expect(await state.putOnDraft(caller, { note: "A note with no draft to be on" })).toEqual({ changed: false, why: "nothing-there", draft: null });

    const answer = await state.putOnDraft(caller, { supplier: RAVI, lines: [RICE] });
    expect(answer).toMatchObject({ changed: true, draft: { supplier: RAVI, lines: [RICE], state: "open", attempt: null, orderedOn: null } });
    expect(answer.draft?.key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Another person's draft has another key.
    const other = somebody();
    expect((await stateOf(other).putOnDraft(other, { supplier: RAVI })).draft?.key).not.toBe(answer.draft?.key);
  });

  it("takes several products in one change, and gives a product that is on it already the new quantity", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    const first = await state.putOnDraft(caller, { supplier: RAVI, lines: [line("RICE-BAS-5", 5), line("SUGAR-5", 2)] });
    // The same lines again change nothing. A new quantity replaces the old one: 5 and then 8 is 8, not 13.
    await state.putOnDraft(caller, { lines: [line("RICE-BAS-5", 5)] });
    const after = await state.putOnDraft(caller, { supplier: RAVI, lines: [line("RICE-BAS-5", 8), line("FLOUR-10", 1)] });

    expect(after.draft?.lines).toEqual([line("RICE-BAS-5", 8), line("SUGAR-5", 2), line("FLOUR-10", 1)]);
    expect(after.draft?.key).toBe(first.draft?.key);
    expect(after.draft?.supplier).toEqual(RAVI);
  });

  it("is for one supplier: another supplier's products are refused, and nothing is changed", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    await state.putOnDraft(caller, { supplier: RAVI, lines: [RICE] });

    const refused = await state.putOnDraft(caller, { supplier: { name: "Indus Oil Traders" }, lines: [line("OIL-5L", 2)], note: "A note that came with the wrong supplier" });
    expect(refused).toMatchObject({ changed: false, why: "other-supplier", draft: { supplier: RAVI, lines: [RICE] } });
    const { draft } = await state.view(caller);
    expect(draft?.lines).toEqual([RICE]);
    expect(draft?.note).toBeUndefined();

    // A note goes on the draft that is there, and a new note takes the place of the old one.
    expect((await state.putOnDraft(caller, { note: "For the new branch" })).draft?.note).toBe("For the new branch");
    expect((await state.putOnDraft(caller, { note: "For the old branch" })).draft).toMatchObject({ note: "For the old branch", lines: [RICE] });
  });

  it("holds as many products as one order may, and makes all of a change or none of it", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => line(`P-${from + index}`, from + index));
    await state.putOnDraft(caller, { supplier: RAVI, lines: many(1, 45) });

    // Six more would make 51. Nothing of that change is kept: not the five that would fit, and not the note that came with it.
    const refused = await state.putOnDraft(caller, { note: "A note that came with too much", lines: many(46, 51) });
    expect(refused).toMatchObject({ changed: false, why: "full" });
    const { draft } = await state.view(caller);
    expect(draft?.lines).toHaveLength(45);
    expect(draft?.note).toBeUndefined();

    // Five more make exactly fifty, and a product that is on it can still be given another quantity.
    expect((await state.putOnDraft(caller, { lines: [...many(46, 50), line("P-7", 70)] })).draft?.lines).toHaveLength(MOST_DRAFT_LINES);
    expect(MOST_DRAFT_LINES).toBe(50);
  });

  it("takes one product off by its code or its name, whatever the capitals, and is gone with its last product", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    expect(await state.takeOffDraft(caller, null)).toEqual({ changed: false, why: "nothing-there", draft: null });

    await state.putOnDraft(caller, { supplier: RAVI, lines: [line("RICE-BAS-5", 5, "Basmati Rice 5kg"), line("SUGAR-5", 1, "Sugar 5kg"), line("FLOUR-10", 2, "Wheat Flour 10kg")] });
    expect(await state.takeOffDraft(caller, "Black Tea 950g")).toMatchObject({ changed: false, why: "not-on-it" });
    expect((await state.view(caller)).draft?.lines).toHaveLength(3);

    // By its code, and by its name: the capitals do not matter for either.
    expect((await state.takeOffDraft(caller, "flour-10")).draft?.lines.map((one) => one.sku)).toEqual(["RICE-BAS-5", "SUGAR-5"]);
    expect((await state.takeOffDraft(caller, "sugar 5KG")).draft?.lines.map((one) => one.sku)).toEqual(["RICE-BAS-5"]);

    // The last product takes the draft with it, so the next draft may be for another supplier.
    expect(await state.takeOffDraft(caller, "RICE-BAS-5")).toEqual({ changed: true, draft: null });
    expect((await state.view(caller)).draft).toBeNull();
    expect((await state.putOnDraft(caller, { supplier: { name: "Indus Oil Traders" }, lines: [line("OIL-5L", 1)] })).changed).toBe(true);

    // With no product named, the whole draft goes.
    expect(await state.takeOffDraft(caller, null)).toEqual({ changed: true, draft: null });
    expect((await state.view(caller)).draft).toBeNull();
  });

  it("clears only the draft the person confirmed clearing: one changed since is left as it is", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    await state.putOnDraft(caller, { supplier: RAVI, lines: [line("RICE-BAS-5", 5)] });
    const seen = (await state.view(caller)).draft?.updatedAt;

    // Something goes on the draft after the person said yes to clearing it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await state.putOnDraft(caller, { lines: [line("SUGAR-5", 1)] });
    expect(await state.takeOffDraft(caller, null, seen)).toMatchObject({ changed: false, why: "changed-meanwhile" });
    expect((await state.view(caller)).draft?.lines).toHaveLength(2);

    // The draft as it is now can be cleared.
    const now = (await state.view(caller)).draft?.updatedAt;
    expect(await state.takeOffDraft(caller, null, now)).toEqual({ changed: true, draft: null });
  });

  it("is still there after the object was taken out of memory", async () => {
    const caller = somebody();
    await stateOf(caller).putOnDraft(caller, { supplier: RAVI, lines: [line("RICE-BAS-5", 4)] });
    for (let call = 0; call < 5; call += 1) await stateOf(caller).countWrite(caller);

    // What Cloudflare does to an object that nobody has called for a while.
    await evictDurableObject(stateOf(caller));

    expect((await stateOf(caller).view(caller)).draft).toMatchObject({ supplier: RAVI, lines: [line("RICE-BAS-5", 4)] });
    // The count was not forgotten either: this is the sixth call of the minute.
    expect(await stateOf(caller).countWrite(caller)).toEqual({ allowed: true, left: WRITES_A_MINUTE - 6 });
  });
});

// ---------------------------------------------------------------------------
// Recording the draft
// ---------------------------------------------------------------------------

describe("recording the draft", () => {
  async function ready(): Promise<{ caller: Caller; key: string }> {
    const caller = somebody();
    const answer = await stateOf(caller).putOnDraft(caller, { supplier: RAVI, lines: [RICE] });
    return { caller, key: answer.draft?.key ?? "" };
  }
  async function begin(caller: Caller, day = DAY) {
    const started = await stateOf(caller).beginSubmit(caller, day);
    if (!started.ready) throw new Error(`the try must be allowed to start, not ${started.why}`);
    return started;
  }

  it("needs a draft with a product on it", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    expect(await state.beginSubmit(caller, DAY)).toEqual({ ready: false, why: "no-draft", draft: null, lastOrder: null });
    // A draft that was started for a supplier, with nothing on it yet.
    await state.putOnDraft(caller, { supplier: RAVI });
    expect(await state.beginSubmit(caller, DAY)).toMatchObject({ ready: false, why: "no-lines" });
    // Being turned away left the draft open, with no try under way.
    expect(await draftIn(caller)).toMatchObject({ state: "open", attempt: null });
  });

  it("lets one try run at a time: a second one, while the first is under way, is told so and does nothing", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const first = await begin(caller);
    expect(first.draft).toMatchObject({ state: "submitting", key, orderedOn: DAY, supplier: RAVI, lines: [RICE] });

    const second = await state.beginSubmit(caller, "2026-12-01");
    expect(second).toMatchObject({ ready: false, why: "under-way", secondsAgo: 0 });
    // The draft is as the first try left it: the same try, the same day.
    const draft = await draftIn(caller);
    expect(draft?.attempt?.id).toBe(first.attempt);
    expect(draft?.orderedOn).toBe(DAY);
    expect(secondsUnderWay(draft as Draft)).toBe(0);
  });

  it("is not changed while it is being recorded", async () => {
    const { caller } = await ready();
    const state = stateOf(caller);
    await begin(caller);

    expect(await state.putOnDraft(caller, { lines: [line("SUGAR-5", 1)] })).toMatchObject({ changed: false, why: "being-submitted" });
    expect(await state.putOnDraft(caller, { supplier: { name: "Somebody Else" } })).toMatchObject({ changed: false, why: "being-submitted" });
    expect(await state.putOnDraft(caller, { note: "A late note" })).toMatchObject({ changed: false, why: "being-submitted" });
    expect(await state.takeOffDraft(caller, "RICE-BAS-5")).toMatchObject({ changed: false, why: "being-submitted" });
    expect(await state.takeOffDraft(caller, null)).toMatchObject({ changed: false, why: "being-submitted" });
    expect(await draftIn(caller)).toMatchObject({ state: "submitting", supplier: RAVI, lines: [RICE] });
  });

  it("is deleted once the order is recorded, and remembers the order's number for a day", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const { attempt } = await begin(caller);
    await state.endSubmit(caller, key, attempt, { recordedAs: "PO-1234" });

    const after = await state.view(caller);
    expect(after.draft).toBeNull();
    expect(after.lastOrder).toMatchObject({ orderNo: "PO-1234" });
    // A try to submit with no draft is told what happened to the last one.
    expect(await state.beginSubmit(caller, DAY)).toMatchObject({ ready: false, why: "no-draft", lastOrder: { orderNo: "PO-1234" } });
    // The next draft is a new one, with a key of its own.
    expect((await state.putOnDraft(caller, { supplier: RAVI })).draft?.key).not.toBe(key);
  });

  it("is open again, as it was, when the try saved nothing, and then takes the day of the next try", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const { attempt } = await begin(caller);
    await state.endSubmit(caller, key, attempt, { nothingSaved: true });

    expect(await draftIn(caller)).toMatchObject({ state: "open", attempt: null, key, supplier: RAVI, lines: [RICE] });
    expect((await state.putOnDraft(caller, { lines: [line("SUGAR-5", 1)] })).changed).toBe(true);
    expect(await state.beginSubmit(caller, "2026-12-01")).toMatchObject({ ready: true, draft: { orderedOn: "2026-12-01", key } });
  });

  it("waits, as it was sent, when the outcome is not known, and the next try sends exactly that", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const first = await begin(caller);
    await state.endSubmit(caller, key, first.attempt, { notKnown: true });

    // Still being recorded, as far as anybody knows, but no try is running.
    const waiting = await draftIn(caller);
    expect(waiting).toMatchObject({ state: "submitting", attempt: null, orderedOn: DAY });
    expect(secondsUnderWay(waiting as Draft)).toBeNull();
    expect(await state.putOnDraft(caller, { lines: [line("SUGAR-5", 1)] })).toMatchObject({ changed: false, why: "being-submitted" });

    // The next try may start at once, with a try of its own, and keeps the day and the key of the first.
    const next = await begin(caller, "2026-12-01");
    expect(next.attempt).not.toBe(first.attempt);
    expect(next.draft).toMatchObject({ orderedOn: DAY, key, lines: [RICE] });
  });

  it("gives a try up after two minutes, so that a try whose Worker stopped does not hold the draft for ever", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const lost = await begin(caller);
    expect(TRY_GIVEN_UP_MS).toBe(2 * 60 * 1000);

    await ageTheTry(caller, TRY_GIVEN_UP_MS - 5_000);
    expect(await state.beginSubmit(caller, DAY)).toMatchObject({ ready: false, why: "under-way", secondsAgo: 115 });

    await ageTheTry(caller, 10_000);
    const next = await begin(caller);
    expect(next.attempt).not.toBe(lost.attempt);
    expect(next.draft.key).toBe(key);

    // The late answer of the try that was given up on changes nothing: not "nothing saved", not "not known".
    await state.endSubmit(caller, key, lost.attempt, { nothingSaved: true });
    await state.endSubmit(caller, key, lost.attempt, { notKnown: true });
    expect(await draftIn(caller)).toMatchObject({ state: "submitting", attempt: { id: next.attempt } });
    // But if it says the order IS recorded, the draft is done, whichever try said so: an order with its key exists.
    await state.endSubmit(caller, key, lost.attempt, { recordedAs: "PO-2001" });
    expect(await state.view(caller)).toMatchObject({ draft: null, lastOrder: { orderNo: "PO-2001" } });
  });

  it("is only ended for its own key", async () => {
    const { caller, key } = await ready();
    const state = stateOf(caller);
    const { attempt } = await begin(caller);

    // A late answer about an earlier draft of this person must not end this one.
    const earlier = "11111111-2222-3333-4444-555555555555";
    await state.endSubmit(caller, earlier, attempt, { recordedAs: "PO-9999" });
    await state.endSubmit(caller, earlier, attempt, { nothingSaved: true });

    const after = await state.view(caller);
    expect(after.draft).toMatchObject({ state: "submitting", key, attempt: { id: attempt } });
    expect(after.lastOrder).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Settling a draft whose outcome was not known
// ---------------------------------------------------------------------------

describe("settling a draft whose outcome was not known", () => {
  async function waiting(): Promise<{ caller: Caller; key: string }> {
    const caller = somebody();
    const state = stateOf(caller);
    const key = (await state.putOnDraft(caller, { supplier: RAVI, lines: [RICE] })).draft?.key ?? "";
    const started = await state.beginSubmit(caller, DAY);
    if (!started.ready) throw new Error("the try must start");
    await state.endSubmit(caller, key, started.attempt, { notKnown: true });
    return { caller, key };
  }

  it("ends the draft when the database has its order, and names the order", async () => {
    const { caller, key } = await waiting();
    expect(await stateOf(caller).settle(caller, key, "PO-3001")).toEqual({ outcome: "recorded", orderNo: "PO-3001" });
    expect(await stateOf(caller).view(caller)).toMatchObject({ draft: null, lastOrder: { orderNo: "PO-3001" } });
  });

  it("opens the draft again, as it was, when the database has no order with its key", async () => {
    const { caller, key } = await waiting();
    const settled = await stateOf(caller).settle(caller, key, null);
    expect(settled).toMatchObject({ outcome: "open", draft: { state: "open", attempt: null, key, lines: [RICE] } });
    expect((await stateOf(caller).putOnDraft(caller, { lines: [line("SUGAR-5", 1)] })).changed).toBe(true);
  });

  it("does not settle while a try is under way: that try's own answer says how the draft ends", async () => {
    const { caller, key } = await waiting();
    // A new try starts after the database was asked, and before the answer reaches the object.
    const started = await stateOf(caller).beginSubmit(caller, DAY);
    if (!started.ready) throw new Error("the try must start");

    expect(await stateOf(caller).settle(caller, key, null)).toEqual({ outcome: "under-way", secondsAgo: 0 });
    expect(await draftIn(caller)).toMatchObject({ state: "submitting", attempt: { id: started.attempt } });
  });

  it("leaves alone what it was not asked about: no draft, another draft, or a draft that is open", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    expect(await state.settle(caller, "11111111-2222-3333-4444-555555555555", "PO-1")).toEqual({ outcome: "nothing-to-settle", draft: null });

    const key = (await state.putOnDraft(caller, { supplier: RAVI, lines: [RICE] })).draft?.key ?? "";
    expect(await state.settle(caller, key, "PO-1")).toMatchObject({ outcome: "nothing-to-settle", draft: { state: "open" } });
    expect(await state.settle(caller, "11111111-2222-3333-4444-555555555555", "PO-1")).toMatchObject({ outcome: "nothing-to-settle" });
    expect((await state.view(caller)).draft).toMatchObject({ state: "open", lines: [RICE] });
    expect((await state.view(caller)).lastOrder).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cleaning up
// ---------------------------------------------------------------------------

describe("cleaning up after itself", () => {
  it("asks to be woken a minute after a counted call, and a day after a change to the draft", async () => {
    const counted = somebody();
    const before = Date.now();
    await stateOf(counted).countWrite(counted);
    const afterCount = await stored(counted);
    expect(afterCount.keys).toEqual(["writes"]);
    expect(afterCount.alarm).toBeGreaterThanOrEqual(before + MINUTE_MS);
    expect(afterCount.alarm).toBeLessThanOrEqual(Date.now() + MINUTE_MS);

    const drafting = somebody();
    await stateOf(drafting).putOnDraft(drafting, { supplier: RAVI });
    const afterDraft = await stored(drafting);
    expect(afterDraft.keys).toEqual(["draft"]);
    expect(afterDraft.alarm).toBeGreaterThanOrEqual(before + DRAFT_KEPT_MS);
    expect(afterDraft.alarm).toBeLessThanOrEqual(Date.now() + DRAFT_KEPT_MS);
    expect(DRAFT_KEPT_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("moves its alarm only when it must ring earlier, because every alarm that is set is a row written", async () => {
    const caller = somebody();
    const state = stateOf(caller);
    await state.countWrite(caller);
    const first = (await stored(caller)).alarm;

    // More calls, and a draft: none of them needs an earlier alarm, so it is left where it is.
    await state.countWrite(caller);
    await state.putOnDraft(caller, { supplier: RAVI, lines: [RICE] });
    await state.countWrite(caller);
    expect((await stored(caller)).alarm).toBe(first);

    // An object with only a draft rings in a day. A counted call needs it to ring in a minute, so it is moved.
    const drafting = somebody();
    await stateOf(drafting).putOnDraft(drafting, { supplier: RAVI });
    const inADay = (await stored(drafting)).alarm ?? 0;
    await stateOf(drafting).countWrite(drafting);
    const moved = (await stored(drafting)).alarm ?? 0;
    expect(moved).toBeLessThan(inADay);
    expect(moved).toBeLessThanOrEqual(Date.now() + MINUTE_MS);
  });

  it("leaves nothing behind once the calls it counted are a minute old", async () => {
    const caller = somebody();
    for (let call = 0; call < 3; call += 1) await stateOf(caller).countWrite(caller);

    // Woken too early, it keeps what still counts and asks to be woken again.
    expect(await runDurableObjectAlarm(stateOf(caller))).toBe(true);
    expect((await stored(caller)).keys).toEqual(["writes"]);
    expect((await stored(caller)).alarm).not.toBeNull();

    await age(caller, MINUTE_MS + 1_000);
    expect(await runDurableObjectAlarm(stateOf(caller))).toBe(true);
    // Storage is empty and no alarm is set: of this object, nothing remains.
    expect(await stored(caller)).toEqual({ keys: [], alarm: null });
    expect(await runDurableObjectAlarm(stateOf(caller))).toBe(false);
  });

  it("deletes a draft that nobody has touched for a day, and says so in the log without what was on it", async () => {
    const caller = somebody();
    await stateOf(caller).putOnDraft(caller, { supplier: RAVI, lines: [RICE] });

    // After 23 hours it is still there, and the object asks to be woken when the day is over.
    await age(caller, 23 * 60 * 60 * 1000);
    await runDurableObjectAlarm(stateOf(caller));
    expect((await stateOf(caller).view(caller)).draft).not.toBeNull();
    expect((await stored(caller)).alarm).toBeGreaterThan(Date.now());

    await age(caller, 61 * 60 * 1000);
    const log = vi.spyOn(console, "log");
    try {
      expect(await runDurableObjectAlarm(stateOf(caller))).toBe(true);
      const expired = log.mock.calls.map((call) => String(call[0])).find((candidate) => candidate.includes('"event":"draft_expired"')) ?? "";
      expect(expired).toBe(JSON.stringify({ event: "draft_expired", tenant: `org:${caller.orgId}`, user: caller.userId, lines: 1, state: "open" }));
      expect(expired).not.toMatch(/Basmati|RICE-BAS|Ravi/);
    } finally {
      log.mockRestore();
    }
    expect((await stateOf(caller).view(caller)).draft).toBeNull();
    expect(await stored(caller)).toEqual({ keys: [], alarm: null });
  });

  it("counts the day from the last change, not from the first", async () => {
    const caller = somebody();
    await stateOf(caller).putOnDraft(caller, { supplier: RAVI, lines: [RICE] });
    await age(caller, 23 * 60 * 60 * 1000);
    // A change after 23 hours gives the draft another day.
    await stateOf(caller).putOnDraft(caller, { lines: [line("SUGAR-5", 1)] });

    await age(caller, 2 * 60 * 60 * 1000);
    await runDurableObjectAlarm(stateOf(caller));
    expect((await stateOf(caller).view(caller)).draft?.lines).toHaveLength(2);
  });

  it("also lets go of a draft that was left waiting, and of the last order's number, after a day", async () => {
    const stuck = somebody();
    const key = (await stateOf(stuck).putOnDraft(stuck, { supplier: RAVI, lines: [RICE] })).draft?.key ?? "";
    const started = await stateOf(stuck).beginSubmit(stuck, DAY);
    if (!started.ready) throw new Error("the try must start");
    await stateOf(stuck).endSubmit(stuck, key, started.attempt, { notKnown: true });
    await age(stuck, DRAFT_KEPT_MS + 1_000);
    await runDurableObjectAlarm(stateOf(stuck));
    expect(await stored(stuck)).toEqual({ keys: [], alarm: null });

    const done = somebody();
    const doneKey = (await stateOf(done).putOnDraft(done, { supplier: RAVI, lines: [RICE] })).draft?.key ?? "";
    const doneTry = await stateOf(done).beginSubmit(done, DAY);
    if (!doneTry.ready) throw new Error("the try must start");
    await stateOf(done).endSubmit(done, doneKey, doneTry.attempt, { recordedAs: "PO-1234" });
    expect((await stored(done)).keys).toEqual(["lastOrder"]);
    await age(done, DRAFT_KEPT_MS + 1_000);
    await runDurableObjectAlarm(stateOf(done));
    expect(await stored(done)).toEqual({ keys: [], alarm: null });
  });

  it("changes nothing more when its alarm runs a second time", async () => {
    const caller = somebody();
    await stateOf(caller).putOnDraft(caller, { supplier: RAVI, lines: [RICE] });
    for (let call = 0; call < 2; call += 1) await stateOf(caller).countWrite(caller);
    await age(caller, MINUTE_MS + 1_000);

    await runDurableObjectAlarm(stateOf(caller));
    const once = await stored(caller);
    const draftOnce = (await stateOf(caller).view(caller)).draft;
    // Cloudflare may run an alarm twice in rare cases.
    await runInDurableObject(stateOf(caller), (instance: UserState) => instance.alarm());

    expect(await stored(caller)).toEqual(once);
    expect((await stateOf(caller).view(caller)).draft).toEqual(draftOnce);
    expect(once.keys).toEqual(["draft"]);
  });
});
