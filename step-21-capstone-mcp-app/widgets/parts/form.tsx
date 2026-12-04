// The form part: the reorder form, drawn on the screen of open_reorder_form
// (screens/reorder-form.tsx). It is the one approved part the dashboard never
// shows: a form ACTS, so it keeps its own tool and its own checks.
//
// The tool sends the company's suppliers, each with the products it is time
// to reorder. The person picks a supplier, changes the quantities, and sees
// what the order comes to and whether it would wait for a manager. The
// button asks the chat app to call create_purchase_order with exactly that.
//
// THE FORM IS A CONVENIENCE, NOT THE GUARD. create_purchase_order looks the
// supplier and every product up again in the caller's own company, copies
// each cost from the database and not from this page, and decides by the
// company's own limit whether the order needs a manager. A cost or a limit
// changed on this page would change nothing: the tool takes neither.
//
// ONE PRESS RECORDS ONE ORDER. The button is off while the call is on its
// way, and the form gives way to the recorded order when it comes back. When
// no answer comes back at all, the form does not say "nothing happened",
// because it cannot know that: the order may be there. It keeps the button
// off until the person has looked at today's orders for that supplier, which
// only reads. Only then does the form offer to record it.

import { useEffect, useRef, useState } from "react";
import { type OrdersPage, type ReorderForm, changedPurchaseOrderSchema, ordersPageSchema } from "../../src/widget-contract";
import { type Answered, orAskInChat } from "../answers";
import { count, money, whole } from "../format";
import type { Host } from "../host";
import { type Recorded, type Typed, attemptOf, inWords, orderOf, standingOf, startingQuantities, termsOf, toRecord, whatToExpect, worthOf, whereToLook } from "../reorder";
import { Notice } from "../ui";

type FormHost = Pick<Host<unknown>, "call" | "can" | "say" | "tellModel">;

