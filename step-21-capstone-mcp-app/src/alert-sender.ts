// The address the low-stock emails come from (release 1.1.0), and whether the
// server has one at all.
//
// It is a setting, not a secret: ALERT_EMAIL_FROM in wrangler.jsonc, an
// address on a domain that is onboarded with Cloudflare Email Service. While
// it is empty the server can send no email. Everything that tells a person
// about the emails asks here first, so that nobody is told "the managers are
// being emailed" by a server that cannot send: the tool that records a stock
// change, the settings tools, and list_stock_alerts.
//
// This file does not touch the email binding (see alert-sending.ts for that,
// and ARCHITECTURE.md, rule 6).

import { env } from "cloudflare:workers";

/** The one address a setting holds, or null when it is empty or is not exactly one address. */
export function senderOf(configured: unknown): string | null {
  return typeof configured === "string" && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(configured) && configured.length <= 254 ? configured : null;
}

/** The address this server's emails come from, or null when it has none: then it sends no email. */
export function senderAddress(): string | null {
  return senderOf(env.ALERT_EMAIL_FROM);
}

/** What a person is told when the company's emails are on and the server cannot send any. */
export const NO_SENDER_YET = "this server has no sender address yet, so no email is sent until whoever runs it sets one up";
