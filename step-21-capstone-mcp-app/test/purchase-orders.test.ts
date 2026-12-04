// The purchase-order module (src/purchase-orders.ts) on its own: reading
// orders, making one, approving, cancelling, and what to reorder. Called the
// way a tool does, inside forTenant.

import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/for-tenant";
import {
  type NewPurchaseOrder,
  type OrderFilters,
  PURCHASE_ORDER_QUERIES,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  listPurchaseOrders,
  ordersOfTheDay,
  purchaseOrderByNumber,
  reorderSuggestions,
} from "../src/purchase-orders";
import type { TenantContext } from "../src/tenant";
import { DISTRIBUTOR, RETAILER } from "./sample";
import { seedCompany, sent, sql, tenantFor } from "./sales-db";

const AS_OF = "2026-11-15";
/** A company that is only read here, so its figures stay the sample's. */
const reader: TenantContext = tenantFor("po-test-reader");
/** A company the tests write to. Its sample rows carry the ids of a manager and of one of the staff. */
const shop: TenantContext = tenantFor("po-test-writer", { userId: "the-buyer" });
/** The corner shop: it has set no limit, so every order waits. */
const corner: TenantContext = tenantFor("po-test-retailer", { userId: "the-shop-keeper" });
/** A company for the orders that count together, and another one where a person has the very same id. */
const depot: TenantContext = tenantFor("po-test-together");
const otherDepot: TenantContext = tenantFor("po-test-together-rival");
/** The same company, as another of its people. Orders count together for one person at a time. */
const as = (tenant: TenantContext, userId: string): TenantContext => ({ ...tenant, userId });

const EVERY_ORDER: OrderFilters = { status: null, supplier: null, range: { from: null, to: null } };
const ordersOf = async (orgId: string): Promise<number> => Number((await sql("select count(*)::int as n from purchase_orders where org_id = $1", [orgId]))[0]?.n);
const make = (tenant: TenantContext, order: Partial<NewPurchaseOrder> & Pick<NewPurchaseOrder, "supplier" | "lines">, key: string | null = null) =>
  forTenant(tenant, (db) => createPurchaseOrder(db, tenant.orgId, tenant.userId, { day: "2026-11-16", note: null, ...order }, key), "write");

beforeAll(async () => {
  await seedCompany(reader.orgId, { asOf: AS_OF });
  await seedCompany(shop.orgId, { asOf: AS_OF, manager: "the-manager", staff: "the-store-keeper" });
  await seedCompany(corner.orgId, { sample: "retailer", asOf: AS_OF });
  await seedCompany(depot.orgId, { asOf: AS_OF, manager: "the-manager" });
  await seedCompany(otherDepot.orgId, { asOf: AS_OF, manager: "the-manager" });
});

describe("listing orders", () => {
  it("lists them newest first, each with its status and its totals", async () => {
    const page = await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, EVERY_ORDER, null, 5));

    expect(page.orders.map((order) => [order.po_number, order.status])).toEqual([
      [1044, "waiting"],
      [1043, "ordered"],
      [1042, "received"],
      [1041, "received"],
      [1040, "part_received"],
    ]);
    expect(page.more).toBe(true);
    expect(page.last).toBe(1040);
    expect(page.matching.orders).toBe(DISTRIBUTOR.orders.all);
    expect(page.matching.waiting).toBe(1);
    // The waiting order: 200 bags of rice and 150 of sugar, at the costs of the day.
    expect(page.orders[0]).toEqual({ po_number: 1044, supplier: "Ravi Rice Mills", ordered_on: AS_OF, status: "waiting", products: 2, units: 350, arrived: 0, worth: 200 * 1550 + 150 * 680, requested_by: "sample-data" });
    expect(page.orders[4]).toMatchObject({ supplier: "Margalla Tea Importers", units: 80, arrived: 40, worth: 44_000 });
  });

  it("counts every status as the sample has it, and 'open' is the three that are not finished", async () => {
    const count = async (status: OrderFilters["status"]) => (await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, { ...EVERY_ORDER, status }, null, 50))).matching.orders;
    expect([await count("received"), await count("cancelled"), await count("part_received"), await count("ordered"), await count("waiting")]).toEqual([
      DISTRIBUTOR.orders.received,
      DISTRIBUTOR.orders.cancelled,
      DISTRIBUTOR.orders.partReceived,
      DISTRIBUTOR.orders.ordered,
      DISTRIBUTOR.orders.waiting,
    ]);
    const open = await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, { ...EVERY_ORDER, status: "open" }, null, 50));
    expect(open.orders.map((order) => order.po_number)).toEqual([DISTRIBUTOR.waitingOrder, DISTRIBUTOR.orderedOrder, DISTRIBUTOR.partReceivedOrder]);
  });

  it("narrows by a part of the supplier's name and by time, and pages through every order once", async () => {
    const khyber = await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, { ...EVERY_ORDER, supplier: "khyber" }, null, 50));
    expect(khyber.orders.length).toBe(10);
    for (const order of khyber.orders) expect(order.supplier).toBe("Khyber Spice House");

    const lastWeek = await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, { ...EVERY_ORDER, range: { from: "2026-11-09", to: "2026-11-16" } }, null, 50));
    expect(lastWeek.orders.map((order) => order.po_number)).toEqual([1044, 1043, 1042]);

    const seen: number[] = [];
    let after: number | null = null;
    for (let pages = 0; pages < 20; pages++) {
      const page = await forTenant(reader, (db) => listPurchaseOrders(db, reader.orgId, EVERY_ORDER, after, 9));
      seen.push(...page.orders.map((order) => order.po_number));
      if (!page.more) break;
      after = page.last;
    }
    expect(seen).toEqual(Array.from({ length: DISTRIBUTOR.orders.all }, (_, at) => 1044 - at));
  });
});

