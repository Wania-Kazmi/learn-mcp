// Reading the CSV file of a bulk import, and checking each of its rows.
//
// THE FILE. Its first line names the four columns, in this order:
//
//   ordered_on,customer,product,quantity
//   2026-10-03,Lahore Traders,Cooking Oil 5L,12
//   2026-10-03,"Karachi Foods, Saddar",Sugar 5kg,40
//
// One row is one order with one product. A field that holds a comma, a
// quote or a line break is written in double quotes, and a quote inside it
// is written twice (""), as the CSV standard (RFC 4180) has it.
//
// TWO CHECKS, AT TWO TIMES.
//
//   When the file arrives (readImportCsv): is it a CSV with the right
//   header, and not too big? If not, nothing is imported, and the tool says
//   why at once.
//
//   When a row is imported (checkRow, in the background): is this one row a
//   real order? A row that is not is reported, with its number and the
//   reason, and the other rows go on. One bad row never stops a file.

import { addDays, asDay, isRealDay } from "./periods";

/** The columns of the file, in their order. */
export const IMPORT_COLUMNS = ["ordered_on", "customer", "product", "quantity"] as const;
/**
 * The most rows one file may hold. The file travels inside the tool call, so
 * it passes through the model, which has to read it and write it out again.
 * Larger files need an upload that does not go through the model: see the
 * notes on MCP's File Uploads extension in NOTES.md.
 */
export const MOST_IMPORT_ROWS = 500;
/** The most characters one file may hold: 500 rows of about 120 characters each. */
export const MOST_IMPORT_CHARACTERS = 60_000;
/**
 * The rows that travel in one message on the queue. The consumer takes one
 * message at a time, and on the Free plan one invocation has 10 ms of CPU
 * time, 50 subrequests and 50 D1 queries. Each row costs a D1 query (the
 * role, checked again) and a transaction of its own, so a message is kept
 * small: 500 rows are 50 messages.
 */
export const ROWS_IN_A_MESSAGE = 10;
/**
 * The most fields one row may have. A row of orders has 4. A few more are
 * reported as a bad row, with its number; this many is not a file of orders.
 */
export const MOST_FIELDS = 20;
/**
 * The most characters one field may hold. A name has at most 120, so a field
 * this long is a quote in the wrong place, which joins the lines after it
 * into one field.
 */
export const MOST_FIELD_CHARACTERS = 1_000;
/**
 * The most bytes of rows in one message, as the queue stores them (JSON, in
 * UTF-8). A message may be at most 128 KB: this leaves room for the rest of
 * it. A row bigger than this on its own, at most 20 fields of 1,000
 * characters, goes in a message of its own, and still fits.
 */
export const MOST_ROW_BYTES_IN_A_MESSAGE = 100_000;
/** The first day an imported order may have. Older ones are taken to be typing mistakes. */
export const EARLIEST_IMPORTED_DAY = "2000-01-01";

/** One row of the file, as it was written: its number, and its fields as text. Row 1 is the first row under the header. */
export type CsvRow = { rowNo: number; fields: string[] };

/**
 * Splits CSV text into lines of fields. Returns the reason when the text is
 * not CSV: a quote that is never closed, or a quote in the middle of a field
 * that is not in quotes.
 */
