// Deliveries: goods that arrive on a purchase order. The only way goods come
// into the stock.
//
// A delivery is a stock movement that names its order and the supplier's
// delivery note (see db/migrations/0002_inventory.sql). Three rules span
// more than one row, so they are checked here, after taking the company's
// lock, in the same transaction as the write:
//
//   - goods arrive only on an order that is approved and not cancelled;
//   - no more arrives than is still open on the order;
//   - one delivery note is recorded once on an order.
//
// ONE DELIVERY NOTE, ONE DELIVERY. Now and then the answer to "record this
// delivery" is lost on its way back, and the person tries again. The second
// try finds the first by the delivery note's number, and writes nothing.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import { type MovedLine, addMovement } from "./movements";
import { type OrderForDelivery, type PurchaseOrder, noSuchOrder, orderAsShown, orderForDelivery, poName } from "./purchase-orders";
import type { Cell } from "./results";
import { type FoundProduct, findProducts, onHandOf, oneAtATime } from "./stock";

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/** The delivery recorded on an order under a delivery note, whatever the capitals: its number and its lines. */
export const DELIVERY_OF_NOTE_SQL = `
  select m.movement_id                        as movement,
         to_char(m.moved_on, 'YYYY-MM-DD')    as moved_on,
         l.product_id                         as product_id,
         l.quantity                           as quantity
  from stock_movements m
  join stock_movement_lines l on l.org_id = m.org_id and l.movement_id = m.movement_id
  where m.org_id = $1 and m.kind = 'delivery' and m.po_number = $2::int and lower(m.delivery_note) = lower($3::text)
  order by l.product_id`;

/** What receive_delivery is asked to record. It has passed the tool's own checks already. */
export type NewDelivery = {
  poNumber: number;
  /** The number on the supplier's delivery note. */
  deliveryNote: string;
  day: string;
  note: string | null;
  /** What arrived. Null: everything that was still open on the order. */
  lines: { product: string; quantity: number }[] | null;
};

/** One product of a delivery: what arrived, what is on hand now, and what is still to come on the order. */
export type DeliveredLine = MovedLine & { still_open: number };

export type RecordedDelivery = {
  movement: number;
  moved_on: string;
  delivery_note: string;
  lines: DeliveredLine[];
  /** The order as it is after this delivery. */
  order: PurchaseOrder;
};

/**
 * Either the delivery that was recorded, or the reason it was not. When
 * there is a reason, nothing was written.
 *
 * `recordedBefore` is true when the delivery was not written by this call:
 * the same delivery note, with the same quantities, was on the order already.
 */
export type DeliveryOutcome = { delivery: RecordedDelivery; recordedBefore?: true } | { problem: string };

const units = (count: number, unit: string) => `${count.toLocaleString("en-US")} ${unit}`;

/** Why goods cannot arrive on an order now, or null when they can. */
function whyNotReceive(order: PurchaseOrder): string | null {
  const name = poName(order.po_number);
  if (order.status === "cancelled") return `${name} was cancelled, so nothing can arrive on it. If the goods came all the same, a manager makes a new order for them.`;
  if (order.status === "waiting") return `${name} is still waiting for a manager's approval, so nothing can arrive on it yet. A manager approves it with approve_purchase_order.`;
  if (order.status === "received") return `Everything on ${name} has arrived already. Nothing more can arrive on it.`;
  return null;
}

/**
 * Records a delivery on a purchase order, or nothing at all.
 *
 * It must run inside a write transaction (see forTenant). The company's lock
 * is taken first: the order is then read as it is, and stays so until this
 * transaction ends.
 */
