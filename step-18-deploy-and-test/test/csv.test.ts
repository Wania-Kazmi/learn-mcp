// Reading the CSV file of an import, and checking each of its rows.
//
// These are plain functions: no server, no database, no queue.

import { describe, expect, it } from "vitest";
import {
  EARLIEST_IMPORTED_DAY,
  IMPORT_COLUMNS,
  MOST_FIELDS,
  MOST_FIELD_CHARACTERS,
  MOST_IMPORT_CHARACTERS,
  MOST_IMPORT_ROWS,
  MOST_ROW_BYTES_IN_A_MESSAGE,
  ROWS_IN_A_MESSAGE,
  checkRow,
  fingerprintOf,
  inMessages,
  jsonBytes,
  parseCsv,
  readImportCsv,
  rowKey,
} from "../src/csv";

const HEADER = IMPORT_COLUMNS.join(",");
const rowsOf = (text: string) => {
  const read = readImportCsv(text);
  if ("problem" in read) throw new Error(`the file must be read, not refused: ${read.problem}`);
  return read.rows;
};
const problemOf = (text: string) => {
  const read = readImportCsv(text);
  return "problem" in read ? read.problem : "it was read";
};
const TODAY = new Date("2026-12-01T09:00:00Z");

describe("reading CSV text", () => {
  it("splits lines at commas, with quoted fields that may hold commas, quotes and line breaks", () => {
    expect(parseCsv('a,b,c\n"one, two","say ""hi""","line\nbreak"\n')).toEqual([
      ["a", "b", "c"],
      ["one, two", 'say "hi"', "line\nbreak"],
    ]);
  });

  it("takes every way a line can end, and a last line with no line break", () => {
    expect(parseCsv("a,b\r\nc,d\re,f\ng,h")).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
      ["g", "h"],
    ]);
    expect(parseCsv('"",x,""')).toEqual([["", "x", ""]]);
  });

  it("says where a quote was opened and never closed, and where a quote sits in the middle of a field", () => {
    expect(parseCsv('a,b\n"open,c\nd,e')).toEqual({ problem: "A quote that is opened on line 2 is never closed." });
    expect(parseCsv('a,b\nab"c,d')).toEqual({ problem: 'Line 2 has a quote in the middle of a field. Put the whole field in double quotes, and write a quote inside it twice ("").' });
    // Text after a closing quote is not CSV either. Spaces after it are.
    expect(parseCsv('a,b\n"ab"c,d')).toEqual({ problem: 'Line 2 has text after the closing quote of a field. Put the whole field in double quotes, and write a quote inside it twice ("").' });
    expect(parseCsv('a,b\n"ab"  ,d')).toEqual([["a", "b"], ["ab  ", "d"]]);
    // The same lines from Windows, which ends each line with \r\n, and from an old Mac, with \r alone.
    expect(parseCsv('a,b\r\nc,d\r\n"open,c\r\nd,e')).toEqual({ problem: "A quote that is opened on line 3 is never closed." });
    expect(parseCsv('a,b\rc,d\rab"c,d')).toEqual({ problem: 'Line 3 has a quote in the middle of a field. Put the whole field in double quotes, and write a quote inside it twice ("").' });
  });
});