export function parseCsv(text: string): string[][] | { problem: string } {
  const lines: string[][] = [];
  let line: string[] = [];
  let field = "";
  let quoted = false;
  let lineNo = 1;
  let quoteOpenedOn = 0;
  let fieldStarted = false;
  // True right after a quoted field closes: only a comma, the end of the line or a space may follow.
  let afterQuote = false;

  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"') {
        if (text[at + 1] === '"') {
          field += '"';
          at += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        if (char === "\n") lineNo += 1;
        field += char;
      }
      continue;
    }
    if (afterQuote && char !== "," && char !== "\n" && char !== "\r" && char !== " " && char !== "\t") {
      return { problem: `Line ${lineNo} has text after the closing quote of a field. Put the whole field in double quotes, and write a quote inside it twice ("").` };
    }
    if (char === '"') {
      if (fieldStarted && field.trim() !== "") return { problem: `Line ${lineNo} has a quote in the middle of a field. Put the whole field in double quotes, and write a quote inside it twice ("").` };
      quoted = true;
      quoteOpenedOn = lineNo;
      field = "";
      fieldStarted = true;
    } else if (char === ",") {
      line.push(field);
      field = "";
      fieldStarted = false;
      afterQuote = false;
    } else if (char === "\n" || char === "\r") {
      // A line ends at \n, at \r\n, or at a \r on its own.
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      line.push(field);
      lines.push(line);
      line = [];
      field = "";
      fieldStarted = false;
      afterQuote = false;
      lineNo += 1;
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) return { problem: `A quote that is opened on line ${quoteOpenedOn} is never closed.` };
  // The last line may end without a line break.
  if (fieldStarted || line.length > 0 || field !== "") {
    line.push(field);
    lines.push(line);
  }
  return lines;
}

const isEmpty = (line: string[]): boolean => line.every((field) => field.trim() === "");

/**
 * Reads the file of an import. Returns its rows, each with its number and
 * its fields, trimmed; or the reason the file cannot be imported at all.
 *
 * Only the file as a whole is checked here. Each row is checked when it is
 * imported (checkRow below), so that one bad row is reported and does not
 * stop the others.
 */
