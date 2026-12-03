// The report part: a background job, a sales report being made or an import
// on the queue. It says how the job stands, shows how far it got, and its
// figures once there are any. The task status screen draws its progress bar
// with it too.

import type { Figure } from "../figures";
import { PartFrame } from "./frame";
import { KpiCards } from "./kpi-cards";

/** How far a job got: done of of, as a bar, with its length already worked out. */
export type Progress = { done: number; of: number; percent: number; label: string };

export function ProgressBar({ done, of, percent, label }: Progress) {
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={of} aria-valuenow={done} aria-label={label}>
      <span className="fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export type JobData = {
  /** none: there is no such job. waiting: it waits for a person, to confirm or approve. */
  state: "none" | "working" | "waiting" | "done" | "stopped";
  words: string;
  progress: Progress | null;
  figures: readonly Figure[];
};

export function JobReport({ title, note, data }: { title?: string; note?: string; data: JobData }) {
  return (
    <PartFrame title={title} note={note}>
      <p className={`job ${data.state}`}>{data.words}</p>
      {data.progress ? <ProgressBar {...data.progress} /> : null}
      {data.figures.length > 0 ? <KpiCards data={data.figures} /> : null}
    </PartFrame>
  );
}