describe("reading the file of an import", () => {
  it("takes the header in any capitals, with spaces and a byte order mark, and numbers the rows under it", () => {
    const rows = rowsOf(`\uFEFF Ordered_On , CUSTOMER,product,Quantity\r\n2026-11-02, Lahore Traders ,Cooking Oil 5L, 12\r\n\r\n  \n2026-11-03,"Karachi Foods, Saddar",Sugar 5kg,40\n`);
    expect(rows).toEqual([
      { rowNo: 1, fields: ["2026-11-02", "Lahore Traders", "Cooking Oil 5L", "12"] },
      { rowNo: 2, fields: ["2026-11-03", "Karachi Foods, Saddar", "Sugar 5kg", "40"] },
    ]);
  });

  it("refuses a file without the exact header, with no rows, or with too much in it", () => {
    expect(problemOf("date,customer,product,quantity\n2026-11-02,A,B,1")).toBe(`The first line must name the columns, exactly: ${HEADER}. It is: date,customer,product,quantity.`);
    expect(problemOf("customer,ordered_on,product,quantity\nA,2026-11-02,B,1")).toContain("The first line must name the columns, exactly");
    expect(problemOf("")).toBe(`The first line must name the columns, exactly: ${HEADER}. It is: nothing.`);
    expect(problemOf(`${HEADER}\n\n`)).toBe("The file has a header and no rows under it.");

    const many = [HEADER, ...Array.from({ length: MOST_IMPORT_ROWS + 1 }, (_, index) => `2026-11-02,C,P,${index + 1}`)].join("\n");
    expect(problemOf(many)).toBe(`The file has ${MOST_IMPORT_ROWS + 1} rows, and one import may hold at most ${MOST_IMPORT_ROWS}. Split it into smaller files.`);
    expect(rowsOf([HEADER, ...Array.from({ length: MOST_IMPORT_ROWS }, () => "2026-11-02,C,P,1")].join("\n"))).toHaveLength(MOST_IMPORT_ROWS);

    const long = `${HEADER}\n${"x".repeat(MOST_IMPORT_CHARACTERS)}`;
    expect(problemOf(long)).toContain(`and one import may hold at most ${MOST_IMPORT_CHARACTERS.toLocaleString("en-US")}`);
    expect(problemOf(`${HEADER}\n"never closed,A,B,1`)).toBe("A quote that is opened on line 2 is never closed.");
  });

  it("keeps a row with too many or too few fields, so that it is reported with its number, and not refused with the file", () => {
    expect(rowsOf(`${HEADER}\n2026-11-02,A,B\n2026-11-02,A,B,1,extra`)).toEqual([
      { rowNo: 1, fields: ["2026-11-02", "A", "B"] },
      { rowNo: 2, fields: ["2026-11-02", "A", "B", "1", "extra"] },
    ]);
  });

  it("refuses a file with a control character in it, and says on which line", () => {
    expect(problemOf(`${HEADER}\n2026-11-02,Lahore Traders,Sugar 5kg,1\n2026-11-02,Lahore\u0000 Traders,Sugar 5kg,1`)).toBe(
      "Line 3 holds a control character (U+0000), which a file of orders never has. Save the file again as CSV from the spreadsheet, and send that.",
    );
    expect(problemOf(`${HEADER}\r\n2026-11-02,A,B,1\u001b`)).toContain("Line 2 holds a control character (U+001B)");
    expect(problemOf(`${HEADER}\r2026-11-02,A,B,1\r2026-11-03,A,B,1\u001b`)).toContain("Line 3 holds a control character (U+001B)");
    expect(problemOf(`${HEADER}\n2026-11-02,A,B,1\u007f`)).toContain("(U+007F)");
    // A tab, and a line break inside quotes, may be in a file. A row with them fails on its own, with its number.
    expect(rowsOf(`${HEADER}\n2026-11-02,"Lahore\tTraders",Sugar 5kg,1`)[0]?.fields[1]).toBe("Lahore\tTraders");
  });

  it("refuses a row with more fields than a file of orders ever has, or a field far longer than a name, and names the row", () => {
    const fields = (count: number) => Array.from({ length: count }, () => "x").join(",");
    expect(rowsOf(`${HEADER}\n2026-11-02,A,B,1\n${fields(MOST_FIELDS)}`)[1]?.fields).toHaveLength(MOST_FIELDS);
    expect(problemOf(`${HEADER}\n2026-11-02,A,B,1\n${fields(MOST_FIELDS + 1)}`)).toBe(
      `Row 2 under the header has ${MOST_FIELDS + 1} fields, and a row may have at most ${MOST_FIELDS}. A row of orders has 4: ordered_on, customer, product, quantity.`,
    );

    const longest = "y".repeat(MOST_FIELD_CHARACTERS);
    expect(rowsOf(`${HEADER}\n2026-11-02,${longest},B,1`)[0]?.fields[1]).toBe(longest);
    // The usual cause: a quote that is closed lines too late, so that the lines between become one field.
    const joined = `Lahore Traders,Cooking Oil 5L,1\n${Array.from({ length: 40 }, () => "2026-11-02,Lahore Traders,Cooking Oil 5L,1").join("\n")}`;
    expect(problemOf(`${HEADER}\n2026-11-02,"${joined}",B,1`)).toBe(
      `Row 1 under the header has a field of ${joined.length.toLocaleString("en-US")} characters, and a field may hold at most 1,000. A quote that is not closed where it should be joins the lines after it into one field.`,
    );
  });

  it("splits the rows into messages of ten", () => {
    const rows = rowsOf([HEADER, ...Array.from({ length: 123 }, (_, index) => `2026-11-02,C,P,${index + 1}`)].join("\n"));
    const groups = inMessages(rows);
    expect(ROWS_IN_A_MESSAGE).toBe(10);
    expect(groups.map((group) => group.length)).toEqual([...Array.from({ length: 12 }, () => 10), 3]);
    expect(groups.flat().map((row) => row.rowNo)).toEqual(rows.map((row) => row.rowNo));
  });

  it("starts a new message before the rows in one grow past what a message may hold, and puts a row that is bigger alone", () => {
    // The characters that take the most room in JSON: half of a pair of UTF-16 characters, on its own, is
    // written as six (\ud800). Nine rows of two such fields are more than one message may hold.
    const wide = (character: string, length: number) => character.repeat(length);
    const rows = [
      { rowNo: 1, fields: ["2026-11-02", wide("\ud800", 999), "Sugar 5kg", "1"] },
      ...Array.from({ length: 30 }, (_, index) => ({ rowNo: index + 2, fields: ["2026-11-02", wide("\ud800", MOST_FIELD_CHARACTERS), wide("\ud800", MOST_FIELD_CHARACTERS), "1"] })),
      { rowNo: 32, fields: Array.from({ length: MOST_FIELDS }, () => wide("\ud800", MOST_FIELD_CHARACTERS)) },
      { rowNo: 33, fields: ["2026-11-02", "Lahore Traders", "Sugar 5kg", "1"] },
    ];
    const groups = inMessages(rows);

    expect(groups.flat()).toEqual(rows);
    for (const group of groups) {
      const bytes = group.reduce((sum, row) => sum + jsonBytes(row), 0);
      if (group.length > 1) expect(bytes).toBeLessThanOrEqual(MOST_ROW_BYTES_IN_A_MESSAGE);
      // Each group could take one more row only by passing the limit (or the count of fifty).
      const next = rows[rows.indexOf(group.at(-1) as (typeof rows)[number]) + 1];
      if (next && group.length < ROWS_IN_A_MESSAGE) expect(bytes + jsonBytes(next)).toBeGreaterThan(MOST_ROW_BYTES_IN_A_MESSAGE);
    }
    // Messages were cut by size as well as by count.
    expect(groups.some((group) => group.length > 1 && group.length < ROWS_IN_A_MESSAGE)).toBe(true);
    // The biggest row a file may hold is bigger than the limit, and goes alone.
    const biggest = groups.find((group) => group.some((row) => row.rowNo === 32));
    expect(biggest).toHaveLength(1);
    expect(jsonBytes(biggest?.[0])).toBeGreaterThan(MOST_ROW_BYTES_IN_A_MESSAGE);
  });
});

