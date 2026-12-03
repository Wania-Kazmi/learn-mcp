// A stand-in for the internet, for the webhook tests (step 15).
//
// The server looks up a webhook's host name with Cloudflare's DNS over HTTPS
// and then POSTs to it, both with fetch(). In the tests fetch() is watched:
// the DNS answers come from here (a public address unless a test says
// otherwise), and every POST to a webhook is recorded and answered as a
// receiver would: a verification by sending its challenge back, an event with
// 204. A test can answer differently, and can check each signature with the
// secret it chose.

import { vi } from "vitest";

export const HOOK_HOST = "hooks.example.com";
export const hookUrl = (path = "receiver") => `https://${HOOK_HOST}/${path}`;
/** A Standard Webhooks secret: "whsec_" and the base64 of 32 bytes. */
export const newSecret = () => `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;

/** A public IPv4 and IPv6 address, the documentation ranges left aside. */
const PUBLIC = ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"];

export type Hit = { url: string; headers: Record<string, string>; body: string; json: Record<string, unknown> };

export type FakeInternet = {
  /** Every POST that reached a webhook, in order. */
  hits: Hit[];
  /** The POSTs that carried an event (not a verification, gap or terminated message). */
  events: () => Hit[];
  /** The POSTs of one kind of control message. */
  controls: (type: "verification" | "gap" | "terminated") => Hit[];
  /** Where a host name points from now on. */
  pointHost: (host: string, addresses: string[]) => void;
  /** How the webhook answers from now on. Null: as a receiver should. */
  answerWith: (answer: ((hit: Hit) => Response | Promise<Response>) | null) => void;
  /** How many DNS lookups were made. */
  lookups: () => number;
  restore: () => void;
};

/** Watches fetch() until restore() is called. Anything that is neither DNS nor the webhook host goes out as usual. */
export function fakeInternet(): FakeInternet {
  const hits: Hit[] = [];
  const pointed = new Map<string, string[]>();
  let answer: ((hit: Hit) => Response | Promise<Response>) | null = null;
  let lookups = 0;
  const real = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "cloudflare-dns.com") {
      lookups += 1;
      const name = url.searchParams.get("name") ?? "";
      const type = url.searchParams.get("type");
      const addresses = pointed.get(name) ?? PUBLIC;
      const records = addresses.filter((address) => (type === "AAAA") === address.includes(":")).map((data) => ({ name, type: type === "AAAA" ? 28 : 1, data }));
      return Response.json({ Status: 0, Answer: records });
    }
    if (url.hostname === HOOK_HOST || pointed.has(url.hostname)) {
      const body = await request.text();
      const headers = Object.fromEntries([...request.headers.entries()]);
      const hit: Hit = { url: request.url, headers, body, json: JSON.parse(body) as Record<string, unknown> };
      hits.push(hit);
      if (answer) return answer(hit);
      if (hit.json.type === "verification") return Response.json({ challenge: hit.json.challenge });
      return new Response(null, { status: 204 });
    }
    return real(input, init);
  });
  return {
    hits,
    events: () => hits.filter((hit) => hit.json.type === undefined),
    controls: (type) => hits.filter((hit) => hit.json.type === type),
    pointHost: (host, addresses) => pointed.set(host, addresses),
    answerWith: (next) => {
      answer = next;
    },
    lookups: () => lookups,
    restore: () => spy.mockRestore(),
  };
}

/** Runs a test with the stand-in in place, and takes it away afterwards. */
export async function withFakeInternet<T>(work: (internet: FakeInternet) => Promise<T>): Promise<T> {
  const internet = fakeInternet();
  try {
    return await work(internet);
  } finally {
    internet.restore();
  }
}

/** Whether a POST carries a Standard Webhooks signature, made with this secret over its id, time and exact body. */
export async function signedWith(hit: Hit, secret: string): Promise<boolean> {
  const bytes = Uint8Array.from(atob(secret.slice("whsec_".length)), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = `${hit.headers["webhook-id"]}.${hit.headers["webhook-timestamp"]}.${hit.body}`;
  const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed)))));
  return (hit.headers["webhook-signature"] ?? "").split(" ").includes(`v1,${mac}`);
}
