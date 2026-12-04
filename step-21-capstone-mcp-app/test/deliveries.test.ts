// The deliveries module (src/deliveries.ts) on its own: goods arriving on a
// purchase order, under the three rules that keep the stock true. Called the
// way a tool does, inside forTenant.

import { beforeAll, describe, expect, it } from "vitest";
import { type NewDelivery, receiveDelivery } from "../src/deliveries";
import { forTenant } from "../src/for-tenant";
import { approvePurchaseOrder, createPurchaseOrder, purchaseOrderByNumber } from "../src/purchase-orders";
import { type StockFilters, listStock } from "../src/stock";
import type { TenantContext } from "../src/tenant";
import { DISTRIBUTOR } from "./sample";
import { seedCompany, sent, sql, tenantFor } from "./sales-db";

const AS_OF = "2026-11-15";
const shop: TenantContext = tenantFor("deliveries-test-distributor", { userId: "the-store-keeper" });
const corner: TenantContext = tenantFor("deliveries-test-retailer");

const EVERY_PRODUCT: StockFilters = { search: null, category: null, supplier: null, onlyLow: false, includeInactive: true };
const onHand = async (tenant: TenantContext, sku: string): Promise<number> =>
  (await forTenant(tenant, (db) => listStock(db, tenant.orgId, { ...EVERY_PRODUCT, search: sku }, null, 5))).products.find((product) => product.sku === sku)?.on_hand ?? Number.NaN;
const deliveriesOf = async (orgId: string): Promise<number> => Number((await sql("select count(*)::int as n from stock_movements where org_id = $1 and kind = 'delivery'", [orgId]))[0]?.n);
const receive = (tenant: TenantContext, delivery: Partial<NewDelivery> & Pick<NewDelivery, "poNumber" | "deliveryNote">) =>
  forTenant(tenant, (db) => receiveDelivery(db, tenant.orgId, tenant.userId, { day: "2026-11-16", note: null, lines: null, ...delivery }), "write");
const problemOf = async (tenant: TenantContext, delivery: Parameters<typeof receive>[1]): Promise<string> => {
  const outcome = await receive(tenant, delivery);
  return "problem" in outcome ? outcome.problem : "(it was recorded)";
};

beforeAll(async () => {
  await seedCompany(shop.orgId, { asOf: AS_OF });
  await seedCompany(corner.orgId, { sample: "retailer", asOf: AS_OF });
});

describe("a delivery", () => {
  it("brings everything that was still open on the order, when no lines are sent", async () => {
    const before = await onHand(shop, "CHILLI-400");
    // PO-1043: 120 packs of chilli, approved, nothing arrived yet.
    const outcome = await receive(shop, { poNumber: DISTRIBUTOR.orderedOrder, deliveryNote: "KSH-2001", note: "Two cartons were open" });

    if ("problem" in outcome) throw new Error(outcome.problem);
    expect(outcome.recordedBefore).toBeUndefined();
    expect(outcome.delivery).toMatchObject({ moved_on: "2026-11-16", delivery_note: "KSH-2001" });
    expect(outcome.delivery.lines).toEqual([{ sku: "CHILLI-400", name: "Red Chilli Powder 400g", unit: "pack", change: 120, on_hand: before + 120, reorder_level: 50, low: false, still_open: 0 }]);
    expect(outcome.delivery.order).toMatchObject({ po_number: 1043, status: "received", lines: [{ sku: "CHILLI-400", ordered: 120, arrived: 120 }] });
    expect(outcome.delivery.order.deliveries).toEqual([{ movement: outcome.delivery.movement, moved_on: "2026-11-16", delivery_note: "KSH-2001", units: 120, recorded_by: "the-store-keeper" }]);
    expect(await onHand(shop, "CHILLI-400")).toBe(before + 120);
    expect(await sql("select kind, po_number, delivery_note, note, created_by from stock_movements where org_id = $1 and movement_id = $2", [shop.orgId, outcome.delivery.movement])).toEqual([
      { kind: "delivery", po_number: 1043, delivery_note: "KSH-2001", note: "Two cartons were open", created_by: "the-store-keeper" },
    ]);
  });

  it("can come in parts, each with its own delivery note, until the order is complete", async () => {
    // PO-1040: 80 boxes of green tea, 40 arrived in the sample.
    const first = await receive(shop, { poNumber: DISTRIBUTOR.partReceivedOrder, deliveryNote: "MTI-3001", lines: [{ product: "TEA-GRN-100", quantity: 25 }] });
    expect("delivery" in first && first.delivery.lines[0]).toMatchObject({ change: 25, still_open: 15 });
    expect("delivery" in first && first.delivery.order.status).toBe("part_received");

    const rest = await receive(shop, { poNumber: DISTRIBUTOR.partReceivedOrder, deliveryNote: "MTI-3002", lines: [{ product: "Green Tea 100 Bags", quantity: 15 }] });
    expect("delivery" in rest && rest.delivery.lines[0]).toMatchObject({ change: 15, still_open: 0 });
    expect("delivery" in rest && rest.delivery.order).toMatchObject({ status: "received", lines: [{ ordered: 80, arrived: 80 }] });
    expect("delivery" in rest && rest.delivery.order.deliveries.map((delivery) => delivery.units)).toEqual([40, 25, 15]);
  });

  it("takes the company's lock before it reads the order", async () => {
    const start = sent.length;
    await problemOf(shop, { poNumber: 9999, deliveryNote: "X-1" });
    const statements = sent.slice(start).map((statement) => statement.sql);
    expect(statements.findIndex((text) => text.includes("pg_advisory_xact_lock"))).toBeGreaterThan(-1);
    expect(statements.findIndex((text) => text.includes("pg_advisory_xact_lock"))).toBeLessThan(statements.findIndex((text) => text.includes("from purchase_orders o")));
  });
});

