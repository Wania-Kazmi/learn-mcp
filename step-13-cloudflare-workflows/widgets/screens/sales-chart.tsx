// The sales chart: the screen of get_sales_summary.
//
// It draws one bar for each group the tool sent, with the totals above. The
// three buttons ask the chat app to call get_sales_summary again for the
// same days, split another way.
//
// Every bar has its amount written on it, so the chart can be read without
// seeing the bars at all: by a screen reader, or in a print.

import { useEffect, useRef, useState } from "react";
import { SUMMARY_GROUPINGS, type SalesSummary, type SummaryGrouping, salesSummarySchema } from "../../src/widget-contract";
import { orAskInChat } from "../answers";
import { askAgain, barsOf, headingOf } from "../chart";
import { count, dates, rupees, whole } from "../format";
import { type Host, useHost } from "../host";
import { Notice, Shell } from "../ui";

export function SalesChart() {
  const host = useHost("sales-chart", salesSummarySchema);
  return (
    <Shell host={host} title="Sales" waiting="Adding up the sales…">
      {(first) => <Chart first={first} host={host} />}
    </Shell>
  );
}

/** The chart itself, drawn from one summary. */
export function Chart({ first, host }: { first: SalesSummary; host: Host<SalesSummary> }) {
  const [summary, setSummary] = useState(first);
  const [asking, setAsking] = useState<SummaryGrouping | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Which summary from the chat is on screen, counted up with each new one.
  const shown = useRef(0);

  useEffect(() => {
    shown.current += 1;
    setSummary(first);
    setProblem(null);
    setAsking(null);
  }, [first]);

  async function splitBy(groupBy: SummaryGrouping) {
    if (asking || groupBy === summary.groupBy) return;
    const asked = shown.current;
    setAsking(groupBy);
    setProblem(null);
    const next = await host.call("get_sales_summary", askAgain(summary, groupBy), salesSummarySchema);
    // A new summary arrived from the chat while this one was on its way: the newer one stays.
    if (asked !== shown.current) return;
    setAsking(null);
    if (next.kind === "data") setSummary(next.data);
    else setProblem(orAskInChat(next));
  }

  const { totals, notShown } = summary;
  const bars = barsOf(summary);
  return (
    <>
      <h1>{headingOf(summary)}</h1>
      <p className="sub">{dates(summary.dates.from_date, summary.dates.to_date)}</p>

      <dl className="stats">
        <div>
          <dt>Revenue</dt>
          <dd>{rupees(totals.revenue)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>{whole(totals.orders)}</dd>
        </div>
        <div>
          <dt>Units</dt>
          <dd>{whole(totals.units)}</dd>
        </div>
        <div>
          <dt>Average order</dt>
          <dd>{rupees(totals.averageOrderValue)}</dd>
        </div>
      </dl>

      {host.can.callTools ? (
        <div className="pick" role="group" aria-label="Split the sales by">
          {SUMMARY_GROUPINGS.map((groupBy) => (
            <button key={groupBy} type="button" aria-pressed={groupBy === summary.groupBy} disabled={asking !== null} onClick={() => splitBy(groupBy)}>
              {asking === groupBy ? "Loading…" : `By ${groupBy}`}
            </button>
          ))}
        </div>
      ) : null}

      {totals.orders === 0 ? (
        <Notice kind="hint">No sales in these days.</Notice>
      ) : (
        <ol className="bars">
          {bars.map((bar) => (
            <li key={bar.label}>
              <span className="who">
                {bar.label}
                {bar.detail ? <small>{bar.detail}</small> : null}
              </span>
              <span className="track">
                <span className="fill" style={{ width: `${bar.percent}%` }} aria-hidden="true" />
                <span className="amount">{bar.revenueText}</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      {notShown.groups > 0 ? (
        <p className="foot">
          And {count(notShown.groups, `more ${summary.groupBy}`)} worth {rupees(notShown.revenue)} together.
        </p>
      ) : null}
      {problem ? <Notice kind="problem">{problem}</Notice> : null}
    </>
  );
}
