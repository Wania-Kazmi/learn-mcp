// The forecast (step 19): a straight line through up to 12 complete months,
// carried on for 3. A pure function, so every number is pinned here.

import { describe, expect, it } from "vitest";
import { FORECAST_MONTHS, forecast, monthsAfter } from "../src/forecast";

/** Months from a first one: months("2026-01", 3) is 2026-01, 2026-02, 2026-03. */
const months = (first: string, count: number) => [first, ...monthsAfter(first, count - 1)];
const rowsOf = (first: string, revenues: number[]) => months(first, revenues.length).map((month, index) => ({ month, revenue: revenues[index] }));

describe("the forecast", () => {
  it("carries a rising line on for three months", () => {
    const result = forecast(rowsOf("2026-01", [100, 200, 300, 400, 500, 600]), months("2026-01", 6));
    expect(result).toMatchObject({
      estimates: [
        { month: "2026-07", revenue: 700 },
        { month: "2026-08", revenue: 800 },
        { month: "2026-09", revenue: 900 },
      ],
      perMonth: 100,
    });
    if ("estimates" in result) expect(result.estimates).toHaveLength(FORECAST_MONTHS);
  });

  it("keeps a flat line flat", () => {
    const result = forecast(rowsOf("2026-01", [500, 500, 500, 500]), months("2026-01", 4));
    expect(result).toMatchObject({ estimates: [{ revenue: 500 }, { revenue: 500 }, { revenue: 500 }], perMonth: 0 });
  });

  it("never goes below 0, however steeply the line falls", () => {
    const result = forecast(rowsOf("2026-01", [300, 200, 100]), months("2026-01", 3));
    expect(result).toMatchObject({ estimates: [{ revenue: 0 }, { revenue: 0 }, { revenue: 0 }], perMonth: -100 });
  });

  it("counts a month with no orders as 0, instead of leaving it out", () => {
    // The database leaves out March. Left out, the line would rise by 100 a month; counted as 0, it is flatter.
    const rows = [
      { month: "2026-01", revenue: 100 },
      { month: "2026-02", revenue: 200 },
      { month: "2026-04", revenue: 400 },
    ];
    const result = forecast(rows, months("2026-01", 4));
    expect(result).toMatchObject({ history: [{ revenue: 100 }, { revenue: 200 }, { revenue: 0 }, { revenue: 400 }] });
    if ("perMonth" in result) expect(result.perMonth).toBe(70);
  });

  it("leaves out the months before the first sale, and needs at least 3 months after it", () => {
    const young = forecast([{ month: "2026-05", revenue: 900 }, { month: "2026-06", revenue: 950 }], months("2026-01", 6));
    expect(young).toEqual({ notEnough: "A forecast needs at least 3 complete months of sales, and the 6 complete months before this one have sales in only the last 2." });
    const enough = forecast(rowsOf("2026-04", [900, 950, 1000]), months("2026-01", 6));
    expect(enough).toMatchObject({ history: [{ month: "2026-04" }, { month: "2026-05" }, { month: "2026-06" }] });
  });

  it("says so when there are no sales at all", () => {
    expect(forecast([], months("2026-01", 12))).toEqual({ notEnough: "A forecast needs at least 3 complete months of sales, and the 12 complete months before this one have no sales in them." });
  });

  it("uses at most the last 12 months it is given", () => {
    const result = forecast(rowsOf("2025-01", Array.from({ length: 18 }, () => 100)), months("2025-01", 18));
    if ("history" in result) {
      expect(result.history).toHaveLength(12);
      expect(result.history[0]?.month).toBe("2025-07");
    } else throw new Error("expected a forecast");
  });

  it("estimates the months after the history, across the new year", () => {
    const result = forecast(rowsOf("2026-06", [100, 100, 100, 100, 100, 100]), months("2026-06", 6));
    expect(result).toMatchObject({ estimates: [{ month: "2026-12" }, { month: "2027-01" }, { month: "2027-02" }] });
    expect(monthsAfter("2026-11", 3)).toEqual(["2026-12", "2027-01", "2027-02"]);
  });

  it("says it is an estimate, and how it was made", () => {
    const result = forecast(rowsOf("2026-01", [100, 200, 300]), months("2026-01", 3));
    if ("method" in result) {
      expect(result.method).toMatch(/^An estimate, not a promise: a straight line through the revenue of the 3 complete months from 2026-01 to 2026-03/);
    } else throw new Error("expected a forecast");
  });
});
