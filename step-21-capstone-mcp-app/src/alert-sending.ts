// Sends one email through Cloudflare Email Service (release 1.1.0).
//
// THE ONE FILE THAT TOUCHES THE EMAIL BINDING (ARCHITECTURE.md, rule 6). What
// an email says and who gets it is decided in alert-email.ts, the only file
// that imports this one.
//
// A module of its own so that the tests can stand in for it: in the tests
// nothing is sent. Each message is kept, and a test reads what would have
// gone out (see test/setup.ts).
//
// The binding needs no key: Cloudflare knows the Worker. On the Workers Free
// plan it sends only to addresses verified in the Cloudflare account
// (Email Service, Destination addresses), and refuses any other with an
// error whose code says so. On the Workers Paid plan it sends to any address.

import { env } from "cloudflare:workers";

/** One email: one recipient, a subject, and the same words as plain text and as HTML. */
export type Email = {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
};

/**
 * Sends one email. When it cannot, it throws what the binding throws: an
 * Error whose `code` says why (E_RECIPIENT_PLAN_RESTRICTED and the like).
 */
export async function sendEmail(message: Email): Promise<void> {
  await env.EMAIL.send(message);
}
