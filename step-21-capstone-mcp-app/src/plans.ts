// The plans Stockroom sells (step 20), and how much of a plan a call uses.
//
// WHAT IS COUNTED. A unit is what the call limit of step 16 already counts
// (see call-limit.ts): 1 for most calls, 2 for a summary, 8 for a dashboard.
// Each company has its units for each calendar month (UTC), counted in the
// company's own Durable Object (see user-state.ts).
//
// WHY THESE NUMBERS (prices read 2026-12-04, see NOTES.md). A unit costs a
// fraction of a cent on Cloudflare; what costs money is the fixed part (Workers
// Paid, Neon). So Free covers trying the server, and one Pro customer pays for
// the fixed part.
//
// The prices are shown, never charged, here: Stripe holds the real prices, and
// the server only knows each paid plan's Stripe price by its id (wrangler.jsonc).

export const PLAN_NAMES = ["free", "pro", "team"] as const;
export type PlanName = (typeof PLAN_NAMES)[number];

/** The plans a company can pay for. */
export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

export type Plan = Readonly<{
  /** The plan's name as people read it. */
  title: string;
  /** What it costs, in US dollars a month. Shown only: Stripe charges. */
  dollarsAMonth: number;
  /** The units a company on this plan may use in a calendar month. */
  unitsAMonth: number;
  /** Who it is for, in a few words. */
  forWhom: string;
}>;

export const PLANS: Readonly<Record<PlanName, Plan>> = {
  free: { title: "Free", dollarsAMonth: 0, unitsAMonth: 300, forWhom: "trying Stockroom: about 150 questions a month" },
  pro: { title: "Pro", dollarsAMonth: 29, unitsAMonth: 5_000, forWhom: "one sales team" },
  team: { title: "Team", dollarsAMonth: 99, unitsAMonth: 25_000, forWhom: "several teams" },
};

/** The month a moment belongs to, in UTC: "2026-12". Each company's units are counted by this. */
export function monthOf(moment: Date): string {
  return moment.toISOString().slice(0, 7);
}

/** The first day of the next month, when a month's units start again: "2027-01-01". */
export function resetDayOf(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
}

/** A month in words: "December 2026". */
export function monthWords(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** A day in words: "1 January 2027". */
export function dayWords(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
