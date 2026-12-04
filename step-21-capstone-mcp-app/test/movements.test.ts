// The movements module (src/movements.ts) on its own: reading the stock's
// history, and writing a movement down under the rules that keep the stock
// true. Called the way a tool does, inside forTenant.

import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/for-tenant";
import { type MovementFilters, MOST_LINES_SHOWN, allowedMovementDays, countDifferences, listMovements, recordCount, recordMovement } from "../src/movements";
import { type StockFilters, listStock } from "../src/stock";
import type { TenantContext } from "../src/tenant";
import { DISTRIBUTOR } from "./sample";
import { seedCompany, sent, sql, tenantFor } from "./sales-db";

const AS_OF = "2026-11-15";
/** A company that is only read here, so its figures stay the sample's. */
const reader: TenantContext = tenantFor("movements-test-reader");
/** A company the tests write to. */
const shop: TenantContext = tenantFor("movements-test-writer", { userId: "the-store-keeper" });
/** Another company with the same sample: its numbers are the same, and its rows are its own. */
const other: TenantContext = tenantFor("movements-test-other");

const EVERY_MOVEMENT: MovementFilters = { kind: null, range: { from: null, to: null }, productId: null };
const EVERY_PRODUCT: StockFilters = { search: null, category: null, supplier: null, onlyLow: false, includeInactive: true };

const onHand = async (tenant: TenantContext, sku: string): Promise<number> =>
  (await forTenant(tenant, (db) => listStock(db, tenant.orgId, { ...EVERY_PRODUCT, search: sku }, null, 5))).products.find((product) => product.sku === sku)?.on_hand ?? Number.NaN;
const movementsOf = async (orgId: string): Promise<number> => Number((await sql("select count(*)::int as n from stock_movements where org_id = $1", [orgId]))[0]?.n);

beforeAll(async () => {
  await seedCompany(reader.orgId, { asOf: AS_OF });
  await seedCompany(shop.orgId, { asOf: AS_OF });
  await seedCompany(other.orgId, { asOf: AS_OF });
});

describe("reading the history", () => {
  it("lists movements newest first, each with its lines", async () => {
    const page = await forTenant(reader, (db) => listMovements(db, reader.orgId, EVERY_MOVEMENT, null, 5));

    expect(page.movements).toHaveLength(5);
    expect(page.more).toBe(true);
    expect(page.matching.movements).toBe(DISTRIBUTOR.movements);
    const order = page.movements.map((movement) => `${movement.moved_on} ${String(movement.movement).padStart(6, "0")}`);
    expect(order).toEqual([...order].sort().reverse());
    // The newest is the last delivery of the sample, which came on the day before the history ends... or goods out.
    expect(page.movements[0]?.moved_on <= AS_OF).toBe(true);
    for (const movement of page.movements) {
      expect(movement.lines.length).toBeGreaterThan(0);
      expect(movement.lines.length).toBe(Math.min(movement.lines_in_all, MOST_LINES_SHOWN));
      for (const line of movement.lines) expect(line.change).not.toBe(0);
    }
  });

  it("goes through every movement once, a page at a time", async () => {
    const seen: number[] = [];
    let after = null as Awaited<ReturnType<typeof listMovements>>["last"];
    for (let pages = 0; pages < 30; pages++) {
      const page = await forTenant(reader, (db) => listMovements(db, reader.orgId, EVERY_MOVEMENT, after, 7));
      seen.push(...page.movements.map((movement) => movement.movement));
      if (!page.more) break;
      after = page.last;
    }
    expect(seen).toHaveLength(DISTRIBUTOR.movements);
    expect(new Set(seen).size).toBe(DISTRIBUTOR.movements);
  });

  it("narrows by kind, and a delivery names its order and its delivery note", async () => {
    const deliveries = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, kind: "delivery" }, null, 50));
    expect(deliveries.matching.movements).toBe(41);
    expect(deliveries.matching.units_out).toBe(0);
    for (const movement of deliveries.movements) {
      expect(movement.kind).toBe("delivery");
      expect(movement.po_number).toBeGreaterThan(1000);
      expect(movement.delivery_note).toMatch(/^[A-Z]{3}-\d{4}$/);
      for (const line of movement.lines) expect(line.change).toBeGreaterThan(0);
    }
    const corrections = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, kind: "correction" }, null, 50));
    expect(corrections.movements.map((movement) => movement.note)).toEqual(["5 packs torn by rats, written off", "2 cartons found behind the rack", "3 tins leaking, written off"]);
    expect(corrections.matching).toEqual({ movements: 3, units_in: 2, units_out: 8 });
  });

  it("narrows by time: the first day is in, the day after the last is out", async () => {
    const all = await forTenant(reader, (db) => listMovements(db, reader.orgId, EVERY_MOVEMENT, null, 50));
    const newestDay = all.movements[0]?.moved_on ?? "";
    const thatDay = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, range: { from: newestDay, to: null } }, null, 50));
    expect(thatDay.movements.length).toBeGreaterThan(0);
    for (const movement of thatDay.movements) expect(movement.moved_on).toBe(newestDay);
    const before = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, range: { from: null, to: newestDay } }, null, 50));
    expect(before.matching.movements + thatDay.matching.movements).toBe(DISTRIBUTOR.movements);
  });

  it("shows the history of one product: only its line, and its units in and out", async () => {
    // Matchboxes are product 15: they sold for six weeks, and never arrived on an order.
    const matches = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, productId: 15 }, null, 50));
    for (const movement of matches.movements) {
      expect(movement.lines).toEqual([{ sku: "MATCH-10", name: "Matchboxes x10", unit: "pack", change: expect.any(Number) }]);
    }
    // In: the 150 of the opening count. Out: what was sold. What is left is what is on hand.
    expect(matches.matching.units_in).toBe(150);
    expect(matches.matching.units_in - matches.matching.units_out).toBe(DISTRIBUTOR.onHand["MATCH-10"]);
    // The opening count moved 15 products: seen through one product it still says so.
    expect(matches.movements.at(-1)).toMatchObject({ kind: "count", note: "Opening stock", lines_in_all: 15 });
  });

  it("lists at most 12 lines of a movement, and says how many it has", async () => {
    const counts = await forTenant(reader, (db) => listMovements(db, reader.orgId, { ...EVERY_MOVEMENT, kind: "count" }, null, 50));
    const opening = counts.movements.find((movement) => movement.note === "Opening stock");
    expect(opening?.lines).toHaveLength(MOST_LINES_SHOWN);
    expect(opening?.lines_in_all).toBe(15);
  });
});

