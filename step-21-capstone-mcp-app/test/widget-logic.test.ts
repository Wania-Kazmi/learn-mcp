// What the screens work out before they draw: how numbers, money and days
// are written, how a tool's answer is read against the contract, and how the
// dashboard's figures, bars and cells become text. None of it needs a
// browser. (The reorder form's own arithmetic is in widgets/reorder.test.ts.)

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MOST_LINES, MOST_UNITS } from "../src/tool-inputs";
import { MOST_LINES_ON_AN_ORDER, MOST_UNITS_ON_A_LINE } from "../src/widget-contract";
import { NO_DATA, UNREADABLE, orAskInChat, read, wordsOf } from "../widgets/answers";
import { barsFrom, cellText, changeOf, figureText } from "../widgets/figures";
import { count, dates, day, money, month, whole } from "../widgets/format";

describe("how the screens write numbers, money and days", () => {
  it("writes whole numbers with commas, and money in the company's own currency, with both digits after the point only when there are any", () => {
    expect(whole(1_519_425)).toBe("1,519,425");
    expect(whole(0)).toBe("0");
    expect(money(1_519_425, "PKR")).toBe("PKR 1,519,425");
    expect(money(51_578.3, "PKR")).toBe("PKR 51,578.30");
    expect(money(0.5, "USD")).toBe("USD 0.50");
    // A company that has set no currency gets the figure alone.
    expect(money(1200, null)).toBe("1,200");
  });

  it("reads a day from its own text, never through a clock, and leaves alone what is not a day", () => {
    expect(day("2026-11-15")).toBe("15 Nov 2026");
    expect(day("2026-01-01")).toBe("1 Jan 2026");
    expect(day("not a day")).toBe("not a day");
    expect(day("2026-13-01")).toBe("2026-13-01");
    expect(month("2026-11")).toBe("Nov 2026");
    expect(month("Staples")).toBe("Staples");
  });

  it("writes the days a search covers, and counts in the singular and the plural", () => {
    expect(dates("2026-10-01", "2026-10-31")).toBe("1 Oct 2026 to 31 Oct 2026");
    expect(dates("2026-10-01", "2026-10-01")).toBe("1 Oct 2026");
    expect(dates("2026-10-01", null)).toBe("from 1 Oct 2026");
    expect(dates(null, "2026-10-31")).toBe("until 31 Oct 2026");
    expect(dates(null, null)).toBe("all time");
    expect(count(1, "product")).toBe("1 product");
    expect(count(2, "product")).toBe("2 products");
    expect(count(0, "day")).toBe("0 days");
    expect(count(1_200, "box", "boxes")).toBe("1,200 boxes");
  });
});

describe("how a screen reads what a tool sent", () => {
  const shape = z.object({ products: z.array(z.string()) });
  const text = (words: string) => [{ type: "text", text: words }];

  it("hands on the data when it fits the contract", () => {
    expect(read({ content: text("Two products."), structuredContent: { products: ["Rice", "Sugar"] } }, shape)).toEqual({ kind: "data", data: { products: ["Rice", "Sugar"] } });
  });

  it("shows the tool's own words when the tool refused, and says so when it gave none", () => {
    expect(read({ isError: true, content: text("Not allowed (403 Forbidden).") }, shape)).toEqual({ kind: "problem", why: "refused", message: "Not allowed (403 Forbidden)." });
    expect(read({ isError: true }, shape)).toEqual({ kind: "problem", why: "refused", message: "The tool could not answer, and did not say why." });
  });

  it("draws nothing it cannot read: it says which of the two faults it was, and shows the tool's words", () => {
    // The data is there, in another shape than the contract's.
    expect(read({ content: text("Two products."), structuredContent: { products: "Rice" } }, shape)).toEqual({ kind: "problem", why: "unreadable", message: `${UNREADABLE}\n\nTwo products.` });
    // The chat app handed over the words alone.
    expect(read({ content: text("Two products.") }, shape)).toEqual({ kind: "problem", why: "unreadable", message: `${NO_DATA}\n\nTwo products.` });
    expect(read({}, shape)).toEqual({ kind: "problem", why: "unreadable", message: NO_DATA });
  });

  it("reads only the text parts of an answer as its words", () => {
    expect(wordsOf({ content: [{ type: "text", text: "One." }, { type: "image" }, { type: "text", text: "Two." }] })).toBe("One.\nTwo.");
    expect(wordsOf({})).toBe("");
  });

  it("adds what the person can do instead only when a call that reads got no answer", () => {
    expect(orAskInChat({ why: "no-answer", message: "The chat app did not complete the call to list_stock." })).toBe("The chat app did not complete the call to list_stock. You can ask for the same thing in the chat.");
    expect(orAskInChat({ why: "refused", message: "That is not a cursor this server gave you." })).toBe("That is not a cursor this server gave you.");
  });
});

describe("how the dashboard's parts write what they are sent", () => {
  it("writes a figure for its unit, and its change against the earlier day in words", () => {
    expect(figureText(1_519_425, "money", "PKR")).toBe("PKR 1,519,425");
    expect(figureText(1427, "units", "PKR")).toBe("1,427");
    expect(changeOf(125, 100, 25)).toEqual({ text: "up 25%", way: "up" });
    expect(changeOf(90, 100, -10)).toEqual({ text: "down 10%", way: "down" });
    expect(changeOf(100, 100, 0)).toEqual({ text: "no change", way: "same" });
    // Nothing then and something now cannot be a percentage.
    expect(changeOf(5, 0, null)).toEqual({ text: "none before", way: "up" });
    expect(changeOf(0, 0, null)).toEqual({ text: "no change", way: "same" });
    // No earlier figure at all: no change is shown.
    expect(changeOf(5, null, null)).toBeUndefined();
  });

  it("draws each bar against the biggest, never as nothing when there is something, and names an estimate", () => {
    const bars = barsFrom(
      [
        { label: "2026-10", value: 1000, estimate: false },
        { label: "2026-11", value: 4, estimate: false },
        { label: "2026-12", value: 0, estimate: true },
      ],
      "units",
      null,
    );
    expect(bars.map((bar) => [bar.label, bar.percent, bar.amount])).toEqual([
      ["Oct 2026", 100, "1,000"],
      // 4 of 1,000 would round to no bar at all: something is shown.
      ["Nov 2026", 1, "4"],
      ["Dec 2026", 0, "0"],
    ]);
    expect(bars[2]).toMatchObject({ detail: "estimate", estimate: true });
    expect(barsFrom([{ label: "", value: 0, estimate: false }], "money", "PKR")[0]).toMatchObject({ label: "(no name)", percent: 0, amount: "PKR 0" });
  });

  it("writes a table's cell by its kind, and an empty cell as nothing", () => {
    expect(cellText(12_875, "money", "PKR")).toBe("PKR 12,875");
    expect(cellText(1200, "number", null)).toBe("1,200");
    expect(cellText("2026-09-28", "day", null)).toBe("28 Sep 2026");
    expect(cellText("2026-09", "month", null)).toBe("Sep 2026");
    expect(cellText("Matchboxes x10", "text", null)).toBe("Matchboxes x10");
    expect(cellText(null, "day", null)).toBe("");
    expect(cellText(undefined, "money", "PKR")).toBe("");
  });
});

describe("the limits a screen keeps to", () => {
  it("are the tools' own: a form cannot send more lines or units than the tool takes", () => {
    expect(MOST_LINES_ON_AN_ORDER).toBe(MOST_LINES);
    expect(MOST_UNITS_ON_A_LINE).toBe(MOST_UNITS);
  });
});
