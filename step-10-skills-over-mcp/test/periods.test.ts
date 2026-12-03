// Turning a period's name into two dates. No database is needed for this.

import { describe, expect, it } from "vitest";
import { PERIODS, addDays, asDay, describeRange, isRealDay, periodRange, rangeOf } from "../src/periods";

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

describe("days", () => {
  it("knows a real day from one that only looks like one", () => {
    for (const day of ["2026-10-31", "2024-02-29", "2026-01-01", "2026-12-31"]) expect(isRealDay(day), day).toBe(true);
    for (const day of ["2026-02-30", "2026-02-29", "2026-13-01", "2026-00-10", "2026-4-1", "31/10/2026", "2026-10-31T00:00:00Z", "tomorrow", ""]) {
      expect(isRealDay(day), day).toBe(false);
    }
  });

  it("counts days across the end of a month, a year and a leap day", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(addDays("2026-11-15", -366)).toBe("2025-11-14");
  });

  it("writes a date in UTC, whatever the time of day", () => {
    expect(asDay(new Date("2026-11-15T00:00:00Z"))).toBe("2026-11-15");
    expect(asDay(new Date("2026-11-15T23:59:59Z"))).toBe("2026-11-15");
  });
});

describe("a period by name, or two dates", () => {
  const today = on("2026-11-15");

  it("means all time when nothing is sent", () => {
    expect(rangeOf({}, today)).toEqual({ range: { from: null, to: null } });
  });

  it("uses the period's name when one is sent", () => {
    expect(rangeOf({ period: "last_month" }, today)).toEqual({ range: { from: "2026-10-01", to: "2026-11-01" } });
  });

  it("counts the last day that was sent, by ending on the day after it", () => {
    expect(rangeOf({ from_date: "2026-10-01", to_date: "2026-10-31" }, today)).toEqual({ range: { from: "2026-10-01", to: "2026-11-01" } });
    expect(rangeOf({ from_date: "2026-10-31", to_date: "2026-10-31" }, today)).toEqual({ range: { from: "2026-10-31", to: "2026-11-01" } });
    expect(rangeOf({ to_date: "2026-12-31" }, today)).toEqual({ range: { from: null, to: "2027-01-01" } });
    expect(rangeOf({ from_date: "2026-10-01" }, today)).toEqual({ range: { from: "2026-10-01", to: null } });
  });

  it("refuses a period together with dates, and dates the wrong way round", () => {
    expect(rangeOf({ period: "this_year", from_date: "2026-10-01" }, today)).toEqual({
      problem: "Send a period or dates, not both. Leave out period when you send from_date or to_date.",
    });
    expect(rangeOf({ period: "all_time", to_date: "2026-10-01" }, today)).toHaveProperty("problem");
    expect(rangeOf({ from_date: "2026-10-02", to_date: "2026-10-01" }, today)).toEqual({
      problem: "from_date (2026-10-02) is after to_date (2026-10-01). Swap them.",
    });
  });

  it("says a range in words, with the last day that is counted", () => {
    expect(describeRange({ from: null, to: null })).toBe("for all time");
    expect(describeRange({ from: "2026-10-01", to: "2026-11-01" })).toBe("from 2026-10-01 to 2026-10-31");
    expect(describeRange({ from: "2026-10-31", to: "2026-11-01" })).toBe("on 2026-10-31");
    expect(describeRange({ from: "2026-10-01", to: null })).toBe("from 2026-10-01 on");
    expect(describeRange({ from: null, to: "2027-01-01" })).toBe("up to 2026-12-31");
  });
});
