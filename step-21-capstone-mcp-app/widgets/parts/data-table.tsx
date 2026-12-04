// The table part: named columns, rows of text, and a total row when there is
// one. The first cell of a row names it, for a screen reader. A narrow screen
// scrolls the table sideways inside its frame; the page never does.

import { PartFrame } from "./frame";

export type TableData = {
  /** What the table holds, said to a screen reader only. */
  caption: string;
  columns: readonly { label: string; numeric?: boolean }[];
  /**
   * Each row's cells, already written as text. The first one names the row.
   * "detail" is a second, smaller line under that name, such as a product's
   * code: it saves a column, so the table fits a narrow frame.
   */
  rows: readonly { key: string; cells: readonly string[]; detail?: string }[];
  /** The total row: its cells, a cell may span several columns. */
  foot?: readonly { text: string; span?: number; numeric?: boolean }[];
};

export function DataTable({ title, note, data }: { title?: string; note?: string; data: TableData }) {
  const numeric = (index: number) => (data.columns[index]?.numeric ? "num" : undefined);
  return (
    <PartFrame title={title} note={note}>
      <div className="scroll">
        <table>
          <caption className="unseen">{data.caption}</caption>
          <thead>
            <tr>
              {data.columns.map((column) => (
                <th key={column.label} scope="col" className={column.numeric ? "num" : undefined}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell, index) =>
                  index === 0 ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a row's cells never move.
                    <th key={index} scope="row" className={numeric(index)}>
                      {cell}
                      {row.detail ? <small>{row.detail}</small> : null}
                    </th>
                  ) : (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a row's cells never move.
                    <td key={index} className={numeric(index)}>
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
          {data.foot ? (
            <tfoot>
              <tr>
                {data.foot.map((cell, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the total row's cells never move.
                  <td key={index} colSpan={cell.span} className={cell.numeric ? "num" : undefined}>
                    {cell.text}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </PartFrame>
  );
}
