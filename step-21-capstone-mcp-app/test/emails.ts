// The email service, as the tests see it: nothing is ever sent.
//
// test/setup.ts puts this in the place of src/alert-sending.ts, the one file
// that touches the email binding. Every message the server would have sent is
// kept here, and a test reads it. A test can also make the service refuse,
// with one of its own error codes.
//
// The server sends an email after a tool has answered (see mailAfterwards in
// src/movement-tools.ts). So a test that expects one waits for it with
// emailsSettled, which returns once no alert of the company is still "due".

import { env } from "cloudflare:workers";
import type { Email } from "../src/alert-sending";
import { sql } from "./sales-db";

export const emails: {
  /** Every message that would have gone out, oldest first. */
  sent: Email[];
  /** When set, the service refuses every message with this error code. */
  refuseWith: string | null;
  /** When set, the service refuses a message to one of these addresses, and takes the others. */
  refuseTo: string[];
  /**
   * When set, the server has no sender address, as a server has until a sending domain is onboarded
   * (ALERT_EMAIL_FROM is empty). test/setup.ts makes src/alert-sender.ts answer by this.
   */
  noSender: boolean;
} = { sent: [], refuseWith: null, refuseTo: [], noSender: false };

/** What stands in for sendEmail. */
export async function keepEmail(message: Email): Promise<void> {
  if (emails.refuseWith !== null || emails.refuseTo.includes(message.to)) {
    throw Object.assign(new Error("The email service refused the message (a stand-in for the tests)."), { code: emails.refuseWith ?? "E_RECIPIENT_PLAN_RESTRICTED" });
  }
  emails.sent.push(message);
}

/** Forgets what was sent and how the service answers. */
export function resetEmails(): void {
  emails.sent.length = 0;
  emails.refuseWith = null;
  emails.refuseTo = [];
  emails.noSender = false;
}

/** Waits until no alert of the company is still waiting for its email, or fails after three seconds. */
export async function emailsSettled(orgId: string): Promise<void> {
  for (let tries = 0; tries < 150; tries++) {
    const due = Number((await sql("select count(*)::int as n from stock_alerts where org_id = $1 and email = 'due'", [orgId]))[0]?.n);
    if (due === 0) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("An alert's email was still due after three seconds.");
}

/**
 * Gives a test user an address that can be mailed. Test users sign up with
 * example.com addresses, which the server never mails (see canBeMailed in
 * src/alert-email.ts). A name under .internal belongs to nobody on the
 * internet, and nothing is sent in the tests anyway.
 */
export async function giveAddress(userId: string, address: string): Promise<string> {
  await env.DB.prepare("UPDATE user SET email = ? WHERE id = ?").bind(address, userId).run();
  return address;
}
