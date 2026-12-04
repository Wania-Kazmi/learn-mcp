// node scripts/smoke.ts --env=staging     (or --env=production)
//
// Does the deployed server answer? CI runs it right after each
// deploy. Two questions, no sign-in needed: does /mcp describe its sign-in
// server (the resource metadata, naming this very address), and does /mcp
// refuse a call without a token, with 401 and the header that tells a chat app
// where to sign in? A deploy that broke the Worker fails here, at once,
// rather than when a customer connects.
//
// Those two reach neither the database nor a Durable Object. So when the
// environment has a test person (EVAL_EMAIL, EVAL_PASSWORD and EVAL_CLIENT_ID,
// made by npm run evals:user with the same --env), it also signs in as that
// person and READS: the company's plan (the database through Hyperdrive, and
// the company's Durable Object) and one row of its stock. A release whose
// database migration was forgotten, or whose Hyperdrive configuration is
// wrong, fails here. Without a test person it says so, and does not fail.
// It changes nothing.

import { callMcp, connect, environmentName, environmentOf, readDevVars, stagingAddress } from "./staging.ts";

// It only reads, so without --env it checks production.

const environment = environmentOf(process.argv.slice(2));
const base = stagingAddress(environment);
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

// The signed-in read, when this environment has a test person.
const vars = readDevVars(["EVAL_EMAIL", "EVAL_PASSWORD", "EVAL_CLIENT_ID", "EVAL_ENV"]);
const hasPerson = vars.EVAL_EMAIL !== undefined && vars.EVAL_PASSWORD !== undefined && vars.EVAL_CLIENT_ID !== undefined;
if (!hasPerson || (vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment))) {
  console.log(`  note  no test person for ${environmentName(environment)} (EVAL_EMAIL, EVAL_PASSWORD, EVAL_CLIENT_ID): the signed-in read was skipped, so the database was not reached.`);
} else {
  try {
    const who = await connect(base, { email: vars.EVAL_EMAIL ?? "", password: vars.EVAL_PASSWORD ?? "" }, "openid stockroom:read", vars.EVAL_CLIENT_ID ?? "");
    for (const [tool, args, reads] of [
      ["get_my_plan", {}, "the database and the company's Durable Object"],
      ["list_stock", { limit: 1 }, "the stock tables"],
    ] as const) {
      const reply = await callMcp<{ isError?: boolean; content?: { text?: string }[] }>(`${base}/mcp`, who.accessToken, "tools/call", { name: tool, arguments: args });
      const words = (reply.result?.content ?? []).map((part) => part.text ?? "").join(" ");
      check(`signed in, ${tool} answers: it reads ${reads}`, reply.status === 200 && reply.result !== undefined && reply.result.isError !== true, reply.result?.isError ? words.slice(0, 200) : reply.error ? reply.error.message.slice(0, 200) : `HTTP ${reply.status}`);
    }
  } catch (error) {
    check("the test person signs in", false, error instanceof Error ? error.message.slice(0, 200) : "it failed");
  }
}

process.exit(failures === 0 ? 0 : 1);
