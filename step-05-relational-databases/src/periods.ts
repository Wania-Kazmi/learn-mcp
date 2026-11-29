// The periods a business question can be asked for.
//
// The model picks a period by name, such as "last_month". The server turns the
// name into two dates. The model never does date arithmetic, and it never
// needs to know what day it is today.

export const PERIODS = [
  "all_time",
  "this_month",
  "last_month",
  "last_3_months",
  "this_year",
  "last_year",
] as const;
export type Period = (typeof PERIODS)[number];

/**
 * The first day of the period, and the first day after it, as YYYY-MM-DD.
 * A null means there is no limit on that side.
 */
export type DateRange = { from: string | null; to: string | null };

/** The first day of a month, counted from the month of `today`. 0 is this month, -1 the one before. */
function firstOfMonth(today: Date, monthsAway: number): string {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthsAway, 1)).toISOString().slice(0, 10);
}

function firstOfYear(today: Date, yearsAway: number): string {
  return `${today.getUTCFullYear() + yearsAway}-01-01`;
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
  }
}
