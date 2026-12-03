// The task status screen (step 14): the screen of generate_sales_report,
// start_sales_report and get_report_status.
//
// It shows how far a report has got while it is being made, and then the
// finished report: the totals, a bar for each month, and the three best
// products and customers. While the report is being made, it asks the chat
// app to call get_report_status again every few seconds, until the report is
// made or stops.
//
// In a chat app that supports MCP Tasks, the chat app itself follows
// generate_sales_report's task, and hands this screen the made report at the
// end. Elsewhere the screen follows the report by itself.
//
// Every bar has its amount written on it, so the screen can be read without
// seeing the bars at all.

import { useEffect, useRef, useState } from "react";
import { type ReportOnScreen, type ReportScreenData, reportScreenSchema } from "../../src/widget-contract";
import { orAskInChat } from "../answers";
import { rupees, whole } from "../format";
import { type Host, useHost } from "../host";
import { bestThree, monthBars, moreInList, nextLookIn, periodInWords, progressOf, reportOfAnswer, stageInWords, stillBeingMade } from "../report";
import { Notice, Shell } from "../ui";

export function TaskStatus() {
  const host = useHost("task-status", reportScreenSchema);
  return (
    <Shell host={host} title="Sales report" waiting="Starting the report…">
      {(first) => <ReportView first={first} host={host} />}
    </Shell>
  );
}

/** The report itself, kept up to date while it is being made. */
export function ReportView({ first, host }: { first: ReportScreenData; host: Host<ReportScreenData> }) {
  const [report, setReport] = useState<ReportOnScreen | null>(reportOfAnswer(first));
  const [problem, setProblem] = useState<string | null>(null);
  // Which answer from the chat is on screen, counted up with each new one: an older poll's answer is then dropped.
  const shown = useRef(0);

  useEffect(() => {
    shown.current += 1;
    setReport(reportOfAnswer(first));
    setProblem(null);
  }, [first]);

  // While the report is being made, ask again after a few seconds: less often while it waits for its asker's answer,
  // which can take a day. Each answer sets the report, which asks again if it is still being made. A problem stops
  // the asking until the person asks for it again. The timer depends only on what stays the same from one drawing of
  // the screen to the next, so that a redraw does not start it over.
  const { call } = host;
  const canCall = host.can.callTools;
  useEffect(() => {
    if (!report || !stillBeingMade(report) || !canCall || problem) return;
    const asked = shown.current;
    const timer = setTimeout(
      async () => {
        const next = await call("get_report_status", { report_id: report.report_id }, reportScreenSchema);
        if (asked !== shown.current) return;
        if (next.kind === "data") setReport(reportOfAnswer(next.data));
        else setProblem(orAskInChat(next));
      },
      nextLookIn(report),
    );
    return () => clearTimeout(timer);
  }, [report, call, canCall, problem]);

  if (!report) return <Notice kind="hint">Your company has no sales reports yet.</Notice>;
  const more = moreInList(first);
  return (
    <>
      <h1>Sales report of {periodInWords(report.period)}</h1>
      <p className="sub">{stageInWords(report)}</p>
      {report.report ? <Figures report={report} /> : stillBeingMade(report) ? <Progress report={report} host={host} /> : <Notice kind="problem">{stageInWords(report)}</Notice>}
      {more > 0 ? <p className="foot">The newest of {whole(more + 1)} reports. Ask for another one by its id in the chat.</p> : null}
      {problem ? (
        <>
          <Notice kind="problem">{problem}</Notice>
          <div className="pick">
            <button type="button" onClick={() => setProblem(null)}>
              Check again
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

/** How far a report being made has got. */
function Progress({ report, host }: { report: ReportOnScreen; host: Host<ReportScreenData> }) {
  const { read, of, percent } = progressOf(report);
  return (
    <>
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={of} aria-valuenow={read} aria-label={`${read} of ${of} months read`}>
        <span className="fill" style={{ width: `${percent}%` }} />
      </div>
      {host.can.callTools ? (
        <Notice kind="waiting">This screen shows the report as soon as it is made.</Notice>
      ) : (
        <Notice kind="hint">Ask in the chat how the report is doing.</Notice>
      )}
    </>
  );
}

/** A made report: its totals, a bar a month, and its best products and customers. */
function Figures({ report }: { report: ReportOnScreen }) {
  const figures = report.report;
  if (!figures) return null;
  const { totals } = figures;
  return (
    <>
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
      {totals.orders === 0 ? (
        <Notice kind="hint">No sales in these months.</Notice>
      ) : (
        <ol className="bars" aria-label="Revenue by month">
          {monthBars(figures).map((bar) => (
            <li key={bar.label}>
              <span className="who">
                {bar.label}
                <small>{whole(bar.orders)} orders</small>
              </span>
              <span className="track">
                <span className="fill" style={{ width: `${bar.percent}%` }} aria-hidden="true" />
                <span className="amount">{bar.revenueText}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <Best title="Best products" rows={bestThree(figures.topProducts, "product")} />
      <Best title="Best customers" rows={bestThree(figures.topCustomers, "customer")} />
    </>
  );
}

function Best({ title, rows }: { title: string; rows: { name: string; revenueText: string }[] }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h2>{title}</h2>
      <ol className="best">
        {rows.map((row) => (
          <li key={row.name}>
            {row.name} <span className="amount">{row.revenueText}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