describe("one order", () => {
  it("shows a waiting order with its lines, and nobody's approval", async () => {
    const order = await forTenant(reader, (db) => purchaseOrderByNumber(db, reader.orgId, DISTRIBUTOR.waitingOrder));
    expect(order).toEqual({
      po_number: 1044,
      supplier: "Ravi Rice Mills",
      ordered_on: AS_OF,
      status: "waiting",
      note: "Extra rice and sugar ahead of the wedding season",
      requested_by: "sample-data",
      approval: null,
      cancellation: null,
      lines: [
        { sku: "RICE-BAS-5", name: "Basmati Rice 5kg", unit: "bag", ordered: 200, arrived: 0, unit_cost: 1550, line_worth: 310_000 },
        { sku: "SUGAR-5", name: "Sugar 5kg", unit: "bag", ordered: 150, arrived: 0, unit_cost: 680, line_worth: 102_000 },
      ],
      worth: 412_000,
      deliveries: [],
    });
  });

  it("shows who approved an order and how, and what came on it", async () => {
    const part = await forTenant(reader, (db) => purchaseOrderByNumber(db, reader.orgId, DISTRIBUTOR.partReceivedOrder));
    // Worth 44,000, under the company's limit of 100,000: approved at once, by the rule.
    expect(part?.approval).toEqual({ by: "sample-data", at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T11:00:00Z$/), kind: "under_limit", limit: DISTRIBUTOR.approvalThreshold });
    expect(part?.lines).toEqual([{ sku: "TEA-GRN-100", name: "Green Tea 100 Bags", unit: "box", ordered: 80, arrived: 40, unit_cost: 550, line_worth: 44_000 }]);
    expect(part?.deliveries).toEqual([{ movement: expect.any(Number), moved_on: expect.stringMatching(/^2026-11-\d\d$/), delivery_note: expect.stringMatching(/^MTI-\d{4}$/), units: 40, recorded_by: "sample-data" }]);

    const cancelled = await forTenant(reader, (db) => purchaseOrderByNumber(db, reader.orgId, DISTRIBUTOR.cancelledOrder));
    expect(cancelled).toMatchObject({ status: "cancelled", supplier: "Indus Oil Traders", cancellation: { by: "sample-data", reason: "The supplier had no stock until next month" }, deliveries: [] });
    expect(cancelled?.approval?.kind).toBe("manager");
  });

  it("is null for a number the company does not have, also when another company has it", async () => {
    expect(await forTenant(reader, (db) => purchaseOrderByNumber(db, reader.orgId, 9999))).toBeNull();
    // The corner shop has orders 1001 to 1011. Order 1040 is the distributor's.
    expect(await forTenant(corner, (db) => purchaseOrderByNumber(db, corner.orgId, 1040))).toBeNull();
    // And a number both have is each company's own order.
    const [ours, theirs] = [await forTenant(reader, (db) => purchaseOrderByNumber(db, reader.orgId, 1005)), await forTenant(corner, (db) => purchaseOrderByNumber(db, corner.orgId, 1005))];
    expect(ours?.supplier).not.toBe(theirs?.supplier);
    expect(theirs?.supplier).toBe("Lyari Dairy & Drinks");
  });
});

