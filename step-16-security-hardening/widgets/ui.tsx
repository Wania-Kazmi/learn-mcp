// The few pieces every screen shares: the frame around it, and the three
// things a screen can be showing besides its data.

import type { ReactNode } from "react";
import type { Host } from "./host";

/** A message in place of, or beside, the data: something to wait for, or something that went wrong. */
export function Notice({ kind, children }: { kind: "waiting" | "problem" | "done" | "hint"; children: ReactNode }) {
  // A problem is announced at once to somebody using a screen reader. The rest waits its turn.
  return (
    <p className={`notice ${kind}`} role={kind === "problem" ? "alert" : "status"}>
      {children}
    </p>
  );
}

/**
 * The frame of a screen. It shows "waiting" until the tool's result arrives,
 * the reason when there is no data, and otherwise whatever the screen draws
 * from the data.
 */
export function Shell<T>({ host, title, waiting, children }: { host: Host<T>; title: string; waiting: string; children: (data: T) => ReactNode }) {
  const { arrived, insets } = host;
  return (
    <main className="card" style={{ paddingTop: 12 + insets.top, paddingRight: 14 + insets.right, paddingBottom: 12 + insets.bottom, paddingLeft: 14 + insets.left }}>
      {host.connectionProblem ? (
        <>
          <h1>{title}</h1>
          <Notice kind="problem">{host.connectionProblem}</Notice>
        </>
      ) : arrived.kind === "waiting" ? (
        <>
          <h1>{title}</h1>
          <Notice kind="waiting">{waiting}</Notice>
        </>
      ) : arrived.kind === "problem" ? (
        <>
          <h1>{title}</h1>
          <Notice kind="problem">{arrived.message}</Notice>
        </>
      ) : (
        children(arrived.data)
      )}
    </main>
  );
}
