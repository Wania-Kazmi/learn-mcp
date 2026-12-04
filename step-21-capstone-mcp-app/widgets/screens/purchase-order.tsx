// The purchase order's card: the screen of get_purchase_order.
//
// It SHOWS one order: its lines with what was ordered and what has arrived,
// what it is worth, who asked for it, who approved or cancelled it, and its
// deliveries. It changes nothing.
//
// THE BUTTON DOES NOT APPROVE. For a manager who may approve the order, the
// card has a button that puts the request into the chat ("Approve PO-1044."),
// as if the person had typed it. The model then calls approve_purchase_order,
// and that tool asks the person to confirm before anything is approved, as
// it does for every approval. So an order is never approved by a click on a
// page: the page has no way to say yes. In a chat app that takes no message
// from a screen, the card shows the words to type instead.
//
// Built from the approved parts (parts/): KPI cards and the table. Every
// value is written as text, and a note a person wrote is shown in quotes.

import { useState } from "react";
import type { z } from "zod";
import { type PurchaseOrder, foundPurchaseOrderSchema } from "../../src/widget-contract";
import { day, money, whole } from "../format";
import { type Host, useHost } from "../host";
import { DataTable } from "../parts/data-table";
import { KpiCards } from "../parts/kpi-cards";
import { Notice, Shell } from "../ui";

type Found = z.infer<typeof foundPurchaseOrderSchema>;

export function PurchaseOrderScreen() {
  const host = useHost("purchase-order", foundPurchaseOrderSchema);
  return (
    <Shell host={host} title="Purchase order" waiting="Loading the order…">
      {(found) => <OrderCard found={found} host={host} />}
    </Shell>
  );
}

/** How an order stands, as a person reads it. */
const STANDING: Record<PurchaseOrder["status"], string> = {
  waiting: "Waits for a manager's approval",
  ordered: "Approved: nothing has arrived yet",
  part_received: "Approved: a part has arrived",
  received: "Everything has arrived",
  cancelled: "Cancelled",
};

/** The day of a moment written in UTC: "2026-11-14T09:30:00.000Z" becomes "14 Nov 2026". */
const dayOf = (moment: string): string => day(moment.slice(0, 10));

/** Who approved the order, when and how, in a sentence. */
export function approvalInWords(order: PurchaseOrder, currency: string | null): string {
  if (order.approval === null) return "Not approved yet.";
  const { by, at, kind, limit } = order.approval;
  if (kind === "under_limit") return `Approved at once on ${dayOf(at)}: it was worth less than the company's limit${limit === null ? "" : ` of ${money(limit, currency)}`}.`;
  return `Approved by ${by} on ${dayOf(at)}.`;
}

/** The card itself, drawn from what get_purchase_order sent. */
export function OrderCard({ found, host }: { found: Found; host: Pick<Host<unknown>, "can" | "say"> }) {
  const { order, currency, can } = found;
  if (order === null) {
    return (
      <>
        <h1>Purchase order</h1>
        <Notice kind="hint">Your company has no purchase order with this number.</Notice>
      </>
    );
  }

  const ordered = order.lines.reduce((sum, line) => sum + line.ordered, 0);
  const arrived = order.lines.reduce((sum, line) => sum + line.arrived, 0);
  return (
    <>
      <h1>{order.po_number}</h1>
      <p className="sub">
        {order.supplier}, asked for on {day(order.ordered_on)} by {order.requested_by}. {STANDING[order.status]}.
      </p>
      <KpiCards
        data={[
          { label: "Worth", text: money(order.worth, currency) },
          { label: "Units ordered", text: whole(ordered) },
          { label: "Units arrived", text: whole(arrived) },
        ]}
      />
      <section className="panel">
        <DataTable
          title="Lines"
          data={{
            caption: `The products on ${order.po_number}`,
            columns: [{ label: "Product" }, { label: "Ordered", numeric: true }, { label: "Arrived", numeric: true }, { label: "Cost", numeric: true }, { label: "Worth", numeric: true }],
            rows: order.lines.map((line) => ({
              key: line.sku,
              detail: line.sku,
              cells: [line.name, `${whole(line.ordered)} ${line.unit}`, whole(line.arrived), money(line.unit_cost, currency), money(line.line_worth, currency)],
            })),
            foot: [{ text: "The whole order", span: 4 }, { text: money(order.worth, currency), numeric: true }],
          }}
        />
      </section>
      <section className="panel">
        <h2>Approval</h2>
        <p className="sub">{approvalInWords(order, currency)}</p>
        {order.cancellation ? (
          <p className="sub">
            Cancelled by {order.cancellation.by} on {dayOf(order.cancellation.at)}. The reason, as they wrote it: {JSON.stringify(order.cancellation.reason)}
          </p>
        ) : null}
        {order.note ? <p className="note">Note on the order, as a person in your company wrote it: {JSON.stringify(order.note)}</p> : null}
      </section>
      {order.deliveries.length > 0 ? (
        <section className="panel">
          <DataTable
            title="Deliveries"
            data={{
              caption: `The deliveries recorded on ${order.po_number}, oldest first`,
              columns: [{ label: "Day" }, { label: "Delivery note" }, { label: "Units", numeric: true }, { label: "Written down by" }],
              rows: order.deliveries.map((delivery) => ({ key: String(delivery.movement), cells: [day(delivery.moved_on), delivery.delivery_note, whole(delivery.units), delivery.recorded_by] })),
            }}
          />
        </section>
      ) : null}
      {can.approve ? <AskToApprove poNumber={order.po_number} host={host} /> : null}
    </>
  );
}

/** The way to an approval: the request goes into the chat, where the tool asks the person to confirm. Nothing is approved here. */
function AskToApprove({ poNumber, host }: { poNumber: string; host: Pick<Host<unknown>, "can" | "say"> }) {
  const [asked, setAsked] = useState<"not-yet" | "sent" | "refused">("not-yet");
  const words = `Approve ${poNumber}.`;
  if (!host.can.sendMessage) return <Notice kind="hint">To approve this order, type in the chat: {words}</Notice>;
  return (
    <section className="panel">
      <p className="sub">You may approve this order. The button puts the request into the chat, where you are asked to confirm before anything is approved.</p>
      <button type="button" disabled={asked === "sent"} onClick={async () => setAsked((await host.say(words)) ? "sent" : "refused")}>
        Ask to approve {poNumber}
      </button>
      {asked === "sent" ? <Notice kind="done">The request is in the chat. Nothing is approved until you confirm it there.</Notice> : null}
      {asked === "refused" ? <Notice kind="problem">The chat app did not take the message. Type it in the chat instead: {words}</Notice> : null}
    </section>
  );
}
