// The stock table: the screen of list_stock.
//
// It draws the page of products the tool sent. "Show more" asks the chat app
// to call list_stock again with the cursor of the page on screen, and adds
// the next page under it. The cursor is sealed by the server for one
// company, one person and this one tool, so a screen cannot page into
// anybody else's stock: it can only send back what it was given.
//
// Built from the approved parts (parts/): the table. Every value is written
// as text.

import { useEffect, useRef, useState } from "react";
import { type StockPage, stockPageSchema } from "../../src/widget-contract";
import { orAskInChat } from "../answers";
import { count, money, whole } from "../format";
import { type Host, useHost } from "../host";
import { DataTable } from "../parts/data-table";
import { Notice, Shell } from "../ui";

export function StockTableScreen() {
  const host = useHost("stock-table", stockPageSchema);
  return (
    <Shell host={host} title="Stock" waiting="Loading the stock…">
      {(first) => <StockTable first={first} host={host} />}
    </Shell>
  );
}

/** The table's columns, in the order of a row's cells. */
const COLUMNS = [
  { label: "Product" },
  { label: "Supplier" },
  { label: "On hand", numeric: true },
  { label: "On order", numeric: true },
  { label: "Reorder at", numeric: true },
  { label: "Worth", numeric: true },
];

/** The search in words: "every product", "low stock only, supplier contains "ravi"". */
export function searchInWords(search: StockPage["search"]): string {
  const parts = [
    ...(search.only_low ? ["low stock only"] : []),
    ...(search.search ? [`name or code contains "${search.search}"`] : []),
    ...(search.category ? [`category contains "${search.category}"`] : []),
    ...(search.supplier ? [`supplier contains "${search.supplier}"`] : []),
    ...(search.include_inactive ? ["with products that are switched off"] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "every product";
}

/** What is on hand of a product, with its unit, and a word when that is low or the product is switched off. */
const onHand = (row: StockPage["products"][number]): string => `${whole(row.on_hand)} ${row.unit}${row.low ? " (low)" : ""}${row.active ? "" : " (switched off)"}`;

/** The table itself, drawn from one page of products. */
export function StockTable({ first, host }: { first: StockPage; host: Pick<Host<StockPage>, "call" | "can"> }) {
  const [products, setProducts] = useState(first.products);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Which search is on screen, counted up with each new one.
  const search = useRef(0);

  // A new result from the tool is a new search: it replaces what is on screen.
  useEffect(() => {
    search.current += 1;
    setProducts(first.products);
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
    const next = await host.call("list_stock", { cursor }, stockPageSchema);
    // A new search arrived while this page was on its way. The page belongs
    // to the old search, so it is dropped, not added under the new one.
    if (asked !== search.current) return;
    setBusy(false);
    if (next.kind === "data") {
      setProducts((shown) => [...shown, ...next.data.products]);
      setCursor(next.data.nextCursor);
    } else {
      setProblem(orAskInChat(next));
    }
  }

  const { matching, currency } = first;
  if (matching.products === 0) {
    return (
      <>
        <h1>Stock</h1>
        <p className="sub">{searchInWords(first.search)}</p>
        <Notice kind="hint">No products match this search.</Notice>
      </>
    );
  }

  const shownWorth = products.reduce((sum, product) => sum + product.value, 0);
  return (
    <>
      <h1>Stock</h1>
      <p className="sub">
        {count(matching.products, "product")}, {whole(matching.units)} units on hand worth {money(matching.value, currency)}, {whole(matching.low)} low: {searchInWords(first.search)}
      </p>
      <DataTable
        data={{
          caption: "The company's products, by name, with what is on hand of each",
          columns: COLUMNS,
          rows: products.map((product) => ({
            key: product.sku,
            // The code goes under the name, not in a column of its own, so that the worth still fits a narrow frame.
            detail: product.sku,
            cells: [product.name, product.supplier, onHand(product), whole(product.on_order), whole(product.reorder_level), money(product.value, currency)],
          })),
          foot: [{ text: `The ${count(products.length, "product")} shown`, span: 5 }, { text: money(shownWorth, currency), numeric: true }],
        }}
      />
      <div className="foot">
        <span className="grow">
          Showing {whole(products.length)} of {whole(matching.products)}
        </span>
        {cursor && host.can.callTools ? (
          <button type="button" onClick={showMore} disabled={busy}>
            {busy ? "Loading…" : "Show more"}
          </button>
        ) : null}
      </div>
      {cursor && !host.can.callTools ? <Notice kind="hint">There are more products. Ask for the next page in the chat.</Notice> : null}
      {problem ? <Notice kind="problem">{problem}</Notice> : null}
    </>
  );
}