describe("checking one row", () => {
  const row = (fields: string[]) => checkRow({ rowNo: 7, fields }, TODAY);

  it("turns a right row into an order", () => {
    expect(row(["2026-11-02", "Lahore Traders", "Cooking Oil 5L", "12"])).toEqual({ orderedOn: "2026-11-02", customer: "Lahore Traders", product: "Cooking Oil 5L", quantity: 12 });
    // Tomorrow is allowed, for a user east of UTC. The first day allowed is allowed.
    expect(row(["2026-12-02", "A", "B", "1"])).toMatchObject({ orderedOn: "2026-12-02" });
    expect(row([EARLIEST_IMPORTED_DAY, "A", "B", "100000"])).toMatchObject({ quantity: 100_000 });
  });

  it("says what is wrong with a row, and names the column", () => {
    const cases: [string[], string][] = [
      [["2026-11-02", "A", "B"], `It has 3 fields, not 4: ${IMPORT_COLUMNS.join(", ")}. A field that holds a comma must be in double quotes.`],
      [["2026-11-02", "A", "B", "1", "2"], "It has 5 fields, not 4"],
      [["02/11/2026", "A", "B", "1"], 'ordered_on must be a real day written as YYYY-MM-DD, from 2000-01-01 to 2026-12-02. It is "02/11/2026".'],
      [["2026-02-30", "A", "B", "1"], 'It is "2026-02-30".'],
      [["2026-12-03", "A", "B", "1"], 'It is "2026-12-03".'],
      [["1999-12-31", "A", "B", "1"], 'It is "1999-12-31".'],
      [["2026-11-02", "", "B", "1"], "customer is empty."],
      [["2026-11-02", "A", "", "1"], "product is empty."],
      [["2026-11-02", "x".repeat(121), "B", "1"], "customer is longer than 120 characters."],
      [["2026-11-02", "A", "Sugar\t5kg", "1"], "product holds a control character, such as a tab or a line break, that cannot be part of a name."],
      [["2026-11-02", "Lahore\nTraders", "B", "1"], "customer holds a control character"],
      [["2026-11-02", "A", "B", "0"], 'quantity must be a whole number from 1 to 100000. It is "0".'],
      [["2026-11-02", "A", "B", "100001"], 'It is "100001".'],
      [["2026-11-02", "A", "B", "1.5"], 'It is "1.5".'],
      [["2026-11-02", "A", "B", "-3"], 'It is "-3".'],
      [["2026-11-02", "A", "B", "twelve"], 'It is "twelve".'],
    ];
    for (const [fields, words] of cases) {
      const checked = row(fields);
      expect("problem" in checked ? checked.problem : "it was taken", fields.join(",")).toContain(words);
    }
  });
});

