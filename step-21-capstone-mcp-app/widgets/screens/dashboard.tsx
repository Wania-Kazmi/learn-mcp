// The dashboard: the screen of show_dashboard.
//
// An "approved parts" screen (book lesson 20.10). The model chose which views
// to show; the server filled each one with the company's own figures, as one
// of the parts this page knows how to draw (parts/). This page draws exactly
// those parts and nothing else. It runs no code it was sent, and writes every
// value as text: the title is the model's words, and a product's or a
// supplier's name is whatever somebody typed in.
//
// The page reads the dashboard first, then each panel on its own: a panel it
// cannot read (sent by a newer server to this page in an old chat) becomes a
// notice in its place, and the other panels are still drawn.
//
// It makes no calls of its own. To change the dashboard, the person asks in
// the chat, and the model calls show_dashboard again.

import type { ReactNode } from "react";
import { type Panel, dashboardFrameSchema, panelSchema } from "../../src/widget-contract";
import { barsFrom, cellText, changeOf, figureText } from "../figures";
import { count, day } from "../format";
import { useHost } from "../host";
import { BarChart } from "../parts/bar-chart";
import { DataTable } from "../parts/data-table";
import { KpiCards } from "../parts/kpi-cards";
import { Notice, Shell } from "../ui";

type DashboardFrame = ReturnType<typeof dashboardFrameSchema.parse>;

export function DashboardScreen() {
  const host = useHost("dashboard", dashboardFrameSchema);
  return (
    <Shell host={host} title="Dashboard" waiting="Filling the dashboard…">
      {(dashboard) => <Dashboard dashboard={dashboard} />}
    </Shell>
  );
}

/** The dashboard itself: its title, the day it shows, and its panels. */
export function Dashboard({ dashboard }: { dashboard: DashboardFrame }) {
  const { as_of: asOf, currency } = dashboard;
  return (
    <>
      <h1>{dashboard.title}</h1>
      <p className="sub">
        As the stock stands on {day(asOf.day)}
        {asOf.compared_with ? `, with changes against ${day(asOf.compared_with)}` : ""}
      </p>
      {dashboard.panels.map((panel, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the panels of one answer never move.
        <section key={index} className="panel">
          {drawn(panel, currency)}
        </section>
      ))}
    </>
  );
}

/** A panel, read on its own and drawn with its part; a notice when it cannot be read. */
function drawn(raw: unknown, currency: string | null): ReactNode {
  const read = panelSchema.safeParse(raw);
  if (!read.success) return <Notice kind="problem">This panel could not be read. Ask for the dashboard again in the chat.</Notice>;
  return partOf(read.data, currency);
}

/** The note under a panel, with what the panel leaves out. */
function noteOf(note: string | undefined, more: string | null): string | undefined {
  const parts = [note, more].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** One panel, drawn with the approved part it names. Money is written in the company's own currency. */
export function partOf(panel: Panel, currency: string | null): ReactNode {
  switch (panel.part) {
    case "kpis":
      return (
        <KpiCards
          title={panel.title}
          note={panel.note}
          data={panel.figures.map((figure) => ({ label: figure.label, text: figureText(figure.value, figure.unit, currency), change: changeOf(figure.value, figure.before, figure.change) }))}
        />
      );
    case "chart":
      if (panel.bars.length === 0) return <Empty title={panel.title}>{panel.empty}</Empty>;
      return (
        <BarChart
          title={panel.title}
          note={noteOf(panel.note, panel.more && panel.more.groups > 0 ? `And ${count(panel.more.groups, "more")}, ${figureText(panel.more.value, panel.unit, currency)} together.` : null)}
          data={{ label: panel.title, bars: barsFrom(panel.bars, panel.unit, currency) }}
        />
      );
    case "table":
      if (panel.rows.length === 0) return <Empty title={panel.title}>{panel.empty}</Empty>;
      return (
        <DataTable
          title={panel.title}
          note={noteOf(panel.note, panel.more > 0 ? `And ${count(panel.more, "more row")}, not shown.` : null)}
          data={{
            caption: panel.title,
            columns: panel.columns.map((column) => ({ label: column.label, numeric: column.kind === "money" || column.kind === "number" })),
            rows: panel.rows.map((row, index) => ({ key: String(index), cells: panel.columns.map((column) => cellText(row[column.key], column.kind, currency)) })),
          }}
        />
      );
    case "notice":
      return <Empty title={panel.title}>{panel.words}</Empty>;
  }
}

/** A panel with nothing to draw: its heading, and why. */
function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h2>{title}</h2>
      <Notice kind="hint">{children}</Notice>
    </>
  );
}
