// A purchase order as the tools show it: with people's names in place of
// their user ids, its number as people write it, and the same few lines of
// words wherever an order is shown.

import { type NameOf, named } from "./people";
import { type PurchaseOrder as StoredOrder, poName } from "./purchase-orders";
import { type Settings, money } from "./settings";
import { personsWords } from "./tool-inputs";
import type { PurchaseOrder } from "./widget-contract";

const count = (value: number) => value.toLocaleString("en-US");

/** The order with names for ids and PO-1004 for 1004: the shape of the contract (see widget-contract.ts). */
export function orderAsShown(order: StoredOrder, nameOf: NameOf): PurchaseOrder {
  return {
    ...order,
    po_number: poName(order.po_number),
    requested_by: nameOf(order.requested_by),
    approval: order.approval ? { ...order.approval, by: nameOf(order.approval.by) } : null,
    cancellation: order.cancellation ? { ...order.cancellation, by: nameOf(order.cancellation.by) } : null,
    deliveries: order.deliveries.map((delivery) => ({ ...delivery, recorded_by: nameOf(delivery.recorded_by) })),
  };
}

/** Where an order stands, in one line. */
export function statusLine(order: PurchaseOrder, settings: Pick<Settings, "currency"> | null): string {
  switch (order.status) {
    case "waiting":
      return "It is waiting for a manager's approval: nothing can arrive on it until a manager approves it with approve_purchase_order.";
    case "cancelled":
      // The reason is a person's words, marked as such.
      return `It was cancelled by ${order.cancellation ? named(order.cancellation.by) : "somebody"} on ${order.cancellation?.at.slice(0, 10) ?? "an earlier day"}. ${personsWords("Reason", order.cancellation?.reason ?? "")}`;
    default: {
      const how =
        order.approval?.kind === "under_limit"
          ? `It was approved at once: it is worth less than your company's limit of ${money(order.approval.limit ?? 0, settings)}.`
          : `It was approved by ${order.approval ? named(order.approval.by) : "a manager"} on ${order.approval?.at.slice(0, 10) ?? "an earlier day"}.`;
      const arrived = order.status === "received" ? " Everything has arrived." : order.status === "part_received" ? " A part has arrived." : " Nothing has arrived yet.";
      return `${how}${arrived}`;
    }
  }
}

/** An order as a few lines a person can read. `where` is false for a caller that says where the order stands in its own words. */
export function describeOrder(order: PurchaseOrder, settings: Pick<Settings, "currency"> | null, where = true): string[] {
  return [
    `${order.po_number} for ${order.supplier}, asked for by ${named(order.requested_by)} on ${order.ordered_on}. Status: ${order.status}.`,
    ...(where ? [statusLine(order, settings)] : []),
    ...order.lines.map(
      (line) => `- ${count(line.ordered)} ${line.unit} of ${line.name} (${line.sku}) at ${money(line.unit_cost, settings)}: ${money(line.line_worth, settings)}${line.arrived > 0 ? `. Arrived: ${count(line.arrived)}${line.arrived < line.ordered ? `, still to come: ${count(line.ordered - line.arrived)}` : ""}` : ""}`,
    ),
    `Worth ${money(order.worth, settings)}, at each product's cost on the day of the order.`,
    ...(order.note ? [personsWords("Note on the order", order.note)] : []),
    ...(order.deliveries.length > 0 ? [`Deliveries: ${order.deliveries.map((delivery) => `${count(delivery.units)} units on ${delivery.moved_on} (delivery note ${delivery.delivery_note}, written down by ${named(delivery.recorded_by)})`).join("; ")}.`] : []),
  ];
}