describe("making an order", () => {
  it("approves an order at once when it is worth less than the company's limit, and notes the limit", async () => {
    const outcome = await make(shop, { supplier: "clifton household supplies", note: "For the new branch", lines: [{ product: "SOAP-DISH-1", quantity: 100 }, { product: "Matchboxes x10", quantity: 40 }] });

    if ("problem" in outcome) throw new Error(outcome.problem);
    expect(outcome.order).toMatchObject({
      po_number: 1045,
      supplier: "Clifton Household Supplies",
      ordered_on: "2026-11-16",
      status: "ordered",
      note: "For the new branch",
      requested_by: "the-buyer",
      approval: { by: "the-buyer", kind: "under_limit", limit: 100_000 },
      worth: 100 * 365 + 40 * 125,
    });
    // The lines come back by name. Each cost was copied from the product: nobody sent one.
    expect(outcome.order.lines).toEqual([
      { sku: "SOAP-DISH-1", name: "Dish Soap 1L", unit: "bottle", ordered: 100, arrived: 0, unit_cost: 365, line_worth: 36_500 },
      { sku: "MATCH-10", name: "Matchboxes x10", unit: "pack", ordered: 40, arrived: 0, unit_cost: 125, line_worth: 5_000 },
    ]);
    expect(outcome.warnings).toEqual([]);
  });

  it("makes an order wait for a manager when it is worth the limit or more", async () => {
    // 60 tins of ghee at 1,400 are worth 84,000: under. 72 are worth 100,800: over.
    const under = await make(shop, { supplier: "Indus Oil Traders", lines: [{ product: "GHEE-2-5", quantity: 60 }] });
    const over = await make(shop, { supplier: "Indus Oil Traders", lines: [{ product: "GHEE-2-5", quantity: 72 }] });
    expect("order" in under && under.order).toMatchObject({ status: "ordered", approval: { kind: "under_limit" } });
    expect("order" in over && over.order).toMatchObject({ status: "waiting", approval: null, worth: 100_800 });
  });

  it("makes an order worth exactly the limit wait: the limit is 'this much or more'", async () => {
    await sql("update products set unit_cost = 1000 where org_id = $1 and sku = 'DET-3'", [shop.orgId]);
    try {
      // Two people, because one person's orders to one supplier on one day count together (see further down).
      const exactly = await make(as(shop, "at-the-limit"), { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 100 }] });
      const oneLess = await make(as(shop, "just-under-the-limit"), { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 99 }] });
      expect("order" in exactly && exactly.order).toMatchObject({ worth: 100_000, status: "waiting" });
      expect("order" in oneLess && oneLess.order).toMatchObject({ worth: 99_000, status: "ordered" });
    } finally {
      await sql("update products set unit_cost = 1150 where org_id = $1 and sku = 'DET-3'", [shop.orgId]);
    }
  });

  it("makes every order wait in a company that has set no limit, or no settings at all", async () => {
    const tiny = await make(corner, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 1 }] });
    expect("order" in tiny && tiny.order).toMatchObject({ worth: 130, status: "waiting", approval: null });

    await sql("delete from company_settings where org_id = $1", [corner.orgId]);
    const noSettings = await make(corner, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 1 }] });
    expect("order" in noSettings && noSettings.order.status).toBe("waiting");
  });

  it("applies each company's own limit, never another company's", async () => {
    // The same small order: approved at once in the company whose limit is 100,000, waiting in the one with none.
    const ours = await make(shop, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 1 }] });
    const theirs = await make(corner, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 1 }] });
    expect("order" in ours && ours.order.status).toBe("ordered");
    expect("order" in theirs && theirs.order.status).toBe("waiting");
  });

  it("copies the product's cost of the day, and a later change of cost leaves the order alone", async () => {
    const before = await make(shop, { supplier: "Khyber Spice House", lines: [{ product: "TURM-400", quantity: 10 }] });
    await sql("update products set unit_cost = 400 where org_id = $1 and sku = 'TURM-400'", [shop.orgId]);
    try {
      const after = await make(shop, { supplier: "Khyber Spice House", lines: [{ product: "TURM-400", quantity: 10 }] });
      if ("problem" in before || "problem" in after) throw new Error("an order was refused");
      expect(after.order.lines[0]).toMatchObject({ unit_cost: 400, line_worth: 4_000 });
      const first = await forTenant(shop, (db) => purchaseOrderByNumber(db, shop.orgId, before.order.po_number));
      expect(first?.lines[0]).toMatchObject({ unit_cost: 355, line_worth: 3_550 });
    } finally {
      await sql("update products set unit_cost = 355 where org_id = $1 and sku = 'TURM-400'", [shop.orgId]);
    }
  });

  it("warns when the order is below the supplier's minimum, and when the goods are already on their way", async () => {
    // Chilli is to come on PO-1043 already (120 packs). Ravi's minimum is 100,000.
    const chilli = await make(shop, { supplier: "Khyber Spice House", lines: [{ product: "CHILLI-400", quantity: 10 }] });
    expect("warnings" in chilli && chilli.warnings).toEqual(["120 pack of Red Chilli Powder 400g (CHILLI-400) are already to come on PO-1043."]);
    const small = await make(shop, { supplier: "Ravi Rice Mills", lines: [{ product: "DAAL-CH-1", quantity: 10 }] });
    expect("warnings" in small && small.warnings).toEqual(["This order is worth 3,200, and Ravi Rice Mills takes no order below 100,000."]);
  });

  it("numbers each company's orders on their own", async () => {
    const theirs = await make(corner, { supplier: "Saddar Wholesale Mart", lines: [{ product: "RICE-1", quantity: 5 }] });
    // The corner shop's sample ends at PO-1011, and it has made three orders above. The distributor is far past that.
    expect("order" in theirs && theirs.order.po_number).toBe(RETAILER.waitingOrder + 4);
  });

  it("takes the company's lock before it looks at the supplier and the products, and writes after", async () => {
    // What an order is judged on (a supplier that is switched on, products that are still stocked) is read under the
    // lock, so nobody can switch one off between that look and the order.
    const start = sent.length;
    const made = await make(shop, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 1 }] });
    expect("order" in made).toBe(true);
    const statements = sent.slice(start).map((statement) => statement.sql);
    const lock = statements.findIndex((text) => text.includes("pg_advisory_xact_lock"));
    const supplier = statements.findIndex((text) => /from suppliers\b/.test(text));
    const products = statements.findIndex((text) => /from products\b/.test(text));
    const write = statements.findIndex((text) => text.includes("insert into purchase_orders"));
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(supplier);
    expect(supplier).toBeLessThan(products);
    expect(products).toBeLessThan(write);
  });

  it("refuses an order with a reason, and then writes nothing", async () => {
    const orders = await ordersOf(shop.orgId);
    const refused = async (order: Parameters<typeof make>[1]) => {
      const outcome = await make(shop, order);
      return "problem" in outcome ? outcome.problem : "(it was recorded)";
    };

    expect(await refused({ supplier: "Ravi", lines: [{ product: "RICE-BAS-5", quantity: 1 }] })).toContain('No supplier is named "Ravi".');
    expect(await refused({ supplier: "Ravi Rice Mills", lines: [{ product: "rice", quantity: 1 }] })).toContain('No product has the code or the exact name "rice".');
    expect(await refused({ supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 5 }, { product: "TEA-BLK-950", quantity: 5 }] })).toBe(
      "One order holds one supplier's products. Black Tea 950g (TEA-BLK-950) is bought from Margalla Tea Importers, not from Ravi Rice Mills. Make a separate order for it.",
    );
    expect(await refused({ supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 5 }, { product: "Basmati Rice 5kg", quantity: 5 }] })).toBe("Basmati Rice 5kg (RICE-BAS-5) is listed twice. Put each product once, with the whole quantity.");
    expect(await refused({ supplier: "Ravi Rice Mills", lines: [] })).toBe("A purchase order needs at least one product.");
    expect(await refused({ supplier: "Ravi Rice Mills", lines: [{ product: "RICE-BAS-5", quantity: 0 }] })).toBe("Every quantity must be a whole number of 1 or more.");

    await sql("update products set active = false where org_id = $1 and sku = 'FLOUR-10'", [shop.orgId]);
    await sql("update suppliers set active = false where org_id = $1 and name = 'Margalla Tea Importers'", [shop.orgId]);
    try {
      expect(await refused({ supplier: "Ravi Rice Mills", lines: [{ product: "FLOUR-10", quantity: 5 }] })).toBe(
        "Wheat Flour 10kg (FLOUR-10) is switched off, so nothing more can be ordered of it. A manager can switch a product on again with save_product.",
      );
      expect(await refused({ supplier: "Margalla Tea Importers", lines: [{ product: "TEA-BLK-950", quantity: 5 }] })).toBe(
        "Margalla Tea Importers is switched off: your company no longer buys from it. A manager can switch it on again with save_supplier.",
      );
    } finally {
      await sql("update products set active = true where org_id = $1 and sku = 'FLOUR-10'", [shop.orgId]);
      await sql("update suppliers set active = true where org_id = $1 and name = 'Margalla Tea Importers'", [shop.orgId]);
    }
    expect(await ordersOf(shop.orgId)).toBe(orders);
  });

  it("records one order for one draft, however often the draft is sent", async () => {
    const key = "7d3b1c9e-4f2a-4c1b-9e8d-0a1b2c3d4e5f";
    const order = { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 3 }] };
    const first = await make(shop, order, key);
    const orders = await ordersOf(shop.orgId);
    const again = await make(shop, order, key);

    if ("problem" in first || "problem" in again) throw new Error("the draft was refused");
    expect(first.recordedBefore).toBeUndefined();
    expect(again.recordedBefore).toBe(true);
    expect(again.order.po_number).toBe(first.order.po_number);
    expect(await ordersOf(shop.orgId)).toBe(orders);
    // The same key in another company is another draft: it records an order there.
    const theirs = await make(corner, { supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity: 2 }] }, key);
    expect("order" in theirs && theirs.recordedBefore).toBeUndefined();
  });
});

