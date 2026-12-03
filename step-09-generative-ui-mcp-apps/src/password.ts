// How passwords are stored.
//
// A password is never stored. What is stored is the result of running it
// through a slow one-way function, with a random salt, so a stolen database
// does not hand out passwords.
//
// Better Auth's default function (scrypt) needs about 200 ms of processor
// time on Cloudflare, and the Free plan allows 10 ms per request. Measured on
// the live server, two sign-ins close together made Cloudflare stop the
// requests that followed. So this step uses PBKDF2, which the Workers runtime
// has built in and which costs far less.
//
// The trade-off: 100,000 rounds is the most Cloudflare allows online, and it
// is below the 600,000 that OWASP recommends today. Take care: the runtime on
// your own computer has no such limit, so a higher number would pass every
// local test and then fail on Cloudflare.
//
// To store new passwords with scrypt again, on the Workers Paid plan: in
// auth.ts, delete only `hash` from the `password` setting, and keep `verify`.
// verifyPassword below understands both kinds, so everyone can still sign in.
// Deleting `verify` too would lock out every password stored by this file.

import { verifyPassword as verifyScryptPassword } from "better-auth/crypto";

const LABEL = "pbkdf2-sha256";
const ROUNDS = 100_000;

async function derive(password: string, salt: Uint8Array, rounds: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds },
    material,
    256,
  );
  return new Uint8Array(bits);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(text: string): Uint8Array {
  return new Uint8Array((text.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
}

/** Turns a password into the text that is stored: the method, the rounds, the salt and the result. */
export async function hashPassword(password: string): Promise<string> {
  // A new random salt for every password, so two people with the same
  // password do not get the same stored text.
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const result = await derive(password, salt, ROUNDS);
  return [LABEL, ROUNDS, toHex(salt), toHex(result)].join("$");
}

/** Checks a password against the stored text. */
export async function verifyPassword(data: { hash: string; password: string }): Promise<boolean> {
  const [label, rounds, salt, expected] = data.hash.split("$");

  // Not stored by this file, so it was stored with Better Auth's default.
  if (label !== LABEL) return verifyScryptPassword(data);

  // The rounds are read from the stored text, so the number can change later
  // without locking anyone out. Cloudflare refuses more than 100,000.
  const roundCount = Number(rounds);
  if (!Number.isInteger(roundCount) || roundCount < 1 || roundCount > ROUNDS || !salt || !expected) {
    return false;
  }

  const actual = await derive(data.password, fromHex(salt), roundCount);
  const wanted = fromHex(expected);
  // Compared in a way that takes the same time wherever the first difference is.
  return actual.length === wanted.length && crypto.subtle.timingSafeEqual(actual, wanted);
}
