// THE APPROVED PARTS (step 19). Every screen is drawn from these parts, and
// nothing else:
//
//   KPI cards     kpi-cards.tsx     one to four figures, each with its change against the period before
//   Table         data-table.tsx    named columns and rows of text, with a total row
//   Chart         bar-chart.tsx     horizontal bars, the amount written beside each, estimates drawn apart
//   Progress bar  progress-bar.tsx  how far something got (the plan screen's units)
//   Form          form.tsx          the order form (the order-form screen only: a form acts)
//
// The dashboard (screens/dashboard.tsx) lets the model choose among the
// first three, filled by the server (book lesson 20.10: an "approved parts"
// screen). The other screens are built from the same parts.
//
// Every part takes the same props: an optional title and note, and its data.
// Everything is written as text: a name that looks like markup shows as the
// characters it is, because React never reads a string as markup.

import type { ReactNode } from "react";

/** The frame of a part: its heading and its note, when it has them. Inside an older screen it has neither, and adds nothing. */
export function PartFrame({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
  return (
    <>
      {title ? <h2>{title}</h2> : null}
      {children}
      {note ? <p className="note">{note}</p> : null}
    </>
  );
}