describe("orders that count together", () => {
  // The depot's limit is 100,000. A tin of ghee costs 1,400, so 30 tins are worth 42,000: two such orders are under
  // the limit together (84,000), and three are over it (126,000).
  const GHEE = "Indus Oil Traders";
  const tins = (quantity: number, day?: string) => ({ supplier: GHEE, lines: [{ product: "GHEE-2-5", quantity }], ...(day ? { day } : {}) });
  const made = async (tenant: TenantContext, order: Parameters<typeof make>[1]) => {
    const outcome = await make(tenant, order);
    if ("problem" in outcome) throw new Error(outcome.problem);
    return outcome;
  };
  const statusNow = async (tenant: TenantContext, poNumber: number) => (await forTenant(tenant, (db) => purchaseOrderByNumber(db, tenant.orgId, poNumber)))?.status;

  it("makes the order wait that takes one person's orders to one supplier on one day to the limit, and every order after it", async () => {
    const buyer = as(depot, "splits-in-three");
    const first = await made(buyer, tins(30));
    const second = await made(buyer, tins(30));
    const third = await made(buyer, tins(30));
    const fourth = await made(buyer, tins(1));

    // Each is far under the limit by itself. The first two are under it together, and go through.
    expect(first.order).toMatchObject({ worth: 42_000, status: "ordered", approval: { kind: "under_limit", limit: 100_000 } });
    expect(second.order).toMatchObject({ worth: 42_000, status: "ordered", approval: { kind: "under_limit", limit: 100_000 } });
    // The third takes the day to 126,000: it waits. So does the smallest order after it.
    expect(third.order).toMatchObject({ worth: 42_000, status: "waiting", approval: null });
    expect(fourth.order).toMatchObject({ worth: 1_400, status: "waiting", approval: null });
    // What each was counted together with.
    expect([first.together, second.together, third.together, fourth.together]).toEqual([
      { orders: 0, worth: 0 },
      { orders: 1, worth: 42_000 },
      { orders: 2, worth: 84_000 },
      { orders: 3, worth: 126_000 },
    ]);
    // The orders that went through stay as they were: an approval is never taken back.
    expect([await statusNow(depot, first.order.po_number), await statusNow(depot, second.order.po_number)]).toEqual(["ordered", "ordered"]);
  });

  it("makes the day's orders wait from exactly the limit: 'this much or more' holds for the total too", async () => {
    // A pack of matchboxes costs 125: 400 packs are worth 50,000, and two such orders exactly 100,000.
    const packs = (quantity: number) => ({ supplier: "Clifton Household Supplies", lines: [{ product: "MATCH-10", quantity }] });
    await made(as(depot, "reaches-the-limit"), packs(400));
    const exactly = await made(as(depot, "reaches-the-limit"), packs(400));
    await made(as(depot, "stays-under-it"), packs(400));
    const oneLess = await made(as(depot, "stays-under-it"), packs(399));

    expect(exactly.order).toMatchObject({ worth: 50_000, status: "waiting" });
    expect(oneLess.order).toMatchObject({ worth: 49_875, status: "ordered" });
  });

  it("counts one person's orders only, and one supplier's only", async () => {
    const buyer = as(depot, "orders-ghee");
    await made(buyer, tins(60));
    // 84,000 of ghee already. A colleague's ghee is the colleague's own: it goes through.
    expect((await made(as(depot, "a-colleague-of-theirs"), tins(60))).order.status).toBe("ordered");
    // And the same person's order to another supplier is not counted with the ghee: 100 packs of turmeric are worth 35,500.
    const spices = await made(buyer, { supplier: "Khyber Spice House", lines: [{ product: "TURM-400", quantity: 100 }] });
    expect(spices.order).toMatchObject({ worth: 35_500, status: "ordered" });
    expect(spices.together).toEqual({ orders: 0, worth: 0 });
    // More ghee from the same person is: 84,000 and 16,800 are over the limit.
    expect((await made(buyer, tins(12))).order).toMatchObject({ worth: 16_800, status: "waiting" });
  });

  it("does not count an order that was cancelled", async () => {
    const buyer = as(depot, "changes-their-mind");
    const first = await made(buyer, tins(60));
    await forTenant(depot, (db) => cancelPurchaseOrder(db, depot.orgId, { userId: "the-manager", manager: true }, first.order.po_number, "Ordered twice"), "write");

    const second = await made(buyer, tins(60));
    expect(second.order).toMatchObject({ worth: 84_000, status: "ordered" });
    expect(second.together).toEqual({ orders: 0, worth: 0 });
  });

  it("counts an order that waits, and one a manager approved: the day's total is what it is", async () => {
    const buyer = as(depot, "orders-big-first");
    const big = await made(buyer, tins(72));
    expect(big.order).toMatchObject({ worth: 100_800, status: "waiting" });
    // One tin more is worth 1,400. With the order that waits, the day is over the limit.
    expect((await made(buyer, tins(1))).order.status).toBe("waiting");

    await forTenant(depot, (db) => approvePurchaseOrder(db, depot.orgId, "the-manager", big.order.po_number), "write");
    // A manager's yes to the big order is not a yes to what comes after it.
    expect((await made(buyer, tins(1))).order.status).toBe("waiting");
  });

  it("counts by the day an order was recorded, so dating an order back does not get it past the limit", async () => {
    const buyer = as(depot, "dates-them-back");
    const today = await made(buyer, tins(30, "2026-11-16"));
    const lastWeek = await made(buyer, tins(30, "2026-11-09"));
    const lastMonth = await made(buyer, tins(30, "2026-10-16"));

    // Three days are written on them. All three were recorded today.
    expect([today.order.ordered_on, lastWeek.order.ordered_on, lastMonth.order.ordered_on]).toEqual(["2026-11-16", "2026-11-09", "2026-10-16"]);
    expect([today.order.status, lastWeek.order.status, lastMonth.order.status]).toEqual(["ordered", "ordered", "waiting"]);
    expect(lastMonth.together).toEqual({ orders: 2, worth: 84_000 });
  });

  it("counts by the day an order is dated too, and leaves out an order that is of another day both ways", async () => {
    const buyer = as(depot, "comes-back-later");
    const earlier = await made(buyer, tins(60, "2026-11-16"));
    // As if it had been recorded three days ago: only its date now ties it to an order made today.
    await sql("update purchase_orders set created_at = created_at - interval '3 days' where org_id = $1 and po_number = $2", [depot.orgId, earlier.order.po_number]);

    // Dated another day and recorded on another day: not counted with it. 42,000 goes through.
    const anotherDay = await made(buyer, tins(30, "2026-11-17"));
    expect(anotherDay.order.status).toBe("ordered");
    expect(anotherDay.together).toEqual({ orders: 0, worth: 0 });
    // Dated the same day as the earlier one: 84,000 and 42,000, with today's 42,000 as well.
    const sameDate = await made(buyer, tins(30, "2026-11-16"));
    expect(sameDate.order.status).toBe("waiting");
    expect(sameDate.together).toEqual({ orders: 2, worth: 126_000 });
  });

  // Two orders that arrive at the same moment are not tested here: the test database has one connection, so they
  // would take turns with or without the company's lock. "takes the company's lock before it looks at the supplier
  // and the products, and writes after" (above) checks that the lock is taken, and four orders sent together to a
  // deployed server were checked by hand for release 1.2.0 (NOTES.md, "How it was checked").

  it("tells a draft what its order would be counted with: the person's own orders to that supplier, dated that day or recorded today", async () => {
    const buyer = as(depot, "builds-a-draft");
    const beside = (who: string, supplier: string, day: string) => forTenant(depot, (db) => ordersOfTheDay(db, depot.orgId, who, supplier, day));
    expect(await beside("builds-a-draft", GHEE, "2026-11-16")).toEqual({ orders: 0, worth: 0 });

    const dated = await made(buyer, tins(10, "2026-11-16"));
    const cancelled = await made(buyer, tins(20, "2026-11-16"));
    await forTenant(depot, (db) => cancelPurchaseOrder(db, depot.orgId, { userId: "the-manager", manager: true }, cancelled.order.po_number, "Not needed"), "write");
    // Both were recorded today, so a draft sent today counts the one that stands, whatever day the draft is dated.
    expect(await beside("builds-a-draft", GHEE, "2026-11-16")).toEqual({ orders: 1, worth: 14_000 });
    expect(await beside("builds-a-draft", "indus oil traders", "2026-10-01")).toEqual({ orders: 1, worth: 14_000 });
    // Nobody else's, and no other supplier's.
    expect(await beside("somebody-else", GHEE, "2026-11-16")).toEqual({ orders: 0, worth: 0 });
    expect(await beside("builds-a-draft", "Khyber Spice House", "2026-11-16")).toEqual({ orders: 0, worth: 0 });

    // As if the order had been recorded three days ago: now only its date ties it to a draft.
    await sql("update purchase_orders set created_at = created_at - interval '3 days' where org_id = $1 and po_number = $2", [depot.orgId, dated.order.po_number]);
    expect(await beside("builds-a-draft", GHEE, "2026-11-16")).toEqual({ orders: 1, worth: 14_000 });
    expect(await beside("builds-a-draft", GHEE, "2026-11-17")).toEqual({ orders: 0, worth: 0 });
  });

  it("never counts another company's orders, not even of a person with the same id to a supplier of the same name", async () => {
    const here = as(depot, "works-for-both");
    const there = as(otherDepot, "works-for-both");
    await made(here, tins(60));
    expect((await made(here, tins(60))).order.status).toBe("waiting");

    // The other depot has the same supplier, the same product and the same limit. Its person starts from nothing.
    const theirs = await made(there, tins(60));
    expect(theirs.order).toMatchObject({ worth: 84_000, status: "ordered" });
    expect(theirs.together).toEqual({ orders: 0, worth: 0 });
  });
});

