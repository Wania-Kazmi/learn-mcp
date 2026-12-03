// One POST to a chat app's webhook, done safely (step 15).
//
// A webhook subscription hands this server an address on the internet, and
// asks it to POST events there. That makes the server a machine that sends
// requests where somebody else says, so every POST goes through here:
//
//   1. THE ADDRESS, as written. https only, a host name and not a raw IP
//      address, no user name or password in it, and none of the names that
//      mean "this machine" or "this local network".
//   2. WHERE THE NAME POINTS, looked up again before every POST (DNS over
//      HTTPS), and refused unless every address is on the public internet.
//      An address that was public when the subscription was made may point
//      inside a network by the time an event is sent ("DNS rebinding").
//      What a Worker cannot do is connect to the very address it checked:
//      fetch() takes a host name and looks it up again by itself. That gap
//      is the platform's, and NOTES.md says so.
//   3. NO REDIRECTS. A redirect could send the POST somewhere the check never
//      saw, so a 3xx answer is a failure.
//   4. A SIGNATURE (Standard Webhooks): an HMAC of the message id, the time and
//      the exact body, with the secret the chat app chose. The receiver can
//      tell a real delivery from a forged one.
//   5. FIXED WORDS for what went wrong. The extension allows six, and never
//      the endpoint's own answer, so that nobody can use this server to read
//      what some other machine says.
//
// Before the first delivery to an address, the endpoint must show that it
// wants deliveries (verification): it gets a signed challenge and must send it
// back. Otherwise anybody could point a subscription at a stranger's address.

export const VERIFICATION_TYPE = "verification";

/** The extension's six words for what went wrong with an endpoint. */
export type EndpointProblem = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

/** How long one POST may take. Endpoints are asked to answer quickly and do their work later. */
export const POST_TIME_LIMIT_MS = 5_000;
/** The most of an endpoint's answer that is read, and only for a verification. */
const MOST_ANSWER_BYTES = 4096;

// ---------------------------------------------------------------------------
// 1. The address as written
// ---------------------------------------------------------------------------

/** Names that mean this machine, or a network that is not the internet. */
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa|localdomain)$/i;
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Why an address cannot be a webhook, or null when it can be. Checked when a
 * chat app subscribes, and again before every POST.
 */
export function addressProblem(url: string): string | null {
  if (url.length > 2000) return "The callback address is longer than 2,000 characters.";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "The callback address is not a URL.";
  }
  if (parsed.protocol !== "https:") return "The callback address must start with https://.";
  if (parsed.username || parsed.password) return "The callback address must not hold a user name or password.";
  const host = parsed.hostname;
  if (host.startsWith("[") || IPV4_LITERAL.test(host)) return "The callback address must use a host name, not an IP address.";
  if (!host.includes(".") || LOCAL_NAMES.test(host)) return "The callback address must be on the public internet.";
  if (parsed.hash) return "The callback address must not hold a #fragment.";
  return null;
}

// ---------------------------------------------------------------------------
// 2. Where the name points
// ---------------------------------------------------------------------------

/** An IPv4 address as a number, or null. */
function ipv4Number(address: string): number | null {
  if (!IPV4_LITERAL.test(address)) return null;
  const parts = address.split(".").map(Number);
  if (parts.some((part) => part > 255)) return null;
  return parts.reduce((sum, part) => sum * 256 + part, 0);
}

/** The IPv4 blocks that are not the public internet (IANA's special-purpose registry). */
const IPV4_NOT_PUBLIC: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (carrier NAT)
  ["127.0.0.0", 8], // this machine
  ["169.254.0.0", 16], // link-local, where cloud metadata services live
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // old 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and the broadcast address
];

function ipv4IsPublic(address: string): boolean {
  const value = ipv4Number(address);
  if (value === null) return false;
  return !IPV4_NOT_PUBLIC.some(([base, bits]) => {
    const start = ipv4Number(base) ?? 0;
    const size = 2 ** (32 - bits);
    return value >= start && value < start + size;
  });
}

/** An IPv6 address as eight 16-bit groups, or null. */
function ipv6Groups(address: string): number[] | null {
  const halves = address.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const part = (text: string) => (text === "" ? [] : text.split(":"));
  const head = part(halves[0] ?? "");
  const tail = halves.length === 2 ? part(halves[1] ?? "") : [];
  // An IPv4 address written at the end ("::ffff:10.0.0.1") is two groups.
  const last = (halves.length === 2 ? tail : head).at(-1);
  if (last?.includes(".")) {
    const value = ipv4Number(last);
    if (value === null) return null;
    (halves.length === 2 ? tail : head).splice(-1, 1, (value >>> 16).toString(16), (value & 0xffff).toString(16));
  }
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.some(Number.isNaN) ? null : groups;
}

/**
 * Whether an IPv6 address is on the public internet. Only global unicast
 * (2000::/3) is, less documentation (2001:db8::/32, 3fff::/20), the IETF's
 * own block (2001::/23) and 6to4 (2002::/16), which carries an IPv4 address
 * that might be anything. That leaves out this machine (::1), mapped IPv4
 * (::ffff:0:0/96), unique local (fc00::/7), link-local (fe80::/10) and
 * multicast (ff00::/8), among others.
 */
function ipv6IsPublic(address: string): boolean {
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const [first = 0, second = 0] = groups;
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && second < 0x0200) return false;
  if (first === 0x2001 && second === 0x0db8) return false;
  if (first === 0x2002) return false;
  if ((first & 0xfff0) === 0x3ff0) return false;
  return true;
}

export const isPublicAddress = (address: string): boolean => (address.includes(":") ? ipv6IsPublic(address) : ipv4IsPublic(address));

