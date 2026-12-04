// The progress bar: how far something got, done of of. The plan screen draws
// the month's units with it.

/** How far something got: done of of, as a bar, with its length already worked out. */
export type Progress = { done: number; of: number; percent: number; label: string };

export function ProgressBar({ done, of, percent, label }: Progress) {
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={of} aria-valuenow={done} aria-label={label}>
      <span className="fill" style={{ width: `${percent}%` }} />
    </div>
  );
}