describe("approving an order", () => {
  it("approves a waiting order, and says who did and when", async () => {
    const approved = await forTenant(shop, (db) => approvePurchaseOrder(db, shop.orgId, "the-manager", DISTRIBUTOR.waitingOrder), "write");
    expect("order" in approved && approved.order).toMatchObject({ status: "ordered", approval: { by: "the-manager", kind: "manager", limit: null } });
    expect("order" in approved && approved.order.approval?.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("changes nothing the second time, or for an order that needed no approval or was cancelled, and says why", async () => {
    const tryIt = async (poNumber: number) => {
      const outcome = await forTenant(shop, (db) => approvePurchaseOrder(db, shop.orgId, "another-manager", poNumber), "write");
      return "problem" in outcome ? outcome.problem : "(it was approved)";
    };
    expect(await tryIt(DISTRIBUTOR.waitingOrder)).toBe("PO-1044 is approved already. Nothing was changed.");
    expect(await tryIt(DISTRIBUTOR.partReceivedOrder)).toBe("PO-1040 needed no approval: it was worth less than your company's limit of 100,000 when it was made. Nothing was changed.");
    expect(await tryIt(DISTRIBUTOR.cancelledOrder)).toBe("PO-1031 was cancelled, so it cannot be approved. Nothing was changed.");
    expect(await tryIt(9999)).toBe("Your company has no purchase order PO-9999. list_purchase_orders shows the orders it has.");
    // Still the first manager's approval.
    expect((await forTenant(shop, (db) => purchaseOrderByNumber(db, shop.orgId, DISTRIBUTOR.waitingOrder)))?.approval?.by).toBe("the-manager");
  });

  it("keeps the rule in the statements too: sent on their own, they change no order that is past that point", async () => {
    // approvePurchaseOrder and cancelPurchaseOrder look first, under the company's lock, and never send the statement
    // for such an order. Each statement says the same thing itself, so a later change to the looking cannot approve a
    // cancelled order, approve one twice, or cancel one twice.
    const send = async (statement: string, values: unknown[]) => (await forTenant(shop, (db) => db(statement, values), "write")).rows.length;
    const before = await sql("select po_number, approved_by, approved_at, cancelled_by, cancelled_at from purchase_orders where org_id = $1 order by po_number", [shop.orgId]);
    for (const number of [DISTRIBUTOR.cancelledOrder, DISTRIBUTOR.partReceivedOrder, DISTRIBUTOR.waitingOrder]) {
      expect(await send(PURCHASE_ORDER_QUERIES.APPROVE_ORDER_SQL, [shop.orgId, number, "somebody-else"]), `approve PO-${number}`).toBe(0);
    }
    expect(await send(PURCHASE_ORDER_QUERIES.CANCEL_ORDER_SQL, [shop.orgId, DISTRIBUTOR.cancelledOrder, "somebody-else", "again"])).toBe(0);
    expect(await sql("select po_number, approved_by, approved_at, cancelled_by, cancelled_at from purchase_orders where org_id = $1 order by po_number", [shop.orgId])).toEqual(before);
  });
});

describe("cancelling an order", () => {
  const cancel = async (tenant: TenantContext, who: { userId: string; manager: boolean }, poNumber: number, reason = "Ordered by mistake") => {
    const outcome = await forTenant(tenant, (db) => cancelPurchaseOrder(db, tenant.orgId, who, poNumber, reason), "write");
    return "problem" in outcome ? outcome.problem : outcome.order;
  };
  let mine: number;
  let colleagues: number;

  beforeAll(async () => {
    // Two waiting orders in the corner shop, which approves nothing by itself: one of this person's, one of a colleague's.
    const first = await make(corner, { supplier: "Saddar Wholesale Mart", lines: [{ product: "OIL-1L", quantity: 6 }] });
    const second = await forTenant(corner, (db) => createPurchaseOrder(db, corner.orgId, "a-colleague", { supplier: "Saddar Wholesale Mart", day: "2026-11-16", note: null, lines: [{ product: "OIL-1L", quantity: 6 }] }), "write");
    if ("problem" in first || "problem" in second) throw new Error("an order was refused");
    [mine, colleagues] = [first.order.po_number, second.order.po_number];
  });

  it("lets the person who asked take their own order back while it waits", async () => {
    expect(await cancel(corner, { userId: corner.userId, manager: false }, mine, "The supplier is closed this week")).toMatchObject({
      status: "cancelled",
      cancellation: { by: "the-shop-keeper", reason: "The supplier is closed this week" },
    });
  });

  it("does not let staff cancel a colleague's order, or their own once it is approved", async () => {
    expect(await cancel(corner, { userId: corner.userId, manager: false }, colleagues)).toBe(
      `Not allowed (403 Forbidden): PO-${colleagues} was asked for by somebody else, and only a manager of your company can cancel another person's order. Calling this tool again will give the same answer.`,
    );
    const third = await make(corner, { supplier: "Saddar Wholesale Mart", lines: [{ product: "OIL-1L", quantity: 6 }] });
    if ("problem" in third) throw new Error(third.problem);
    await forTenant(corner, (db) => approvePurchaseOrder(db, corner.orgId, "the-owner", third.order.po_number), "write");
    expect(await cancel(corner, { userId: corner.userId, manager: false }, third.order.po_number)).toBe(
      `Not allowed (403 Forbidden): PO-${third.order.po_number} is approved, and only a manager of your company can cancel an approved order. You could cancel it while it was waiting. Calling this tool again will give the same answer.`,
    );
    expect((await forTenant(corner, (db) => purchaseOrderByNumber(db, corner.orgId, third.order.po_number)))?.status).toBe("ordered");
  });

  it("lets a manager cancel any order that still has goods to come, also one that is half delivered", async () => {
    expect(await cancel(corner, { userId: "the-owner", manager: true }, colleagues)).toMatchObject({ status: "cancelled", cancellation: { by: "the-owner" } });
    // The distributor's half-delivered order: the 40 boxes that came stay in stock, and the other 40 will not come.
    expect(await cancel(shop, { userId: "the-manager", manager: true }, DISTRIBUTOR.partReceivedOrder, "The second half never came")).toMatchObject({
      status: "cancelled",
      lines: [{ sku: "TEA-GRN-100", ordered: 80, arrived: 40 }],
    });
  });

  it("changes nothing for an order that is cancelled already, or has all arrived", async () => {
    expect(await cancel(shop, { userId: "the-manager", manager: true }, DISTRIBUTOR.cancelledOrder)).toBe("PO-1031 is cancelled already. Nothing was changed.");
    expect(await cancel(shop, { userId: "the-manager", manager: true }, 1001)).toBe("Everything on PO-1001 has arrived, so there is nothing left to cancel. Nothing was changed.");
    expect(await cancel(shop, { userId: "the-manager", manager: true }, 9999)).toBe("Your company has no purchase order PO-9999. list_purchase_orders shows the orders it has.");
  });
});

describe("what to reorder", () => {
  it("groups the products by supplier, and marks the ones it is time to reorder", async () => {
    const { suppliers, more } = await forTenant(reader, (db) => reorderSuggestions(db, reader.orgId, null));

    expect(more).toBe(false);
    expect(suppliers.map((supplier) => [supplier.supplier, supplier.products.length])).toEqual([
      ["Clifton Household Supplies", 3],
      ["Indus Oil Traders", 2],
      ["Khyber Spice House", 3],
      ["Margalla Tea Importers", 3],
      ["Ravi Rice Mills", 4],
    ]);
    const time = suppliers.flatMap((supplier) => supplier.products.filter((product) => product.time_to_reorder).map((product) => product.sku));
    // Biryani Masala: 27 on hand, nothing on order, level 30. Nothing else.
    expect(time).toEqual(["MAS-BIR-12"]);
  });

  it("does not suggest a product whose order is already on its way", async () => {
    const { suppliers } = await forTenant(reader, (db) => reorderSuggestions(db, reader.orgId, "khyber"));
    expect(suppliers).toHaveLength(1);
    const chilli = suppliers[0]?.products.find((product) => product.sku === "CHILLI-400");
    // 20 on hand is far below its level of 50. But 120 are to come, so ordering again would order twice.
    expect(chilli).toMatchObject({ on_hand: 20, on_order: 120, reorder_level: 50, time_to_reorder: false });
    expect(suppliers[0]).toMatchObject({ supplier: "Khyber Spice House", lead_time_days: 7, minimum_order: null, payment_terms: "Cash on delivery", note: null });
  });

  it("leaves out a product or a supplier that was switched off", async () => {
    await sql("update products set active = false where org_id = $1 and sku = 'MAS-BIR-12'", [reader.orgId]);
    try {
      const { suppliers } = await forTenant(reader, (db) => reorderSuggestions(db, reader.orgId, "khyber"));
      expect(suppliers[0]?.products.map((product) => product.sku)).toEqual(["CHILLI-400", "TURM-400"]);
    } finally {
      await sql("update products set active = true where org_id = $1 and sku = 'MAS-BIR-12'", [reader.orgId]);
    }
  });
});
