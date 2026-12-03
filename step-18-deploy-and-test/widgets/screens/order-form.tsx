// The order form: the screen of open_order_form.
//
// The tool sends the company's customers and products. The person picks a
// customer, the products and the quantities, and sees what it comes to. The
// button asks the chat app to call create_order with exactly that.
//
// THE FORM IS A CONVENIENCE, NOT THE GUARD. create_order looks the customer
// and every product up again in the caller's own company, takes the prices
// from the database and not from this page, and refuses what is wrong. A
// price changed on this page would change nothing: the tool takes no price.
//
// ONE PRESS RECORDS ONE ORDER. The button is off while the call is on its
// way, and the form gives way to the recorded order when it comes back. When
// no answer comes back at all, the form does not say "nothing happened",
// because it cannot know that: the order may be there. It keeps the button
// off and looks for that very order in the company's records, by its
// customer, its day and its lines (see attemptOf and findTheOrder in
// draft.ts). Only when it is not there does the form offer to record it.

import { useEffect, useMemo, useRef, useState } from "react";
import { MOST_LINES_ON_AN_ORDER, MOST_UNITS_ON_A_LINE, type OrderFormData, type RecordedOrder, orderFormSchema, recordedOrderSchema } from "../../src/widget-contract";
import { type Draft, type Looked, attemptOf, customerLabels, customerOf, draftTotal, findTheOrder, inWords, lineTotal, newDraft, problemsOf, sentOf, toRecord } from "../draft";
import { day, rupees, whole } from "../format";
import { type Host, useHost } from "../host";
import { Notice, Shell } from "../ui";

export function OrderForm() {
  const host = useHost("order-form", orderFormSchema);
  return (
    <Shell host={host} title="New order" waiting="Loading your customers and products…">
      {(form) => <Form form={form} host={host} />}
    </Shell>
  );
}