describe("what cannot arrive", () => {
  let waiting: number;
  let approved: number;

  beforeAll(async () => {
    // Two orders of the corner shop for 6 bottles of oil and 10 packs of rice: one left waiting, one approved.
    const make = () => forTenant(corner, (db) => createPurchaseOrder(db, corner.orgId, corner.userId, { supplier: "Saddar Wholesale Mart", day: "2026-11-10", note: null, lines: [{ product: "OIL-1L", quantity: 6 }, { product: "RICE-1", quantity: 10 }] }), "write");
    const [first, second] = [await make(), await make()];
    if ("problem" in first || "problem" in second) throw new Error("an order was refused");
    [waiting, approved] = [first.order.po_number, second.order.po_number];
    await forTenant(corner, (db) => approvePurchaseOrder(db, corner.orgId, "the-owner", approved), "write");
  });

  it("nothing on an order that still waits for a manager", async () => {
    expect(await problemOf(corner, { poNumber: waiting, deliveryNote: "SWM-1" })).toBe(
      `PO-${waiting} is still waiting for a manager's approval, so nothing can arrive on it yet. A manager approves it with approve_purchase_order. Nothing was recorded.`,
    );
  });

  it("nothing on an order that was cancelled, or that has all arrived", async () => {
    expect(await problemOf(shop, { poNumber: DISTRIBUTOR.cancelledOrder, deliveryNote: "IOT-9" })).toBe(
      "PO-1031 was cancelled, so nothing can arrive on it. If the goods came all the same, a manager makes a new order for them. Nothing was recorded.",
    );
    expect(await problemOf(shop, { poNumber: 1001, deliveryNote: "RRM-9" })).toBe("Everything on PO-1001 has arrived already. Nothing more can arrive on it. Nothing was recorded.");
  });

  it("nothing on an order the company does not have, also when another company has that number", async () => {
    expect(await problemOf(shop, { poNumber: 9999, deliveryNote: "X-1" })).toBe("Your company has no purchase order PO-9999. list_purchase_orders shows the orders it has.");
    // The corner shop's approved order: for the distributor, a number it does not have.
    expect(await problemOf(shop, { poNumber: approved + 100, deliveryNote: "X-1" })).toContain("has no purchase order");
    expect(await problemOf(corner, { poNumber: DISTRIBUTOR.waitingOrder, deliveryNote: "X-1" })).toBe(`Your company has no purchase order PO-${DISTRIBUTOR.waitingOrder}. list_purchase_orders shows the orders it has.`);
  });

  it("no more than is still open on the order, and then nothing at all is recorded", async () => {
    const [deliveries, oil] = [await deliveriesOf(corner.orgId), await onHand(corner, "OIL-1L")];
    // The rice could arrive. Seven bottles of oil cannot: six were ordered.
    expect(await problemOf(corner, { poNumber: approved, deliveryNote: "SWM-2", lines: [{ product: "RICE-1", quantity: 10 }, { product: "OIL-1L", quantity: 7 }] })).toBe(
      `No more can arrive on PO-${approved} than was ordered: only 6 bottle of Cooking Oil 1L (OIL-1L) are still open, so 7 bottle cannot arrive. Nothing was recorded. If the supplier sent more, a manager makes a new order for the extra.`,
    );
    expect(await deliveriesOf(corner.orgId)).toBe(deliveries);
    expect(await onHand(corner, "OIL-1L")).toBe(oil);
  });

  it("no product that is not on the order", async () => {
    expect(await problemOf(corner, { poNumber: approved, deliveryNote: "SWM-2", lines: [{ product: "SUGAR-1", quantity: 1 }] })).toBe(
      `Sugar 1kg (SUGAR-1) is not on PO-${approved}, so it cannot arrive on it. PO-${approved} holds: Basmati Rice 1kg (RICE-1), Cooking Oil 1L (OIL-1L). Nothing was recorded.`,
    );
  });

  it("no goods dated before the order was made", async () => {
    expect(await problemOf(corner, { poNumber: approved, deliveryNote: "SWM-2", day: "2026-11-09" })).toBe(`PO-${approved} was ordered on 2026-11-10, so its goods cannot have arrived on 2026-11-09. Nothing was recorded.`);
  });

  it("no quantity that is not a whole number of 1 or more, and no empty list", async () => {
    expect(await problemOf(corner, { poNumber: approved, deliveryNote: "SWM-2", lines: [{ product: "OIL-1L", quantity: 0 }] })).toBe("Every quantity must be a whole number of 1 or more.");
    expect(await problemOf(corner, { poNumber: approved, deliveryNote: "SWM-2", lines: [] })).toContain("A delivery needs at least one product.");
  });
});

