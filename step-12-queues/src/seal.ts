// Seals a small note so that only the same person, in the same company, can
// hand it back.
//
// A tool sometimes gives the model a note to send back later, such as the
// cursor that says where the next page starts. The model, or anybody who
// reads the conversation, can change such a note or pass it to somebody
// else. A sealed note cannot be used that way: the server signs it together
// with the company and the person it was made for, and checks the signature
// when it comes back.
//
//   - Change one character of the note: the signature no longer fits.
//   - Send it with another person's token, or another company's: the
//     signature was made with different ids, so it does not fit either.
//
// The note itself is not secret. Anyone can read it. The seal only proves
// who it was made for and that nobody changed it. The company and the person
// are not written in it: they are part of what is signed.
//
// THE KEY. A signature needs a secret key. It is worked out from the
// Worker's one secret, BETTER_AUTH_SECRET, mixed with what the note is for.
// So a seal for one purpose is no use for another, and nothing here can be
// mistaken for something the sign-in server signed.

import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

/** Notes sealed in an older way carry no mark, or another one, and are refused. */
const VERSION = "v2";

const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  const binary = Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The signing key for one purpose. HKDF turns one secret into as many separate keys as there are purposes. */
async function keyFor(purpose: string): Promise<CryptoKey> {
  const secret = await crypto.subtle.importKey("raw", encoder.encode(env.BETTER_AUTH_SECRET), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(`stockroom ${purpose} ${VERSION}`) },
    secret,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

/** What gets signed: the company, the person and the note. An id cannot hold a line break, so the three cannot run into each other. */
const signedText = (tenant: Pick<TenantContext, "orgId" | "userId">, note: string) => encoder.encode(`${tenant.orgId}\n${tenant.userId}\n${note}`);

/**
 * Seals a note for one person in one company. The note must be one unbroken
 * word of letters, digits, "-" and "_" (see cursor.ts for how a note is written).
 */
export async function seal(tenant: Pick<TenantContext, "orgId" | "userId">, purpose: string, note: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await keyFor(purpose), signedText(tenant, note));
  return `${VERSION}.${note}.${toBase64Url(signature)}`;
}

/**
 * Returns the note, or null when the seal does not fit: the note was
 * changed, it was made for another person or another company or another
 * purpose, or it is not a sealed note at all.
 */
export async function unseal(tenant: Pick<TenantContext, "orgId" | "userId">, purpose: string, sealed: string): Promise<string | null> {
  const [version, note, signature, ...more] = sealed.split(".");
  if (version !== VERSION || !note || !signature || more.length > 0) return null;

  const signatureBytes = fromBase64Url(signature);
  if (!signatureBytes) return null;

  // "verify" compares the two signatures without giving away, by how long it
  // takes, how much of a forged one was right.
  const fits = await crypto.subtle.verify("HMAC", await keyFor(purpose), signatureBytes, signedText(tenant, note));
  return fits ? note : null;
}
