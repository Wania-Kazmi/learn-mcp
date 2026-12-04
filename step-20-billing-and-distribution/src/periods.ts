// The time a question is asked about.
//
// The model either picks a period by name, such as "last_month", or sends two
// dates. The server turns a name into dates itself, so the model never does
// date arithmetic and never needs to know what day it is today.

// The quarters (step 19) come last, so that a message listing the names still
// starts the way it always did. They are calendar quarters (January to March,
// April to June ...), whatever month a company's own financial year starts in.
export const PERIODS = [
  "all_time",
  "this_month",
  "last_month",
  "last_3_months",
  "this_year",
  "last_year",
  "this_quarter",
  "last_quarter",
] as const;
export type Period = (typeof PERIODS)[number];

/**
 * The first day of the period, and the first day after it, as YYYY-MM-DD.
 * A null means there is no limit on that side.
 */
export type DateRange = { from: string | null; to: string | null };

const DAY_MS = 24 * 60 * 60 * 1000;

/** A date as the database and the tools write it: YYYY-MM-DD, in UTC. */
export function asDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The day a number of days after (or, with a minus, before) another one. */
export function addDays(day: string, days: number): string {
  return asDay(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS));
}

/** True for a YYYY-MM-DD that is a real day. 2026-02-30 has the right shape and is not one. */
export function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && asDay(new Date(time)) === day;
}

/** The first day of a month, counted from the month of `today`. 0 is this month, -1 the one before. */
function firstOfMonth(today: Date, monthsAway: number): string {
  return asDay(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthsAway, 1)));
}

function firstOfYear(today: Date, yearsAway: number): string {
  return `${today.getUTCFullYear() + yearsAway}-01-01`;
}

/** The first day of a calendar quarter, counted from the quarter of `today`. 0 is this quarter, -1 the one before. */
function firstOfQuarter(today: Date, quartersAway: number): string {
  const firstMonthOfThisQuarter = Math.floor(today.getUTCMonth() / 3) * 3;
  return asDay(new Date(Date.UTC(today.getUTCFullYear(), firstMonthOfThisQuarter + quartersAway * 3, 1)));
}

/** The number of days from one day to another: 2026-11-01 to 2026-12-01 is 30. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Turns a period's name into its two dates. Months and years are calendar ones, in UTC. */
export function periodRange(period: Period, today: Date): DateRange {
  switch (period) {
    case "all_time":
      return { from: null, to: null };
    case "this_month":
      return { from: firstOfMonth(today, 0), to: firstOfMonth(today, 1) };
    case "last_month":
      return { from: firstOfMonth(today, -1), to: firstOfMonth(today, 0) };
    case "last_3_months":
      // The three full months before this one.
      return { from: firstOfMonth(today, -3), to: firstOfMonth(today, 0) };
    case "this_year":
      return { from: firstOfYear(today, 0), to: firstOfYear(today, 1) };
    case "last_year":
      return { from: firstOfYear(today, -1), to: firstOfYear(today, 0) };
    case "this_quarter":
      return { from: firstOfQuarter(today, 0), to: firstOfQuarter(today, 1) };
    case "last_quarter":
      return { from: firstOfQuarter(today, -1), to: firstOfQuarter(today, 0) };
  }
}

/** The three ways a tool can be told which time to look at. All are optional. */
export type When = { period?: Period; from_date?: string; to_date?: string };

/**
 * Works out the dates a tool should look at, from a period's name or from two
 * dates. With neither, it is all time.
 *
 * A person says "from 1 October to 31 October" and means both days. So
 * to_date is the last day counted, and the range ends on the day after it.
 */
export function rangeOf(when: When, today: Date): { range: DateRange } | { problem: string } {
  const hasDates = when.from_date !== undefined || when.to_date !== undefined;
  if (!hasDates) return { range: periodRange(when.period ?? "all_time", today) };

  if (when.period !== undefined) {
    return { problem: "Send a period or dates, not both. Leave out period when you send from_date or to_date." };
  }
  if (when.from_date && when.to_date && when.from_date > when.to_date) {
    return { problem: `from_date (${when.from_date}) is after to_date (${when.to_date}). Swap them.` };
  }
  return { range: { from: when.from_date ?? null, to: when.to_date ? addDays(when.to_date, 1) : null } };
}

/**
 * The period just before a range, to compare it with (step 19: the
 * dashboard's change figures). Null when there is nothing to compare with.
 *
 *   - A complete period (last_month, last_3_months, last_quarter, last_year)
 *     compares with the one just before it, of the same kind.
 *   - A period still going on (this_month, this_quarter, this_year) compares
 *     with the same number of days of the period before, counted from its
 *     first day up to today: three days of December against the first three
 *     of November, never against all of November.
 *   - Two dates compare with the same number of days just before them.
 *   - All time, and dates open at one end, compare with nothing.
 */
export function previousOf(when: When, range: DateRange, today: Date): DateRange | null {
  if (range.from === null || range.to === null) return null;
  if (when.from_date !== undefined || when.to_date !== undefined) {
    return { from: addDays(range.from, -daysBetween(range.from, range.to)), to: range.from };
  }
  switch (when.period ?? "all_time") {
    case "all_time":
      return null;
    case "last_month":
      return { from: firstOfMonth(today, -2), to: firstOfMonth(today, -1) };
    case "last_3_months":
      return { from: firstOfMonth(today, -6), to: firstOfMonth(today, -3) };
    case "last_quarter":
      return { from: firstOfQuarter(today, -2), to: firstOfQuarter(today, -1) };
    case "last_year":
      return { from: firstOfYear(today, -2), to: firstOfYear(today, -1) };
    case "this_month":
      return sameDaysOf(firstOfMonth(today, -1), range.from, today);
    case "this_quarter":
      return sameDaysOf(firstOfQuarter(today, -1), range.from, today);
    case "this_year":
      return sameDaysOf(firstOfYear(today, -1), range.from, today);
  }
}

/** From the first day of the period before, as many days as have passed of this one (today counted), never past its end. */
function sameDaysOf(previousStart: string, thisStart: string, today: Date): DateRange {
  const end = addDays(previousStart, daysBetween(thisStart, addDays(asDay(today), 1)));
  return { from: previousStart, to: end < thisStart ? end : thisStart };
}

/** The complete months before this one, as a range: 12 on 2026-12-03 is 2025-12-01 up to 2026-12-01. */
export function completeMonthsBefore(today: Date, count: number): DateRange & { from: string; to: string } {
  return { from: firstOfMonth(today, -count), to: firstOfMonth(today, 0) };
}

/**
 * The months a range touches, as YYYY-MM, the newest `most` of them, oldest
 * first: so that a month without a single order can be shown as 0 instead of
 * being left out. Null for a range open at one end.
 */
export function monthsIn(range: DateRange, most: number): string[] | null {
  if (range.from === null || range.to === null) return null;
  const last = addDays(range.to, -1);
  if (last < range.from) return [];
  const months: string[] = [];
  let [year, month] = last.slice(0, 7).split("-").map(Number) as [number, number];
  const first = range.from.slice(0, 7);
  while (months.length < most) {
    const at = `${year}-${String(month).padStart(2, "0")}`;
    if (at < first) break;
    months.unshift(at);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return months;
}

/** Says a range in words, with the last day that is counted. */
export function describeRange(range: DateRange): string {
  const last = range.to ? addDays(range.to, -1) : null;
  if (range.from && last) return range.from === last ? `on ${last}` : `from ${range.from} to ${last}`;
  if (range.from) return `from ${range.from} on`;
  if (last) return `up to ${last}`;
  return "for all time";
}