describe("one delivery note, one delivery", () => {
  let order: number;

  beforeAll(async () => {
    const made = await forTenant(corner, (db) => createPurchaseOrder(db, corner.orgId, corner.userId, { supplier: "Lyari Dairy & Drinks", day: "2026-11-10", note: null, lines: [{ product: "MILK-1L-12", quantity: 8 }, { product: "TEA-BLK-250", quantity: 12 }] }), "write");
    if ("problem" in made) throw new Error(made.problem);
    order = made.order.po_number;
    await forTenant(corner, (db) => approvePurchaseOrder(db, corner.orgId, "the-owner", order), "write");
  });

  it("records the same delivery once, however often it is sent, and hands back the first", async () => {
    const lines = [{ product: "MILK-1L-12", quantity: 3 }, { product: "TEA-BLK-250", quantity: 12 }];
    const first = await receive(corner, { poNumber: order, deliveryNote: "LDD-501", lines });
    const [deliveries, milk] = [await deliveriesOf(corner.orgId), await onHand(corner, "MILK-1L-12")];
    // The answer got lost, and the person tries again: the same note, the same quantities, other capitals.
    const again = await receive(corner, { poNumber: order, deliveryNote: "ldd-501", lines: [...lines].reverse() });

    if ("problem" in first || "problem" in again) throw new Error("the delivery was refused");
    expect(first.recordedBefore).toBeUndefined();
    expect(again.recordedBefore).toBe(true);
    expect(again.delivery.movement).toBe(first.delivery.movement);
    expect(again.delivery.lines.map((line) => [line.sku, line.change, line.still_open]).sort()).toEqual([["MILK-1L-12", 3, 5], ["TEA-BLK-250", 12, 0]]);
    expect(await deliveriesOf(corner.orgId)).toBe(deliveries);
    expect(await onHand(corner, "MILK-1L-12")).toBe(milk);
  });

  it("refuses the same delivery note with other quantities: it is another delivery, and needs its own number", async () => {
    const milk = await onHand(corner, "MILK-1L-12");
    expect(await problemOf(corner, { poNumber: order, deliveryNote: "LDD-501", lines: [{ product: "MILK-1L-12", quantity: 5 }] })).toBe(
      `Delivery note LDD-501 is already recorded on PO-${order}, on 2026-11-16, with other quantities. One delivery note is recorded once. If this is another delivery, send the number of its own delivery note. Nothing was recorded.`,
    );
    expect(await onHand(corner, "MILK-1L-12")).toBe(milk);
  });

  it("hands back the first delivery too when the note is sent again with no lines", async () => {
    const deliveries = await deliveriesOf(corner.orgId);
    const again = await receive(corner, { poNumber: order, deliveryNote: "LDD-501" });
    expect("delivery" in again && again.recordedBefore).toBe(true);
    expect(await deliveriesOf(corner.orgId)).toBe(deliveries);
  });

  it("takes the rest under a note of its own, and after that hands back that delivery instead of saying 'all arrived'", async () => {
    const rest = await receive(corner, { poNumber: order, deliveryNote: "LDD-502" });
    expect("delivery" in rest && rest.delivery.lines).toMatchObject([{ sku: "MILK-1L-12", change: 5, still_open: 0 }]);
    expect((await forTenant(corner, (db) => purchaseOrderByNumber(db, corner.orgId, order)))?.status).toBe("received");
    // A second try of that last delivery finds it, although nothing is open any more.
    const again = await receive(corner, { poNumber: order, deliveryNote: "LDD-502" });
    expect("delivery" in again && again.recordedBefore).toBe(true);
    expect("delivery" in again && again.delivery.lines.map((line) => [line.sku, line.change])).toEqual([["MILK-1L-12", 5]]);
  });

  it("lets the same delivery note stand on another order: one van can bring two orders", async () => {
    const made = await forTenant(corner, (db) => createPurchaseOrder(db, corner.orgId, corner.userId, { supplier: "Lyari Dairy & Drinks", day: "2026-11-10", note: null, lines: [{ product: "MILK-1L-12", quantity: 2 }] }), "write");
    if ("problem" in made) throw new Error(made.problem);
    await forTenant(corner, (db) => approvePurchaseOrder(db, corner.orgId, "the-owner", made.order.po_number), "write");
    const second = await receive(corner, { poNumber: made.order.po_number, deliveryNote: "LDD-501" });
    expect("delivery" in second && second.recordedBefore).toBeUndefined();
    expect("delivery" in second && second.delivery.order.status).toBe("received");
  });
});
