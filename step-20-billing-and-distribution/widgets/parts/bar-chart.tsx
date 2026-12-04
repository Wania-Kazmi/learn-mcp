// The chart part: horizontal bars, one for each group, with the amount written
// beside each, so that the chart can be read without seeing the bars at all:
// by a screen reader, or in a print. An estimated bar (a forecast's month) is
// drawn hatched, and its detail says "estimate", so it is never taken for a
// month that happened.

import type { ChartBar } from "../figures";
import { PartFrame } from "./frame";

export function BarChart({ title, note, data }: { title?: string; note?: string; data: { bars: readonly ChartBar[]; label?: string } }) {
  return (
    <PartFrame title={title} note={note}>
      <ol className="bars" aria-label={data.label}>
        {data.bars.map((bar) => (
          <li key={bar.label} className={bar.estimate ? "estimate" : undefined}>
            <span className="who">
              {bar.label}
              {bar.detail ? <small>{bar.detail}</small> : null}
            </span>
            <span className="track">
              <span className="fill" style={{ width: `${bar.percent}%` }} aria-hidden="true" />
              <span className="amount">{bar.amount}</span>
            </span>
          </li>
        ))}
      </ol>
    </PartFrame>
  );
}