describe("keys and fingerprints", () => {
  it("gives the same file the same fingerprint, however its lines end or its fields are spaced", async () => {
    const plain = rowsOf(`${HEADER}\n2026-11-02,A,B,1\n2026-11-03,C,D,2`);
    const spaced = rowsOf(`${HEADER}\r\n 2026-11-02 , A ,B,1\r\n\r\n2026-11-03,"C",D,2\r\n`);
    expect(await fingerprintOf(plain)).toBe(await fingerprintOf(spaced));
    expect(await fingerprintOf(plain)).toMatch(/^[0-9a-f]{64}$/);
    // One field different is another file.
    expect(await fingerprintOf(rowsOf(`${HEADER}\n2026-11-02,A,B,1\n2026-11-03,C,D,3`))).not.toBe(await fingerprintOf(plain));
  });

  it("gives each row of a file a key of its own, the same every time, in the shape an order's key takes", async () => {
    const fingerprint = await fingerprintOf(rowsOf(`${HEADER}\n2026-11-02,A,B,1`));
    const first = await rowKey(fingerprint, 1);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(await rowKey(fingerprint, 1)).toBe(first);
    expect(await rowKey(fingerprint, 2)).not.toBe(first);
    expect(await rowKey("0".repeat(64), 1)).not.toBe(first);
  });
});