describe("goods out", () => {
  it("takes the units off the shelf, and says what is on hand after", async () => {
    const before = await onHand(shop, "SUGAR-5");
    const outcome = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: "Sold to a restaurant", lines: [{ product: "sugar 5kg", change: -15 }, { product: "OIL-5L", change: -4 }] }), "write");

    if ("problem" in outcome) throw new Error(outcome.problem);
    expect(outcome.movement).toMatchObject({ kind: "goods_out", moved_on: "2026-11-16", note: "Sold to a restaurant" });
    expect(outcome.movement.lines).toEqual([
      { sku: "SUGAR-5", name: "Sugar 5kg", unit: "bag", change: -15, on_hand: before - 15, reorder_level: 100, low: false },
      { sku: "OIL-5L", name: "Cooking Oil 5L", unit: "tin", change: -4, on_hand: 96, reorder_level: 60, low: false },
    ]);
    expect(await onHand(shop, "SUGAR-5")).toBe(before - 15);
    // Written down with who did it, and numbered as the company's next movement.
    expect(outcome.movement.movement).toBe(DISTRIBUTOR.movements + 1);
    expect(await sql("select kind, created_by, to_char(moved_on, 'YYYY-MM-DD') as day from stock_movements where org_id = $1 and movement_id = $2", [shop.orgId, outcome.movement.movement])).toEqual([{ kind: "goods_out", created_by: "the-store-keeper", day: "2026-11-16" }]);
  });

  it("says when a product is now at or below its reorder level", async () => {
    // Turmeric: 76 on hand, reorder level 40.
    const outcome = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "TURM-400", change: -36 }] }), "write");
    expect("movement" in outcome && outcome.movement.lines[0]).toMatchObject({ on_hand: 40, reorder_level: 40, low: true });
  });

  it("refuses to take more than is on hand, and then writes nothing at all", async () => {
    const [movements, soap] = [await movementsOf(shop.orgId), await onHand(shop, "SOAP-DISH-1")];
    // The first line could go out. The second cannot: 28 cartons of juice are on hand.
    const outcome = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "SOAP-DISH-1", change: -5 }, { product: "JUICE-MNG-12", change: -29 }] }), "write");

    expect(outcome).toEqual({
      problem:
        "Stock cannot go below zero: only 28 carton of Mango Juice 1L x12 (JUICE-MNG-12) on hand, so 29 carton cannot go out. Nothing was recorded. Check the quantity, or record a count first if the shelf holds more than the books say.",
    });
    expect(await movementsOf(shop.orgId)).toBe(movements);
    expect(await onHand(shop, "SOAP-DISH-1")).toBe(soap);
  });

  it("lets the very last unit go out, and not one more", async () => {
    const all = await onHand(shop, "JUICE-MNG-12");
    const last = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "JUICE-MNG-12", change: -all }] }), "write");
    expect("movement" in last && last.movement.lines[0]).toMatchObject({ on_hand: 0, low: true });
    const oneMore = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "JUICE-MNG-12", change: -1 }] }), "write");
    expect("problem" in oneMore && oneMore.problem).toContain("only 0 carton of Mango Juice 1L x12 (JUICE-MNG-12) on hand");
  });

  it("takes the company's lock before it reads what is on hand", async () => {
    const start = sent.length;
    await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "DET-3", change: -1 }] }), "write");
    const statements = sent.slice(start).map((statement) => statement.sql);
    const lock = statements.findIndex((text) => text.includes("pg_advisory_xact_lock"));
    const read = statements.findIndex((text) => text.includes("as on_hand"));
    const write = statements.findIndex((text) => text.includes("insert into stock_movements"));
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(read);
    expect(read).toBeLessThan(write);
  });

  it("refuses what is not goods going out: a quantity that adds, none at all, or no product", async () => {
    const tryIt = (lines: { product: string; change: number }[]) => forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines }), "write");
    expect(await tryIt([{ product: "DET-3", change: 5 }])).toEqual({ problem: "Goods out takes units away: every quantity must be above 0." });
    expect(await tryIt([{ product: "DET-3", change: 0 }])).toEqual({ problem: "Goods out takes units away: every quantity must be above 0." });
    expect(await tryIt([])).toEqual({ problem: "A movement needs at least one product." });
    expect("problem" in (await tryIt([{ product: "No Such Thing", change: -1 }]))).toBe(true);
  });

  it("numbers each company's movements on their own", async () => {
    const theirs = await forTenant(other, (db) => recordMovement(db, other.orgId, other.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "DET-3", change: -1 }] }), "write");
    // The other company has made no movement since its sample: its next number is the sample's count plus one,
    // however many the first company has made meanwhile.
    expect("movement" in theirs && theirs.movement.movement).toBe(DISTRIBUTOR.movements + 1);
    expect(await movementsOf(shop.orgId)).toBeGreaterThan(DISTRIBUTOR.movements + 1);
  });
});

