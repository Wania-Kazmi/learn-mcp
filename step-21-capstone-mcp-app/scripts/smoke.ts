// node scripts/smoke.ts [--env=production]
//
// Does the deployed server answer (step 18)? CI runs it right after each
// deploy. Two questions, no sign-in needed: does /mcp describe its sign-in
// server (the resource metadata, naming this very address), and does /mcp
// refuse a call without a token, with 401 and the header that tells a chat app
// where to sign in? A deploy that broke the Worker fails here, at once,
// rather than when a customer connects. It sends no secret and changes nothing.

import { environmentOf, stagingAddress } from "./staging.ts";

// It only reads, so without --env it checks production (step 21 starts, like steps 19 and 20, with no other environment).

const base = stagingAddress(environmentOf(process.argv.slice(2)));
let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
};
/** A fetch tried again a few times: a Worker just deployed can take a moment to answer everywhere. */
async function fetchSoon(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, init);
      if (response.status < 500 || attempt === 5) return response;
    } catch (error) {
      if (attempt === 5) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
}

console.log(`Checking ${base} ...`);
const metadata = await fetchSoon(`${base}/.well-known/oauth-protected-resource/mcp`);
const resource = metadata.ok ? ((await metadata.json()) as { resource?: string }).resource : undefined;
check("it describes its sign-in server, for this very address", metadata.ok && resource === `${base}/mcp`, metadata.ok ? `resource ${resource}` : `HTTP ${metadata.status}`);

const unsigned = await fetchSoon(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
check("it refuses a call without a token, and says where to sign in", unsigned.status === 401 && (unsigned.headers.get("www-authenticate") ?? "").includes("resource_metadata="), `HTTP ${unsigned.status}`);

process.exit(failures === 0 ? 0 : 1);
