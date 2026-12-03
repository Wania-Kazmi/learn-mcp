// Turning a period's name into two dates. No database is needed for this.

import { describe, expect, it } from "vitest";
import { PERIODS, addDays, asDay, completeMonthsBefore, describeRange, isRealDay, monthsIn, periodRange, previousOf, rangeOf } from "../src/periods";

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

describe("calendar quarters (step 19)", () => {
  it("covers a whole calendar quarter, and the one before it", () => {
    expect(periodRange("this_quarter", on("2026-12-03"))).toEqual({ from: "2026-10-01", to: "2027-01-01" });
    expect(periodRange("last_quarter", on("2026-12-03"))).toEqual({ from: "2026-07-01", to: "2026-10-01" });
  });

  it("goes back over the new year", () => {
    expect(periodRange("this_quarter", on("2027-01-15"))).toEqual({ from: "2027-01-01", to: "2027-04-01" });
    expect(periodRange("last_quarter", on("2027-01-15"))).toEqual({ from: "2026-10-01", to: "2027-01-01" });
    expect(periodRange("last_quarter", on("2026-03-31"))).toEqual({ from: "2025-10-01", to: "2026-01-01" });
  });

  it("keeps the old names first, so that a message listing them still starts the same way", () => {
    expect(PERIODS.slice(0, 6)).toEqual(["all_time", "this_month", "last_month", "last_3_months", "this_year", "last_year"]);
    expect(PERIODS.slice(6)).toEqual(["this_quarter", "last_quarter"]);
  });
});

describe("the period before, to compare with (step 19)", () => {
  const before = (period: (typeof PERIODS)[number], day: string) => previousOf({ period }, periodRange(period, on(day)), on(day));

  it("is the one just before a complete period, of the same kind", () => {
    expect(before("last_month", "2026-12-03")).toEqual({ from: "2026-10-01", to: "2026-11-01" });
    expect(before("last_month", "2027-01-15")).toEqual({ from: "2026-11-01", to: "2026-12-01" });
    expect(before("last_3_months", "2026-12-03")).toEqual({ from: "2026-06-01", to: "2026-09-01" });
    expect(before("last_quarter", "2026-12-03")).toEqual({ from: "2026-04-01", to: "2026-07-01" });
    expect(before("last_year", "2026-12-03")).toEqual({ from: "2024-01-01", to: "2025-01-01" });
  });

  it("is the same days of the period before, for a period still going on", () => {
    // Three days of December against the first three days of November, never all of November.
    expect(before("this_month", "2026-12-03")).toEqual({ from: "2026-11-01", to: "2026-11-04" });
    // 64 days of the fourth quarter against the first 64 of the third.
    expect(before("this_quarter", "2026-12-03")).toEqual({ from: "2026-07-01", to: "2026-09-03" });
    expect(before("this_year", "2026-12-03")).toEqual({ from: "2025-01-01", to: "2025-12-04" });
    // On a period's first day, its first day only.
    expect(before("this_month", "2026-12-01")).toEqual({ from: "2026-11-01", to: "2026-11-02" });
  });

  it("never runs past the end of a shorter period before", () => {
    // 31 days of March against February, which has only 28.
    expect(before("this_month", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-03-01" });
  });

  it("counts days, so a leap year's 29 February is one of them", () => {
    expect(before("this_year", "2025-03-01")).toEqual({ from: "2024-01-01", to: "2024-03-01" });
  });

  it("is the same number of days just before two dates", () => {
    const today = on("2026-12-03");
    const october = rangeOf({ from_date: "2026-10-01", to_date: "2026-10-31" }, today);
    expect(october).toEqual({ range: { from: "2026-10-01", to: "2026-11-01" } });
    if ("range" in october) expect(previousOf({ from_date: "2026-10-01", to_date: "2026-10-31" }, october.range, today)).toEqual({ from: "2026-08-31", to: "2026-10-01" });
  });

  it("is nothing for all time, or for dates open at one end", () => {
    expect(before("all_time", "2026-12-03")).toBeNull();
    expect(previousOf({ from_date: "2026-10-01" }, { from: "2026-10-01", to: null }, on("2026-12-03"))).toBeNull();
  });
});

describe("months (step 19)", () => {
  it("takes the complete months before this one", () => {
    expect(completeMonthsBefore(on("2026-12-03"), 12)).toEqual({ from: "2025-12-01", to: "2026-12-01" });
    expect(completeMonthsBefore(on("2027-01-15"), 3)).toEqual({ from: "2026-10-01", to: "2027-01-01" });
  });

  it("lists the months a range touches, the newest ones when there are too many", () => {
    expect(monthsIn({ from: "2026-07-01", to: "2026-10-01" }, 12)).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect(monthsIn({ from: "2026-07-01", to: "2026-10-01" }, 2)).toEqual(["2026-08", "2026-09"]);
    expect(monthsIn({ from: "2025-11-15", to: "2026-02-01" }, 12)).toEqual(["2025-11", "2025-12", "2026-01"]);
    expect(monthsIn({ from: "2026-10-31", to: "2026-11-01" }, 12)).toEqual(["2026-10"]);
    expect(monthsIn({ from: null, to: "2026-11-01" }, 12)).toBeNull();
  });
});
