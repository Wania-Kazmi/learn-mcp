// A sales forecast for the dashboard (step 19): the next three months,
// estimated from the complete months before them.
//
// HOW. A straight line through the monthly revenue of up to the last 12
// complete months (the "least squares" line: the one that misses the months
// by the least, all told), carried on for three more months. It is simple on
// purpose: a manager can follow it, and it claims nothing it cannot back. It
// cannot know a season, a lost customer or a price rise, so it is an
// ESTIMATE, and every place that shows it says so.
//
// THE RULES:
//   - A month with no orders counts as 0 (the database leaves it out).
//   - The month that is not over yet is never part of the history: the
//     caller passes complete months only (completeMonthsBefore in periods.ts).
//   - The months before the company's first sale are left out: they say
//     nothing about its sales.
//   - At least 3 months of history are needed; with fewer there is no
//     forecast, and the answer says why.
//   - A forecast never goes below 0.
//
// It is a pure function: no database and no clock, so its tests can pin
// every number.

/** How many months are estimated. */
export const FORECAST_MONTHS = 3;
/** How many complete months the history may hold at most. */
export const MOST_HISTORY_MONTHS = 12;
/** How many months of history a forecast needs at least. */
export const LEAST_HISTORY_MONTHS = 3;

export type MonthRevenue = { month: string; revenue: number };

export type Forecast =
  | {
      /** The months the line was drawn through, oldest first, with what was sold in each. */
      history: MonthRevenue[];
      /** The estimated months, after the history, in whole rupees. */
      estimates: MonthRevenue[];
      /** How much the line rises (or, below 0, falls) each month, in whole rupees. */
      perMonth: number;
      /** How it was worked out, in words, for the person and the model. */
      method: string;
    }
  | { notEnough: string };

/** The months after one, as YYYY-MM: 2026-11 and 3 are 2026-12, 2027-01, 2027-02. */
export function monthsAfter(month: string, count: number): string[] {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, index) => {
    const at = number + index; // 0-based month of the year, counting on from the one after
    return `${year + Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
  });
}

/**
 * The forecast from a company's monthly revenue. `rows` are the months the
 * database found (month as YYYY-MM, revenue); `months` are the complete
 * months to draw the line through, oldest first.
 */
export function forecast(rows: readonly Record<string, unknown>[], months: readonly string[]): Forecast {
  const sold = new Map(rows.map((row) => [String(row.month), Number(row.revenue)]));
  const filled = months.slice(-MOST_HISTORY_MONTHS).map((month) => ({ month, revenue: Math.round((sold.get(month) ?? 0) * 100) / 100 }));
  const firstSale = filled.findIndex((month) => month.revenue > 0);
  const history = firstSale < 0 ? [] : filled.slice(firstSale);

  if (history.length < LEAST_HISTORY_MONTHS) {
    const had = history.length === 0 ? "no sales in them" : `sales in only the last ${history.length}`;
    return { notEnough: `A forecast needs at least ${LEAST_HISTORY_MONTHS} complete months of sales, and the ${filled.length} complete months before this one have ${had}.` };
  }

  // The least-squares line through the points (0, first month) ... (n-1, last month).
  const count = history.length;
  const meanX = (count - 1) / 2;
  const meanY = history.reduce((sum, month) => sum + month.revenue, 0) / count;
  let rise = 0;
  let spread = 0;
  history.forEach((month, x) => {
    rise += (x - meanX) * (month.revenue - meanY);
    spread += (x - meanX) ** 2;
  });
  const slope = spread === 0 ? 0 : rise / spread;
  const last = history[count - 1] as MonthRevenue;
  const estimates = monthsAfter(last.month, FORECAST_MONTHS).map((month, index) => ({
    month,
    revenue: Math.max(0, Math.round(meanY + slope * (count + index - meanX))),
  }));

  return {
    history,
    estimates,
    perMonth: Math.round(slope),
    method: `An estimate, not a promise: a straight line through the revenue of the ${count} complete months from ${(history[0] as MonthRevenue).month} to ${last.month}, carried on for ${FORECAST_MONTHS} months. It cannot know a season, a lost customer or a price change.`,
  };
}