/** The form itself, drawn from the company's suppliers and their products. */
export function Form({ form: latest, host }: { form: ReorderForm; host: FormHost }) {
  // The suppliers and products the form is working with. A newer answer from
  // the tool replaces them only while nothing is on its way or in doubt (see
  // the effect below), so the order on screen always has its own choices.
  const [form, setForm] = useState(latest);
  const [at, setAt] = useState(0);
  const supplier = form.suppliers[at];
  const [typed, setTyped] = useState<Typed>(() => (supplier ? startingQuantities(supplier) : {}));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<Recorded | null>(null);
  // The tool recorded the order, but this screen could not read it: the tool's own words.
  const [recordedUnread, setRecordedUnread] = useState<string | null>(null);
  // Nobody knows whether the order was recorded. While this is set, the button stays off.
  const [unsure, setUnsure] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [looked, setLooked] = useState<Answered<OrdersPage> | null>(null);
  const [handedOver, setHandedOver] = useState(false);
  // True from the press until the answer, so a second press in between does nothing.
  const onItsWay = useRef(false);

  const choose = (index: number, from: ReorderForm = form) => {
    const chosen = from.suppliers[index];
    setAt(index);
    setTyped(chosen ? startingQuantities(chosen) : {});
    setProblem(null);
    setHandedOver(false);
  };

  const startAgain = () => {
    setRecorded(null);
    setRecordedUnread(null);
    setUnsure(null);
    setLooked(null);
    setForm(latest);
    choose(0, latest);
  };

  // A new answer from the tool is a new form: it replaces what is on screen.
  // Not while an order is on its way, in doubt or on show, though.
  const idle = !busy && unsure === null && recorded === null && recordedUnread === null;
  useEffect(() => {
    if (latest === form || !idle) return;
    setForm(latest);
    choose(0, latest);
    // "choose" reads nothing that changes between two answers of the tool.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  }, [latest, form, idle]);

  if (!supplier) {
    return (
      <>
        <h1>Reorder</h1>
        <Notice kind="hint">
          {form.supplier_search !== null
            ? `No supplier your company still buys from has a name that contains "${form.supplier_search}". Ask in the chat to open the form again with another name, or with none.`
            : "Your company has no supplier with products to reorder yet. A manager adds suppliers and products first."}
        </Notice>
      </>
    );
  }
  if (recorded) return <Receipt recorded={recorded} onAnother={startAgain} />;
  if (recordedUnread) {
    return (
      <>
        <h1>The order is recorded</h1>
        <Notice kind="done">{recordedUnread}</Notice>
        <div className="foot">
          <span className="grow" />
          <button type="button" onClick={startAgain}>
            Enter another order
          </button>
        </div>
      </>
    );
  }

  const { lines, problems } = orderOf(supplier, typed);
  const worth = worthOf(lines);
  const { currency } = form;

  /** `afterLooking`: the person has looked for the order and it is not there, so the doubt is over. */
  async function record(afterLooking = false) {
    if (!supplier || onItsWay.current || (unsure !== null && !afterLooking) || problems.length > 0) return;
    onItsWay.current = true;
    setBusy(true);
    setUnsure(null);
    setLooked(null);
    setProblem(null);
    // "patient": a call that records something is waited for much longer than one that reads.
    const attempt = attemptOf(await host.call("create_purchase_order", toRecord(supplier, lines), changedPurchaseOrderSchema, { patient: true }));
    onItsWay.current = false;
    setBusy(false);

    // The model did not make this call, so it is told how it ended.
    if (attempt.ended === "recorded") {
      const { order } = attempt.order;
      setRecorded(attempt.order);
      await host.tellModel(`On the reorder form, the user recorded purchase order ${order.po_number} for ${order.supplier}, worth ${money(order.worth, attempt.order.currency)}. ${standingOf(order, attempt.order.currency)}`);
    } else if (attempt.ended === "recorded-unread") {
      setRecordedUnread(attempt.words);
      await host.tellModel(`On the reorder form, the user recorded a purchase order for ${supplier.supplier}. list_purchase_orders with that supplier shows it.`);
    } else if (attempt.ended === "not-recorded") {
      setProblem(attempt.words);
    } else {
      setUnsure(attempt.words);
      await host.tellModel(
        `On the reorder form, the user pressed the button to record a purchase order for ${supplier.supplier}. It is not known whether it was recorded: it may or may not have been. Before recording it again, look for it with list_purchase_orders for that supplier and today.`,
      );
    }
  }

  /** Looks at the newest orders for this supplier, where the order in doubt would be (see whereToLook). Only reads. */
  async function lookForIt() {
    if (!supplier || looking) return;
    setLooking(true);
    setLooked(await host.call("list_purchase_orders", whereToLook(supplier, form), ordersPageSchema));
    setLooking(false);
  }

  /** The person says one of the orders that were found is theirs: the doubt is over, and nothing is recorded again. */
  const itIsThere = async () => {
    setUnsure(null);
    setLooked(null);
    setTyped(startingQuantities(supplier));
    await host.tellModel(`On the reorder form, the purchase order for ${supplier.supplier} turned out to be recorded already. Do not record it again.`);
  };

  /** Where the screen may not call a tool, the order goes into the chat in words, as if the person had typed it. */
  async function handOver() {
    if (!supplier || onItsWay.current || handedOver || problems.length > 0) return;
    onItsWay.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await host.say(inWords(supplier, lines));
    onItsWay.current = false;
    setBusy(false);
    if (sent) setHandedOver(true);
    else setProblem("The chat app did not confirm that it took the message. If the order is not in the chat, type it there instead.");
  }

  // NOT A <form> THAT IS SUBMITTED. The frame a screen runs in may forbid
  // submitting forms altogether, and then a submit button does nothing, with
  // no error to see. So the button below is a plain button with a click
  // handler, and nothing here depends on a form being submitted.
  return (
    <section aria-label="Reorder">
      <h1>Reorder</h1>
      <p className="sub">
        {count(form.to_reorder, "product")} to reorder
        {form.supplier_search !== null ? `, suppliers whose name contains "${form.supplier_search}"` : ""}
      </p>
      {form.rules.length > 0 ? (
        <>
          <h2>Your company's reorder rules</h2>
          <ol className="best">
            {form.rules.map((rule) => (
              <li key={rule}>{JSON.stringify(rule)}</li>
            ))}
          </ol>
          <p className="note">As a manager of your company wrote them. The form does not apply them: check your order against them.</p>
        </>
      ) : null}

      {/* While a call is on its way, or its outcome is not known, the form stays as it was sent:
          what is on screen is then the order in question, and nothing else. */}
      <fieldset disabled={busy || unsure !== null}>
        <div className="fields">
          <div>
            <label htmlFor="supplier">Supplier</label>
            <select id="supplier" value={at} onChange={(event) => choose(Number(event.target.value))}>
              {form.suppliers.map((one, index) => (
                <option key={one.supplier} value={index}>
                  {one.supplier} ({count(one.products.filter((product) => product.time_to_reorder).length, "product")} to reorder)
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="sub">{termsOf(supplier, currency)}</p>
        {supplier.note ? <p className="note">Note about the supplier, as a person in your company wrote it: {JSON.stringify(supplier.note)}</p> : null}
        {form.more ? <Notice kind="hint">Your company has more products than are listed. Name a supplier in the chat to open the form for that supplier only.</Notice> : null}

        <div className="scroll">
          <table className="lines">
            <caption className="unseen">The products your company buys from {supplier.supplier}</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col" className="num">
                  On hand
                </th>
                <th scope="col" className="num">
                  On order
                </th>
                <th scope="col" className="num">
                  Reorder at
                </th>
                <th scope="col" className="num">
                  Cost
                </th>
                <th scope="col" className="num">
                  Quantity
                </th>
                <th scope="col" className="num">
                  Line worth
                </th>
              </tr>
            </thead>
            <tbody>
              {supplier.products.map((product) => {
                const line = lines.find((one) => one.sku === product.sku);
                return (
                  <tr key={product.sku}>
                    <th scope="row">
                      {product.name}
                      <small>
                        {product.sku}
                        {product.time_to_reorder ? " · time to reorder" : ""}
                      </small>
                    </th>
                    <td className="num">
                      {whole(product.on_hand)} {product.unit}
                    </td>
                    <td className="num">{whole(product.on_order)}</td>
                    <td className="num">{whole(product.reorder_level)}</td>
                    <td className="num">{money(product.unit_cost, currency)}</td>
                    <td className="num">
                      <input
                        aria-label={`Quantity of ${product.name} to order`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        value={typed[product.sku] ?? ""}
                        onChange={(event) => setTyped({ ...typed, [product.sku]: event.target.value })}
                      />
                    </td>
                    <td className="num">{line ? money(line.worth, currency) : ""}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={6}>
                  The order: {count(lines.length, "product")}, {whole(lines.reduce((sum, line) => sum + line.quantity, 0))} units
                </td>
                <td className="num">{money(worth, currency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </fieldset>

      {lines.length > 0 ? (
        <ul className="todo">
          {whatToExpect(worth, supplier, form.approval.limit, currency).map((words) => (
            <li key={words}>{words}</li>
          ))}
          <li>The costs are today's, as the form was sent them. The server copies each product's cost again when it records the order.</li>
        </ul>
      ) : null}
      {problems.length > 0 ? (
        <ul className="todo">
          {problems.map((words) => (
            <li key={words}>{words}</li>
          ))}
        </ul>
      ) : null}

      <div className="foot">
        <span className="grow" />
        {host.can.callTools ? (
          <button type="button" className="main" onClick={() => record()} disabled={busy || unsure !== null || problems.length > 0}>
            {busy ? "Recording…" : `Record the order for ${supplier.supplier}`}
          </button>
        ) : host.can.sendMessage ? (
          <button type="button" className="main" onClick={handOver} disabled={busy || handedOver || problems.length > 0}>
            {handedOver ? "The order is in the chat" : "Put the order into the chat"}
          </button>
        ) : null}
      </div>
      {!host.can.callTools && !host.can.sendMessage && problems.length === 0 ? <Notice kind="hint">This chat app does not let a screen record an order. Type it in the chat: {inWords(supplier, lines)}</Notice> : null}
      {handedOver ? <Notice kind="done">The order is in the chat, in words. Nothing is recorded until the assistant records it there.</Notice> : null}
      {problem ? <Notice kind="problem">{problem}</Notice> : null}
      {unsure !== null ? (
        <Unsure words={unsure} supplier={supplier.supplier} currency={currency} looking={looking} looked={looked} canLook={host.can.callTools} onLook={lookForIt} onThere={itIsThere} onRecord={() => record(true)} />
      ) : null}
    </section>
  );
}

/** What the form shows when nobody knows whether the order was recorded: the way to find out, and only then the way to record it. */
export function Unsure(props: {
  words: string;
  supplier: string;
  currency: string | null;
  looking: boolean;
  looked: Answered<OrdersPage> | null;
  canLook: boolean;
  onLook: () => void;
  onThere: () => void;
  onRecord: () => void;
}) {
  const { words, supplier, currency, looking, looked, canLook, onLook, onThere, onRecord } = props;
  const found = looked?.kind === "data" ? looked.data.orders : null;
  return (
    <section className="unsure" aria-label="An order that may or may not be recorded">
      <Notice kind="problem">{words}</Notice>
      <p className="sub">Look at today's orders for {supplier} before you record it again: the same order twice is two orders.</p>
      {canLook ? (
        <button type="button" onClick={onLook} disabled={looking}>
          {looking ? "Looking…" : `Show today's orders for ${supplier}`}
        </button>
      ) : (
        <Notice kind="hint">Ask in the chat for today's purchase orders for {supplier}.</Notice>
      )}
      {looked && looked.kind !== "data" ? <Notice kind="problem">{orAskInChat(looked)}</Notice> : null}
      {found && found.length === 0 ? (
        <>
          <Notice kind="hint">No order for {supplier} is recorded today. The order was not recorded.</Notice>
          <button type="button" className="main" onClick={onRecord}>
            Record the order now
          </button>
        </>
      ) : null}
      {found && found.length > 0 ? (
        <>
          <ul className="best">
            {found.map((order) => (
              <li key={order.po_number}>
                {order.po_number}: {count(order.products, "product")}, {whole(order.units)} units <span className="amount">{money(order.worth, currency)}</span>, asked for by {order.requested_by}
              </li>
            ))}
          </ul>
          <div className="foot">
            <button type="button" onClick={onThere}>
              One of these is my order
            </button>
            <button type="button" onClick={onRecord}>
              None of these is it: record the order
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

/** The recorded order, in place of the form. */
export function Receipt({ recorded, onAnother }: { recorded: Recorded; onAnother: () => void }) {
  const { order, currency, warnings } = recorded;
  return (
    <section aria-label="The recorded order">
      <h1>{order.po_number} is recorded</h1>
      <p className="sub">
        {order.supplier}, worth {money(order.worth, currency)}. {standingOf(order, currency)}
      </p>
      <ul className="best">
        {order.lines.map((line) => (
          <li key={line.sku}>
            {whole(line.ordered)} {line.unit} of {line.name} <span className="amount">{money(line.line_worth, currency)}</span>
          </li>
        ))}
      </ul>
      {warnings.map((words) => (
        <Notice key={words} kind="hint">
          {words}
        </Notice>
      ))}
      <div className="foot">
        <span className="grow" />
        <button type="button" onClick={onAnother}>
          Enter another order
        </button>
      </div>
    </section>
  );
}