export function readImportCsv(text: string): { rows: CsvRow[] } | { problem: string } {
  if (text.length > MOST_IMPORT_CHARACTERS) {
    return { problem: `The file is ${text.length.toLocaleString("en-US")} characters long, and one import may hold at most ${MOST_IMPORT_CHARACTERS.toLocaleString("en-US")}. Split it into smaller files of at most ${MOST_IMPORT_ROWS} rows each.` };
  }
  // A control character other than a tab or a line break is never part of a file of orders. Postgres
  // cannot even store a NUL, so the file is refused here, before anything is recorded or sent.
  const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.exec(text);
  if (control) {
    const line = text.slice(0, control.index).split(/\r\n|\r|\n/).length;
    const name = `U+${control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
    return { problem: `Line ${line} holds a control character (${name}), which a file of orders never has. Save the file again as CSV from the spreadsheet, and send that.` };
  }
  // A spreadsheet program may put an invisible byte order mark at the very start.
  const parsed = parseCsv(text.replace(/^\uFEFF/, ""));
  if ("problem" in parsed) return parsed;

  const lines = parsed.filter((line) => !isEmpty(line));
  const header = lines[0]?.map((name) => name.trim().toLowerCase()) ?? [];
  if (header.join(",") !== IMPORT_COLUMNS.join(",")) {
    const seen = header.join(",").slice(0, 80) || "nothing";
    return { problem: `The first line must name the columns, exactly: ${IMPORT_COLUMNS.join(",")}. It is: ${seen}.` };
  }
  const rows = lines.slice(1).map((fields, index) => ({ rowNo: index + 1, fields: fields.map((field) => field.trim()) }));
  if (rows.length === 0) return { problem: "The file has a header and no rows under it." };
  if (rows.length > MOST_IMPORT_ROWS) {
    return { problem: `The file has ${rows.length.toLocaleString("en-US")} rows, and one import may hold at most ${MOST_IMPORT_ROWS}. Split it into smaller files.` };
  }
  // The shape of each row, so that every row travels on the queue and is read there. Its content is checked later, row by row.
  for (const row of rows) {
    if (row.fields.length > MOST_FIELDS) {
      return { problem: `Row ${row.rowNo} under the header has ${row.fields.length} fields, and a row may have at most ${MOST_FIELDS}. A row of orders has ${IMPORT_COLUMNS.length}: ${IMPORT_COLUMNS.join(", ")}.` };
    }
    const long = row.fields.find((field) => field.length > MOST_FIELD_CHARACTERS);
    if (long !== undefined) {
      return {
        problem: `Row ${row.rowNo} under the header has a field of ${long.length.toLocaleString("en-US")} characters, and a field may hold at most ${MOST_FIELD_CHARACTERS.toLocaleString("en-US")}. A quote that is not closed where it should be joins the lines after it into one field.`,
      };
    }
  }
  return { rows };
}

/** The size of a value as the queue stores it: as JSON, in UTF-8. */
export const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * The rows of a file in groups, one group for each message on the queue: at
 * most ROWS_IN_A_MESSAGE rows, and at most MOST_ROW_BYTES_IN_A_MESSAGE bytes
 * of them. Most files are far from the second limit. It is there for the file
 * whose rows are long, or full of characters that take several bytes.
 */
export function inMessages(rows: CsvRow[]): CsvRow[][] {
  const groups: CsvRow[][] = [];
  let group: CsvRow[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = jsonBytes(row);
    if (group.length === ROWS_IN_A_MESSAGE || (group.length > 0 && bytes + size > MOST_ROW_BYTES_IN_A_MESSAGE)) {
      groups.push(group);
      group = [];
      bytes = 0;
    }
    group.push(row);
    bytes += size;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** One row as an order: the day, the customer, and one product with its quantity. */
export type RowOrder = { orderedOn: string; customer: string; product: string; quantity: number };

/**
 * No control character at all: not even a tab or a line break, which a
 * quoted field of a CSV file may hold, and which a name never does.
 */
const NO_CONTROLS_AT_ALL = /^[^\u0000-\u001f\u007f]*$/;

/** A name of a customer or a product: 1 to 120 characters, and no control character. */
const nameProblem = (column: string, value: string): string | null =>
  value === ""
    ? `${column} is empty.`
    : value.length > 120
      ? `${column} is longer than 120 characters.`
      : NO_CONTROLS_AT_ALL.test(value)
        ? null
        : `${column} holds a control character, such as a tab or a line break, that cannot be part of a name.`;

/**
 * Checks one row. Returns it as an order, or the reason it cannot be one.
 * The reason names the column, so that the user can find the fault.
 * `today` is the day the row is imported, in UTC.
 */
export function checkRow(row: CsvRow, today: Date): RowOrder | { problem: string } {
  const columns = IMPORT_COLUMNS.join(", ");
  if (row.fields.length !== IMPORT_COLUMNS.length) {
    return { problem: `It has ${row.fields.length} field${row.fields.length === 1 ? "" : "s"}, not ${IMPORT_COLUMNS.length}: ${columns}. A field that holds a comma must be in double quotes.` };
  }
  const [orderedOn = "", customer = "", product = "", quantity = ""] = row.fields;

  // Tomorrow is allowed, as in create_order: for a user east of UTC, such as in Pakistan, today can already be the server's tomorrow.
  const latest = addDays(asDay(today), 1);
  if (!isRealDay(orderedOn) || orderedOn < EARLIEST_IMPORTED_DAY || orderedOn > latest) {
    return { problem: `ordered_on must be a real day written as YYYY-MM-DD, from ${EARLIEST_IMPORTED_DAY} to ${latest}. It is "${orderedOn.slice(0, 40)}".` };
  }
  const badName = nameProblem("customer", customer) ?? nameProblem("product", product);
  if (badName) return { problem: badName };
  if (!/^\d{1,6}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 100_000) {
    return { problem: `quantity must be a whole number from 1 to 100000. It is "${quantity.slice(0, 40)}".` };
  }
  return { orderedOn, customer, product, quantity: Number(quantity) };
}

/** The SHA-256 of a text, as 64 hex digits. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The fingerprint of a file: the SHA-256 of its rows. It is taken of the rows
 * as read, so the same rows give the same fingerprint even when a line ends
 * differently or a field has spaces around it. The same file sent twice is
 * then the same import.
 */
export const fingerprintOf = (rows: CsvRow[]): Promise<string> => sha256(JSON.stringify(rows.map((row) => row.fields)));

/**
 * The key of the order that one row becomes: made from the file's
 * fingerprint and the row's number, in the shape of a UUID, because that is
 * the shape orders.submission_key takes (migration 0016). The same row of the
 * same file always has the same key, so the database keeps one order for it,
 * however often the row is imported.
 */
export async function rowKey(fingerprint: string, rowNo: number): Promise<string> {
  const hex = await sha256(`${fingerprint}:${rowNo}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
