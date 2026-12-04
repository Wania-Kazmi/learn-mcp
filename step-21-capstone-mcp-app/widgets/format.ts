// How the screens write numbers, money and days.
//
// Nothing here touches the page, so the tests can check it without a browser.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 6406310 becomes "6,406,310". */
export const whole = (value: number): string => value.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * An amount of money in the company's own currency: "PKR 1,519,425", and
 * with both digits after the point when there are any: "PKR 51,578.30". A
 * company that has set no currency gets the figure alone.
 */
export function money(amount: number, currency: string | null): string {
  const cents = Number.isInteger(Math.round(amount * 100) / 100) ? 0 : 2;
  const figure = amount.toLocaleString("en-US", { minimumFractionDigits: cents, maximumFractionDigits: cents });
  return currency ? `${currency} ${figure}` : figure;
}

/**
 * "2026-11-15" becomes "15 Nov 2026". The day is read from the text itself,
 * never through a Date, so it cannot slip to the day before in a time zone
 * west of the server. Anything that is not a day comes back as it was.
 */
export function day(text: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const month = parts ? MONTHS[Number(parts[2]) - 1] : undefined;
  return parts && month ? `${Number(parts[3])} ${month} ${parts[1]}` : text;
}

/** "2026-11" becomes "Nov 2026". */
export function month(text: string): string {
  const parts = /^(\d{4})-(\d{2})$/.exec(text);
  const name = parts ? MONTHS[Number(parts[2]) - 1] : undefined;
  return parts && name ? `${name} ${parts[1]}` : text;
}

/** The days a search covers, in words: "1 Oct 2026 to 31 Oct 2026", "from 1 Oct 2026", "all time". */
export function dates(from: string | null, to: string | null): string {
  if (from && to) return from === to ? day(from) : `${day(from)} to ${day(to)}`;
  if (from) return `from ${day(from)}`;
  if (to) return `until ${day(to)}`;
  return "all time";
}

/** "1 order", "2 orders". */
export const count = (howMany: number, one: string, many = `${one}s`): string => `${whole(howMany)} ${howMany === 1 ? one : many}`;
