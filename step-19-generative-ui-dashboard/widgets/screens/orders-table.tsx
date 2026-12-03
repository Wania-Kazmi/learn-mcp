// The orders table: the screen of list_orders.
//
// It draws the page of orders the tool sent. "Show more" asks the chat app
// to call list_orders again with the cursor of the page on screen, and adds
// the next page under it. The cursor is sealed by the server for one
// company, one person and this one tool, so a screen cannot page into
// anybody else's orders: it can only send back what it was given.

import { useEffect, useRef, useState } from "react";
import { type OrdersPage, ordersPageSchema } from "../../src/widget-contract";
import { orAskInChat } from "../answers";
import { count, dates, day, rupees, whole } from "../format";
import { type Host, useHost } from "../host";
import { DataTable } from "../parts/data-table";
import { Notice, Shell } from "../ui";

export function OrdersTable() {
  const host = useHost("orders-table", ordersPageSchema);
  return (
    <Shell host={host} title="Orders" waiting="Loading the orders…">
      {(first) => <Table first={first} host={host} />}
    </Shell>
  );
}

/** The table's columns, in the order of a row's cells. */
const ORDER_COLUMNS = [
  { label: "Order" },
  { label: "Day" },
  { label: "Customer" },
  { label: "City" },
  { label: "Products", numeric: true },
  { label: "Units", numeric: true },
  { label: "Total", numeric: true },
];

/** The search in words: "all time", "1 Oct 2026 to 31 Oct 2026, customer contains "traders"". */
function searchInWords(search: OrdersPage["search"]): string {
  return [
    dates(search.from_date, search.to_date),
    ...(search.customer ? [`customer contains "${search.customer}"`] : []),
    ...(search.product ? [`product contains "${search.product}"`] : []),
  ].join(", ");
}

/** The table itself, drawn from one page of orders. */
export function Table({ first, host }: { first: OrdersPage; host: Host<OrdersPage> }) {
  const [orders, setOrders] = useState(first.orders);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Which search is on screen, counted up with each new one.
  const search = useRef(0);

  // A new result from the tool is a new search: it replaces what is on screen.
  useEffect(() => {
    search.current += 1;
    setOrders(first.orders);
    setCursor(first.nextCursor);
    setProblem(null);
    setBusy(false);
  }, [first]);

  async function showMore() {
    if (!cursor || busy) return;
    const asked = search.current;
    setBusy(true);
    setProblem(null);
    // The cursor alone: it remembers the search and the page length.
    const next = await host.call("list_orders", { cursor }, ordersPageSchema);
    // A new search arrived while this page was on its way. The page belongs
    // to the old search, so it is dropped, not added under the new one.
    if (asked !== search.current) return;
    setBusy(false);
    if (next.kind === "data") {
      setOrders((shown) => [...shown, ...next.data.orders]);
      setCursor(next.data.nextCursor);
    } else {
      setProblem(orAskInChat(next));
    }
  }

  const { matching } = first;
  if (matching.orders === 0) {
    return (
      <>
        <h1>Orders</h1>
        <p className="sub">{searchInWords(first.search)}</p>
        <Notice kind="hint">No orders match this search.</Notice>
      </>
    );
  }

  const shownTotal = orders.reduce((sum, order) => sum + order.total, 0);
  return (
    <>
      <h1>Orders</h1>
      <p className="sub">
        {count(matching.orders, "order")} worth {rupees(matching.revenue)}, {searchInWords(first.search)}
      </p>
      <DataTable
        data={{
          caption: "The company's orders, newest first",
          columns: ORDER_COLUMNS,
          rows: orders.map((order) => ({
            key: order.order_no,
            cells: [order.order_no, day(order.ordered_on), order.customer, order.city, whole(order.products), whole(order.units), rupees(order.total)],
          })),
          foot: [{ text: `The ${count(orders.length, "order")} shown`, span: 6 }, { text: rupees(shownTotal), numeric: true }],
        }}
      />
      <div className="foot">
        <span className="grow">
          Showing {whole(orders.length)} of {whole(matching.orders)}
        </span>
        {cursor && host.can.callTools ? (
          <button type="button" onClick={showMore} disabled={busy}>
            {busy ? "Loading…" : "Show more"}
          </button>
        ) : null}
      </div>
      {cursor && !host.can.callTools ? <Notice kind="hint">There are more orders. Ask for the next page in the chat.</Notice> : null}
      {problem ? <Notice kind="problem">{problem}</Notice> : null}
    </>
  );
}
