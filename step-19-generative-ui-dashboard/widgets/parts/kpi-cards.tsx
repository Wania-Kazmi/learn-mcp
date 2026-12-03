// The KPI cards part: one to four figures in a row, each with its change
// against the period before when there is one. The sales chart's totals and
// a made report's figures are drawn with it too.

import type { Figure } from "../figures";
import { PartFrame } from "./frame";

export function KpiCards({ title, note, data }: { title?: string; note?: string; data: readonly Figure[] }) {
  return (
    <PartFrame title={title} note={note}>
      <dl className="stats">
        {data.map((figure) => (
          <div key={figure.label}>
            <dt>{figure.label}</dt>
            <dd>
              {figure.text}
              {figure.change ? <small className={`change ${figure.change.way}`}>{figure.change.text}</small> : null}
            </dd>
          </div>
        ))}
      </dl>
    </PartFrame>
  );
}