export async function receiveDelivery(db: Database, orgId: string, userId: string, delivery: NewDelivery): Promise<DeliveryOutcome> {
  await oneAtATime(db, orgId);
  const order: OrderForDelivery | null = await orderForDelivery(db, orgId, delivery.poNumber);
  if (!order) return { problem: noSuchOrder(delivery.poNumber) };
  const name = poName(order.po_number);

  // What is to arrive: the lines that were sent, or everything still open.
  let arriving: { productId: number; quantity: number }[];
  if (delivery.lines === null) {
    arriving = order.lines.map((line, at) => ({ productId: order.productIds[at] ?? 0, quantity: line.ordered - line.arrived })).filter((line) => line.quantity > 0);
  } else {
    if (delivery.lines.length === 0) return { problem: "A delivery needs at least one product. To record everything that was still open on the order, leave lines out." };
    if (delivery.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1)) return { problem: "Every quantity must be a whole number of 1 or more." };
    const found = await findProducts(db, orgId, delivery.lines.map((line) => line.product));
    if ("problem" in found) return found;
    const notOnIt = found.products.filter((product) => !order.productIds.includes(product.productId));
    if (notOnIt.length > 0) {
      return {
        problem: `${notOnIt.map((product) => `${product.name} (${product.sku})`).join(", ")} ${notOnIt.length === 1 ? "is" : "are"} not on ${name}, so ${notOnIt.length === 1 ? "it" : "they"} cannot arrive on it. ${name} holds: ${order.lines.map((line) => `${line.name} (${line.sku})`).join(", ")}. Nothing was recorded.`,
      };
    }
    arriving = delivery.lines.map((line, at) => ({ productId: found.products[at]?.productId ?? 0, quantity: line.quantity }));
  }

  // The same delivery note on this order: an earlier try that was saved, or another delivery with the wrong number.
  const earlier = (await db(DELIVERY_OF_NOTE_SQL, [orgId, order.po_number, delivery.deliveryNote])).rows;
  if (earlier.length > 0) {
    const was = earlier.map((row) => `${Number(row.product_id)}:${Number(row.quantity)}`).sort();
    // With no lines sent, "everything still open" is worked out after the earlier delivery, so it can never be
    // the same. An earlier delivery under this note is then the answer to give.
    const same = delivery.lines === null || (was.length === arriving.length && [...arriving].map((line) => `${line.productId}:${line.quantity}`).sort().every((line, at) => line === was[at]));
    if (!same) {
      return {
        problem: `Delivery note ${delivery.deliveryNote} is already recorded on ${name}, on ${text(earlier[0]?.moved_on)}, with other quantities. One delivery note is recorded once. If this is another delivery, send the number of its own delivery note. Nothing was recorded.`,
      };
    }
    const ids = earlier.map((row) => Number(row.product_id));
    const products = await productsOf(db, orgId, order, ids);
    const onHand = await onHandOf(db, orgId, ids);
    return {
      recordedBefore: true,
      delivery: {
        movement: Number(earlier[0]?.movement),
        moved_on: text(earlier[0]?.moved_on),
        delivery_note: delivery.deliveryNote,
        // What is on hand and what is still open are read now: they are true now, whatever they were then.
        lines: earlier.map((row, at) => {
          const product = products[at];
          const onOrder = order.lines[order.productIds.indexOf(Number(row.product_id))];
          if (!product || !onOrder) throw new ServerFault("A delivery holds a product that is not on its order.");
          const now = onHand.get(product.productId) ?? 0;
          return { sku: product.sku, name: product.name, unit: product.unit, change: Number(row.quantity), on_hand: now, reorder_level: product.reorderLevel, low: product.active && now <= product.reorderLevel, still_open: onOrder.ordered - onOrder.arrived };
        }),
        order: orderAsShown(order),
      },
    };
  }

  const why = whyNotReceive(order);
  if (why) return { problem: `${why} Nothing was recorded.` };
  if (delivery.day < order.ordered_on) return { problem: `${name} was ordered on ${order.ordered_on}, so its goods cannot have arrived on ${delivery.day}. Nothing was recorded.` };

  // No more than is still open, for every product.
  const tooMany = arriving
    .map((line) => ({ line, onOrder: order.lines[order.productIds.indexOf(line.productId)] }))
    .filter(({ line, onOrder }) => onOrder !== undefined && line.quantity > onOrder.ordered - onOrder.arrived);
  if (tooMany.length > 0) {
    const each = tooMany.map(({ line, onOrder }) =>
      onOrder ? `only ${units(onOrder.ordered - onOrder.arrived, onOrder.unit)} of ${onOrder.name} (${onOrder.sku}) ${onOrder.ordered - onOrder.arrived === 1 ? "is" : "are"} still open, so ${units(line.quantity, onOrder.unit)} cannot arrive` : "",
    );
    return { problem: `No more can arrive on ${name} than was ordered: ${each.join("; ")}. Nothing was recorded. If the supplier sent more, a manager makes a new order for the extra.` };
  }

  const products = await productsOf(db, orgId, order, arriving.map((line) => line.productId));
  const before = await onHandOf(db, orgId, arriving.map((line) => line.productId));
  const movement = await addMovement(
    db,
    orgId,
    userId,
    { kind: "delivery", day: delivery.day, note: delivery.note, poNumber: order.po_number, deliveryNote: delivery.deliveryNote },
    arriving.map((line, at) => {
      const product = products[at];
      if (!product) throw new ServerFault("A product that is on an order has gone missing.");
      return { product, change: line.quantity };
    }),
    before,
  );

  const after = await orderForDelivery(db, orgId, order.po_number);
  if (!after) throw new ServerFault("An order that goods arrived on could not be read back.");
  return {
    delivery: {
      movement: movement.movement,
      moved_on: movement.moved_on,
      delivery_note: delivery.deliveryNote,
      lines: movement.lines.map((line) => {
        const onOrder = after.lines.find((one) => one.sku === line.sku);
        return { ...line, still_open: onOrder ? onOrder.ordered - onOrder.arrived : 0 };
      }),
      order: orderAsShown(after),
    },
  };
}

/** The products of an order, as a look-up would find them, in the order they are asked for by their numbers. */
async function productsOf(db: Database, orgId: string, order: OrderForDelivery, productIds: number[]): Promise<FoundProduct[]> {
  // An order's products are found by their codes, which the order's own lines carry: the same look-up every tool uses.
  const skus = productIds.map((productId) => order.lines[order.productIds.indexOf(productId)]?.sku ?? "");
  const found = await findProducts(db, orgId, skus);
  if ("problem" in found) throw new ServerFault("A product that is on an order could not be found.");
  return found.products;
}

/**
 * Every query in this file, by name. A test sends each one and checks that it
 * names the caller's company, so a new query cannot be added without that check.
 */
export const DELIVERY_QUERIES = { DELIVERY_OF_NOTE_SQL };