describe("a correction", () => {
  it("can add units and can take them away, and always says why", async () => {
    const before = await onHand(shop, "GHEE-2-5");
    const found = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "correction", day: "2026-11-16", note: "2 tins found in the office", lines: [{ product: "GHEE-2-5", change: 2 }] }), "write");
    const lost = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "correction", day: "2026-11-16", note: "1 tin dented, written off", lines: [{ product: "GHEE-2-5", change: -1 }] }), "write");

    expect("movement" in found && found.movement.lines[0]?.on_hand).toBe(before + 2);
    expect("movement" in lost && lost.movement.lines[0]?.on_hand).toBe(before + 1);
    expect(await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "correction", day: "2026-11-16", note: null, lines: [{ product: "GHEE-2-5", change: -1 }] }), "write")).toEqual({
      problem: "A correction must say why: send the reason as note.",
    });
  });

  it("cannot take away more than is on hand either", async () => {
    const outcome = await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "correction", day: "2026-11-16", note: "Flood", lines: [{ product: "MATCH-10", change: -500 }] }), "write");
    expect("problem" in outcome && outcome.problem).toContain("only 103 pack of Matchboxes x10 (MATCH-10) on hand, so 500 pack cannot be taken away");
  });
});

describe("a count", () => {
  const count = [
    { product: "RICE-BAS-5", counted: 220 },
    { product: "FLOUR-10", counted: 144 },
    { product: "Black Tea 950g", counted: 81 },
  ];

  it("shows, before anything is written, what the books say and what the count would change", async () => {
    const movements = await movementsOf(shop.orgId);
    const preview = await forTenant(shop, (db) => countDifferences(db, shop.orgId, count));

    expect("differences" in preview && preview.differences).toEqual([
      { sku: "RICE-BAS-5", name: "Basmati Rice 5kg", unit: "bag", on_hand: 224, counted: 220, difference: -4 },
      { sku: "FLOUR-10", name: "Wheat Flour 10kg", unit: "bag", on_hand: 144, counted: 144, difference: 0 },
      { sku: "TEA-BLK-950", name: "Black Tea 950g", unit: "pack", on_hand: 79, counted: 81, difference: 2 },
    ]);
    expect(await movementsOf(shop.orgId)).toBe(movements);
  });

  it("records one movement of the differences, and leaves out what was counted right", async () => {
    const preview = await forTenant(shop, (db) => countDifferences(db, shop.orgId, count));
    if ("problem" in preview) throw new Error(preview.problem);
    const outcome = await forTenant(shop, (db) => recordCount(db, shop.orgId, shop.userId, { day: "2026-11-16", note: "Sunday count", lines: count }, preview.differences), "write");

    if (!("movement" in outcome) || outcome.movement === null) throw new Error("no movement was recorded");
    expect(outcome.movement).toMatchObject({ kind: "count", note: "Sunday count" });
    expect(outcome.movement.lines.map((line) => [line.sku, line.change, line.on_hand])).toEqual([["RICE-BAS-5", -4, 220], ["TEA-BLK-950", 2, 81]]);
    expect([await onHand(shop, "RICE-BAS-5"), await onHand(shop, "FLOUR-10"), await onHand(shop, "TEA-BLK-950")]).toEqual([220, 144, 81]);
  });

  it("records nothing when the shelf and the books agree", async () => {
    const movements = await movementsOf(shop.orgId);
    const outcome = await forTenant(shop, (db) => recordCount(db, shop.orgId, shop.userId, { day: "2026-11-16", note: null, lines: count }, null), "write");
    expect("movement" in outcome && outcome.movement).toBeNull();
    expect(await movementsOf(shop.orgId)).toBe(movements);
  });

  it("records nothing when the stock moved after the person was shown the differences", async () => {
    const counted = [{ product: "SOAP-DISH-1", counted: 60 }];
    const preview = await forTenant(shop, (db) => countDifferences(db, shop.orgId, counted));
    if ("problem" in preview) throw new Error(preview.problem);
    // Meanwhile somebody takes 3 bottles off the shelf, and writes it down.
    await forTenant(shop, (db) => recordMovement(db, shop.orgId, shop.userId, { kind: "goods_out", day: "2026-11-16", note: null, lines: [{ product: "SOAP-DISH-1", change: -3 }] }), "write");
    const movements = await movementsOf(shop.orgId);

    const outcome = await forTenant(shop, (db) => recordCount(db, shop.orgId, shop.userId, { day: "2026-11-16", note: null, lines: counted }, preview.differences), "write");

    // What the person agreed to (62 on the books, 2 fewer on the shelf) is no longer true: the books say 59 now.
    expect(outcome).toEqual({ moved: [{ sku: "SOAP-DISH-1", name: "Dish Soap 1L", unit: "bottle", on_hand: 59, counted: 60, difference: 1 }] });
    expect(await movementsOf(shop.orgId)).toBe(movements);
  });

  it("is how opening stock goes in: a product that never moved is counted for the first time", async () => {
    await sql("insert into products (org_id, product_id, sku, name, category_id, supplier_id, unit, unit_cost, reorder_level, reorder_quantity, updated_by) values ($1, 16, 'SALT-800', 'Iodised Salt 800g', 1, 1, 'pack', 45, 30, 100, 'the-test')", [shop.orgId]);
    const outcome = await forTenant(shop, (db) => recordCount(db, shop.orgId, shop.userId, { day: "2026-11-16", note: "Opening stock of a new product", lines: [{ product: "SALT-800", counted: 120 }] }, null), "write");
    expect("movement" in outcome && outcome.movement?.lines).toEqual([{ sku: "SALT-800", name: "Iodised Salt 800g", unit: "pack", change: 120, on_hand: 120, reorder_level: 30, low: false }]);
  });

  it("refuses a count that is not a whole number of 0 or more", async () => {
    for (const counted of [-1, 2.5]) {
      expect(await forTenant(shop, (db) => countDifferences(db, shop.orgId, [{ product: "DET-3", counted }]))).toEqual({ problem: "What was counted must be a whole number, 0 or more." });
    }
  });
});

describe("the days a movement may be dated", () => {
  it("are from a year back until tomorrow", () => {
    expect(allowedMovementDays(new Date("2026-12-04T10:00:00Z"))).toEqual({ earliest: "2025-12-03", latest: "2026-12-05" });
  });
});