/** The form itself, drawn from the company's customers and products. */
export function Form({ form: latest, host }: { form: OrderFormData; host: Host<OrderFormData> }) {
  // The customers and products the form is working with. A newer answer from
  // the tool replaces them only while nothing is on its way or in doubt (see
  // the effect below), so the order on screen always has its own choices.
  const [form, setForm] = useState(latest);
  const [draft, setDraft] = useState<Draft>(() => newDraft(latest));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<RecordedOrder | null>(null);
  // The tool recorded the order, but this screen could not read it: the tool's own words.
  const [recordedUnread, setRecordedUnread] = useState<string | null>(null);
  // Nobody knows whether the order was recorded. While this is set, the button stays off.
  const [unsure, setUnsure] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [handedOver, setHandedOver] = useState(false);
  // True from the press until the answer, so a second press in between does nothing.
  const onItsWay = useRef(false);
  const labels = useMemo(() => customerLabels(form), [form]);

  const startAgain = () => {
    setRecorded(null);
    setRecordedUnread(null);
    setUnsure(null);
    setLooked(null);
    setProblem(null);
    setHandedOver(false);
    setForm(latest);
    setDraft(newDraft({ ...latest, customer: null }));
  };

  // A new answer from the tool is a new form: it replaces what is on screen.
  // Not while an order is on its way, in doubt or on show, though.
  const idle = !busy && unsure === null && recorded === null && recordedUnread === null;
  useEffect(() => {
    if (latest === form || !idle) return;
    setForm(latest);
    setDraft(newDraft(latest));
    setProblem(null);
    setHandedOver(false);
  }, [latest, form, idle]);

  if (form.customers.length === 0 || form.products.length === 0) {
    return (
      <>
        <h1>New order</h1>
        {form.customers.length === 0 && form.customerSearch !== null ? (
          // The company has customers. None of them fits the name the form was opened with.
          <Notice kind="hint">No customer's name contains "{form.customerSearch}". Ask in the chat to open the form again with another name, or with none.</Notice>
        ) : (
          <Notice kind="hint">Your company has no {form.customers.length === 0 ? "customers" : "products"} yet, so there is nothing to order.</Notice>
        )}
      </>
    );
  }
  if (recorded) return <Receipt order={recorded} onAnother={startAgain} />;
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

  const problems = problemsOf(draft, form);
  const customer = customerOf(draft, form);
  const setLine = (index: number, change: Partial<Draft["lines"][number]>) =>
    setDraft((before) => ({ ...before, lines: before.lines.map((line, at) => (at === index ? { ...line, ...change } : line)) }));

  /** `afterLooking`: the form has looked for the order and it is not there, so the doubt is over. */
  async function record(afterLooking = false) {
    if (onItsWay.current || (unsure !== null && !afterLooking) || problems.length > 0) return;
    onItsWay.current = true;
    setBusy(true);
    setUnsure(null);
    setLooked(null);
    setProblem(null);
    // "patient": a call that records something is waited for much longer than one that reads.
    const attempt = attemptOf(await host.call("create_order", toRecord(draft), recordedOrderSchema, { patient: true }));
    onItsWay.current = false;
    setBusy(false);

    // The model did not make this call, so it is told how it ended.
    const whose = `for ${customer?.name ?? draft.customer}, dated ${draft.orderedOn}`;
    if (attempt.ended === "recorded") {
      const { order } = attempt;
      setRecorded(order);
      await host.tellModel(`On the order form, the user recorded order ${order.order_no} for ${order.customer}, dated ${order.ordered_on}, worth ${rupees(order.total)}.`);
    } else if (attempt.ended === "recorded-unread") {
      setRecordedUnread(attempt.words);
      await host.tellModel(`On the order form, the user recorded an order ${whose}. list_orders with that customer and that day shows it.`);
    } else if (attempt.ended === "not-recorded") {
      setProblem(attempt.words);
    } else {
      setUnsure(attempt.words);
      await host.tellModel(
        `On the order form, the user pressed the button to record an order ${whose}. It is not known whether it was recorded: it may or may not have been. Before recording it again, look for it with list_orders for that customer, with from_date and to_date both set to ${draft.orderedOn}.`,
      );
    }
  }

  /** Looks for the order in doubt in the company's records. Only reads. */
  async function lookForIt() {
    const sent = sentOf(draft, form);
    if (!sent || looking) return;
    setLooking(true);
    setLooked(await findTheOrder(sent, host.call));
    setLooking(false);
  }

  /** The person says the order that was found is the one: the doubt is over, and the form ends where a recorded order always ends. */
  async function itIsThere() {
    const order = looked?.found === "there" ? looked.orders[0] : undefined;
    if (!order) return;
    setUnsure(null);
    setLooked(null);
    setRecorded({ ...order, largeSale: null, salesThreshold: null });
    await host.tellModel(`On the order form, the order for ${order.customer}, dated ${order.ordered_on}, turned out to be recorded: it is order ${order.order_no}, worth ${rupees(order.total)}. Do not record it again.`);
  }

  async function handOver() {
    if (onItsWay.current || handedOver || problems.length > 0) return;
    onItsWay.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await host.say(inWords(draft, form));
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
    <section aria-label="New order">
      <h1>New order</h1>
      {/* While a call is on its way, or its outcome is not known, the form stays as it was sent:
          what is on screen is then the order in question, and nothing else. */}
      <fieldset disabled={busy || unsure !== null}>
      <div className="fields">
        <div>
          <label htmlFor="customer">Customer</label>
          <select id="customer" value={draft.customer} onChange={(event) => setDraft({ ...draft, customer: event.target.value })}>
            <option value="">Choose a customer</option>
            {form.customers.map((one, at) => (
              // The email tells two customers of the same name apart. The name could not.
              <option key={one.email} value={one.email}>
                {labels[at]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="day">Day of the order</label>
          <input id="day" type="date" value={draft.orderedOn} min={form.orderedOn.earliest} max={form.orderedOn.latest} onChange={(event) => setDraft({ ...draft, orderedOn: event.target.value })} />
        </div>
      </div>
      {form.moreCustomers ? <Notice kind="hint">Only the first {whole(form.customers.length)} customers are listed. Name the customer in the chat to open the form with them.</Notice> : null}

      <div className="scroll">
        <table className="lines">
          <caption className="unseen">The products on the order</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Price</th>
              <th scope="col" className="num">Quantity</th>
              <th scope="col" className="num">Line total</th>
              <th scope="col">
                <span className="unseen">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {draft.lines.map((line, index) => {
              const product = form.products.find((candidate) => candidate.name === line.product);
              const total = lineTotal(line, form);
              return (
                // A line has no name of its own until a product is chosen, so its place is its key.
                <tr key={index}>
                  <td>
                    <select aria-label={`Product on line ${index + 1}`} value={line.product} onChange={(event) => setLine(index, { product: event.target.value })}>
                      <option value="">Choose a product</option>
                      {form.products.map((candidate) => (
                        <option key={candidate.name} value={candidate.name}>
                          {candidate.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="num">{product ? rupees(product.list_price) : ""}</td>
                  <td className="num">
                    <input aria-label={`Quantity on line ${index + 1}`} type="number" inputMode="numeric" min={1} max={MOST_UNITS_ON_A_LINE} step={1} value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} />
                  </td>
                  <td className="num">{total === null ? "" : rupees(total)}</td>
                  <td>
                    <button type="button" aria-label={`Remove line ${index + 1}`} disabled={draft.lines.length === 1} onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, at) => at !== index) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Total at today's list prices</td>
              <td className="num">{rupees(draftTotal(draft, form))}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {form.moreProducts ? <Notice kind="hint">Only the first {whole(form.products.length)} products are listed.</Notice> : null}

      <div className="foot">
        <button type="button" disabled={draft.lines.length >= MOST_LINES_ON_AN_ORDER} onClick={() => setDraft({ ...draft, lines: [...draft.lines, { product: "", quantity: "1" }] })}>
          Add a product
        </button>
        <span className="grow" />
        {host.can.callTools ? (
          <button type="button" className="main" disabled={busy || unsure !== null || problems.length > 0} onClick={() => void record()}>
            {busy ? "Recording…" : "Record the order"}
          </button>
        ) : host.can.sendMessage ? (
          <button type="button" className="main" disabled={busy || handedOver || problems.length > 0} onClick={() => void handOver()}>
            {busy ? "Sending…" : handedOver ? "Sent to the chat" : "Send to the chat to record"}
          </button>
        ) : null}
      </div>
      </fieldset>

      {problems.length > 0 ? (
        <ul className="todo" aria-label="Still to do before the order can be recorded">
          {problems.map((todo) => (
            <li key={todo}>{todo}</li>
          ))}
        </ul>
      ) : null}
      {!host.can.callTools && !host.can.sendMessage ? <Notice kind="hint">This chat app does not let a screen record an order. Type the order in the chat instead.</Notice> : null}
      {problem ? <Notice kind="problem">{problem}</Notice> : null}
      {unsure !== null ? <Unsure words={unsure} looking={looking} looked={looked} onLook={() => void lookForIt()} onThere={() => void itIsThere()} onRecord={() => void record(true)} onLeave={startAgain} /> : null}
    </section>
  );
}

/**
 * What the form shows when nobody knows whether the order was recorded: the
 * reason, and a button that looks for the order in the company's records.
 *
 * Recording it again is offered only once the form has looked. What the
 * button then says depends on what was found, so that a person always knows
 * what they are deciding:
 *
 *   no such order           "Record it now"
 *   an order just like it   "That is it", or "It is an earlier order: record
 *                           this one too". The form cannot tell a second
 *                           order from the first when both have the same
 *                           lines. The person can.
 *   could not look          "It is not there: record it", after being sent
 *                           to the chat to look there.
 */
export function Unsure(props: {
  words: string;
  looking: boolean;
  /** What looking found: nothing yet, an order like it, no such order, or "this screen cannot tell" with the reason. */
  looked: Looked | null;
  onLook: () => void;
  onThere: () => void;
  onRecord: () => void;
  onLeave: () => void;
}) {
  const { words, looking, looked } = props;
  const there = looked?.found === "there" ? looked.orders : [];
  return (
    <div className="unsure" role="group" aria-label="Was the order recorded?">
      <Notice kind="problem">{words}</Notice>
      {looked === null ? <p className="sub">Look for it before you record it again, or it could be recorded twice. If you pressed the button only a moment ago, wait a little first.</p> : null}
      {looked?.found === "not-there" ? <Notice kind="hint">This customer has no order of that day with these products and quantities. It was not recorded.</Notice> : null}
      {there.length === 1 ? (
        <Notice kind="done">
          Order {there[0]?.order_no} of this customer, dated {day(there[0]?.ordered_on ?? "")}, has exactly these products and quantities, and is worth {rupees(there[0]?.total ?? 0)}. Unless you had recorded the same order before, that is this one.
        </Notice>
      ) : null}
      {there.length > 1 ? (
        <Notice kind="done">
          {whole(there.length)} orders of this customer, dated {day(there[0]?.ordered_on ?? "")}, have exactly these products and quantities: {there.map((order) => order.order_no).join(", ")}. The newest is {there[0]?.order_no}. Unless you had recorded
          the same order {whole(there.length)} times before, that is this one.
        </Notice>
      ) : null}
      {looked?.found === "cannot-tell" ? (
        <Notice kind="problem">{looked.words} Ask in the chat for this customer's orders of that day, and look there before you record it again.</Notice>
      ) : null}
      <div className="foot">
        <button type="button" disabled={looking} onClick={props.onLook}>
          {looking ? "Looking…" : looked === null ? "Look for this order" : "Look again"}
        </button>
        <span className="grow" />
        <button type="button" onClick={props.onLeave}>
          Leave it: start a new order
        </button>
        {there.length > 0 ? (
          <button type="button" className="main" disabled={looking} onClick={props.onThere}>
            That is it: show order {there[0]?.order_no}
          </button>
        ) : null}
        {/* Off until the form has looked. Then it says what the person is deciding. */}
        <button type="button" className={looked?.found === "not-there" ? "main" : undefined} disabled={looked === null || looking} onClick={props.onRecord}>
          {there.length > 0 ? "It is an earlier order: record this one too" : looked?.found === "cannot-tell" ? "It is not there: record it" : "Record it now"}
        </button>
      </div>
    </div>
  );
}

/** The order as the server recorded it: its number, its lines at the prices the server took, and its total. */
export function Receipt({ order, onAnother }: { order: RecordedOrder; onAnother: () => void }) {
  return (
    <>
      <h1>Order {order.order_no} is recorded</h1>
      <p className="sub">
        {order.customer} ({order.city}), {day(order.ordered_on)}
      </p>
      <div className="scroll">
        <table>
          <caption className="unseen">The lines of the recorded order</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Quantity</th>
              <th scope="col" className="num">Price</th>
              <th scope="col" className="num">Line total</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.product}>
                <th scope="row">{line.product}</th>
                <td className="num">{whole(line.quantity)}</td>
                <td className="num">{rupees(line.unit_price)}</td>
                <td className="num">{rupees(line.line_total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Total</td>
              <td className="num">{rupees(order.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {order.largeSale ? <Notice kind="done">This is a large sale for your company: it is over {rupees(order.salesThreshold ?? 0)}.</Notice> : null}
      <div className="foot">
        <span className="grow" />
        <button type="button" onClick={onAnother}>
          Enter another order
        </button>
      </div>
    </>
  );
}