/** Where a host name points, from Cloudflare's DNS over HTTPS. Empty when it points nowhere. */
async function addressesOf(host: string): Promise<string[]> {
  const found: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const answer = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(POST_TIME_LIMIT_MS),
    });
    if (!answer.ok) throw new Error("dns");
    const json = (await answer.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    // 1 is an A record and 28 an AAAA record. A CNAME (5) on the way is followed by the resolver itself.
    for (const record of json.Answer ?? []) if (record.type === 1 || record.type === 28) found.push(record.data);
  }
  return found;
}

// ---------------------------------------------------------------------------
// 4. The signature
// ---------------------------------------------------------------------------

/** A Standard Webhooks secret: "whsec_" and the base64 of 24 to 64 random bytes. */
export function secretBytes(secret: string): Uint8Array<ArrayBuffer> | null {
  const encoded = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1];
  if (!encoded) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  }
}

const encoder = new TextEncoder();

/** "v1,<base64 HMAC-SHA256 of id.timestamp.body>", one for each secret: two while a secret is being replaced. */
export async function signatures(secrets: string[], messageId: string, timestamp: number, body: string): Promise<string> {
  const signed: string[] = [];
  for (const secret of secrets) {
    const bytes = secretBytes(secret);
    if (!bytes) continue;
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${messageId}.${timestamp}.${body}`)));
    signed.push(`v1,${btoa(String.fromCharCode(...mac))}`);
  }
  return signed.join(" ");
}

/** A message id: "msg_", an optional kind, and random letters and digits. The same for every try of one message. */
export function messageId(kind?: "verification" | "gap" | "terminated"): string {
  const random = crypto.randomUUID().replaceAll("-", "");
  return kind ? `msg_${kind}_${random}` : `msg_${random}`;
}

// ---------------------------------------------------------------------------
// 3 and 5. The POST, and what came of it
// ---------------------------------------------------------------------------

export type PostOutcome = { ok: true; answer: string | null } | { ok: false; problem: EndpointProblem; retry: boolean };

/**
 * POSTs one signed body to a webhook. Nothing about the endpoint's answer
 * comes back but whether it took the delivery, one of the six words, and,
 * when asked for (a verification), the first few kilobytes of its body.
 */
export async function postSigned(
  url: string,
  subscriptionId: string,
  secrets: string[],
  id: string,
  body: string,
  options: { readAnswer?: boolean } = {},
): Promise<PostOutcome> {
  if (addressProblem(url) !== null) return { ok: false, problem: "connection_refused", retry: false };
  const host = new URL(url).hostname;
  try {
    const addresses = await addressesOf(host);
    if (addresses.length === 0 || !addresses.every(isPublicAddress)) return { ok: false, problem: "connection_refused", retry: false };
  } catch {
    // The lookup itself failed: like a connection that could not be made, and worth another try.
    return { ok: false, problem: "connection_refused", retry: true };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  let answer: Response;
  try {
    answer = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signatures(secrets, id, timestamp, body),
        "X-MCP-Subscription-Id": subscriptionId,
      },
      body,
      signal: AbortSignal.timeout(POST_TIME_LIMIT_MS),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (name === "TimeoutError" || name === "AbortError") return { ok: false, problem: "timeout", retry: true };
    if (/tls|ssl|certificate|handshake/.test(message)) return { ok: false, problem: "tls_error", retry: true };
    return { ok: false, problem: "connection_refused", retry: true };
  }

  const status = answer.status;
  if (status >= 200 && status < 300) {
    const text = options.readAnswer ? await readSome(answer) : (await answer.body?.cancel(), null);
    return { ok: true, answer: text };
  }
  await answer.body?.cancel();
  // 410: the receiver does not want this one again. 413: it is too big to take. Neither is tried again.
  if (status === 410 || status === 413) return { ok: false, problem: "http_4xx", retry: false };
  // Any other answer is tried again, as the extension says: a receiver may answer 404 or 503 until it knows the
  // subscription. A redirect is not followed: it counts as a refusal of this try, in the same word as a 4xx.
  if (status < 500) return { ok: false, problem: "http_4xx", retry: true };
  return { ok: false, problem: "http_5xx", retry: true };
}

/** The first few kilobytes of an answer, as text. */
async function readSome(answer: Response): Promise<string> {
  const reader = answer.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MOST_ANSWER_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => undefined);
  const all = new Uint8Array(Math.min(size, MOST_ANSWER_BYTES));
  let at = 0;
  for (const chunk of chunks) {
    const piece = chunk.slice(0, all.length - at);
    all.set(piece, at);
    at += piece.length;
    if (at >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

/** Whether two strings are the same, in a time that does not tell how much of them matched. */
async function sameText(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", encoder.encode(a)), crypto.subtle.digest("SHA-256", encoder.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

/**
 * The verification handshake: a signed challenge, which the endpoint must
 * send back in a 2xx answer, {"challenge": "..."}. Null when it did, or the
 * word for what went wrong.
 */
export async function verifyEndpoint(url: string, subscriptionId: string, secret: string): Promise<EndpointProblem | null> {
  const challenge = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const body = JSON.stringify({ type: VERIFICATION_TYPE, challenge });
  const outcome = await postSigned(url, subscriptionId, [secret], messageId("verification"), body, { readAnswer: true });
  if (!outcome.ok) return outcome.problem;
  let echoed: unknown;
  try {
    echoed = (JSON.parse(outcome.answer ?? "") as { challenge?: unknown }).challenge;
  } catch {
    return "challenge_failed";
  }
  return typeof echoed === "string" && (await sameText(echoed, challenge)) ? null : "challenge_failed";
}
