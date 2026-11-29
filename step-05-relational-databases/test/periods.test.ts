// Turning a period's name into two dates. No database is needed for this.

import { describe, expect, it } from "vitest";
import { PERIODS, periodRange } from "../src/periods";

const on = (date: string) => new Date(`${date}T12:00:00Z`);

describe("periods", () => {
  it("has no limits for all time", () => {
    expect(periodRange("all_time", on("2026-11-15"))).toEqual({ from: null, to: null });
  });

  it("covers a whole calendar month, and stops before the next one starts", () => {
    expect(periodRange("this_month", on("2026-11-15"))).toEqual({ from: "2026-11-01", to: "2026-12-01" });
    expect(periodRange("last_month", on("2026-11-15"))).toEqual({ from: "2026-10-01", to: "2026-11-01" });
  });

  it("goes back over the new year", () => {
    expect(periodRange("last_month", on("2027-01-03"))).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(periodRange("this_month", on("2026-12-31"))).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(periodRange("last_3_months", on("2027-02-10"))).toEqual({ from: "2026-11-01", to: "2027-02-01" });
  });

  it("takes the three full months before this one, not the last ninety days", () => {
    expect(periodRange("last_3_months", on("2026-11-28"))).toEqual({ from: "2026-08-01", to: "2026-11-01" });
  });

  it("covers a whole calendar year", () => {
    expect(periodRange("this_year", on("2026-11-15"))).toEqual({ from: "2026-01-01", to: "2027-01-01" });
    expect(periodRange("last_year", on("2026-11-15"))).toEqual({ from: "2025-01-01", to: "2026-01-01" });
  });

  it("gives the same answer on the first and on the last day of a month", () => {
    expect(periodRange("last_month", on("2026-03-01"))).toEqual(periodRange("last_month", on("2026-03-31")));
  });

  it("knows every period by name", () => {
    for (const period of PERIODS) {
      const range = periodRange(period, on("2026-11-15"));
      if (range.from && range.to) expect(range.from < range.to, period).toBe(true);
    }
  });
});
